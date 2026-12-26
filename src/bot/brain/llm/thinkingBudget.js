// Hidden thinking versus the reply budget, for every non-Anthropic provider
// (261226, T815).
//
// Sei asks for short replies (200 tokens on a call). On most APIs a thinking
// model's hidden thinking is charged against the same limit, so the model can
// spend all of it before writing a word: the answer is HTTP 200, empty, finish
// reason `length`, and the companion says nothing. Seen with gpt-6-luna over
// OpenRouter (261226) and qwen3 on Ollama (260915).
//
// Three layers, in order:
//  1. Ask for the least thinking the model allows, and leave room for what is
//     left on top of the visible budget. What a model allows comes from the
//     provider's own model info (OpenRouter, xAI, Gemini), never from its name.
//  2. Learn from answers: a model that thought anyway gets the room from its
//     next call on (this app run only).
//  3. An answer that is still empty at the limit is asked for once more with
//     more room (callWithEmptyRetry).
//
// None of the extra settings may break a call: the request is a list of
// variants, and a 400/422 falls through to the next, plainer one
// (sendVariants). The last variant is the request Sei sent before this file.
//
// Pure and dependency-free apart from the injected fetch: the bot adapters and
// main's (src/main/llm) share it. Every prompt still asks for a short reply;
// the adapters cut the visible text at the caller's own budget whenever they
// send a larger limit, so the added room cannot become a longer spoken line.

import { byokQuotaVerdict } from './quotaRefusal.js'
import { isProviderRegionRefusal } from './regionRefusal.js'
import { isModelUnavailableError } from './modelRefusal.js'
import { openaiTokenFields, providerRejectsStop } from './openaiReasoning.js'

/** Thinking room on top of the visible budget, by the effort asked for. */
export const THINKING_ROOM = { none: 0, minimal: 1024, low: 4096 }
/** Room when the effort is unknown, and the least a second try adds. */
export const DEFAULT_ROOM = 4096
/** A local model pays for thinking in wall time on the player's machine. */
export const OLLAMA_ROOM = 2048

/** How long a turn may wait for a model's info the first time it is needed. */
export const FACTS_WAIT_MS = 1_200
const FACTS_TIMEOUT_MS = 8_000
const FACTS_TTL_MS = 12 * 3_600_000
const FACTS_RETRY_MS = 5 * 60_000

/**
 * @typedef {{
 *   thinks: boolean | null,
 *   canDisable: boolean | null,
 *   efforts: string[] | null,
 *   maxOut: number | null,
 * }} ThinkingFacts
 * `thinks`: thinks when a request says nothing (null = the provider did not say).
 *
 * @typedef {{ name: string, fields: Record<string, unknown>, allowsStop: boolean, room: number }} TokenVariant
 * `room` = tokens added on top of the caller's visible budget.
 *
 * @typedef {{
 *   facts: ThinkingFacts | null, factsAt: number, factsFailedAt: number,
 *   inflight: Promise<void> | null, waited: boolean,
 *   counted: boolean | null, refused: Set<string>,
 * }} ModelState
 */

/** @type {Map<string, ModelState>} */
const states = new Map()

/** Tests only. */
export function resetThinkingState() {
  states.clear()
}

/** One provider + address + model. Module level: main builds a provider per call. */
export function thinkingKey(kind, baseUrl, model) {
  return `${kind}|${baseUrl ?? ''}|${model}`
}

/** @returns {ModelState} */
function stateFor(key) {
  let s = states.get(key)
  if (!s) {
    s = { facts: null, factsAt: 0, factsFailedAt: 0, inflight: null, waited: false, counted: null, refused: new Set() }
    states.set(key, s)
  }
  return s
}

// ── Layer 1: what the provider says about the model ───────────────────────

function hostOf(url) {
  try { return new URL(url).hostname } catch { return '' }
}

/**
 * The model-info request for a provider that has one, or null. Only on the
 * provider's own host: a custom address is not assumed to answer it.
 */
