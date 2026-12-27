// Google Gemini adapter — uses the v1beta generateContent REST endpoint with
// the API key passed as a query string (per Google's quickstart). Tool calls
// use `functionDeclarations` + `tools.function_calling_config`. Non-streaming.

import {
  flattenSystemBlocks,
  anthropicToGeminiContents,
  anthropicToolsToGeminiTools,
  geminiResponseToAnthropic,
} from './messageMappers.js'
import {
  callWithEmptyRetry,
  geminiVariants,
  loadThinkingFacts,
  noteAnswer,
  sendVariants,
  thinkingKey,
  thinkingUsage,
  visibleText,
} from './thinkingBudget.js'
import { GEMINI_REPLACEMENT_MODEL, mapRetiredModel } from './modelRetirement.js'
import { callTimeoutError } from './callTimeout.js'

const CAPABILITIES = { vision: true, cached: true, local: false }

export function createGeminiProvider(config, { fetchImpl = globalThis.fetch } = {}) {
  const pcfg = config.llm?.providers?.gemini ?? {}
  const apiKey = pcfg.api_key ?? ''
  const baseURL = pcfg.base_url ?? 'https://generativelanguage.googleapis.com/v1beta'
  // 260828: fallback mirrors llmCatalog.ts DEFAULT_MODELS.gemini (drift-tested
  // in llmCatalogSync.test.js); a parsed config carries the Zod default anyway.
  // 261221 (T759): a retired id (gemini-2.5-flash, the old default that
  // onboarding saved into many configs) runs the current default instead.
  const model = mapRetiredModel('gemini', pcfg.model || GEMINI_REPLACEMENT_MODEL)
  const defaultTimeoutMs = config.anthropic?.timeout_ms ?? 20_000

  if (!apiKey) throw new Error(`gemini provider: api_key missing in llm.providers.gemini.api_key`)

  const key = thinkingKey('gemini', baseURL, model, apiKey)
  void loadThinkingFacts({ kind: 'gemini', baseUrl: baseURL, model, apiKey, fetchImpl, waitMs: 0 })

  // 261226 (T815): Gemini charges hidden thinking against maxOutputTokens; see
  // thinkingBudget.js for the levels tried, the room and the one extra try.
  async function call(req) {
    await loadThinkingFacts({ kind: 'gemini', baseUrl: baseURL, model, apiKey, fetchImpl, signal: req.signal })
    const variantsFor = (prevRoom) => geminiVariants({ baseUrl: baseURL, model, maxTokens: req.maxTokens ?? 1024, prevRoom, apiKey })
    return callWithEmptyRetry(variantsFor, (variants) => attempt(req, variants), {
      signal: req.signal,
      retryEmpty: req.maxRetries !== 0,
      onEmpty: (e) => console.warn(
        `[sei/llm] gemini ${model}: empty reply at the token limit; ${e.room > 0 ? 'the second try' : 'no larger limit left, so no second try'}${e.recovered ? ' answered' : ' did not help'}`,
      ),
    })
  }

  async function attempt({ systemBlocks, tools, messages, signal, timeoutMs, maxTokens = 1024 }, variants) {
    const systemText = flattenSystemBlocks(systemBlocks)
    const body = { contents: anthropicToGeminiContents(messages) }
    if (systemText) body.systemInstruction = { parts: [{ text: systemText }] }
    const t = anthropicToolsToGeminiTools(tools)
    if (t) body.tools = t

    const controller = new AbortController()
    const onParentAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    const budgetMs = timeoutMs ?? defaultTimeoutMs
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, budgetMs)
    let sent
    try {
      sent = await sendVariants({
        key,
        kind: 'gemini',
        variants,
        send: (v) => fetchImpl(`${baseURL}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...body, generationConfig: v.fields }),
          signal: controller.signal,
        }),
      })
    } catch (err) {
      throw timedOut && !signal?.aborted ? callTimeoutError('gemini', budgetMs) : err
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onParentAbort)
    }
    const { resp, variant } = sent
    if (!resp.ok) {
      const text = sent.errText ?? await resp.text().catch(() => '')
      throw Object.assign(new Error(`gemini API ${resp.status}: ${text.slice(0, 500)}`), { status: resp.status, headers: resp.headers })
    }
    const data = await resp.json()
    const res = geminiResponseToAnthropic(data)
    res.text = visibleText(res.text ?? '', { stopReason: res.stopReason, maxTokens, room: variant.room })
    const spent = thinkingUsage(data?.usageMetadata)
    noteAnswer(key, { res, thought: spent.reasoning > 0, total: spent.total, limit: maxTokens + variant.room })
    return { res, room: variant.room }
  }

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
    capabilities: CAPABILITIES,
    kind: 'gemini',
  }
}
