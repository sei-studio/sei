// OpenAI-compatible adapter — covers OpenAI, Grok (x.ai), OpenRouter,
// DeepSeek, Qwen (DashScope compatible mode), plus the grandfathered set
// (Mistral, Together, Groq, Fireworks, Cerebras, Perplexity). All speak
// `/v1/chat/completions` with bearer-auth headers. Per-provider baseURL is
// selected by the factory.
//
// Notes:
//   - Streaming is OFF. The bot loop consumes a non-streaming response.
//     Except OpenAI's models from gpt-5.4 on, which need /v1/responses for
//     tool calls (openaiRoute.js) and stream there (openaiResponses.js).
//   - Tool calls use OpenAI's `tools[].function` shape. Each function's
//     `arguments` is a JSON string the adapter parses back into an object.
//   - Anthropic `system` blocks are flattened to a single string and prepended
//     as a `role:'system'` message.
//   - Anthropic `tool_result` user-turn blocks are split into separate
//     `role:'tool'` messages (OpenAI's protocol). See messageMappers.js.

import {
  flattenSystemBlocks,
  anthropicToOpenAIMessages,
  anthropicToolsToOpenAITools,
  openAIResponseToAnthropic,
} from './messageMappers.js'
import { openaiTokenFields } from './openaiReasoning.js'
import { alongOpenAIRoute, openaiRoute, ownKeyHttpError } from './openaiRoute.js'
import { buildOwnKeyResponsesBody, streamOwnKeyResponses } from './openaiResponses.js'
import { callTimeoutError } from './callTimeout.js'
import { callWithRoom } from './thinkingRoom.js'
import { mapRetiredModel } from './modelRetirement.js'

const CAPABILITIES_BY_KIND = {
  openai:     { vision: true,  cached: true,  local: false },
  grok:       { vision: true,  cached: false, local: false },
  openrouter: { vision: true,  cached: true,  local: false },
  deepseek:   { vision: false, cached: false, local: false },
  // qwen text models (qwen-plus/max/turbo, qwen3-*) are text-only; the -vl
  // models see but are not the default. Per-model vision lives in
  // src/shared/llmCatalog.ts modelVision() for the app surfaces.
  qwen:       { vision: false, cached: false, local: false },
  mistral:    { vision: true,  cached: false, local: false },
  together:   { vision: true,  cached: false, local: false },
  groq:       { vision: false, cached: false, local: false },
  fireworks:  { vision: true,  cached: false, local: false },
  cerebras:   { vision: false, cached: false, local: false },
  perplexity: { vision: false, cached: false, local: false },
}

// 260828: last-resort fallback when config.llm.providers[kind].model is
// absent (a parsed config always carries the Zod default, so this only fires
// for hand-built configs). MIRRORS src/shared/llmCatalog.ts DEFAULT_MODELS —
// the source of truth this process cannot import — and the ConfigSchema
// defaults in src/bot/config.js. Exported so llmCatalogSync.test.js pins all
// three tables together (no more gpt-4o-mini/grok-2 drift).
export const COMPAT_DEFAULT_MODELS = {
  openai:     'gpt-6-luna',
  grok:       'grok-4',
  openrouter: 'anthropic/claude-haiku-4.5',
  // 260816: the legacy 'deepseek-chat' alias was DISCONTINUED 2026-07-24;
  // current lineup is deepseek-v4-flash / deepseek-v4-pro.
  deepseek:   'deepseek-v4-flash',
  qwen:       'qwen-plus',
  mistral:    'mistral-large-latest',
  together:   'zai-org/GLM-5.3-Flash',
  groq:       'openai/gpt-oss-120b',
  fireworks:  'accounts/fireworks/models/glm-5p3-flash',
  cerebras:   'gpt-oss-120b',
  perplexity: 'sonar',
}

// ── DeepSeek specifics (260816, china-compat; mirrors src/shared/llmCatalog.ts
// DEEPSEEK_EXTRA_BODY / FIRST_TOKEN_TIMEOUT_FLOOR_MS — keep in sync) ────────
//
// V4 ships thinking-mode ON by default, and in thinking mode the API requires
// `reasoning_content` passed back on every tool round-trip — a generic
// OpenAI-compat client strips it and 400s. Disabling thinking sidesteps the
// round-trip entirely.
const DEEPSEEK_EXTRA_BODY = { thinking: { type: 'disabled' } }
// Under load DeepSeek QUEUES requests on an open connection instead of 429ing
// (worst at Chinese peak hours), so the request timeout gets a 60s floor over
// whatever the caller asked for. A stalled request must never be fast-retried
// — it just re-enters the queue. This provider has no retry loop (one fetch
// per call; the orchestrator treats a timeout as a failed turn), which is the
// required behavior — do not add one for deepseek. (callWithRoom asks again
// only after a COMPLETED answer that was empty at the limit.)
const DEEPSEEK_TIMEOUT_FLOOR_MS = 60_000

