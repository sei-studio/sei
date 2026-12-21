// Ollama context window (num_ctx) sizing for the bot (261010). MIRRORS
// src/main/llm/ollamaContext.ts (this process cannot import main's TS;
// src/bot/llmCatalogSync.test.js pins the two together). The header there has
// the measurements; in short: Ollama runs a 4096-token window by default on
// GPUs under 24 GiB and silently drops the FRONT of a longer prompt, and the
// Minecraft system prompt alone is about 12,000 tokens, so the model played
// with no persona, rules or tool definitions in view.

export const OLLAMA_CTX_MIN = 8192
export const OLLAMA_CTX_MAX = 32768
// sei#64: consecutive smaller turns before the context steps back down.
export const OLLAMA_CTX_STEP_DOWN_TURNS = 6
const CTX_STEP = 4096
const CTX_MARGIN = 512
export const OLLAMA_IMAGE_TOKENS = 1600
const PS_TIMEOUT_MS = 800

/** Rough, high-side token count for an /api/chat request (see the TS mirror). */
export function estimateOllamaPromptTokens(req) {
  let ascii = 0
  let other = 0
  let images = 0
  const count = (s) => {
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) < 128) ascii++
      else other++
    }
  }
  for (const m of req?.messages ?? []) {
    if (Array.isArray(m?.images)) images += m.images.length
    const { images: _drop, ...rest } = m ?? {}
    count(JSON.stringify(rest))
  }
  if (req?.tools?.length) count(JSON.stringify(req.tools))
  return Math.ceil(ascii / 3.5) + other + images * OLLAMA_IMAGE_TOKENS
}

/** estimateOllamaPromptTokens by part (system, messages, tools, image count), for the sei#64 log line. */
export function estimateOllamaPromptSections(req) {
  const tokens = (s) => {
    let ascii = 0
    let other = 0
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) < 128) ascii++
      else other++
    }
    return ascii / 3.5 + other
  }
  let system = 0
  let messages = 0
  let images = 0
  for (const m of req?.messages ?? []) {
    if (Array.isArray(m?.images)) images += m.images.length
    const { images: _drop, ...rest } = m ?? {}
    const t = tokens(JSON.stringify(rest))
    if (m?.role === 'system') system += t
    else messages += t
  }
  const tools = req?.tools?.length ? tokens(JSON.stringify(req.tools)) : 0
  return { system: Math.ceil(system), messages: Math.ceil(messages), tools: Math.ceil(tools), images }
}

/** The sei#64 diagnostics line: sizes and timings only, never prompt or reply text. MIRRORS main's ollamaContextLogLine. */
export function ollamaContextLogLine(model, ctx, promptTokens, parts, data, wallMs) {
  const ms = (ns) => (typeof ns === 'number' ? `${Math.round(ns / 1e6)}ms` : '?')
  const n = (v) => (typeof v === 'number' ? String(v) : '?')
  return (
    `[sei] ollama ctx model=${model} num_ctx=${ctx.numCtx} reason=${ctx.reason} need=${ctx.need} ` +
    `loaded=${ctx.loaded ?? 'none'} est_prompt=${promptTokens} (system=${parts.system} messages=${parts.messages} ` +
    `tools=${parts.tools} images=${parts.images}) prompt_eval=${n(data?.prompt_eval_count)}/${ms(data?.prompt_eval_duration)} ` +
    `eval=${n(data?.eval_count)}/${ms(data?.eval_duration)} load=${ms(data?.load_duration)} ` +
    `total=${ms(data?.total_duration)} wall=${wallMs}ms`
  )
}

export function neededNumCtx(promptTokens, maxTokens) {
  const need = promptTokens + (maxTokens ?? 1024) + CTX_MARGIN
  const rounded = Math.ceil(need / CTX_STEP) * CTX_STEP
  return Math.min(OLLAMA_CTX_MAX, Math.max(OLLAMA_CTX_MIN, rounded))
}