function factsRequest({ kind, baseUrl, model, apiKey }) {
  const host = hostOf(baseUrl)
  if (kind === 'openrouter' && host === 'openrouter.ai') {
    // Public, no key: about 2 KB for one model.
    return { url: `${baseUrl}/model/${encodeURI(model)}`, headers: {}, parse: openrouterFacts }
  }
  if (kind === 'grok' && host === 'api.x.ai') {
    return { url: `${baseUrl}/models/${encodeURIComponent(model)}`, headers: { authorization: `Bearer ${apiKey}` }, parse: xaiFacts }
  }
  if (kind === 'gemini' && host === 'generativelanguage.googleapis.com') {
    return { url: `${baseUrl}/models/${encodeURIComponent(model)}?key=${encodeURIComponent(apiKey)}`, headers: {}, parse: geminiFacts }
  }
  return null
}

const stringList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : null)

/** @returns {ThinkingFacts | null} */
function openrouterFacts(json) {
  const d = json?.data
  if (!d || typeof d !== 'object') return null
  const maxOut = typeof d.top_provider?.max_completion_tokens === 'number' ? d.top_provider.max_completion_tokens : null
  const r = d.reasoning
  // No `reasoning` block: OpenRouter lists no thinking for this model.
  if (!r || typeof r !== 'object') return { thinks: null, canDisable: null, efforts: null, maxOut }
  const efforts = stringList(r.supported_efforts)
  const mandatory = r.mandatory === true
  const thinks = mandatory || r.default_enabled === true
    ? true
    : r.default_enabled === false
      ? false
      // Not said, but it has a default effort other than none (claude-haiku-5.5).
      : typeof r.default_effort === 'string' ? r.default_effort !== 'none' : null
  return { thinks, canDisable: !mandatory, efforts, maxOut }
}

/** @returns {ThinkingFacts | null} */
function xaiFacts(json) {
  const efforts = stringList(json?.capabilities?.reasoning_effort)
  if (!efforts || efforts.length === 0) return null
  return { thinks: true, canDisable: efforts.includes('none'), efforts, maxOut: null }
}

/** @returns {ThinkingFacts | null} */
function geminiFacts(json) {
  if (typeof json?.thinking !== 'boolean') return null
  const maxOut = typeof json.outputTokenLimit === 'number' ? json.outputTokenLimit : null
  return { thinks: json.thinking, canDisable: null, efforts: null, maxOut }
}

/**
 * Make sure the model's info was asked for, waiting for it at most
 * FACTS_WAIT_MS and only on the first call that needs it. Never throws and
 * never fails a turn: without the info the request goes out as it always did.
 */
export async function loadThinkingFacts({ kind, baseUrl, model, apiKey = '', fetchImpl, signal, waitMs = FACTS_WAIT_MS, now = Date.now() }) {
  const req = factsRequest({ kind, baseUrl, model, apiKey })
  if (!req) return
  const s = stateFor(thinkingKey(kind, baseUrl, model))
  const fresh = s.factsAt > 0 && now - s.factsAt < FACTS_TTL_MS
  const recentlyFailed = s.factsFailedAt > 0 && now - s.factsFailedAt < FACTS_RETRY_MS
  if (!s.inflight && !fresh && !recentlyFailed) {
    s.inflight = fetchFacts(req, fetchImpl).then((facts) => {
      if (facts) {
        s.facts = facts
        s.factsAt = Date.now()
        s.factsFailedAt = 0
      } else {
        s.factsFailedAt = Date.now()
      }
      s.inflight = null
    })
  }
  if (!s.inflight || s.facts || s.waited || waitMs <= 0 || signal?.aborted) return
  let timer
  await Promise.race([
    s.inflight,
    new Promise((resolve) => {
      timer = setTimeout(() => { s.waited = true; resolve(undefined) }, waitMs)
    }),
  ])
  clearTimeout(timer)
}

