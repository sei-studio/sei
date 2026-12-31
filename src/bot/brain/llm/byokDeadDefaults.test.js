// 261221 (T759): dead BYOK defaults, bot side. Retired Gemini ids map to the
// live default, Gemini 3 thought signatures survive the tool loop, model-gone
// answers classify as 'model', and OpenAI reasoning models get a request
// shape they accept.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createLlmProvider } from './index.js'
import {
  GEMINI_REPLACEMENT_MODEL,
  isRetiredModel,
  mapRetiredModel,
  resolveRetiredModel,
  _resetRetiredModelLogForTests,
} from './modelRetirement.js'
import { isModelUnavailableError, modelUnavailableError } from './modelRefusal.js'
import { isOpenAIReasoningModel, openaiReasoningEffort, openaiTokenFields } from './openaiReasoning.js'
import {
  SKIP_THOUGHT_SIGNATURE,
  _resetThoughtSignaturesForTests,
} from './geminiThoughtSignatures.js'
import { anthropicToGeminiContents, geminiResponseToAnthropic } from './messageMappers.js'
import { classifyLlmError } from '../actionStats.js'

const anthropic = { api_key: 'sk', model: 'claude-haiku-5-5', timeout_ms: 1000 }

function okJson(data) {
  return vi.fn(async () => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) }))
}

beforeEach(() => {
  _resetRetiredModelLogForTests()
  _resetThoughtSignaturesForTests()
})

describe('retired Gemini ids', () => {
  it('recognises the 1.x / 2.0 / 2.5 ids only, for gemini only', () => {
    for (const id of ['gemini-2.5-flash', 'gemini-2.5-flash-lite-preview-09-2025', 'gemini-2.5-pro', 'gemini-2.0-flash', 'gemini-2.0-flash-001',
      'gemini-1.5-flash', 'gemini-1.5-pro-latest', 'gemini-pro', 'models/gemini-2.5-flash', ' gemini-2.5-flash ']) {
      expect(isRetiredModel('gemini', id)).toBe(true)
    }
    for (const id of ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-flash-latest', 'gemma-3-27b-it', 'gemini-25-flash']) {
      expect(isRetiredModel('gemini', id)).toBe(false)
    }
    expect(isRetiredModel('openrouter', 'gemini-2.5-flash')).toBe(false)
    expect(resolveRetiredModel('gemini', 'gemini-2.5-flash')).toEqual({ model: GEMINI_REPLACEMENT_MODEL, retiredFrom: 'gemini-2.5-flash' })
    expect(resolveRetiredModel('gemini', 'gemini-3.6-flash')).toEqual({ model: 'gemini-3.6-flash', retiredFrom: null })
  })

  it('logs a mapping once per id', () => {
    const log = vi.fn()
    mapRetiredModel('gemini', 'gemini-2.5-flash', log)
    mapRetiredModel('gemini', 'gemini-2.5-flash', log)
    mapRetiredModel('gemini', 'gemini-2.5-pro', log)
    mapRetiredModel('gemini', 'gemini-3.6-flash', log)
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('the bot gemini provider calls the live default for a stored retired id', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = okJson({ candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }] })
    const p = createLlmProvider({
      anthropic,
      llm: { provider: 'gemini', providers: { gemini: { api_key: 'gk', model: 'gemini-2.5-flash' } } },
    }, { fetchImpl })
    await p.call({ systemBlocks: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })
    expect(fetchImpl.mock.calls[0][0]).toContain(`/models/${GEMINI_REPLACEMENT_MODEL}:generateContent`)
    expect(p.model).toBe(GEMINI_REPLACEMENT_MODEL)
  })
})

describe('Gemini 3 thought signatures survive the tool loop', () => {
  it('the signature from a functionCall goes back on the replayed call', () => {
    const resp = geminiResponseToAnthropic({
      candidates: [{
        content: { parts: [
          { functionCall: { name: 'look_around', args: {} }, thoughtSignature: 'SIG_A' },
          { functionCall: { name: 'say', args: { text: 'hi' } } },
        ] },
        finishReason: 'STOP',
      }],
    })
    const [a, b] = resp.toolUses
    const contents = anthropicToGeminiContents([
      { role: 'user', content: [{ type: 'text', text: 'trees?' }] },
      { role: 'assistant', content: [
        { type: 'tool_use', id: a.id, name: a.name, input: a.input },
        { type: 'tool_use', id: b.id, name: b.name, input: b.input },
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: a.id, content: 'oak trees north' },
        { type: 'tool_result', tool_use_id: b.id, content: 'ok' },
      ] },
    ])
    // Parallel calls: only the first carries a signature, as Gemini sent it.
    expect(contents[1].parts[0].thoughtSignature).toBe('SIG_A')
    expect(contents[1].parts[1].thoughtSignature).toBeUndefined()
  })

  it('a call with no known signature gets the placeholder on the first call only', () => {
    const contents = anthropicToGeminiContents([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [
        { type: 'text', text: 'let me look' },
        { type: 'tool_use', id: 'x1', name: 'look_around', input: {} },
        { type: 'tool_use', id: 'x2', name: 'say', input: {} },
      ] },
    ])
    expect(contents[1].parts[0]).toEqual({ text: 'let me look' })
    expect(contents[1].parts[1].thoughtSignature).toBe(SKIP_THOUGHT_SIGNATURE)
    expect(contents[1].parts[2].thoughtSignature).toBeUndefined()
  })
})

