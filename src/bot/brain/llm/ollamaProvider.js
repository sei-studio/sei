// Ollama local provider — uses `/api/chat` (NOT `/v1/chat/completions`).
// Per ROADMAP Phase 14 Pitfall 7, Ollama's OpenAI-compatibility endpoint
// silently drops `tool_calls` under streaming. The native `/api/chat` route
// returns tool calls reliably with `stream: false`.

import { randomUUID } from 'crypto'
import {
  flattenSystemBlocks,
  anthropicToOllamaMessages,
  anthropicToolsToOpenAITools,
} from './messageMappers.js'
import { estimateOllamaPromptSections, ollamaContextLogLine, probeLoadedContext, OLLAMA_IMAGE_TOKENS } from './ollamaContext.js'
import {
  ollamaSession, sessionNumCtx, learnScale, gameFits, callNumbers, speeds, turnEstimateMs, turnReadTokens, justLoaded, loadedModel, ollamaVersion,
  sendOllamaNotice, SLOW_TURN_MS, WARMUP_LIMIT_MS, WARMUP_MAX_TOKENS, WARMUP_WAIT_MS,
} from './ollamaSession.js'
import { sessionActionStats } from '../actionStats.js'

/**
 * Local floor for one call (261010), same value as src/main/llm/ollama.ts
 * LOCAL_TIMEOUT_FLOOR_MS. The orchestrator budgets a turn at
 * anthropic.timeout_ms (12s), sized for a cloud API. A local model's first
 * turn includes loading it into memory and evaluating a ~12k-token prompt, and
 * a model that does not fit in VRAM runs partly on the CPU, so every turn of a
 * larger model was aborted at 12s and dropped without a word: "anything bigger
 * flat out does not work". A player chat or an attack still cuts a slow call
 * short through the caller's signal.
 */
export const LOCAL_TIMEOUT_FLOOR_MS = 120_000

/**
 * Error codes the orchestrator turns into a clear user-facing stop instead of
 * a silent dead loop (261010). Both are permanent for this model: every turn
 * would fail the same way.
 */
export const OLLAMA_MODEL_NO_TOOLS = 'OLLAMA_MODEL_NO_TOOLS'
export const OLLAMA_MODEL_MISSING = 'OLLAMA_MODEL_MISSING'
export const OLLAMA_UNREACHABLE = 'OLLAMA_UNREACHABLE'
/** 261231 (T891): the request is longer than the context can be. Not sent, or refused by Ollama; never cut. */
export const OLLAMA_PROMPT_TOO_LONG = 'OLLAMA_PROMPT_TOO_LONG'

function codedError(code, message) {
  const e = new Error(`${code}: ${message}`)
  e.code = code
  return e
}

/** Ollama refused a prompt that is too long (truncate: false): its token count, 0 when it gave none. Else null. */
function overflowTokens(resp, text) {
  if (resp?.ok || resp?.status !== 400) return null
  if (!/exceed_context_size|exceeds the (available |maximum )?context|prompt (is )?too long/i.test(text ?? '')) return null
  const n = /n_prompt_tokens\D{1,6}(\d+)|\((\d+) tokens\)/.exec(text)
  return Number(n?.[1] ?? n?.[2] ?? 0)
}

/**
 * Ollama vision by model NAME. MIRRORS ollamaVisionHeuristic in
 * src/shared/llmCatalog.ts (this process cannot import the shared TS;
 * llmCatalogSync.test.js pins the two together). Only a fallback: the
 * provider asks Ollama itself (POST /api/show `capabilities`) at creation.
 * 'unknown' means "not a name we know", and the bot treats it as no vision
 * until /api/show answers, because an image sent to a text-only model is a
 * 400 that kills the turn.
 */
export function ollamaVisionHeuristic(model) {
  const m = String(model || '').toLowerCase().trim()
  const colon = m.lastIndexOf(':')
  const name = colon > m.lastIndexOf('/') && colon >= 0 ? m.slice(0, colon) : m
  const tag = name === m ? '' : m.slice(colon + 1)
  if (/(^|\/)gemma-?3$/.test(name)) return /^(270m|1b)\b/.test(tag) ? 'no' : 'yes'
  if (/llava|moondream|minicpm-v|vision|vl\b|internvl|llama4|gemma-?4|mistral-small-?3\.[12]|ministral-3|deepseek-ocr/.test(name)) {
    return 'yes'
  }
  return 'unknown'
}