async function fetchFacts(req, fetchImpl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FACTS_TIMEOUT_MS)
  timer.unref?.()
  try {
    const resp = await fetchImpl(req.url, { method: 'GET', headers: req.headers, signal: controller.signal })
    if (!resp?.ok) return null
    return req.parse(await resp.json())
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const EFFORT_ORDER = ['none', 'minimal', 'low']

/** The lowest effort the model lists, or null when it lists none we would ask for. */
function lowestEffort(efforts) {
  return EFFORT_ORDER.find((e) => efforts?.includes(e)) ?? null
}

// ── The request variants ──────────────────────────────────────────────────

/** Room for this try: the planned or learned room, doubled on a second try. */
function roomFor(planned, prevRoom, unit) {
  return typeof prevRoom === 'number' ? Math.max(unit, prevRoom * 2) : planned
}

function clampRoom(visible, room, maxOut) {
  return typeof maxOut === 'number' && maxOut > 0 ? Math.max(0, Math.min(room, maxOut - visible)) : room
}

const learnedRoom = (s, unit) => (s.counted === true ? unit : 0)

function usable(s, variants) {
  const left = variants.filter((v) => !s.refused.has(v.name))
  return left.length ? left : variants.slice(-1)
}

/**
 * Token fields for a /chat/completions request, best first.
 * @param {{ kind: string, baseUrl: string, model: string, maxTokens?: number, prevRoom?: number | null }} o
 * @returns {TokenVariant[]}
 */
export function compatVariants({ kind, baseUrl, model, maxTokens, prevRoom = null }) {
  const s = stateFor(thinkingKey(kind, baseUrl, model))
  const visible = typeof maxTokens === 'number' && maxTokens > 0 ? maxTokens : 1024
  const allowsStop = !providerRejectsStop(kind)

  // OpenAI's own reasoning models: a known shape (openaiReasoning.js).
  const oa = openaiTokenFields(kind, model, maxTokens)
  if (oa.reasoning) {
    const planned = Number(oa.fields.max_completion_tokens) - visible
    const room = roomFor(planned, prevRoom, DEFAULT_ROOM)
    const limit = { max_completion_tokens: visible + room }
    return usable(s, [
      { name: 'effort', fields: { ...limit, reasoning_effort: oa.fields.reasoning_effort }, allowsStop: false, room },
      { name: 'limit', fields: limit, allowsStop: false, room },
    ])
  }

  /** @type {Record<string, unknown>} */
  let extra = {}
  let planned = learnedRoom(s, DEFAULT_ROOM)
  const f = s.facts
  if (kind === 'openrouter' && f?.thinks) {
    // `none` / enabled:false is a 400 on a model that must think.
    const effort = lowestEffort(f.efforts?.filter((e) => e !== 'none') ?? null)
    if (f.canDisable) extra = { reasoning: f.efforts?.includes('none') ? { effort: 'none' } : { enabled: false } }
    else if (effort) extra = { reasoning: { effort } }
    // A model that cannot stop thinking needs room from its first call, unless
    // its answers showed that thinking is not charged against the limit.
    if (!f.canDisable && s.counted !== false) {
      planned = Math.max(planned, effort ? THINKING_ROOM[effort] : DEFAULT_ROOM)
    }
  } else if (kind === 'grok' && f?.thinks) {
    const effort = lowestEffort(f.efforts)
    if (effort) extra = { reasoning_effort: effort }
  } else if (kind === 'qwen') {
    // DashScope: thinking is on by default from Qwen 3.5 on. Its model list
    // does not say which models think, so the documented switch is always sent.
    extra = { enable_thinking: false }
  }
  const room = clampRoom(visible, roomFor(planned, prevRoom, DEFAULT_ROOM), f?.maxOut)
  const roomy = { max_tokens: visible + room }
  const variants = []
  if (Object.keys(extra).length) variants.push({ name: 'effort', fields: { ...roomy, ...extra }, allowsStop, room })
  if (room > 0) variants.push({ name: 'limit', fields: roomy, allowsStop, room })
  variants.push({ name: 'plain', fields: { max_tokens: maxTokens }, allowsStop, room: 0 })
  return usable(s, variants)
}

/**
 * generationConfig token fields for Gemini, best first. The model info says
 * WHETHER a model thinks but not how low it goes, so the levels are tried
 * lowest first and a refused one is remembered: at most one round of quick
 * 400s per model and app run. Gemini 2.x takes a budget instead of a level.
 * @param {{ baseUrl: string, model: string, maxTokens: number, prevRoom?: number | null }} o
 * @returns {TokenVariant[]}
 */
export function geminiVariants({ baseUrl, model, maxTokens, prevRoom = null }) {
  const s = stateFor(thinkingKey('gemini', baseUrl, model))
  const f = s.facts
  const v = (name, planned, thinkingConfig) => {
    const room = clampRoom(maxTokens, roomFor(planned, prevRoom, DEFAULT_ROOM), f?.maxOut)
    return {
      name,
      fields: { maxOutputTokens: maxTokens + room, ...(thinkingConfig ? { thinkingConfig } : {}) },
      allowsStop: true,
      room,
    }
  }
  const plain = { name: 'plain', fields: { maxOutputTokens: maxTokens }, allowsStop: true, room: 0 }
  if (f?.thinks === false) return [plain]
  if (!f?.thinks) return usable(s, s.counted === true || prevRoom !== null ? [v('limit', DEFAULT_ROOM), plain] : [plain])
  const levels = [
    v('minimal', THINKING_ROOM.minimal, { thinkingLevel: 'MINIMAL' }),
    v('low', THINKING_ROOM.low, { thinkingLevel: 'LOW' }),
  ]
  // Off was accepted; room is still learned if the model thinks anyway.
  const off = v('off', learnedRoom(s, DEFAULT_ROOM), { thinkingBudget: 0 })
  const order = /gemini-2/.test(model) ? [off] : [...levels, off]
  return usable(s, [...order, v('limit', DEFAULT_ROOM), plain])
}

/**
 * num_predict room for Ollama, where `think: false` is always sent.
 * @param {{ baseUrl: string, model: string, prevRoom?: number | null }} o
 */
export function ollamaRoom({ baseUrl, model, prevRoom = null }) {
  const s = stateFor(thinkingKey('ollama', baseUrl, model))
  return roomFor(learnedRoom(s, OLLAMA_ROOM), prevRoom, OLLAMA_ROOM)
}

/**
 * Send the first variant the provider accepts. Only a 400/422 that could be
 * about the request's shape moves on to the next; an out-of-quota key, a
 * refused region or a missing model is final. A variant is remembered as
 * refused only once a plainer one was accepted.
 *
 * OpenRouter reserves the whole token limit against the balance, so on a
 * nearly empty key the added room alone can be a 402 ("fewer max_tokens ...
 * can only afford"). `tight` sends that request once more without the room;
 * the second try (callWithEmptyRetry) leaves it off, and the player is told
 * about the credits instead.
 * @template T
 * @param {{
 *   key: string,
 *   variants: TokenVariant[],
 *   kind: string,
 *   send: (v: TokenVariant) => Promise<any>,
 *   mayFallBack?: (errorText: string) => boolean,
 *   tight?: boolean,
 * }} o
 * @returns {Promise<{ resp: any, variant: TokenVariant, errText: string | null }>}
 */
export async function sendVariants({ key, variants, kind, send, mayFallBack = () => true, tight = false }) {
  const refused = []
  for (let i = 0; ; i++) {
    const variant = variants[i]
    const resp = await send(variant)
    if (resp.ok) {
      for (const name of refused) stateFor(key).refused.add(name)
      if (refused.length) console.warn(`[sei] ${kind}: the model refused ${refused.join(', ')}; using ${variant.name}`)
      return { resp, variant, errText: null }
    }
    if (tight && resp.status === 402 && variant.room > 0 && 'max_tokens' in variant.fields) {
      const errText = String(await Promise.resolve(resp.text()).catch(() => ''))
      if (!/fewer max_tokens|can only afford/i.test(errText)) return { resp, variant, errText }
      const small = { ...variant, room: 0, fields: { ...variant.fields, max_tokens: Number(variant.fields.max_tokens) - variant.room } }
      return { resp: await send(small), variant: small, errText: null }
    }
    if ((resp.status !== 400 && resp.status !== 422) || i >= variants.length - 1) return { resp, variant, errText: null }
    const errText = await Promise.resolve(resp.text()).catch(() => '')
    const err = new Error(`${kind} API ${resp.status}: ${String(errText).slice(0, 500)}`)
    const final =
      byokQuotaVerdict(err, kind) !== null || isProviderRegionRefusal(err) || isModelUnavailableError(err) || !mayFallBack(String(errText))
    if (final) return { resp, variant, errText: String(errText) }
    refused.push(variant.name)
  }
}

// ── Layer 2: what the answers show ────────────────────────────────────────

/** Did an OpenAI-shaped message or stream delta carry thinking? */
export function hasReasoningText(msg) {
  if (!msg || typeof msg !== 'object') return false
  return (
    (typeof msg.reasoning === 'string' && msg.reasoning.length > 0) ||
    (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0) ||
    (Array.isArray(msg.reasoning_details) && msg.reasoning_details.length > 0)
  )
}

/** `{ reasoning, total }` output tokens from an OpenAI-shaped or Gemini usage block. */
export function thinkingUsage(usage) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  if (usage && typeof usage === 'object' && ('candidatesTokenCount' in usage || 'thoughtsTokenCount' in usage)) {
    const reasoning = num(usage.thoughtsTokenCount)
    return { reasoning, total: num(usage.candidatesTokenCount) + reasoning }
  }
  const reasoning = num(usage?.completion_tokens_details?.reasoning_tokens)
  const completion = num(usage?.completion_tokens)
  // xAI reports thinking beside completion_tokens, everyone else inside it.
  return { reasoning, total: reasoning > completion ? completion + reasoning : completion }
}

