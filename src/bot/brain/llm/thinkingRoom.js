// Replies that hidden thinking left empty, on own keys (T815).
//
// Sei asks for short replies (about 200 tokens on a call). Most APIs charge a
// model's hidden thinking to that limit, so it can use all of it before the
// first word: HTTP 200, no text, finish reason `length`, and she is silent.
//
//  1. Models known to think a lot first get ROOM extra tokens on a short limit
//     (planFor). Every other request is the one Sei always sent. gpt-6-luna is
//     left alone on purpose: with room it answered more often with a tool call
//     and no word.
//  2. An answer that is empty at the limit, from any model, is asked for once
//     more with more room (callWithRoom).
//
// Thinking is never turned off here. The caller still cuts the visible text at
// its own limit.

/** Tokens for thinking on top of the caller's limit, and the least a second try adds. */
export const ROOM = 4096
/** Longer limits (summaries, cards, a game turn) have space for thinking already. */
const SHORT_LIMIT = 512
/** Below this the limit is meant to run out (the 1-token key test). */
const MIN_LIMIT = 16
/** A second try with less time than this is not worth sending. */
const MIN_LEFT_MS = 3_000
/** After a refused size: no room and no second try for this long. */
const REFUSED_MS = 15 * 60_000
const INFO_RETRY_MS = 5 * 60_000
const INFO_TIMEOUT_MS = 8_000

/**
 * @typedef {{ room: number, fields: Record<string, unknown> }} RoomPlan
 * `room` is added to the caller's limit, `fields` to the request body.
 * @typedef {{ kind: string, baseUrl: string, model: string, maxTokens: number, timeoutMs: number,
 *   fetchImpl: typeof fetch, signal?: AbortSignal, shown?: () => boolean }} RoomCall
 */

/** @type {RoomPlan} */
const AS_ALWAYS = { room: 0, fields: {} }

/** OpenRouter slug -> its plan; `retryAt` while the info is not there. @type {Map<string, {plan?: RoomPlan, retryAt: number}>} */
const openrouter = new Map()
/** @type {Map<string, number>} */
const refusedUntil = new Map()

/** Tests only. */
export function resetThinkingRoom() {
  openrouter.clear()
  refusedUntil.clear()
}

/** True once OpenRouter's public catalogue answered for this id, so it is a public name. */
export function isPublicOpenRouterModel(model) {
  return !!openrouter.get(model)?.plan
}

/**
 * From OpenRouter's public model info. Room where it says the model thinks
 * unless told otherwise and by default more than a little. `low` where the
 * model lists it: that is what was measured (DeepSeek V4.1 Flash, whose default
 * is high). Not for OpenAI (see top), Anthropic (no empty replies seen) and xAI
 * (reports thinking outside the completion tokens).
 * @returns {RoomPlan}
 */