// sei#64: the size is no longer a one-way ratchet. Same rule as main's
// decideOllamaNumCtx (see the header there): a model that is not loaded loads
// at what this turn needs; on our own runner, OLLAMA_CTX_STEP_DOWN_TURNS
// smaller turns in a row step it down once, to the largest of them; a runner
// loaded at a size we did not ask for is reused when it fits.
export function decideOllamaNumCtx(prev, need, probe) {
  const loaded = probe?.kind === 'loaded' ? probe.n : null
  const fresh = (reason) => ({ numCtx: need, need, loaded, reason, next: { cur: need, smaller: 0, smallerMax: 0 } })
  if (probe?.kind === 'loaded' && (!prev || probe.n !== prev.cur)) {
    return probe.n >= need ? { numCtx: probe.n, need, loaded, reason: 'reuse-loaded' } : fresh('grow')
  }
  if (probe?.kind === 'absent' || !prev) return fresh('fresh')
  if (need > prev.cur) return fresh('grow')
  if (need === prev.cur) {
    return { numCtx: prev.cur, need, loaded, reason: 'fit', next: { cur: prev.cur, smaller: 0, smallerMax: 0 } }
  }
  const smaller = prev.smaller + 1
  const smallerMax = Math.max(prev.smallerMax, need)
  if (smaller >= OLLAMA_CTX_STEP_DOWN_TURNS) {
    return { numCtx: smallerMax, need, loaded, reason: 'step-down', next: { cur: smallerMax, smaller: 0, smallerMax: 0 } }
  }
  return { numCtx: prev.cur, need, loaded, reason: 'hold', next: { cur: prev.cur, smaller, smallerMax } }
}

const ctxState = new Map()

/** Test hook. */
export function clearOllamaContextState() {
  ctxState.clear()
}

function withLatestTag(name) {
  const n = String(name || '').trim().toLowerCase()
  return n.lastIndexOf(':') > n.lastIndexOf('/') ? n : `${n}:latest`
}

/** What GET /api/ps says: { kind: 'loaded', n } | { kind: 'absent' } | { kind: 'unknown' }. Never throws. */
export async function probeLoadedContext(baseURL, model, fetchImpl = globalThis.fetch) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PS_TIMEOUT_MS)
  timer.unref?.()
  try {
    const resp = await fetchImpl(`${baseURL}/api/ps`, { method: 'GET', signal: controller.signal })
    if (!resp?.ok) return { kind: 'unknown' }
    const data = await resp.json()
    const want = withLatestTag(model)
    const hit = (data?.models ?? []).find((m) => withLatestTag(m?.model ?? m?.name ?? '') === want)
    if (!hit) return { kind: 'absent' }
    const n = Number(hit.context_length)
    return Number.isFinite(n) && n > 0 ? { kind: 'loaded', n } : { kind: 'unknown' }
  } catch {
    return { kind: 'unknown' }
  } finally {
    clearTimeout(timer)
  }
}

/** Context the model is loaded with now (GET /api/ps), or null. Never throws. */
export async function loadedContextLength(baseURL, model, fetchImpl = globalThis.fetch) {
  const p = await probeLoadedContext(baseURL, model, fetchImpl)
  return p.kind === 'loaded' ? p.n : null
}

/** num_ctx for one request, with why (see decideOllamaNumCtx). Never throws. */
export async function chooseOllamaContext({ baseURL, model, promptTokens, maxTokens, fetchImpl }) {
  const key = `${baseURL}|${model}`
  const need = neededNumCtx(promptTokens, maxTokens)
  const probe = await probeLoadedContext(baseURL, model, fetchImpl)
  const d = decideOllamaNumCtx(ctxState.get(key), need, probe)
  if (d.next) ctxState.set(key, d.next)
  return d
}

/** num_ctx for one request (chooseOllamaContext without the why). */
export async function chooseOllamaNumCtx(opts) {
  return (await chooseOllamaContext(opts)).numCtx
}
