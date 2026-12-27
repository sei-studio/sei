// 261226 (T815): the bot half of the empty-reply fix. The same behaviour as
// src/main/llm/emptyThinking.test.ts, through createLlmProvider.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLlmProvider } from './index.js'
import { isEmptyAtLimit, noteAnswer, compatVariants, resetThinkingState, sumUsage, thinkingKey } from './thinkingBudget.js'

const json = (status, payload) => new Response(JSON.stringify(payload), { status })
const say = (n) => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c', function: { name: 'say', arguments: '{"text":"hi"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: n } })
const empty = (n) => ({ choices: [{ message: { content: '', reasoning: 'x' }, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: n, completion_tokens_details: { reasoning_tokens: n } } })
const req = { systemBlocks: [], tools: [{ name: 'say', description: 's', input_schema: { type: 'object' } }], messages: [{ role: 'user', content: 'hey' }], maxTokens: 300 }
const cfg = (kind, model, extra = {}) => ({ anthropic: { timeout_ms: 5000 }, llm: { provider: kind, providers: { [kind]: { api_key: 'k', model, ...extra } } } })

beforeEach(() => {
  resetThinkingState()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('bot adapters', () => {
  it('OpenRouter: asks at creation, low effort and room, one request', async () => {
    const sent = []
    const fetchImpl = async (url, init) => {
      if (init.method === 'GET') return json(200, { data: { reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['low', 'none'] } } })
      const b = JSON.parse(init.body)
      sent.push(b)
      return json(200, b.reasoning?.effort === 'low' && b.max_tokens > 1000 ? say(400) : empty(b.max_tokens))
    }
    const r = await createLlmProvider(cfg('openrouter', 'openai/gpt-6-luna'), { fetchImpl }).call(req)
    expect(r.toolUses[0].name).toBe('say')
    expect(sent).toHaveLength(1)
    expect(sent[0].max_tokens).toBe(4396)
  })

  it('unknown server: second try with room, both tries metered, learned', async () => {
    const limits = []
    const fetchImpl = async (_u, init) => {
      const b = JSON.parse(init.body)
      limits.push(b.max_tokens)
      return json(200, b.max_tokens > 1000 ? say(900) : empty(b.max_tokens))
    }
    const p = createLlmProvider(cfg('together', 'some/thinker'), { fetchImpl })
    const r = await p.call(req)
    expect(r.toolUses).toHaveLength(1)
    expect(r.usage).toMatchObject({ prompt_tokens: 20, completion_tokens: 1200 })
    await p.call(req)
    expect(limits).toEqual([300, 4396, 4396])
  })

  it('Gemini: the default of the model with room; a refused size falls to the plain request', async () => {
    const sent = []
    const fetchImpl = async (_u, init) => {
      if (init.method === 'GET') return json(200, { thinking: true })
      const g = JSON.parse(init.body).generationConfig
      sent.push(g)
      if (g.maxOutputTokens > 1000) return json(400, { error: { message: 'Request contains an invalid argument.' } })
      return json(200, { candidates: [{ content: { parts: [{ functionCall: { name: 'say', args: {} } }] }, finishReason: 'STOP' }] })
    }
    const r = await createLlmProvider(cfg('gemini', 'gemini-3.8-flash'), { fetchImpl }).call(req)
    expect(r.toolUses[0].name).toBe('say')
    expect(sent).toEqual([{ maxOutputTokens: 4396 }, { maxOutputTokens: 300 }])
  })

  it('a preempt during the first try stops there', async () => {
    const ctl = new AbortController()
    let n = 0
    const fetchImpl = async () => { n++; ctl.abort(); return json(200, empty(300)) }
    const r = await createLlmProvider(cfg('groq', 'm'), { fetchImpl }).call({ ...req, signal: ctl.signal })
    expect(isEmptyAtLimit(r)).toBe(true)
    expect(n).toBe(1)
  })
})

describe('thinkingBudget', () => {
  it('sumUsage adds nested counts', () => {
    expect(sumUsage({ a: 1, d: { x: 2 } }, { a: 3, d: { x: 4, y: 1 } })).toEqual({ a: 4, d: { x: 6, y: 1 } })
    expect(sumUsage(null, { a: 1 })).toEqual({ a: 1 })
  })

  it('thinking that runs past the limit is not charged to it, so no room is added', () => {
    const o = { kind: 'together', baseUrl: 'http://x', model: 'm', maxTokens: 200 }
    noteAnswer(thinkingKey(o.kind, o.baseUrl, o.model), { thought: true, total: 900, limit: 200, empty: false })
    expect(compatVariants(o)).toEqual([{ name: 'plain', fields: { max_tokens: 200 }, allowsStop: true, room: 0 }])
  })
})