describe('model unavailable recognition', () => {
  const retired = `gemini API 404: ${JSON.stringify({ error: { code: 404, message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.', status: 'NOT_FOUND' } })}`

  it('reads Google and OpenAI bodies, structurally and from cut bodies', () => {
    expect(isModelUnavailableError(new Error(retired))).toBe(true)
    expect(isModelUnavailableError(new Error(retired.slice(0, 140)))).toBe(true)
    expect(isModelUnavailableError(new Error('openai API 404: {"error":{"message":"The model `x` does not exist or you do not have access to it.","code":"model_not_found"}}'))).toBe(true)
    expect(isModelUnavailableError(modelUnavailableError('gemini'))).toBe(true)
  })

  it('does not read other failures as a missing model', () => {
    expect(isModelUnavailableError(new Error('openrouter API 404: {"error":{"message":"No endpoints found that support image input","code":404}}'))).toBe(false)
    expect(isModelUnavailableError(new Error('ollama API 400: {"error":"x does not support tools"}'))).toBe(false)
    expect(isModelUnavailableError(new Error('gemini API 400: {"error":{"code":400,"message":"API key not valid.","status":"INVALID_ARGUMENT"}}'))).toBe(false)
    expect(isModelUnavailableError(new Error('gemini API 404: Not Found'))).toBe(false)
    expect(isModelUnavailableError(null)).toBe(false)
    // A server error may pass, whatever it says about the model.
    for (const s of [500, 502, 503, 529]) expect(isModelUnavailableError(new Error(`openai API ${s}: {"error":{"message":"No available channel for model x","code":"model_not_found"}}`)), String(s)).toBe(false)
  })

  it("the bot's MC telemetry class is 'model' (was 'other')", () => {
    expect(classifyLlmError(new Error(retired))).toBe('model')
    expect(classifyLlmError(Object.assign(new Error('x'), { status: 429 }))).toBe('429')
    expect(classifyLlmError(new Error('gemini API 400: bad'))).toBe('other')
  })
})

describe('OpenAI reasoning request shape', () => {
  // Before the ids below were shut down (modelRetirement.js).
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-01T00:00:00Z') }))
  afterEach(() => vi.useRealTimers())

  it('classifies model families', () => {
    for (const m of ['gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5-mini-2025-08-07', 'gpt-5.1', 'gpt-5.4', 'gpt-6-luna', 'gpt-6.1-sol', 'o1', 'o3', 'o3-mini', 'o4-mini', 'openai/gpt-5-mini']) {
      expect(isOpenAIReasoningModel(m)).toBe(true)
    }
    for (const m of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-nano', 'gpt-5-chat-latest', 'gpt-5.1-chat-latest', 'gpt-3.5-turbo', 'omni-moderation-latest', 'ft:gpt-4o:org:x:1', '']) {
      expect(isOpenAIReasoningModel(m)).toBe(false)
    }
  })

  it('picks minimal for the gpt-5 family, low elsewhere, null off OpenAI', () => {
    expect(openaiReasoningEffort('openai', 'gpt-5-mini')).toBe('minimal')
    expect(openaiReasoningEffort('openai', 'gpt-5-nano-2025-08-07')).toBe('minimal')
    expect(openaiReasoningEffort('openai', 'gpt-5.4')).toBe('low')
    expect(openaiReasoningEffort('openai', 'o4-mini')).toBe('low')
    expect(openaiReasoningEffort('openai', 'gpt-4o')).toBeNull()
    expect(openaiReasoningEffort('openrouter', 'openai/gpt-5-mini')).toBeNull()
    expect(openaiTokenFields('openai', 'gpt-4o', 300)).toEqual({ fields: { max_tokens: 300 }, allowsStop: true, reasoning: false })
    expect(openaiTokenFields('openai', 'gpt-5-mini', 300).fields).toEqual({ max_completion_tokens: 1324, reasoning_effort: 'minimal' })
    // 261222 (T776): xAI never gets `stop`, reasoning id or not.
    expect(openaiTokenFields('grok', 'grok-4', 300)).toEqual({ fields: { max_tokens: 300 }, allowsStop: false, reasoning: false })
    expect(openaiTokenFields('grok', 'grok-4.20-0309-non-reasoning', 300).allowsStop).toBe(false)
    expect(openaiTokenFields('openrouter', 'x-ai/grok-4', 300).allowsStop).toBe(true)
  })

  it('the bot adapter body per model family', async () => {
    const reply = { choices: [{ message: { content: 'hey' }, finish_reason: 'stop' }] }
    const bodyFor = async (kind, model) => {
      const fetchImpl = okJson(reply)
      const p = createLlmProvider({ anthropic, llm: { provider: kind, providers: { [kind]: { api_key: 'k', model } } } }, { fetchImpl })
      await p.call({ systemBlocks: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], maxTokens: 200 })
      return JSON.parse(fetchImpl.mock.calls[0][1].body)
    }
    const g5 = await bodyFor('openai', 'gpt-5-mini')
    expect(g5.max_tokens).toBeUndefined()
    expect(g5.max_completion_tokens).toBe(1224)
    expect(g5.reasoning_effort).toBe('minimal')
    const g4 = await bodyFor('openai', 'gpt-4o')
    expect(g4.max_tokens).toBe(200)
    expect(g4.reasoning_effort).toBeUndefined()
    const or = await bodyFor('openrouter', 'openai/gpt-5-mini')
    expect(or.max_tokens).toBe(200)
    expect(or.reasoning_effort).toBeUndefined()
    // 261222 (T776): xAI 400s on stop / reasoning_effort for reasoning ids;
    // the bot body carries neither (exact body).
    for (const m of ['grok-4', 'grok-4.7', 'grok-4.20-0309-reasoning']) {
      expect(await bodyFor('grok', m)).toEqual({
        model: m,
        max_tokens: 200,
        messages: [{ role: 'user', content: 'hi' }],
      })
    }
  })
})
