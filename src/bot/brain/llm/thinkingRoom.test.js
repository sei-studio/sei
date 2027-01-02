// T815 in the bot's adapters: the first request is always the one it was, an
// answer that thinking left empty is asked for once more. The rules themselves
// are tested through main's adapters (src/main/llm/thinkingRoom.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpenAICompatProvider } from './openaiCompatProvider.js'
import { createGeminiProvider } from './geminiProvider.js'
import { resetThinkingRoom } from './thinkingRoom.js'
import { normalizeUsage } from '../../../shared/llmUsage'

const answers = (...list) => {
  const sent = []
  return { sent, fetchImpl: async (_url, init) => {
    sent.push(JSON.parse(init.body))
    const body = list[Math.min(sent.length, list.length) - 1]
    return { ok: true, status: 200, headers: new Headers(), json: async () => body, text: async () => '' }
  } }
}
const chat = (content, finish_reason) => ({ choices: [{ message: { content }, finish_reason }], usage: { prompt_tokens: 100, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 60 } } })
const gem = (text, finishReason) => ({ candidates: [{ content: { parts: text ? [{ text }] : [] }, finishReason }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 30, cachedContentTokenCount: 60 } })
const cfg = (kind, model, base_url) => ({ anthropic: { timeout_ms: 20_000 }, llm: { provider: kind, providers: { [kind]: { api_key: 'k', model, base_url } } } })
const req = (more) => ({ systemBlocks: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], ...more })

describe.each([
  ['DeepSeek over OpenRouter', (f) => createOpenAICompatProvider(cfg('openrouter', 'deepseek/deepseek-v4.1-flash', 'https://openrouter.ai/api/v1'), { kind: 'openrouter', fetchImpl: f }), chat, 'length', (b) => b.max_tokens],
  ['Gemini', (f) => createGeminiProvider(cfg('gemini', 'gemini-4-helium'), { fetchImpl: f }), gem, 'MAX_TOKENS', (b) => b.generationConfig.maxOutputTokens],
])('%s', (_n, make, answer, atLimit, limit) => {
  beforeEach(() => {
    resetThinkingRoom()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('a reply: one request with the old limit', async () => {
    const s = answers(answer('hey', 'stop'))
    expect((await make(s.fetchImpl).call(req())).text).toBe('hey')
    expect(s.sent.map(limit)).toEqual([1024])
  })

  it('empty at the limit: once more with room, the cost of both', async () => {
    const s = answers(answer('', atLimit), answer('hey', 'stop'))
    const r = await make(s.fetchImpl).call(req())
    expect(r.text).toBe('hey')
    expect(s.sent.map(limit)).toEqual([1024, 5120])
    expect(normalizeUsage(r.usage)).toEqual({ input: 80, output: 80, cacheRead: 120, cacheWrite: 0 })
  })

  it('not when the caller allows one request only', async () => {
    const s = answers(answer('', atLimit))
    await make(s.fetchImpl).call(req({ maxRetries: 0 }))
    expect(s.sent).toHaveLength(1)
  })
})
