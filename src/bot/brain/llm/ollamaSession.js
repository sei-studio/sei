// One Ollama model for one game session (261231, T891): how big its context
// is, how fast it is on this computer, and what the player should be told.
//
// A Minecraft turn is about 18,000 tokens, an app chat turn a few thousand, so
// a model that chats fine can still be loading or reading when a line in the
// game has waited too long.
//
//   - Context: ONE num_ctx for the session, with room for a whole turn. Another
//     size makes Ollama reload the model, so it never shrinks here (the app
//     chat still does, ollamaContext.js), and it grows only when a request
//     would not fit. Such a request is never cut by Ollama: it is measured
//     before it goes, and Ollama is told not to cut (`truncate: false`).
//   - Warm-up: the fixed start of the prompt goes out when the brain starts,
//     before anyone has said a word, so the model is loaded and has read it.
//   - Speed: from Ollama's own timings of that, see turnEstimateMs.

import { OLLAMA_CTX_MIN, OLLAMA_CTX_MAX } from './ollamaContext.js'

const CTX_STEP = 4096
/** The chat template's own tokens, and what the estimate can be short by. */
const CTX_MARGIN = 512
/**
 * Room for what a turn adds to the fixed start: memory, goals, the talk, the
 * event and the snapshot. Measured on recorded Minecraft turns: 2,800 to 4,200
 * tokens for the first request of a turn and a few hundred for each action
 * after it (only the newest snapshot stays).
 */
export const TURN_ROOM_TOKENS = 7000
/** The least a first request of a turn needs on top of the fixed start. */
const TURN_MIN_TOKENS = 3000

/**
 * What an answer to a new line costs: the part of the prompt that changed, and
 * what she writes. Measured on this prompt: system and tools never change, and
 * about 2,300 of 16,500 tokens are new from one line to the next. A real turn
 * that had to read more than this counts with what it read (turnEstimateMs).
 */
export const TURN_NEW_TOKENS = 3000
export const TURN_ANSWER_TOKENS = 80
/**
 * Clearly too slow to play with. A line counts as unanswered after 20 s
 * (actionStats UNANSWERED_MS); this is one and a half times that, because the
 * first measurement falls in the join, when the game itself is busiest. It
 * also has to be measured twice (the warm-up, then a real turn) before the
 * player is told.
 */
export const SLOW_TURN_MS = 30_000
/** Fewer tokens than this say nothing about speed. */
const MIN_READ_TOKENS = 500
const MIN_WRITE_TOKENS = 8
/**
 * The model was loaded for this very call (one in memory reports far less), so
 * its prompt was gone: how much it read says nothing about the next line.
 */
export const justLoaded = (n) => (n?.load_ms ?? 0) > 1_000

/** The warm-up is given up after this. */
export const WARMUP_LIMIT_MS = 300_000
/** A real call waits for the warm-up until it is this old, then goes out anyway. */
export const WARMUP_WAIT_MS = 60_000
export const WARMUP_MAX_TOKENS = 16

const roundUp = (n) => Math.ceil(n / CTX_STEP) * CTX_STEP

/**
 * The biggest context this model can have here. OLLAMA_CTX_MAX is what a normal
 * prompt never reaches; a companion with a lot of uploaded knowledge can, and
 * a bigger context is slower but she still knows who she is.
 */
const CTX_LIMIT = 65_536
const ctxLimit = (session) => (session.modelMax ? Math.min(CTX_LIMIT, session.modelMax) : OLLAMA_CTX_MAX)

/**
 * The state of one model for this process (a rejoin rebuilds the brain, not this):
 *   size     the context this game session asks for, `last` the one sent last
 *   scale    how far Ollama counts above our estimate (learnScale)
 *   modelMax the longest context the model has (/api/show), null = unknown
 *   warmed   the warm-up got through
 *   slow     null = not measured, 'no', 'once' (measured once), 'yes'; estimateMs = the last measurement
 *   settled  the verdict is final: told, or a real turn was fast
 */
const sessions = new Map()