function openrouterPlan(model, r) {
  const thinks = r?.mandatory === true || r?.default_enabled === true
  if (!thinks || /^(none|minimal|low)$/.test(r.default_effort ?? '') || /^~?(openai|anthropic|x-ai)\//.test(model)) return AS_ALWAYS
  const low = Array.isArray(r.supported_efforts) && r.supported_efforts.includes('low')
  return { room: ROOM, fields: low ? { reasoning: { effort: 'low' } } : {} }
}

/** In the background after an answer: no turn waits for it, and the second try covers the first one. */
function loadOpenRouterInfo({ baseUrl, model, fetchImpl }) {
  const known = openrouter.get(model)
  if (known && (known.plan || known.retryAt > Date.now())) return
  openrouter.set(model, { retryAt: Date.now() + INFO_RETRY_MS })
  void (async () => {
    const resp = await fetchImpl(`${baseUrl}/model/${encodeURI(model)}`, { signal: AbortSignal.timeout(INFO_TIMEOUT_MS) })
    const info = resp.ok ? (await resp.json())?.data : null
    if (info?.id === model) openrouter.set(model, { plan: openrouterPlan(model, info.reasoning), retryAt: 0 })
  })().catch(() => {})
}

const isOpenRouter = (baseUrl) => /^https:\/\/openrouter\.ai\//.test(baseUrl)
const isShort = (maxTokens) => maxTokens >= MIN_LIMIT && maxTokens <= SHORT_LIMIT

/** @returns {RoomPlan} */
function planFor({ kind, baseUrl, model, maxTokens }) {
  if (!isShort(maxTokens)) return AS_ALWAYS
  if (isOpenRouter(baseUrl)) return openrouter.get(model)?.plan ?? AS_ALWAYS
  const name = model.toLowerCase().split('/').pop() ?? ''
  // DeepSeek behind another provider's entry or a gateway (the `deepseek`
  // entry turns its thinking off). V4 and R1 think by default.
  if (kind !== 'deepseek' && /^deepseek-(v[4-9]|r\d|reasoner|flash|pro)/.test(name)) return { room: ROOM, fields: {} }
  // maxOutputTokens counts Gemini's thinking. flash-lite thinks at `minimal`.
  if (kind === 'gemini' && /^gemini-/.test(name) && !/flash-lite/.test(name)) return { room: ROOM, fields: {} }
  return AS_ALWAYS
}

/** An HTTP refusal that can come from the larger limit (or the added field). */
function refusedForRoom(err) {
  const m = / API (\d{3}): ([^]*)/.exec(String(err?.message ?? ''))
  if (!m) return false
  return /^(400|402|413|422)$/.test(m[1]) || (m[1] === '429' && /tokens per (minute|day)|\bTP[MD]\b|too large|max_tokens/i.test(m[2]))
}

/** Nothing said, nothing called, and the token limit was the reason. */
function isEmptyAtLimit(res) {
  return !res.text?.trim() && !res.toolUses?.length && /^(length|max_tokens)$/i.test(String(res.stopReason ?? ''))
}

/** Add two usage blocks of the same shape, number by number. */
function sumUsage(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return b ?? a
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = typeof v === 'number' ? (Number(out[k]) || 0) + v : sumUsage(out[k], v)
  return out
}

/**
 * One model call, with room where planFor gives it and at most one second try
 * for an answer that was empty at the limit. A refused size is sent again as
 * the request Sei always sent, so that request's error is the one reported. The
 * second try gets what is left of the time limit; if it fails, the first
 * answer stands. Usage covers both: both were billed.
 * @template {{ text: string, toolUses: any[], stopReason: any, usage: any }} R
 * @param {RoomCall} o  `shown`: part of the answer already reached the player
 * @param {(plan: RoomPlan, timeoutMs: number) => Promise<R>} attempt
 * @returns {Promise<R & { secondTry?: 'empty' | 'failed' }>}
 */
export async function callWithRoom(o, attempt) {
  const started = Date.now()
  const key = `${o.kind}|${o.baseUrl}|${o.model}`
  const refused = () => (refusedUntil.get(key) ?? 0) > Date.now()
  const plan = refused() ? AS_ALWAYS : planFor(o)
  let first
  try {
    first = await attempt(plan, o.timeoutMs)
  } catch (err) {
    if (!plan.room || o.signal?.aborted || !refusedForRoom(err)) throw err
    first = await attempt(AS_ALWAYS, o.timeoutMs)
    refusedUntil.set(key, Date.now() + REFUSED_MS)
  }
  if (isOpenRouter(o.baseUrl) && isShort(o.maxTokens)) loadOpenRouterInfo(o)
  const left = o.timeoutMs - (Date.now() - started)
  if (!isEmptyAtLimit(first) || o.maxTokens < MIN_LIMIT || o.signal?.aborted || refused() || left < MIN_LEFT_MS) return first
  let second
  try {
    second = await attempt({ ...plan, room: Math.max(ROOM, plan.room * 2) }, left)
  } catch (err) {
    if (o.signal?.aborted || o.shown?.()) throw err
    if (refusedForRoom(err)) refusedUntil.set(key, Date.now() + REFUSED_MS)
    console.warn(`[sei] ${o.kind} ${o.model}: empty reply at the token limit, the second try failed`)
    return { ...first, secondTry: 'failed' }
  }
  const empty = isEmptyAtLimit(second)
  console.warn(`[sei] ${o.kind} ${o.model}: empty reply at the token limit, the second try ${empty ? 'was empty too' : 'answered'}`)
  return { ...second, usage: sumUsage(first.usage, second.usage), ...(empty ? { secondTry: 'empty' } : {}) }
}