export function createOpenAICompatProvider(config, { kind, defaultBaseURL, fetchImpl = globalThis.fetch } = {}) {
  const pcfg = config.llm?.providers?.[kind] ?? {}
  const apiKey = pcfg.api_key ?? ''
  const baseURL = pcfg.base_url ?? defaultBaseURL
  // 261231 (T898): an id the provider shut down runs its replacement, as in
  // geminiProvider.js; never on a custom base URL.
  const model = mapRetiredModel(kind, pcfg.model ?? COMPAT_DEFAULT_MODELS[kind] ?? COMPAT_DEFAULT_MODELS.openai, undefined, { baseURL })
  const defaultTimeoutMs = config.anthropic?.timeout_ms ?? 20_000

  if (!baseURL) throw new Error(`openai-compat provider '${kind}': baseURL missing`)
  if (!apiKey)  throw new Error(`openai-compat provider '${kind}': api_key missing in llm.providers.${kind}.api_key`)

  // 261226 (T815): an answer that thinking left empty is asked for once more.
  // Not with maxRetries 0: the owed line (orchestrator.js) counts its requests.
  const call = (p) => {
    const { maxTokens = 1024, signal } = p
    const requested = p.timeoutMs ?? defaultTimeoutMs
    // DeepSeek queues instead of 429ing at peak: floor the deadline at 60s no
    // matter what the caller (or anthropic.timeout_ms) asked for.
    const timeoutMs = kind === 'deepseek' ? Math.max(requested, DEEPSEEK_TIMEOUT_FLOOR_MS) : requested
    const attempt = ({ room, fields }, ms) => alongOpenAIRoute(kind, baseURL, model, (route) => {
      const q = { ...p, maxTokens: maxTokens + room, timeoutMs: ms }
      return route.api === 'responses' ? callResponses(q, route) : callChat(q, route.effort, fields)
    })
    if (p.maxRetries === 0) return attempt({ room: 0, fields: {} }, timeoutMs)
    return callWithRoom({ kind, baseUrl: baseURL, model, maxTokens, timeoutMs, fetchImpl, signal }, attempt)
  }

  async function callResponses({ systemBlocks, tools, messages, signal, timeoutMs, maxTokens }, { effort, noStream }) {
    const controller = new AbortController()
    const onParentAbort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    else signal?.addEventListener('abort', onParentAbort, { once: true })
    // The limit starts again on every chunk: it cuts a stalled answer, not a long one.
    let timedOut = false
    let timer
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    }
    arm()
    try {
      return await streamOwnKeyResponses(baseURL, apiKey, {
        fetchImpl,
        body: buildOwnKeyResponsesBody({ model, system: systemBlocks, messages, tools, effort, noStream, maxTokens }),
        signal: controller.signal,
        onChunk: arm,
      })
    } catch (err) {
      if (timedOut && !signal?.aborted) throw callTimeoutError(kind, timeoutMs)
      // The orchestrator reads `status`, as from the chat path.
      const status = /^openai API (\d{3}):/.exec(err?.message ?? '')?.[1]
      throw status ? Object.assign(err, { status: Number(status) }) : err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onParentAbort)
    }
  }

  async function callChat({ systemBlocks, tools, messages, signal, timeoutMs, maxTokens }, effort, fields) {
    const systemText = flattenSystemBlocks(systemBlocks)
    const body = {
      model,
      // 261221 (T759): OpenAI reasoning models (gpt-5*, o-series) 400 on
      // max_tokens; they get max_completion_tokens with reasoning headroom and
      // a low reasoning_effort (openaiReasoning.js). Everything else keeps
      // max_tokens. This adapter never sends `stop`.
      ...openaiTokenFields(kind, model, maxTokens, effort).fields,
      messages: anthropicToOpenAIMessages(messages, systemText),
      // DeepSeek V4: disable thinking mode (reasoning_content round-trip is
      // not implementable over plain OpenAI-compat; see constant above).
      ...(kind === 'deepseek' ? DEEPSEEK_EXTRA_BODY : {}),
      ...fields,
    }
    const t = anthropicToolsToOpenAITools(tools)
    if (t) body.tools = t
    // NOTE: tool_choice is deliberately never sent. The default ('auto') is
    // what every call site wants, and DeepSeek in particular misbehaves with
    // 'required' — keep it that way.

    const controller = new AbortController()
    const onParentAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    let resp
    try {
      resp = await fetchImpl(`${baseURL}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (err) {
      throw timedOut && !signal?.aborted ? callTimeoutError(kind, timeoutMs) : err
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onParentAbort)
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw Object.assign(ownKeyHttpError(kind, resp.status, text), { status: resp.status, headers: resp.headers })
    }
    const data = await resp.json()
    return openAIResponseToAnthropic(data)
  }

  // System-block builder (parity with anthropicClient.buildCachedSystem). No
  // cache_control marker — these providers don't use it; the flatten step
  // would drop it anyway.
  function buildCachedSystem(staticBlocks, toolList) {
    const toolBlock = toolList?.length
      ? `Available actions:\n` + toolList.map(t => `- ${t.name}: ${t.description}`).join('\n')
      : 'No actions available.'
    return [
      ...staticBlocks.map(text => ({ type: 'text', text })),
      { type: 'text', text: toolBlock },
    ]
  }

  return {
    call,
    buildCachedSystem,
    setAuthToken: () => {},
    get model() { return model },
    // A getter: a refusal can move the model to the Responses API mid-session.
    // The two flags are the ChatGPT-plan provider's, for the same models and
    // the same API (chatgptProvider.js says what they are for). `streams` keeps
    // the orchestrator's normal time limit; a model that may think for long
    // first, or answers in one piece, gets the longer one.
    get capabilities() {
      const c = CAPABILITIES_BY_KIND[kind] ?? { vision: false, cached: false, local: false }
      const { api, effort, noStream } = openaiRoute(kind, baseURL, model)
      if (api !== 'responses') return c
      return { ...c, toolSteps: true, streams: !noStream && (effort === 'none' || effort === 'low') }
    },
    kind,
  }
}