export function ollamaSession(baseURL, model) {
  const key = `${baseURL}|${model}`
  let s = sessions.get(key)
  if (!s) {
    s = { size: null, last: null, scale: 1, modelMax: null, warmed: false, slow: null, estimateMs: null, settled: false }
    sessions.set(key, s)
  }
  return s
}

/** Test hook. */
export function clearOllamaSessions() {
  sessions.clear()
}

/**
 * num_ctx for one request, or null when it cannot fit at all.
 * @param {object} session
 * @param {object} r
 * @param {number} r.fixedTokens   system prompt and tools, the part every turn has
 * @param {number} r.promptTokens  the whole request
 * @param {number} r.maxTokens
 * @param {{kind: 'loaded', n: number}|{kind: 'absent'}|{kind: 'unknown'}} r.probe  probeLoadedContext
 * @param {boolean} [r.warmUp]     size it for a whole turn, whatever this request holds
 * @param {boolean} [r.spilled]    what is loaded is partly outside graphics memory: not kept when it is bigger than this session's size
 */
export function sessionNumCtx(session, { fixedTokens, promptTokens, maxTokens, probe, warmUp = false, spilled = false }) {
  const limit = ctxLimit(session)
  const extra = maxTokens + CTX_MARGIN
  const need = warmUp
    ? Math.min(limit, Math.ceil(fixedTokens * session.scale) + TURN_ROOM_TOKENS + extra)
    : Math.ceil(promptTokens * session.scale) + extra
  const loaded = probe?.kind === 'loaded' ? probe.n : null
  let grew = false
  session.size ??= Math.min(limit, Math.max(OLLAMA_CTX_MIN, roundUp(fixedTokens * session.scale + TURN_ROOM_TOKENS + extra)))
  // Already loaded and big enough, whoever loaded it: any other size reloads it.
  if (loaded !== null && loaded >= need && !(spilled && loaded > session.size)) {
    session.last = loaded
    return { numCtx: loaded, need, loaded, reason: loaded === session.size ? 'fit' : 'reuse-loaded', grew }
  }
  if (need > limit) return { numCtx: null, need, loaded, reason: 'too-long', grew }
  if (need > session.size) {
    // One step to spare, so the next few actions do not reload it again.
    session.size = Math.min(limit, roundUp(need + CTX_STEP))
    grew = true
  }
  // /api/ps did not answer: what we sent last is what is loaded.
  const numCtx = probe?.kind === 'unknown' && session.last !== null && session.last >= need ? session.last : session.size
  const reason = grew ? 'grow' : session.last === null ? 'fresh' : 'session'
  session.last = numCtx
  return { numCtx, need, loaded, reason, grew }
}

/** Ollama's own count of a prompt, against ours. Only ever raises the estimate. */
export function learnScale(session, estimated, actual) {
  if (!(estimated > 0) || !Number.isFinite(actual)) return
  session.scale = Math.min(3, Math.max(session.scale, actual / estimated))
}

/** Can a normal turn fit this model at all? */
export function gameFits(session, { fixedTokens, maxTokens }) {
  return fixedTokens * session.scale + TURN_MIN_TOKENS + maxTokens + CTX_MARGIN <= ctxLimit(session)
}

const ms = (ns) => (typeof ns === 'number' && Number.isFinite(ns) && ns >= 0 ? Math.round(ns / 1e6) : undefined)
const int = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined)

/**
 * Ollama's numbers for one answer, counts and times only. An older Ollama
 * leaves some out. `cached` (tokens it did not have to read again) needs a
 * 2026-09 or newer one; without it `prompt` is the whole prompt.
 */
export function callNumbers(data) {
  const out = {
    load_ms: ms(data?.load_duration),
    prompt_tokens: int(data?.prompt_eval_count),
    cached_tokens: int(data?.prompt_eval_cached_count),
    prompt_ms: ms(data?.prompt_eval_duration),
    output_tokens: int(data?.eval_count),
    output_ms: ms(data?.eval_duration),
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k]
  return out
}

