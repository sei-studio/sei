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
//  1. A model that thinks by default gets room for it on top of the visible
//     budget, and is asked for `low` effort where its info lists that. Thinking
//     is never turned off here, nor set to `minimal`: with `none`, gpt-6-luna
//     hung up the call unasked in 6 of 40 turns, with `low` or its default in
//     none (261227). What a model does comes from the provider's own model
//     info (OpenRouter, xAI, Gemini), never from its name.
//  2. Learn from answers: a model whose thinking ended an answer at the limit
//     gets the room from its next call on (this app run only).
//  3. An answer that is still empty at the limit is asked for once more with
//     more room (callWithEmptyRetry).
//
// None of the extra settings may break a call: the request is a list of
// variants, and a 400/422 falls through to the next, plainer one
// (sendVariants). The last variant is the request Sei sent before this file. A
// server that counts the requested limit (Groq's tokens per minute,
// OpenRouter's balance) and refuses the room gets the request without it.
//
// No I/O apart from the injected fetch: the bot adapters and
// main's (src/main/llm) share it. Every prompt still asks for a short reply;
// an answer that ran into the larger limit is cut back to the caller's own
// budget (visibleText), so the added room cannot become a longer spoken line.

import { createHash } from 'node:crypto'
import { byokQuotaVerdict } from './quotaRefusal.js'
import { isProviderRegionRefusal } from './regionRefusal.js'
import { isModelUnavailableError } from './modelRefusal.js'
import { openaiTokenFields, providerRejectsStop } from './openaiReasoning.js'

/** Thinking room on top of the visible budget, and the least a second try adds. */
export const DEFAULT_ROOM = 4096
/** A local model pays for thinking in wall time on the player's machine. */
export const OLLAMA_ROOM = 2048

/** How long a turn may wait for a model's info the first time it is needed. */
export const FACTS_WAIT_MS = 1_200
const FACTS_TIMEOUT_MS = 8_000
const FACTS_TTL_MS = 12 * 3_600_000
const FACTS_RETRY_MS = 5 * 60_000
/** A refusal can come from one upstream of several, or a busy minute: ask again after this. */
const REFUSED_MS = 15 * 60_000

/**
 * @typedef {{
 *   thinks: boolean | null,
 *   hasLow: boolean,
 *   maxOut: number | null,
 * }} ThinkingFacts
 * `thinks`: thinks when a request says nothing (null = the provider did not say).
 * `hasLow`: `low` effort is a level of this model, and not more than its default.
 *
 * @typedef {{ name: string, fields: Record<string, unknown>, allowsStop: boolean, room: number, prevRoom?: number }} TokenVariant
 * `room` = tokens added on top of the caller's visible budget; `prevRoom` = the
 * room of the empty first try, on a second one.
 *
 * @typedef {{
 *   facts: ThinkingFacts | null, factsAt: number, factsFailedAt: number,
 *   inflight: Promise<void> | null, waited: boolean,
 *   counted: boolean | null, refused: Map<string, number>, roomCap: { max: number, until: number } | null,
 * }} ModelState
 */

/** @type {Map<string, ModelState>} */
const states = new Map()

/** Tests only. */
export function resetThinkingState() {
  states.clear()
}

/**
 * One provider + address + model + API key. Module level: main builds a
 * provider per call. The key counts because a token limit or a balance is the
 * key's; only a short hash of it is kept.
 */
export function thinkingKey(kind, baseUrl, model, apiKey = '') {
  const account = apiKey ? createHash('sha256').update(apiKey).digest('hex').slice(0, 8) : ''
  return `${kind}|${baseUrl ?? ''}|${model}|${account}`
}

