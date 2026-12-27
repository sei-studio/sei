// 261227 (T820): what the OpenAI-shaped and Gemini adapters throw. A timeout
// must be told apart from a player preempt (it is tried again), and an HTTP
// error must carry its status (a 429 waits, a bad key is not tried again).
import { describe, it, expect } from 'vitest'
import { createOpenAICompatProvider } from './openaiCompatProvider.js'
import { createGeminiProvider } from './geminiProvider.js'

const hang = (_url, { signal }) => new Promise((_, reject) => {
  const stop = () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
})
const refuse = (status) => async () => new Response('{"error":"no"}', { status, headers: { 'retry-after': '7' } })
const config = (provider) => ({ llm: { provider, providers: { [provider]: { api_key: 'k', model: 'm' } } }, anthropic: { timeout_ms: 30 } })
const PROVIDERS = {
  openai: (fetchImpl) => createOpenAICompatProvider(config('openai'), { kind: 'openai', defaultBaseURL: 'https://stub.invalid', fetchImpl }),
  gemini: (fetchImpl) => createGeminiProvider(config('gemini'), { fetchImpl }),
}
const ask = (p, over = {}) => p.call({ systemBlocks: [], tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], timeoutMs: 30, ...over }).then(() => null, (e) => e)

for (const [kind, make] of Object.entries(PROVIDERS)) {
  describe(`${kind} adapter errors`, () => {
    it('marks its own time limit', async () => {
      expect(await ask(make(hang))).toMatchObject({ name: 'AbortError', isTimeout: true })
    })
    it('a preempt is not a timeout', async () => {
      const ctrl = new AbortController()
      const p = ask(make(hang), { signal: ctrl.signal, timeoutMs: 5000 })
      ctrl.abort()
      const e = await p
      expect(e.name).toBe('AbortError')
      expect(e.isTimeout).toBeUndefined()
    })
    it('carries the HTTP status and headers', async () => {
      const e = await ask(make(refuse(429)))
      expect(e.status).toBe(429)
      expect(e.headers.get('retry-after')).toBe('7')
    })
  })
}

describe('a call that has to use one tool (261227)', () => {
  const tools = [{ name: 'say', description: 'speak', input_schema: { type: 'object', properties: {} } }]
  const sent = async (make, over) => {
    let body
    await ask(make(async (_url, init) => { body = JSON.parse(init.body); return new Response('{}', { status: 500 }) }), { tools, ...over })
    return body
  }
  it('is asked for in each provider\'s own words, and only when the caller needs it', async () => {
    const toolChoice = { type: 'tool', name: 'say' }
    expect((await sent(PROVIDERS.openai, { toolChoice })).tool_choice).toEqual({ type: 'function', function: { name: 'say' } })
    expect((await sent(PROVIDERS.gemini, { toolChoice })).toolConfig.functionCallingConfig).toEqual({ mode: 'ANY', allowedFunctionNames: ['say'] })
    expect(await sent(PROVIDERS.openai)).not.toHaveProperty('tool_choice')
    expect(await sent(PROVIDERS.gemini)).not.toHaveProperty('toolConfig')
    const deepseek = (fetchImpl) => createOpenAICompatProvider(config('deepseek'), { kind: 'deepseek', defaultBaseURL: 'https://stub.invalid', fetchImpl })
    expect(await sent(deepseek, { toolChoice })).not.toHaveProperty('tool_choice')
  })
})
