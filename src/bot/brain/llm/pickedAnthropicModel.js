// Request rules for the Claude model a player picked for their OWN Anthropic
// key (product call 261227: what she says runs the picked model). Sei cloud
// never comes through here, and neither do helper calls that name their own
// model; both keep applyAnthropicModelDefaults.
//
// Every surface was tuned on Haiku 5.5 with thinking off: max_tokens is sized
// for a spoken line (100-400) and a call has seconds, not minutes. Newer
// models think unless told not to, some cannot be told, and most answer 400
// to settings an older one takes. Source, read 2026-12-27:
// platform.claude.com/docs, the model migration guide and the thinking and
// effort pages. Tested with stubs (pickedAnthropicModel.test.js); Sonnet 5.6 and
// Opus 5.6 also against the API (scripts/own-key-picked-probe.vitest.ts).
//
// The docs say longer notes between tool calls can come back as thinking blocks
// that are empty unless `display: 'updates'` is asked for (a summary, not her
// words). Not asked for: on Sonnet 5.6 and Opus 5.6 her line before a first tool
// call came back as text, also at 4 to 5 sentences (261227). After a tool result
// it was not checked.
//
//   Haiku 5.x                     thinking disabled (anthropicModelDefaults.js)
//   Haiku 4.5, Opus/Sonnet 4.x    no thinking unless asked: nothing to add
//   Sonnet 5                      thinking disabled
//   Sonnet 5.5                    `disabled` is a 400; `between_tools` is its off switch
//   Opus 5                        accepts `disabled`, but then may write its
//                                 reasoning or a tool call into the reply, so
//                                 it is treated like the ones below
//   Opus 5.5+, Sonnet 5.6+,       thinking cannot be turned off: no `thinking`
//   Fable, Mythos, anything newer field, effort low, and room for it on top of
//                                 max_tokens (thinking counts toward it)
//
// A forced tool_choice (any / tool) is a 400 on Sonnet/Opus 5.5+ and
// Fable/Mythos 5.1+, so it becomes auto there.

import { applyAnthropicModelDefaults, isHaiku5Model } from './anthropicModelDefaults.js'

/** Added to max_tokens where thinking cannot be turned off. A ceiling, not a target. */
export const THINKING_ROOM_TOKENS = 2048

const ID_RE = /^claude-(haiku|sonnet|opus|fable|mythos)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/

/**
 * How a model wants to be asked, or null for an id this file cannot read
 * (sent as it is). An unknown newer version is treated like the newest known.
 * @param {unknown} model
 * @returns {{ thinking: 'none' | 'disabled' | 'between_tools' | 'always', forcedTool: boolean } | null}
 */
export function pickedModelTraits(model) {
  const m = typeof model === 'string' ? ID_RE.exec(model) : null
  if (!m) return null
  const family = m[1]
  const v = Number(m[2]) * 100 + Number(m[3] ?? 0)
  if (family === 'fable' || family === 'mythos') return { thinking: 'always', forcedTool: v < 501 }
  if (v < 500) return { thinking: 'none', forcedTool: true }
  if (family === 'haiku' && v < 600) return { thinking: 'disabled', forcedTool: true }
  if (family === 'sonnet' && v < 505) return { thinking: 'disabled', forcedTool: true }
  if (family === 'sonnet' && v === 505) return { thinking: 'between_tools', forcedTool: false }
  return { thinking: 'always', forcedTool: family === 'opus' && v < 505 }
}

/**
 * A turn a server-side web search paused (stop_reason pause_turn): it is sent
 * back last, as it came, and the model finishes it. Not a prefill.
 */
function isPausedTurn(m) {
  return m?.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b?.type === 'server_tool_use')
}

/**
 * Drop thinking blocks from history. They are only valid in the exact
 * conversation that produced them (400 on the newest models after any edit),
 * and Sei edits history: old images become text, notes move, lines are
 * trimmed. Text and tool_use stay. A turn that was only thinking goes. A
 * paused turn (below) goes back whole: it answers the request just sent.
 */
function withoutThinking(messages) {
  const isThinking = (b) => b?.type === 'thinking' || b?.type === 'redacted_thinking'
  if (!messages.some((m) => Array.isArray(m?.content) && m.content.some(isThinking))) return messages
  let end = messages.length // where the paused turns at the end start
  while (end > 0 && isPausedTurn(messages[end - 1])) end--
  const out = []
  for (const [i, m] of messages.entries()) {
    if (i >= end || !Array.isArray(m?.content) || !m.content.some(isThinking)) {
      out.push(m)
      continue
    }
    const content = m.content.filter((b) => !isThinking(b))
    if (content.length) out.push({ ...m, content })
  }
  return out
}

/**
 * Fit a Messages request to the picked model. MUTATES and returns `req`.
 * @param {Record<string, any>} req
 * @param {{ room?: boolean }} [opts] room:false keeps max_tokens (the key test)
 * @returns {Record<string, any>}
 */
export function applyPickedModelRules(req, { room = true } = {}) {
  if (!req) return req
  // Haiku too: the thread may hold another model's turns after a switch.
  if (Array.isArray(req.messages)) req.messages = withoutThinking(req.messages)
  if (isHaiku5Model(req.model)) {
    // The companion rules drop every trailing assistant turn, a paused one too.
    const { messages } = req
    applyAnthropicModelDefaults(req)
    if (isPausedTurn(messages?.at?.(-1))) req.messages = messages
    return req
  }
  const traits = pickedModelTraits(req.model)
  if (!traits) return req

  // No Haiku path sends these, so a picked model never gets them either.
  for (const k of ['temperature', 'top_p', 'top_k']) delete req[k]
  if (Array.isArray(req.messages)) {
    const last = () => req.messages[req.messages.length - 1]
    while (req.messages.length > 1 && last()?.role === 'assistant' && !isPausedTurn(last())) {
      req.messages = req.messages.slice(0, -1)
    }
  }
  if (!traits.forcedTool && (req.tool_choice?.type === 'tool' || req.tool_choice?.type === 'any')) {
    req.tool_choice = { type: 'auto' }
  }

  // The caller's own thinking / effort were written for Haiku.
  delete req.thinking
  delete req.output_config
  if (traits.thinking === 'disabled' || traits.thinking === 'between_tools') {
    req.thinking = { type: traits.thinking }
  } else if (traits.thinking === 'always') {
    req.output_config = { effort: 'low' }
    if (room && typeof req.max_tokens === 'number') req.max_tokens += THINKING_ROOM_TOKENS
  }
  return req
}
