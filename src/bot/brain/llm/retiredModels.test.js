// 261231 (T898): Sei's defaults for five own-key providers were retired ids,
// so a player who never picked a model got no reply. New defaults, the mapping
// for ids that players have saved, and what the new defaults need in a request.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DEFAULT_MODELS, OPENAI_COMPAT_BASE_URLS, modelVision } from '../../../shared/llmCatalog'
import { MODEL_PRICES } from '../../../shared/llmUsage'
import { createLlmProvider } from './index.js'
import { isRetiredModel, resolveRetiredModel, _resetRetiredModelLogForTests } from './modelRetirement.js'
import { isModelUnavailableError } from './modelRefusal.js'

const at = (day) => ({ now: Date.parse(`${day}T12:00:00Z`) })
const to = (kind, model, ctx = at('2026-12-31')) => resolveRetiredModel(kind, model, ctx).model

beforeEach(() => {
  _resetRetiredModelLogForTests()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T12:00:00Z') })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.useRealTimers())

describe('retired ids of the OpenAI-compatible providers', () => {
  it('no default is a retired id, now or on any date we know of', () => {
    for (const [kind, model] of Object.entries(DEFAULT_MODELS)) {
      expect(`${kind} ${isRetiredModel(kind, model, at('2030-01-01'))}`).toBe(`${kind} false`)
    }
  })

  it('every old default runs the replacement', () => {
    expect(to('openai', 'gpt-5-mini')).toBe(DEFAULT_MODELS.openai)
    expect(to('groq', 'llama-3.3-70b-versatile')).toBe(DEFAULT_MODELS.groq)
    expect(to('cerebras', 'llama-3.3-70b')).toBe(DEFAULT_MODELS.cerebras)
    expect(to('together', 'meta-llama/Llama-3.3-70B-Instruct-Turbo')).toBe(DEFAULT_MODELS.together)
    expect(to('fireworks', 'accounts/fireworks/models/llama-v3p1-70b-instruct')).toBe(DEFAULT_MODELS.fireworks)
    expect(to('deepseek', 'deepseek-chat')).toBe(DEFAULT_MODELS.deepseek)
  })

  it('a picked id runs a living model that costs no more, where the provider has one', () => {
    const cases = [
      ['openai', 'gpt-5', 'gpt-6.1-terra'], ['openai', 'gpt-5-nano-2025-08-07', 'gpt-6-luna'], ['openai', ' GPT-5 ', 'gpt-6.1-terra'],
      ['openai', 'o3', 'gpt-6.1-terra'], ['openai', 'gpt-5-chat-latest', 'gpt-6.1-terra'], ['openai', 'gpt-5.2-chat-latest', 'gpt-6.1-terra'],
      ['openai', 'gpt-4o-2024-05-13', 'gpt-6.1-terra'], ['openai', 'gpt-5-pro', 'gpt-6.2-sol'], ['openai', 'o1', 'gpt-5.6-sol'],
      ['openai', 'o4-mini', 'gpt-6-luna'], ['openai', 'o3-mini', 'gpt-6-luna'], ['openai', 'gpt-3.5-turbo', 'gpt-6-luna'],
      ['openai', 'gpt-4.1-nano', 'gpt-6-luna'], ['openai', 'gpt-5.1-codex-mini', 'gpt-6-luna'],
      ['groq', 'qwen/qwen3-32b', 'openai/gpt-oss-20b'], ['groq', 'meta-llama/llama-4-maverick-17b-128e-instruct', 'openai/gpt-oss-20b'],
      ['groq', 'moonshotai/kimi-k2-instruct', 'openai/gpt-oss-120b'], ['groq', 'gemma2-9b-it', 'openai/gpt-oss-20b'],
      ['groq', 'qwen/qwen3.6-27b', 'qwen/qwen3.8-27b'], ['cerebras', 'gemma-4-31b', 'qwen-3.8-27b'],
      ['gemini', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'], ['gemini', 'gemini-2.5-pro', 'gemini-3.5-flash-lite'],
      ['gemini', 'gemini-2.0-flash', 'gemini-3.1-flash-lite'], ['gemini', 'gemini-2.0-flash-lite-001', 'gemini-3.1-flash-lite'],
      ['gemini', 'gemini-2.5-flash-lite-preview-09-2025', 'gemini-3.1-flash-lite'], ['gemini', 'models/gemini-1.5-flash-8b', 'gemini-3.1-flash-lite'],
    ]
    for (const [kind, from, want] of cases) {
      expect(`${from} ${to(kind, from)}`).toBe(`${from} ${want}`)
      expect(isRetiredModel(kind, want, at('2030-01-01'))).toBe(false)
    }
  })

  it('never picks a model with a higher list price than the saved one, by our price table', () => {
    const dearer = []
    for (const [kind, id] of Object.entries(MODEL_PRICES).flatMap(([id]) => [['openai', id], ['gemini', id], ['anthropic', id]])) {
      const run = to(kind, id, at('2027-12-31'))
      const [was, now] = [MODEL_PRICES[id], MODEL_PRICES[run]]
      if (run !== id && now && (now.in > was.in || now.out > was.out || (now.cw ?? now.in) > (was.cw ?? was.in))) dearer.push(id)
    }
    // OpenAI has nothing cheaper than what these run.
    expect(dearer.sort()).toEqual(['gpt-4.1-nano', 'gpt-5-nano'])
  })

  it('gemini-2.5-flash-lite is still served and runs as picked; the 3.1 one is used only while it is served', () => {
    for (const m of ['gemini-2.5-flash-lite', 'models/gemini-2.5-flash-lite']) expect(to('gemini', m)).toBe(m)
    expect(to('gemini', 'gemini-2.0-flash', at('2027-05-06'))).toBe('gemini-3.1-flash-lite')
    expect(to('gemini', 'gemini-2.0-flash', at('2027-05-07'))).toBe('gemini-3.5-flash-lite')
  })

  it('gpt-4o, gpt-4o-mini, gpt-4.1 and gpt-4.1-mini run as picked until 2027-01-14', () => {
    for (const m of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-2024-08-06']) {
      expect(to('openai', m, at('2027-01-13'))).toBe(m)
      expect(to('openai', m, at('2027-01-14'))).toBe('gpt-6-luna')
    }
  })

  it('living ids, fine-tunes, other providers and custom addresses are left alone', () => {
    for (const m of ['gpt-6-luna', 'gpt-5.4-mini', 'gpt-5.2', 'gpt-5.1', 'gpt-5-mini-tuned', 'ft:gpt-5-mini:org:x:1', '']) expect(to('openai', m)).toBe(m)
    for (const kind of ['openrouter', 'ollama', 'chatgpt', 'qwen', undefined]) expect(to(kind, 'gpt-5-mini')).toBe('gpt-5-mini')
    // Cerebras names no replacement for this one.
    expect(to('cerebras', 'zai-glm-4.7')).toBe('zai-glm-4.7')
    const gateway = { ...at('2026-12-31'), baseURL: 'https://gateway.test/v1' }
    for (const [kind, m] of [['openai', 'gpt-5-mini'], ['groq', 'llama-3.3-70b-versatile'], ['gemini', 'gemini-2.5-flash']]) {
      expect(to(kind, m)).not.toBe(m)
      expect(to(kind, m, gateway)).toBe(m)
    }
    // Anthropic is always asked at its own address: one left in the config is not used.
    expect(to('anthropic', 'claude-3-haiku-20240307', gateway)).toBe(to('anthropic', 'claude-3-haiku-20240307'))
    expect(to('openai', 'gpt-5-mini', { ...gateway, baseURL: 'https://api.openai.com.evil.test/v1' })).toBe('gpt-5-mini')
    for (const baseURL of ['https://api.openai.com/v1/', 'https://eu.api.openai.com/v1']) {
      expect(to('openai', 'gpt-5-mini', { ...gateway, baseURL })).toBe('gpt-6-luna')
    }
  })
})

describe("the bot's requests", () => {
  const sentBy = async (kind, entry = {}) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'hey' }, finish_reason: 'stop' }] })))
    const p = createLlmProvider(
      { anthropic: { api_key: 'k', model: 'claude-haiku-5-5', timeout_ms: 1000 }, llm: { provider: kind, providers: { [kind]: { api_key: 'k', ...entry } } } },
      { fetchImpl },
    )
    await p.call({ systemBlocks: [], messages: [{ role: 'user', content: 'hi' }], maxTokens: 200 }).catch(() => {})
    return { url: fetchImpl.mock.calls[0][0], body: JSON.parse(fetchImpl.mock.calls[0][1].body), model: p.model }
  }

  it.each([
    ['groq', 'llama-3.3-70b-versatile'], ['cerebras', 'llama-3.3-70b'],
    ['together', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'], ['fireworks', 'accounts/fireworks/models/llama-v3p1-70b-instruct'],
  ])('%s: a saved old default runs the new one, which always thinks: low effort and room for it', async (kind, saved) => {
    for (const entry of [{ model: saved }, {}]) {
      const { body, model } = await sentBy(kind, entry)
      expect(model).toBe(DEFAULT_MODELS[kind])
      expect(body).toMatchObject({ model: DEFAULT_MODELS[kind], reasoning_effort: 'low', max_tokens: 200 + 2048 })
    }
  })

  it('openai: a saved gpt-5 goes to the Responses API as gpt-6.1-terra, gpt-5-mini and no pick as gpt-6-luna', async () => {
    expect(await sentBy('openai', { model: 'gpt-5' })).toMatchObject({ url: 'https://api.openai.com/v1/responses', body: { model: 'gpt-6.1-terra' } })
    for (const entry of [{ model: 'gpt-5-mini' }, {}]) {
      expect(await sentBy('openai', entry)).toMatchObject({ url: 'https://api.openai.com/v1/responses', body: { model: 'gpt-6-luna' } })
    }
  })

  it('a custom address keeps the saved id and the request it had', async () => {
    for (const [kind, model] of [['openai', 'gpt-4o'], ['groq', 'llama-3.3-70b-versatile'], ['together', 'meta-llama/Llama-3.3-70B-Instruct-Turbo']]) {
      const { url, body } = await sentBy(kind, { model, base_url: 'https://gateway.test/v1' })
      expect(url).toBe('https://gateway.test/v1/chat/completions')
      expect(body).toEqual({ model, max_tokens: 200, messages: [{ role: 'user', content: 'hi' }] })
    }
  })

  it('other models of the same providers get no reasoning fields', async () => {
    for (const [kind, model] of [['groq', 'qwen/qwen3.8-27b'], ['cerebras', 'qwen-3.8-27b'], ['together', 'Qwen/Qwen3.5-9B'], ['openrouter', 'openai/gpt-oss-120b'], ['mistral', 'mistral-large-latest']]) {
      expect((await sentBy(kind, { model })).body).toEqual({ model, max_tokens: 200, messages: [{ role: 'user', content: 'hi' }] })
    }
  })

  it('the default base URLs count as the provider itself', () => {
    for (const [kind, id] of [['openai', 'gpt-5'], ['groq', 'gemma2-9b-it'], ['cerebras', 'qwen-3-32b'], ['deepseek', 'deepseek-chat'],
      ['together', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'], ['fireworks', 'accounts/fireworks/models/llama-v3p1-70b-instruct']]) {
      expect(`${kind} ${isRetiredModel(kind, id, { baseURL: OPENAI_COMPAT_BASE_URLS[kind] })}`).toBe(`${kind} true`)
    }
  })
})

describe('around it', () => {
  it('DeepSeek: the name its docs list with vision sees pictures, the older ones do not', () => {
    expect(modelVision('deepseek', 'deepseek-flash')).toBe('yes')
    for (const m of ['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-flash-x']) expect(modelVision('deepseek', m)).toBe('no')
  })

  it('the new OpenAI default sees pictures', () => {
    expect(modelVision('openai', DEFAULT_MODELS.openai)).toBe('yes')
    expect(modelVision('openrouter', 'openai/gpt-6-luna')).toBe('yes')
  })

  it("Groq's and Together's answer for a retired model reads as a missing model", () => {
    for (const [code, message] of [
      ['model_decommissioned', 'The model `llama3-70b-8192` has been decommissioned and is no longer supported.'],
      ['model_not_available', 'Unable to access non-serverless model meta-llama/Llama-3.3-70B-Instruct-Turbo.'],
    ]) {
      const err = new Error(`groq API 400: ${JSON.stringify({ error: { message, type: 'invalid_request_error', code } })}`)
      expect(isModelUnavailableError(err)).toBe(true)
      expect(isModelUnavailableError(new Error(`groq API 400: {"error":{"code":"${code}","message":"cut`))).toBe(true)
    }
    expect(isModelUnavailableError(new Error('groq API 400: {"error":{"message":"bad tool schema","code":"invalid_request_error"}}'))).toBe(false)
  })
})