/**
 * Remember whether this model's thinking is charged against the limit.
 * @param {string} key
 * @param {{ thought: boolean, total: number, limit: number, empty: boolean }} o
 *   limit: the token limit that was sent; empty: nothing came back at the limit
 */
export function noteAnswer(key, { thought, total, limit, empty }) {
  if (!thought && !empty) return
  const s = stateFor(key)
  if (empty) s.counted = true
  // More tokens than the limit allows: thinking is free of the limit here.
  else if (total > limit + 32) s.counted = false
  else if (s.counted === null) s.counted = true
}

// ── Layer 3: one more try ─────────────────────────────────────────────────

/** Nothing said, nothing called, and the token limit was the reason. */
export function isEmptyAtLimit(res) {
  return (
    !!res &&
    !(typeof res.text === 'string' && res.text.trim()) &&
    !(res.toolUses?.length > 0) &&
    /^(length|max_tokens)$/i.test(String(res.stopReason ?? ''))
  )
}

/** Add two usage blocks of the same shape, number by number. */
export function sumUsage(a, b) {
  if (!a || typeof a !== 'object') return b
  if (!b || typeof b !== 'object') return a
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === 'number') out[k] = (typeof out[k] === 'number' ? out[k] : 0) + v
    else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = sumUsage(out[k], v)
    else if (!(k in out)) out[k] = v
  }
  return out
}