/** @returns {ModelState} */
function stateFor(key) {
  let s = states.get(key)
  if (!s) {
    s = { facts: null, factsAt: 0, factsFailedAt: 0, inflight: null, waited: false, counted: null, refused: new Map(), roomCap: null }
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

/** The provider answered and said nothing about thinking: as final as any answer. */
const NO_DETAILS = { thinks: null, hasLow: false, maxOut: null }

const listed = (v, x) => Array.isArray(v) && v.includes(x)

/** @returns {ThinkingFacts | null} */
function openrouterFacts(json) {
  const d = json?.data
  if (!d || typeof d !== 'object') return NO_DETAILS
  const maxOut = typeof d.top_provider?.max_completion_tokens === 'number' ? d.top_provider.max_completion_tokens : null
  const r = d.reasoning
  // No `reasoning` block: OpenRouter lists no thinking for this model.
  if (!r || typeof r !== 'object') return { thinks: null, hasLow: false, maxOut }
  const thinks = r.mandatory === true || r.default_enabled === true
    ? true
    : r.default_enabled === false
      ? false
      // Not said, but it has a default effort other than none (claude-haiku-5.5).
      : typeof r.default_effort === 'string' ? r.default_effort !== 'none' : null
  const hasLow = listed(r.supported_efforts, 'low') && r.default_effort !== 'minimal'
  return { thinks, hasLow, maxOut }
}

/** @returns {ThinkingFacts | null} */
function xaiFacts(json) {
  const efforts = json?.capabilities?.reasoning_effort
  if (!Array.isArray(efforts) || efforts.length === 0) return NO_DETAILS
  return { thinks: true, hasLow: listed(efforts, 'low'), maxOut: null }
}

/** @returns {ThinkingFacts | null} */
function geminiFacts(json) {
  if (typeof json?.thinking !== 'boolean') return NO_DETAILS
  const maxOut = typeof json.outputTokenLimit === 'number' ? json.outputTokenLimit : null
  return { thinks: json.thinking, hasLow: false, maxOut }
}

/**
 * Make sure the model's info was asked for, waiting for it at most
 * FACTS_WAIT_MS and only on the first call that needs it. Never throws and
 * never fails a turn: without the info the request goes out as it always did.
 */
export async function loadThinkingFacts({ kind, baseUrl, model, apiKey = '', fetchImpl, signal, waitMs = FACTS_WAIT_MS, now = Date.now() }) {
  const req = factsRequest({ kind, baseUrl, model, apiKey })
  if (!req) return
  const s = stateFor(thinkingKey(kind, baseUrl, model, apiKey))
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
      timer = setTimeout(() => resolve(undefined), waitMs)
    }),
  ])
  clearTimeout(timer)
  s.waited = true
}