const SHOW_TIMEOUT_MS = 3_000

/**
 * Ollama's own verdict for one model (POST /api/show). `vision` is true/false
 * from `capabilities`, or null when it cannot say (unreachable, error, an
 * Ollama too old to report capabilities). `contextLength` is the longest
 * context the model has, or null. Never throws.
 */
export async function probeOllamaModel(baseURL, model, fetchImpl = globalThis.fetch) {
  const none = { vision: null, contextLength: null }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SHOW_TIMEOUT_MS)
  timer.unref?.()
  try {
    const resp = await fetchImpl(`${baseURL}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: controller.signal,
    })
    if (!resp?.ok) return none
    const data = await resp.json()
    const info = data?.model_info && typeof data.model_info === 'object' ? data.model_info : {}
    const max = Number(info[Object.keys(info).find((k) => k.endsWith('.context_length')) ?? ''])
    return {
      vision: Array.isArray(data?.capabilities) ? data.capabilities.includes('vision') : null,
      contextLength: Number.isInteger(max) && max > 0 ? max : null,
    }
  } catch {
    return none
  } finally {
    clearTimeout(timer)
  }
}

export function createOllamaProvider(config, { fetchImpl = globalThis.fetch } = {}) {
  const pcfg = config.llm?.providers?.ollama ?? {}
  const baseURL = pcfg.base_url ?? 'http://localhost:11434'
  const model = pcfg.model ?? 'llama3.1'
  const defaultTimeoutMs = config.anthropic?.timeout_ms ?? 20_000

  // 261010: vision was hard-coded false for every Ollama model, so look()/
  // explore pictures never reached qwen2.5vl/gemma3/llava. The orchestrator
  // reads capabilities.vision live, so the /api/show answer simply replaces
  // the name guess when it lands (milliseconds on localhost, long before the
  // first turn). visionReady lets the lifecycle push wait for it.
  const capabilities = { vision: ollamaVisionHeuristic(model) === 'yes', cached: false, local: true }
  const session = ollamaSession(baseURL, model)
  const visionReady = probeOllamaModel(baseURL, model, fetchImpl).then((m) => {
    if (typeof m.vision === 'boolean') capabilities.vision = m.vision
    if (m.contextLength) session.modelMax = m.contextLength
    return capabilities.vision
  })
  /** The running warm-up: { promise, startedAt, controller }, or null. */
  let warm = null
  let disposed = false

  function requestBody({ systemBlocks, tools, messages, maxTokens }) {
    const systemText = flattenSystemBlocks(systemBlocks)
    // Native /api/chat message shape (string content + `images`, OBJECT tool
    // arguments). NOT the OpenAI mapper: its array content and JSON-string
    // arguments are 400s on this route (261010).
    const body = {
      model,
      stream: false,
      // Thinking OFF (260915): Ollama enables it by default on qwen3/deepseek-r1/
      // gemma4-class models and bills the reasoning against num_predict, so a
      // short turn came back with an EMPTY content and the bot fell silent.
      // Accepted by models without the capability too; see src/main/llm/ollama.ts.
      think: false,
      // 261231 (T891): Ollama cuts the front of a prompt that is too long
      // (persona, rules) and still answers 200. With this it says so instead
      // (tested on 0.40.2). An Ollama that does not know it ignores it.
      truncate: false,
      options: { num_predict: maxTokens },
      messages: anthropicToOllamaMessages(messages, systemText),
    }
    const t = anthropicToolsToOpenAITools(tools)
    if (t) body.tools = t
    const parts = estimateOllamaPromptSections(body)
    return {
      body,
      parts,
      fixedTokens: parts.system + parts.tools,
      promptTokens: parts.system + parts.tools + parts.messages + parts.images * OLLAMA_IMAGE_TOKENS,
    }
  }

  function noteSize(ctx) {
    sessionActionStats.noteOllama({ num_ctx: ctx.numCtx })
    if (ctx.grew) sessionActionStats.bumpOllama('ctx_grows')
  }

  /** She cannot answer at all with this model: said once per session. */
  let toldTooSmall = false
  function tellTooSmall() {
    if (toldTooSmall || disposed) return
    toldTooSmall = true
    sendOllamaNotice({ reason: 'too_small', model, baseURL })
  }

  /** A real call goes behind the warm-up, which is loading the model and reading the prompt for it. */
  async function waitForWarmUp(signal) {
    if (!warm) return
    const left = warm.startedAt + WARMUP_WAIT_MS - Date.now()
    if (left <= 0) return
    let timer
    let onAbort
    await Promise.race([
      warm.promise,
      new Promise((r) => { timer = setTimeout(r, left); timer.unref?.() }),
      new Promise((r) => { onAbort = r; signal?.addEventListener('abort', onAbort, { once: true }) }),
    ])
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }

  async function call({ systemBlocks, tools, messages, signal, timeoutMs, maxTokens = 1024 }) {
    await waitForWarmUp(signal)
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    const req = requestBody({ systemBlocks, tools, messages, maxTokens })
    const { body } = req
    // One context size for the session (261231, T891, ollamaSession.js), with
    // room for the whole prompt (261010: Ollama's default is 4096 tokens).
    const probe = await probeLoadedContext(baseURL, model, fetchImpl)
    let ctx = sessionNumCtx(session, { ...req, maxTokens, probe })
    const tooLong = (n) => {
      sessionActionStats.bumpOllama('ctx_over')
      if (!gameFits(session, { fixedTokens: req.fixedTokens, maxTokens })) tellTooSmall()
      return codedError(OLLAMA_PROMPT_TOO_LONG, `the request is about ${n} tokens, more than ${model} can hold here`)
    }
    if (ctx.numCtx === null) throw tooLong(ctx.need)
    noteSize(ctx)
    body.options.num_ctx = ctx.numCtx
    const startedAt = Date.now()

    const controller = new AbortController()
    const onParentAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    const budgetMs = Math.max(timeoutMs ?? defaultTimeoutMs, LOCAL_TIMEOUT_FLOOR_MS)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, budgetMs)
    const send = () => fetchImpl(`${baseURL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    let resp
    let text = null
    try {
      resp = await send()
      if (!resp.ok) text = await resp.text().catch(() => '')
      const actual = overflowTokens(resp, text)
      if (actual !== null) {
        // Our count was too low for this model: remember by how much, and ask
        // once more with a context that fits.
        learnScale(session, req.promptTokens, actual || (req.promptTokens * session.scale * 1.25))
        ctx = sessionNumCtx(session, { ...req, maxTokens, probe: { kind: 'loaded', n: ctx.numCtx } })
        if (ctx.numCtx === null) throw tooLong(ctx.need)
        noteSize(ctx)
        body.options.num_ctx = ctx.numCtx
        resp = await send()
        text = resp.ok ? null : await resp.text().catch(() => '')
        if (overflowTokens(resp, text) !== null) throw tooLong(overflowTokens(resp, text) || ctx.need)
      }
    } catch (err) {
      if (err?.code === OLLAMA_PROMPT_TOO_LONG) throw err
      // Same shape anthropicClient gives a blown budget: an AbortError with
      // isTimeout, so runIterations retries the turn once instead of silently
      // dropping it as if a preempt had cancelled it.
      if (timedOut && !signal?.aborted) {
        judgeSpeed(null)
        const e = new Error(`ollama call exceeded ${budgetMs}ms budget (model ${model} too slow to load or answer)`)
        e.name = 'AbortError'
        e.isTimeout = true
        throw e
      }
      if (err?.name === 'AbortError' || signal?.aborted) throw err
      const why = err?.cause?.message ?? err?.message ?? String(err)
      throw codedError(OLLAMA_UNREACHABLE, `couldn't reach Ollama at ${baseURL} (${why})`)
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onParentAbort)
    }
    if (!resp.ok) {
      // Many Ollama models (gemma3, llava, qwen2.5vl, llama3.2-vision, ...)
      // have no tool support and Ollama refuses the whole request. The game
      // brain cannot run without tools (speech itself is the say() tool), so
      // this is a permanent, explainable stop, not a retry (261010).
      if (resp.status === 400 && /does not support tools/i.test(text)) {
        throw codedError(OLLAMA_MODEL_NO_TOOLS, `${model} does not support tools`)
      }
      if (resp.status === 404 && /model[^\n]{0,120}not found|try pulling/i.test(text)) {
        throw codedError(OLLAMA_MODEL_MISSING, `Ollama has no model named ${model}`)
      }
      throw Object.assign(new Error(`ollama API ${resp.status}: ${text.slice(0, 500)}`), { status: resp.status })
    }
    const data = await resp.json()
    // sei#64: local diagnostics, sizes and timings only (see main's ollama.ts).
    console.log(ollamaContextLogLine(model, ctx, req.promptTokens, req.parts, data, Date.now() - startedAt))
    const numbers = callNumbers(data)
    learnScale(session, req.promptTokens, numbers.prompt_tokens)
    judgeSpeed(numbers)
    return { ...ollamaResponseToAnthropic(data), localNumbers: numbers }
  }

  /**
   * Is it fast enough for a game? One fast real turn is fast. A fast warm-up,
   * or a turn the model was loaded for, only says that it reads fast, not how
   * much it reads again for every line (`first`). Slow has to be measured
   * twice, normally by the warm-up and then a real turn, before the player is
   * told. `numbers` null = the call ran out of time, which only counts after a
   * slow one (it may have been loading). An answer that shows no reading speed
   * (all of it cached) says nothing, unless writing alone is too slow. An older
   * Ollama does not say what it had cached, which makes reading look fast after
   * the warm-up, so there the time the turn really took is used.
   */
  function judgeSpeed(numbers, { first = justLoaded(numbers) } = {}) {
    if (disposed || session.settled) return
    const old = numbers && !first && numbers.cached_tokens === undefined
    const speed = numbers && !old ? speeds(numbers) : null
    const est = old
      ? (numbers.prompt_ms ?? 0) + (numbers.output_ms ?? 0) || null
      : numbers ? turnEstimateMs(speed, first ? undefined : turnReadTokens(numbers)) : session.slow === 'once' ? Infinity : null
    if (est === null || (est < SLOW_TURN_MS && !old && speed.readTps === null)) return
    const before = session.estimateMs ?? Infinity
    const second = session.slow === 'once'
    session.slow = est < SLOW_TURN_MS ? 'no' : second ? 'yes' : 'once'
    session.settled = session.slow === 'yes' || (session.slow === 'no' && !first)
    session.estimateMs = est
    sessionActionStats.noteOllama({
      slow: session.slow,
      turn_est_ms: Number.isFinite(est) ? est : undefined,
      read_tps: speed?.readTps ? Math.round(speed.readTps) : undefined,
      write_tps: speed?.writeTps ? Math.round(speed.writeTps) : undefined,
    })
    if (session.slow !== 'yes') return
    // The lower of the two; no number when neither finished.
    const lower = Math.min(est, before)
    sendOllamaNotice({ reason: 'slow', model, baseURL, seconds: Number.isFinite(lower) ? Math.round(lower / 1000) : undefined })
  }

  /**
   * 261231 (T891): load the model at the game's context and have it read the
   * fixed start of the prompt before the first real turn needs both. Called
   * once per brain, never awaited by the join, never throws. `prompt` is asked
   * after /api/show, which can change the tool list (look()).
   * @param {() => { systemBlocks: object[], tools: object[] }} prompt
   */
  function warmUp(prompt) {
    if (warm || disposed || session.warmed) return
    const controller = new AbortController()
    warm = { controller, startedAt: Date.now(), promise: null }
    warm.promise = runWarmUp(prompt, controller)
      .catch(() => sessionActionStats.noteOllama({ warmup: 'error' }))
      .finally(() => { warm = null })
  }

  async function runWarmUp(prompt, controller) {
    const { signal } = controller
    const startedAt = Date.now()
    const [version] = await Promise.all([ollamaVersion(baseURL, fetchImpl, signal), visionReady])
    if (signal.aborted) return
    if (version) sessionActionStats.noteOllama({ version })
    const maxTokens = 1024
    const { systemBlocks, tools } = prompt()
    const req = requestBody({ systemBlocks, tools, messages: [{ role: 'user', content: 'Say hello.' }], maxTokens })
    if (!gameFits(session, { fixedTokens: req.fixedTokens, maxTokens })) {
      sessionActionStats.noteOllama({ warmup: 'too_small' })
      tellTooSmall()
      return
    }
    const probe = await probeLoadedContext(baseURL, model, fetchImpl)
    // sei#64: a bigger context left over from an earlier session. Partly pushed
    // out of graphics memory it slows every answer, so this session loads its
    // own size, now that nobody is waiting. Otherwise a reload gains nothing.
    const share = probe.kind === 'loaded' ? (await loadedModel(baseURL, model, fetchImpl, signal))?.vram_pct : undefined
    const ctx = sessionNumCtx(session, { ...req, maxTokens, probe, warmUp: true, spilled: share > 0 && share < 100 })
    noteSize(ctx)
    req.body.options = { num_predict: WARMUP_MAX_TOKENS, num_ctx: ctx.numCtx }
    if (signal.aborted) return
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, WARMUP_LIMIT_MS)
    timer.unref?.()
    let data = null
    let outcome = 'ok'
    try {
      const resp = await fetchImpl(`${baseURL}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req.body),
        signal,
      })
      if (resp.ok) data = await resp.json()
      else outcome = 'error'
    } catch {
      if (signal.aborted && !timedOut) return sessionActionStats.noteOllama({ warmup: 'cancelled' })
      outcome = timedOut ? 'timeout' : 'error'
    } finally {
      clearTimeout(timer)
    }
    const held = outcome === 'error' ? null : await loadedModel(baseURL, model, fetchImpl)
    if (held) sessionActionStats.noteOllama({ vram_pct: held.vram_pct, model_mb: held.size_mb, params_m: held.params_m })
    sessionActionStats.noteOllama({ warmup: outcome, warmup_ms: Date.now() - startedAt })
    if (disposed) return
    // Loaded, and five minutes were not enough to read the prompt once.
    if (outcome === 'timeout' && held) {
      session.slow = 'once'
      return judgeSpeed(null)
    }
    if (outcome !== 'ok') return
    session.warmed = true
    const numbers = callNumbers(data)
    learnScale(session, req.promptTokens, numbers.prompt_tokens)
    sessionActionStats.noteOllama({ load_ms: numbers.load_ms, slow: 'unknown' })
    judgeSpeed(numbers, { first: true })
    console.log(`[sei] ollama warm-up num_ctx=${ctx.numCtx} vram=${held?.vram_pct ?? '?'}% load=${numbers.load_ms ?? '?'}ms ` +
      `read=${numbers.prompt_tokens ?? '?'}/${numbers.prompt_ms ?? '?'}ms turn_estimate=${session.estimateMs ?? '?'}ms`)
  }

  /** The game ended, or the player picked another model: the warm-up is not needed, and nothing it finds is told. */
  function dispose() {
    disposed = true
    warm?.controller.abort()
  }

  // sei#64: no "Available actions:" prose copy of the tool list here, unlike
  // the cloud providers. Every request sends the tools array, and Ollama's
  // chat template renders each tool's name and full description from it, so
  // the prose block was the same descriptions a second time: about 3,700 of
  // the ~22,000 tokens of a Minecraft turn (Qwen3 tokenizer, 41 tools), all
  // of it prompt processing on the player's GPU every turn. Only the empty
  // case keeps a line, so a turn without tools still says so.
  function buildCachedSystem(staticBlocks, toolList) {
    return [
      ...staticBlocks.map(text => ({ type: 'text', text })),
      ...(toolList?.length ? [] : [{ type: 'text', text: 'No actions available.' }]),
    ]
  }

  return {
    call,
    buildCachedSystem,
    setAuthToken: () => {},
    get model() { return model },
    capabilities,
    visionReady,
    kind: 'ollama',
    warmUp,
    dispose,
    /** For a notice about this model (orchestrator). */
    notice: (reason) => { if (!disposed) sendOllamaNotice({ reason, model, baseURL }) },
  }
}

// Ollama /api/chat response shape: { message: { role, content, tool_calls? }, ... }
// tool_calls[i].function.arguments is already an OBJECT (not a JSON string like
// OpenAI). We normalize to {id, name, input}.
function ollamaResponseToAnthropic(data) {
  const msg = data?.message ?? {}
  const text = typeof msg.content === 'string' ? msg.content : ''
  const toolUses = []
  for (const call of msg.tool_calls ?? []) {
    const fn = call?.function ?? {}
    const input = (fn.arguments && typeof fn.arguments === 'object') ? fn.arguments : {}
    toolUses.push({ id: call.id ?? `toolu_${randomUUID()}`, name: fn.name, input })
  }
  return {
    toolUses,
    text,
    content: undefined,
    usage: { prompt_tokens: data?.prompt_eval_count, completion_tokens: data?.eval_count },
    stopReason: data?.done_reason ?? 'stop',
  }
}