/**
 * Run `attempt`, and once more with more room when the answer is empty at the
 * limit. Not when the caller moved on (signal) or opted out, and never a third
 * time. Usage covers both tries: both were billed.
 * @template {{ text: string, toolUses: any[], stopReason: any, usage: any }} R
 * @param {(prevRoom: number | null) => Promise<{ res: R, room: number }>} attempt
 * @param {{ signal?: AbortSignal, retryEmpty?: boolean, onEmpty?: (e: { recovered: boolean, room: number }) => void }} [o]
 * @returns {Promise<R>}
 */
export async function callWithEmptyRetry(attempt, { signal, retryEmpty = true, onEmpty } = {}) {
  const first = await attempt(null)
  if (!isEmptyAtLimit(first.res) || !retryEmpty || signal?.aborted) return first.res
  let second
  try {
    second = await attempt(first.room)
  } catch (err) {
    // The provider refused the larger request: the first answer stands. A
    // cancel or a real failure is reported as one.
    if (signal?.aborted || !/ API (400|422):/.test(String(err?.message ?? ''))) throw err
    onEmpty?.({ recovered: false, room: first.room })
    return first.res
  }
  second.res.usage = sumUsage(first.res.usage, second.res.usage)
  onEmpty?.({ recovered: !isEmptyAtLimit(second.res), room: second.room })
  return second.res
}