/** Tokens per second for reading and writing, null where the answer was too short to tell. */
export function speeds(n) {
  const read = (n.prompt_tokens ?? 0) - (n.cached_tokens ?? 0)
  return {
    // An older Ollama counts tokens it had cached too: too fast, never too slow.
    readTps: read >= MIN_READ_TOKENS && n.prompt_ms > 0 ? read / (n.prompt_ms / 1000) : null,
    writeTps: n.output_tokens >= MIN_WRITE_TOKENS && n.output_ms > 0 ? n.output_tokens / (n.output_ms / 1000) : null,
  }
}

/** How long an answer in the game takes at these speeds, or null when nothing was measured. */
export function turnEstimateMs({ readTps, writeTps }, newTokens = TURN_NEW_TOKENS) {
  if (readTps === null && writeTps === null) return null
  return Math.round(1000 * ((readTps ? newTokens / readTps : 0) + (writeTps ? TURN_ANSWER_TOKENS / writeTps : 0)))
}

/**
 * What a real turn had to read. Some models (Qwen3.5 and others that are not
 * plain transformers) only go back to a few saved points of an earlier prompt,
 * so they read far more than what changed, on every line.
 */
export function turnReadTokens(n) {
  return Math.max(TURN_NEW_TOKENS, (n.prompt_tokens ?? 0) - (n.cached_tokens ?? 0))
}

/** `751.63M`, `8.0B`: millions of parameters. */
function paramsM(size) {
  const m = /^([\d.]+)\s*([KMB])$/i.exec(String(size ?? '').trim())
  if (!m) return undefined
  const v = Number(m[1]) * { K: 0.001, M: 1, B: 1000 }[m[2].toUpperCase()]
  return Number.isFinite(v) ? Math.round(v) : undefined
}

async function getJson(fetchImpl, url, signal, timeoutMs = 2_000) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const timer = setTimeout(stop, timeoutMs)
  timer.unref?.()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const r = await fetchImpl(url, { method: 'GET', signal: controller.signal })
    return r?.ok ? await r.json() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * How Ollama holds the model now: context, share in graphics memory, size.
 * null when it is not loaded or the answer is unusable.
 */
export async function loadedModel(baseURL, model, fetchImpl, signal) {
  const data = await getJson(fetchImpl, `${baseURL}/api/ps`, signal)
  const tagged = (n) => { const s = String(n ?? '').trim().toLowerCase(); return s.lastIndexOf(':') > s.lastIndexOf('/') ? s : `${s}:latest` }
  const hit = (Array.isArray(data?.models) ? data.models : []).find((m) => tagged(m?.model ?? m?.name) === tagged(model))
  if (!hit) return null
  const size = Number(hit.size)
  const vram = Number(hit.size_vram)
  const out = {
    num_ctx: int(Number(hit.context_length)) || undefined,
    size_mb: size > 0 ? Math.round(size / 1e6) : undefined,
    // Ollama leaves size_vram out when it is 0.
    vram_pct: size > 0 ? Math.min(100, Math.round((100 * (vram > 0 ? vram : 0)) / size)) : undefined,
    params_m: paramsM(hit.details?.parameter_size),
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k]
  return out
}

/** Ollama's version, plain digits and dots only. */
export async function ollamaVersion(baseURL, fetchImpl, signal) {
  const v = (await getJson(fetchImpl, `${baseURL}/api/version`, signal))?.version
  return typeof v === 'string' && /^\d{1,4}(\.\d{1,4}){1,3}(-[a-z0-9.]{1,12})?$/.test(v) ? v : null
}

// ─── What goes out ────────────────────────────────────────────────────────

let sink = null

/** Where notices for the player go (bot/index.js posts them to main). null to clear. */
export function setOllamaNoticeSink(fn) {
  sink = typeof fn === 'function' ? fn : null
}

/** @param {{ reason: 'slow'|'unfinished'|'too_small', model: string, baseURL: string, seconds?: number }} n */
export function sendOllamaNotice({ reason, model, baseURL, seconds }) {
  try {
    sink?.({ type: 'ollama-notice', reason, model, base_url: baseURL, ...(seconds ? { seconds } : {}) })
  } catch { /* a notice never breaks a turn */ }
}