async function fetchFacts(req, fetchImpl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FACTS_TIMEOUT_MS)
  timer.unref?.()
  try {
    const resp = await fetchImpl(req.url, { method: 'GET', headers: req.headers, signal: controller.signal })
    if (resp?.status === 404) return NO_DETAILS
    if (!resp?.ok) return null
    return req.parse(await resp.json())
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// ── The request variants ──────────────────────────────────────────────────

const isRefused = (s, name) => (s.refused.get(name) ?? 0) > Date.now()

/** Room for this try: the planned or learned room, doubled on a second try. */
function roomFor(s, planned, prevRoom, unit) {
  const room = typeof prevRoom === 'number' ? Math.max(unit, prevRoom * 2) : planned
  return s.roomCap && s.roomCap.until > Date.now() ? Math.min(room, s.roomCap.max) : room
}

function clampRoom(visible, room, maxOut) {
  return typeof maxOut === 'number' && maxOut > 0 ? Math.max(0, Math.min(room, maxOut - visible)) : room
}

/** Smaller limits (the 1-token connection test in Settings) are meant to run out: no room, nothing learned. */
const MIN_LIMIT = 16

const learnedRoom = (s, unit) => (s.counted === true ? unit : 0)

function usable(s, variants) {
  const left = variants.filter((v) => !isRefused(s, v.name))
  return left.length ? left : variants.slice(-1)
}

/**
 * Token fields for a /chat/completions request, best first.
 * @param {{ kind: string, baseUrl: string, model: string, maxTokens?: number, prevRoom?: number | null, apiKey?: string }} o
 * @returns {TokenVariant[]}
 */
export function compatVariants({ kind, baseUrl, model, maxTokens, prevRoom = null, apiKey }) {
  const s = stateFor(thinkingKey(kind, baseUrl, model, apiKey))
  const visible = typeof maxTokens === 'number' && maxTokens > 0 ? maxTokens : 1024
  const allowsStop = !providerRejectsStop(kind)

  // OpenAI's own reasoning models: a known shape (openaiReasoning.js).
  const oa = openaiTokenFields(kind, model, maxTokens)
  if (oa.reasoning) {
    const planned = Number(oa.fields.max_completion_tokens) - visible
    const room = roomFor(s, planned, prevRoom, DEFAULT_ROOM)
    const limit = { max_completion_tokens: visible + room }
    return usable(s, [
      { name: 'effort', fields: { ...limit, reasoning_effort: oa.fields.reasoning_effort }, allowsStop: false, room },
      { name: 'limit', fields: limit, allowsStop: false, room },
    ])
  }

  const plain = { name: 'plain', fields: { max_tokens: maxTokens }, allowsStop, room: 0 }
  if (visible < MIN_LIMIT) return [plain]
  const f = s.facts
  // A model that thinks by default needs the room from its first call, unless
  // its answers showed that thinking is not charged against the limit.
  // DeepSeek (thinking off in both adapters), Qwen, Groq and the other servers
  // do not say what a model does: they get room once an answer needed it.
  const planned = f?.thinks && s.counted !== false ? DEFAULT_ROOM : learnedRoom(s, DEFAULT_ROOM)
  /** @type {Record<string, unknown> | null} */
  const effort = !f?.thinks || !f.hasLow ? null : kind === 'grok' ? { reasoning_effort: 'low' } : { reasoning: { effort: 'low' } }
  const room = clampRoom(visible, roomFor(s, planned, prevRoom, DEFAULT_ROOM), f?.maxOut)
  const roomy = { max_tokens: visible + room }
  const variants = []
  if (effort) variants.push({ name: 'effort', fields: { ...roomy, ...effort }, allowsStop, room })
  if (room > 0) variants.push({ name: 'limit', fields: roomy, allowsStop, room })
  variants.push(plain)
  return usable(s, variants)
}

/**
 * generationConfig token fields for Gemini, best first. The model info says
 * WHETHER a model thinks, not its levels or its default, so the default stays
 * and only room is added: LOW would make gemini-3.5-flash-lite (Sei's default,
 * minimal by itself) think more and answer later.
 * @param {{ baseUrl: string, model: string, maxTokens: number, prevRoom?: number | null, apiKey?: string }} o
 * @returns {TokenVariant[]}
 */
export function geminiVariants({ baseUrl, model, maxTokens, prevRoom = null, apiKey }) {
  const s = stateFor(thinkingKey('gemini', baseUrl, model, apiKey))
  const f = s.facts
  const plain = { name: 'plain', fields: { maxOutputTokens: maxTokens }, allowsStop: true, room: 0 }
  if (f?.thinks === false || maxTokens < MIN_LIMIT) return [plain]
  const planned = f?.thinks ? DEFAULT_ROOM : learnedRoom(s, DEFAULT_ROOM)
  const room = clampRoom(maxTokens, roomFor(s, planned, prevRoom, DEFAULT_ROOM), f?.maxOut)
  return usable(s, room > 0 ? [{ name: 'limit', fields: { maxOutputTokens: maxTokens + room }, allowsStop: true, room }, plain] : [plain])
}

/**
 * num_predict room for Ollama, where `think: false` is always sent.
 * @param {{ baseUrl: string, model: string, prevRoom?: number | null }} o
 * @returns {{ room: number }[]}
 */
export function ollamaVariants({ baseUrl, model, prevRoom = null }) {
  const s = stateFor(thinkingKey('ollama', baseUrl, model))
  return [{ room: roomFor(s, learnedRoom(s, OLLAMA_ROOM), prevRoom, OLLAMA_ROOM) }]
}

/** The request was refused for its size: the limit it asked for counts here. */
function refusedForSize(status, text) {
  return (
    status === 413 ||
    (status === 429 && /tokens per (minute|day)|\bTP[MD]\b|too large|max_tokens/i.test(text)) ||
    (status === 402 && /fewer max_tokens|can only afford/i.test(text))
  )
}

/**
 * Send the first variant the provider accepts. A 400/422 moves on to the next,
 * plainer one, unless it is about the key, its quota, the region or the model.
 * A refused setting is remembered (REFUSED_MS) once a plainer request went
 * through.
 *
 * A refusal for size sends the same variant once without the added room, and
 * is remembered whether or not that goes through: a key that used up its
 * minute refuses both. Not for a 402, a balance can be topped up any moment.
 * @param {{
 *   key: string,
 *   variants: TokenVariant[],
 *   kind: string,
 *   send: (v: TokenVariant) => Promise<any>,
 * }} o
 * @returns {Promise<{ resp: any, variant: TokenVariant, errText: string | null }>}
 */
export async function sendVariants({ key, variants, kind, send }) {
  const s = stateFor(key)
  const refused = []
  const queue = [...variants]
  for (;;) {
    const variant = /** @type {TokenVariant} */ (queue.shift())
    const resp = await send(variant)
    if (resp.ok) {
      for (const name of refused) s.refused.set(name, Date.now() + REFUSED_MS)
      if (refused.length) console.warn(`[sei] ${kind}: the model refused ${refused.join(', ')}; using ${variant.name}`)
      return { resp, variant, errText: null }
    }
    if (![400, 402, 413, 422, 429].includes(resp.status)) return { resp, variant, errText: null }
    const errText = String(await Promise.resolve(resp.text()).catch(() => ''))
    const last = { resp, variant, errText }
    const forSize = refusedForSize(resp.status, errText)
    // On a second try only the limit is new, so any refusal is about the limit.
    const again = typeof variant.prevRoom === 'number' && (forSize || queue.length === 0)
    if (again || (forSize && variant.room > 0 && 'max_tokens' in variant.fields)) {
      if (forSize ? resp.status !== 402 : resp.status === 400 || resp.status === 422) {
        s.roomCap = { max: variant.prevRoom ?? 0, until: Date.now() + REFUSED_MS }
        console.warn(`[sei] ${kind}: the larger token limit was refused (HTTP ${resp.status})`)
      }
      if (again) return last
      queue.unshift({ ...variant, room: 0, fields: { ...variant.fields, max_tokens: Number(variant.fields.max_tokens) - variant.room } })
      continue
    }
    const err = new Error(`${kind} API ${resp.status}: ${errText.slice(0, 500)}`)
    const final =
      (resp.status !== 400 && resp.status !== 422) ||
      // Gemini answers 400 to a bad key and to a prompt that is too long.
      /api[ _]?key|input token count/i.test(errText) ||
      byokQuotaVerdict(err, kind) !== null || isProviderRegionRefusal(err) || isModelUnavailableError(err)
    if (final || queue.length === 0) return last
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
  // xAI reports thinking beside completion_tokens, everyone else inside it;
  // total_tokens says which.
  return { reasoning, total: reasoning > 0 ? Math.max(completion, num(usage?.total_tokens) - num(usage?.prompt_tokens)) : completion }
}

const atLimit = (stopReason) => /^(length|max_tokens)$/i.test(String(stopReason ?? ''))

/**
 * Remember whether this model's thinking uses up the limit. Only an answer
 * that ended AT the limit shows that it needs room; one that thought and still
 * finished does not (261226 review: room after any thinking locked Groq's
 * tokens-per-minute keys out).
 * @param {string} key
 * @param {{ res: any, thought: boolean, total: number, limit: number }} o  limit: the token limit that was sent
 */
export function noteAnswer(key, { res, thought, total, limit }) {
  if (limit < MIN_LIMIT) return
  // More tokens than the limit allows: thinking is free of the limit here.
  const s = stateFor(key)
  if (thought && total > limit + 32) s.counted = false
  else if (isEmptyAtLimit(res) || (thought && atLimit(res.stopReason))) {
    s.counted = true
  }
}

// ── The visible text ──────────────────────────────────────────────────────

/** Rough tokens per character: ASCII 1/4, other alphabets 1/2, Chinese, Japanese, Korean and emoji halves 1. */
const tokensAt = (text, i) => {
  const c = text.charCodeAt(i)
  return c < 128 ? 0.25 : c < 0x2e80 ? 0.5 : 1
}

export function estimateTokens(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) n += tokensAt(text, i)
  return n
}

/**
 * The part of an answer to keep. One that ran into a limit with thinking room
 * in it is cut back to the caller's budget; one that finished on its own (or
 * had no room) is kept whole. Never splits a surrogate pair.
 */
export function visibleText(text, { stopReason, maxTokens, room }) {
  if (!(room > 0) || !atLimit(stopReason)) return text
  let used = 0
  for (let i = 0; i < text.length; i++) {
    used += tokensAt(text, i)
    if (used > maxTokens) return text.slice(0, /[\uD800-\uDBFF]/.test(text[i - 1] ?? '') ? i - 1 : i)
  }
  return text
}

// ── Layer 3: one more try ─────────────────────────────────────────────────

/** Nothing said, nothing called, and the token limit was the reason. */
export function isEmptyAtLimit(res) {
  return (
    !!res &&
    !(typeof res.text === 'string' && res.text.trim()) &&
    !(res.toolUses?.length > 0) &&
    atLimit(res.stopReason)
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
 * Run `attempt` with the request variants, and once more with more room when
 * the answer is empty at the limit. Not when the caller moved on (signal) or
 * opted out, not when no larger limit is left to send, and never a third time.
 * Usage covers both tries: both were billed.
 * @template {{ text: string, toolUses: any[], stopReason: any, usage: any }} R
 * @template {{ room: number }} V
 * @param {(prevRoom: number | null) => V[]} variantsFor  `prevRoom`: the room of the empty try, null on the first
 * @param {(variants: V[]) => Promise<{ res: R, room: number }>} attempt
 * @param {{ signal?: AbortSignal, retryEmpty?: boolean, onEmpty?: (e: { recovered: boolean, room: number }) => void }} [o]
 *   onEmpty's `room`: the room of the second try, 0 when there was none
 * @returns {Promise<R>}
 */
export async function callWithEmptyRetry(variantsFor, attempt, { signal, retryEmpty = true, onEmpty } = {}) {
  const first = await attempt(variantsFor(null))
  if (!isEmptyAtLimit(first.res) || !retryEmpty || signal?.aborted) return first.res
  const larger = variantsFor(first.room).filter((v) => v.room > first.room).map((v) => ({ ...v, prevRoom: first.room }))
  if (larger.length === 0) {
    onEmpty?.({ recovered: false, room: 0 })
    return first.res
  }
  let second
  try {
    second = await attempt(larger)
  } catch (err) {
    // Refused, busy or too slow: the first answer stands, with what it cost.
    // Only a cancel or a refused key is reported as one. Not a 402: the key may
    // still pay for normal requests, and an empty one shows on the next turn.
    if (signal?.aborted || / API 40[13]:/.test(String(err?.message ?? ''))) throw err
    onEmpty?.({ recovered: false, room: larger[0].room })
    return first.res
  }
  second.res.usage = sumUsage(first.res.usage, second.res.usage)
  onEmpty?.({ recovered: !isEmptyAtLimit(second.res), room: second.room })
  return second.res
}
