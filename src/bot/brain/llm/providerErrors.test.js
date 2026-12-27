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
