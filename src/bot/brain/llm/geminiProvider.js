// Google Gemini adapter — uses the v1beta generateContent REST endpoint with
// the API key passed as a query string (per Google's quickstart). Tool calls
// use `functionDeclarations` + `tools.function_calling_config`. Non-streaming.

import {
  flattenSystemBlocks,
  anthropicToGeminiContents,
  anthropicToolsToGeminiTools,
  geminiResponseToAnthropic,
} from './messageMappers.js'
import { GEMINI_REPLACEMENT_MODEL, mapRetiredModel } from './modelRetirement.js'
import { callTimeoutError } from './callTimeout.js'
import { callWithRoom } from './thinkingRoom.js'

const CAPABILITIES = { vision: true, cached: true, local: false }

export function createGeminiProvider(config, { fetchImpl = globalThis.fetch } = {}) {
  const pcfg = config.llm?.providers?.gemini ?? {}
  const apiKey = pcfg.api_key ?? ''
  const baseURL = pcfg.base_url ?? 'https://generativelanguage.googleapis.com/v1beta'
  // 260828: fallback mirrors llmCatalog.ts DEFAULT_MODELS.gemini (drift-tested
  // in llmCatalogSync.test.js); a parsed config carries the Zod default anyway.
  // 261221 (T759): a retired id (gemini-2.5-flash, the old default that
  // onboarding saved into many configs) runs the current default instead.
  const model = mapRetiredModel('gemini', pcfg.model || GEMINI_REPLACEMENT_MODEL, undefined, { baseURL })
  const defaultTimeoutMs = config.anthropic?.timeout_ms ?? 20_000

  if (!apiKey) throw new Error(`gemini provider: api_key missing in llm.providers.gemini.api_key`)

  // 261226 (T815): an answer that thinking left empty is asked for once more.
  // Not with maxRetries 0: the owed line (orchestrator.js) counts its requests.
  const call = (p) => {
    const { maxTokens = 1024, timeoutMs = defaultTimeoutMs, signal } = p
    if (p.maxRetries === 0) return attempt(p, 0, timeoutMs)
    return callWithRoom({ kind: 'gemini', baseUrl: baseURL, model, maxTokens, timeoutMs, fetchImpl, signal }, ({ room }, ms) => attempt(p, room, ms))
  }

  async function attempt({ systemBlocks, tools, messages, signal, maxTokens = 1024 }, room, budgetMs) {
    const systemText = flattenSystemBlocks(systemBlocks)
    const body = {
      contents: anthropicToGeminiContents(messages),
      generationConfig: { maxOutputTokens: maxTokens + room },
    }
    if (systemText) body.systemInstruction = { parts: [{ text: systemText }] }
    const t = anthropicToolsToGeminiTools(tools)
    if (t) body.tools = t

    const controller = new AbortController()
    const onParentAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, budgetMs)
    let resp
    try {
      resp = await fetchImpl(`${baseURL}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (err) {
      throw timedOut && !signal?.aborted ? callTimeoutError('gemini', budgetMs) : err
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onParentAbort)
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw Object.assign(new Error(`gemini API ${resp.status}: ${text.slice(0, 500)}`), { status: resp.status, headers: resp.headers })
    }
    const data = await resp.json()
    return geminiResponseToAnthropic(data)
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
