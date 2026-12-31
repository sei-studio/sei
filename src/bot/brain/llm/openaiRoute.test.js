// 261231 (issue #65): own-key OpenAI models from gpt-5.4 on refuse the tool
// calls Sei sent on /chat/completions. The bot's provider, with the real fetch,
// against a local stand-in that refuses what OpenAI's docs say it refuses.
// No OpenAI endpoint is called; the real service is NOT proven by this.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'

vi.mock('../log.js', () => ({ logHaikuQuery: () => {}, logHaikuResponse: () => {}, logHaikuError: () => {} }))

const { createOpenAICompatProvider } = await import('./openaiCompatProvider.js')
const { _resetOpenAIRoutesForTests, isOpenAIAddress, needsResponsesApi, responsesEffort } = await import('./openaiRoute.js')
const { startFakeOpenAI, responseEvents, NOT_VERIFIED } = await import('./__fixtures__/fakeOpenAI.js')
const { isKeyRefusedError } = await import('./keyRefusal.js')
const { isByokQuotaError } = await import('./quotaRefusal.js')
const { isModelUnavailableError } = await import('./modelRefusal.js')

const OPENAI = 'https://api.openai.com/v1'
const GATEWAY = 'https://gateway.test/v1'
const NEW = ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-pro', 'gpt-5.5', 'gpt-5.6-luna', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra']
const OLD = ['gpt-4o', 'gpt-4.1', 'gpt-5-mini', 'gpt-5.2']

const tools = [
  { name: 'say', description: 'Speak', input_schema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'come', description: 'Walk over', input_schema: { type: 'object', properties: {} } },
]
const systemBlocks = [{ type: 'text', text: 'You are Sui.' }]
const hello = [{ role: 'user', content: 'hello' }]
const later = [
  ...hello,
  { role: 'assistant', content: [{ type: 'text', text: 'hm' }, { type: 'tool_use', id: 'call_1', name: 'say', input: { text: 'hi' } }] },
  { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'call_1', content: 'spoken' },
    { type: 'text', text: 'look' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
  ] },
]

let fake
// Before any of the old ids below was shut down (modelRetirement.js).
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-01T00:00:00Z') })
  fake = await startFakeOpenAI()
})
afterAll(() => {
  vi.useRealTimers()
  return fake.close()
})
beforeEach(() => {
  fake.reset()
  _resetOpenAIRoutesForTests()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

const provider = (model, { baseURL = OPENAI, apiKey = 'sk-good', defaultTimeoutMs = 5000 } = {}) =>
  createOpenAICompatProvider(
    { anthropic: { timeout_ms: defaultTimeoutMs }, llm: { providers: { openai: { api_key: apiKey, base_url: baseURL, model } } } },
    { kind: 'openai', fetchImpl: fake.fetchImpl },
  )
const ask = (p, extra = {}) => p.call({ systemBlocks, tools, messages: hello, ...extra })
const paths = () => fake.requests.map(r => r.path)

describe('which endpoint a model uses', () => {
  it.each(NEW)('%s calls a tool and answers its result, one request each', async (model) => {
    const p = provider(model)
    const first = await ask(p)
    expect(first.toolUses).toEqual([expect.objectContaining({ name: 'say', input: { text: 'on my way' } })])
    const second = await ask(p, { messages: later })
    expect(second.text).toContain('one two')
    expect(paths()).toEqual(['/v1/responses', '/v1/responses'])
  })

  it.each(OLD)('%s stays on /chat/completions', async (model) => {
    const r = await ask(provider(model))
    expect(r.toolUses).toHaveLength(1)
    expect(paths()).toEqual(['/v1/chat/completions'])
    expect(provider(model).capabilities).toEqual({ vision: true, cached: true, local: false })
  })

  it('knows the families', () => {
    for (const m of ['gpt-5.4-mini-2026-03-17', 'gpt-5.10', 'gpt-7', 'gpt-12.1-sol', 'gpt-5.2-pro', 'gpt-5.3-codex', 'gpt-6.2-cyber']) expect(needsResponsesApi(m), m).toBe(true)
    for (const m of ['gpt-5', 'gpt-5-mini-2025-08-07', 'gpt-5-nano', 'gpt-5.1', 'gpt-5.2', 'gpt-4o', 'gpt-4.1', 'o3', 'o4-mini', 'chat-latest', 'gpt-5-chat-latest', 'ft:gpt-4o:x']) expect(needsResponsesApi(m), m).toBe(false)
    expect(['gpt-5.4-mini', 'gpt-6-luna', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-5.5-pro', 'gpt-9'].map(responsesEffort))
      .toEqual(['none', 'none', 'low', 'none', 'low', 'low', 'medium', 'low'])
  })

  it('takes only OpenAI hosts for OpenAI', () => {
    for (const u of [OPENAI, 'https://eu.api.openai.com/v1']) expect(isOpenAIAddress(u), u).toBe(true)
    for (const u of [GATEWAY, 'https://api.openai.com.evil.test/v1', 'https://myapi.openai.company/v1', 'https://x.openai.azure.com/v1', 'not a url', undefined]) expect(isOpenAIAddress(u), u).toBe(false)
  })
})

describe('the /v1/responses request', () => {
  it('has the documented shape, and keeps nothing at OpenAI', async () => {
    await ask(provider('gpt-6.2-sol'), { messages: later, maxTokens: 200 })
    const { body, url, headers } = fake.requests[0]
    expect(url).toBe(`${OPENAI}/responses`)
    expect(headers.authorization).toBe('Bearer sk-good')
    expect(body).toEqual({
      model: 'gpt-6.2-sol',
      input: [
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are Sui.' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hm' }] },
        { type: 'function_call', call_id: 'call_1', name: 'say', arguments: '{"text":"hi"}' },
        { type: 'function_call_output', call_id: 'call_1', output: 'spoken' },
        { type: 'message', role: 'user', content: [
          { type: 'input_text', text: 'look' },
          expect.objectContaining({ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }),
        ] },
      ],
      store: false,
      stream: true,
      max_output_tokens: 200 + 4096,
      reasoning: { effort: 'low' },
      tools: [
        { type: 'function', name: 'say', description: 'Speak', parameters: tools[0].input_schema, strict: false },
        { type: 'function', name: 'come', description: 'Walk over', parameters: tools[1].input_schema, strict: false },
      ],
    })
  })

  it('counts cached and written tokens apart from the input', async () => {
    const r = await ask(provider('gpt-6.2-sol'))
    expect(r.usage).toEqual({ input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 60, cache_creation_input_tokens: 30 })
  })
})

describe('a refused effort', () => {
  it('moves an unknown model to /v1/responses once, for the session', async () => {
    // An id our rules take for an older model.
    fake.models['chat-latest'] = { efforts: ['low', 'medium'], chatTools: 'never' }
    const p = provider('chat-latest')
    expect((await ask(p)).toolUses).toHaveLength(1)
    expect(paths()).toEqual(['/v1/chat/completions', '/v1/responses'])
    await ask(p)
    await ask(provider('chat-latest'))
    expect(paths().slice(2)).toEqual(['/v1/responses', '/v1/responses'])
    expect(p.capabilities).toMatchObject({ toolSteps: true, streams: true })
  })

  it('walks none, low, model default', async () => {
    fake.models['gpt-5.4-new'] = { efforts: ['high'], chatTools: 'never' }
    await ask(provider('gpt-5.4-new'))
    expect(fake.requests.map(r => r.body.reasoning?.effort)).toEqual(['none', 'low', undefined])
    expect(fake.requests[2].body.max_output_tokens).toBe(1024 + 25_000)
  })

  it('ends: a model that refuses everything gives its error after the last step', async () => {
    fake.respond = () => ({ status: 400, body: { error: { message: 'no', param: 'reasoning_effort' } } })
    await expect(ask(provider('gpt-5.2'))).rejects.toThrow(/^openai API 400: /)
    expect(fake.requests).toHaveLength(3)
    await expect(ask(provider('gpt-5.2'))).rejects.toThrow(/^openai API 400: /)
    expect(fake.requests).toHaveLength(4)
  })

  it('sends any other 400 once', async () => {
    fake.respond = () => ({ status: 400, body: { error: { message: 'Invalid schema for function say', param: 'tools[0].parameters' } } })
    await expect(ask(provider('gpt-6.2-sol'))).rejects.toMatchObject({ status: 400 })
    await expect(ask(provider('gpt-5-mini'))).rejects.toMatchObject({ status: 400 })
    expect(fake.requests).toHaveLength(2)
  })

  it('goes by `param`, not by what the refusal quotes from the request', async () => {
    const echo = (error) => () => ({ status: 400, body: { error } })
    // Too long, with our own request in the text.
    for (const param of ['input', null]) {
      fake.respond = echo({ message: `This request is too long. Request: {"model":"x","reasoning_effort":"low","url":"/v1/responses","reasoning.effort":"low"}`, param })
      for (const m of ['gpt-5.2', 'gpt-6.2-sol']) await expect(ask(provider(m)), m).rejects.toMatchObject({ status: 400 })
    }
    expect(fake.requests).toHaveLength(4)
    fake.respond = null
    await ask(provider('gpt-6.2-sol'))
    expect(fake.requests[4].body.reasoning).toEqual({ effort: 'low' })
  })

  it('without `param`, the wording still says it', async () => {
    const texts = [
      "Unsupported parameter: 'reasoning_effort' is not supported with this model.",
      'Unrecognized request argument supplied: reasoning_effort',
      "Function tools with reasoning_effort are not supported for chat-latest in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
      'This model is only supported in v1/responses and not in v1/chat/completions.',
    ]
    for (const message of texts) {
      _resetOpenAIRoutesForTests()
      fake.requests = []
      fake.respond = (r) => (r.path.endsWith('/responses') ? null : { status: 400, body: { error: { message, param: null } } })
      fake.models['gpt-5-new'] = { efforts: ['low'], chatTools: 'never' }
      await ask(provider('gpt-5-new'))
      expect(paths(), message).toEqual(['/v1/chat/completions', '/v1/responses'])
    }
  })

  it('learns once when two requests are refused together', async () => {
    fake.models['gpt-5.4-new'] = { efforts: ['low'], chatTools: 'never' }
    const p = provider('gpt-5.4-new')
    const all = await Promise.all([ask(p), ask(p), ask(p)])
    expect(all.every(r => r.toolUses.length === 1)).toBe(true)
    expect(new Set(fake.requests.map(r => r.body.reasoning?.effort))).toEqual(new Set(['none', 'low']))
    expect(fake.requests).toHaveLength(6)
  })

  it('stays on /chat/completions at a gateway: effort none after a refusal', async () => {
    const p = provider('gpt-5.4-mini', { baseURL: GATEWAY })
    expect((await ask(p)).toolUses).toHaveLength(1)
    await ask(p)
    expect(fake.requests.map(r => [r.path, r.body.reasoning_effort])).toEqual([
      ['/v1/chat/completions', 'low'], ['/v1/chat/completions', 'none'], ['/v1/chat/completions', 'none'],
    ])
  })
})

describe('an organisation OpenAI has not verified', () => {
  beforeEach(() => { fake.noStream = true })

  it('gets the whole answer in one piece, asked for once', async () => {
    const p = provider('gpt-6.2-sol')
    const r = await ask(p)
    expect(r.toolUses).toEqual([expect.objectContaining({ name: 'say', input: { text: 'on my way' } })])
    expect(r.usage).toEqual({ input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 60, cache_creation_input_tokens: 30 })
    expect((await ask(p, { messages: later })).text).toContain('one two')
    expect(fake.requests.map(q => q.body.stream)).toEqual([true, false, false])
    // The rest of the request is what it was.
    expect({ ...fake.requests[1].body, stream: true }).toEqual(fake.requests[0].body)
    // Another model has to be refused first.
    await ask(provider('gpt-6-luna'))
    expect(fake.requests.slice(3).map(q => q.body.stream)).toEqual([true, false])
  })

  it('keeps it through a refused effort', async () => {
    fake.models['gpt-5.4-new'] = { efforts: ['high'], chatTools: 'never' }
    await ask(provider('gpt-5.4-new'))
    expect(fake.requests.map(q => [q.body.stream, q.body.reasoning?.effort])).toEqual([[true, 'none'], [false, 'none'], [false, 'low'], [false, undefined]])
  })

  it('a model that refuses both ways gives its error, and is asked once from then on', async () => {
    fake.respond = () => ({ status: 400, body: { error: { message: NOT_VERIFIED, param: 'stream' } } })
    await expect(ask(provider('gpt-6.2-sol'))).rejects.toMatchObject({ status: 400 })
    expect(fake.requests).toHaveLength(2)
    await expect(ask(provider('gpt-6.2-sol'))).rejects.toMatchObject({ status: 400 })
    expect(fake.requests).toHaveLength(3)
  })

  it('a failed, a cut and an unreadable answer are not a finished turn', async () => {
    const p = provider('gpt-6.2-sol')
    await ask(p)
    fake.respond = () => ({ status: 200, body: { status: 'failed', error: { code: 'rate_limit_exceeded', message: 'slow down' } } })
    await expect(ask(p)).rejects.toMatchObject({ status: 429 })
    for (const body of [{ status: 'in_progress', output: [] }, {}, 'not json']) {
      fake.respond = () => ({ status: 200, body })
      await expect(ask(p), JSON.stringify(body)).rejects.toThrow(/connection error/)
    }
    // A refusal has a content part of its own; without it the turn would read as an empty line.
    fake.respond = () => ({ status: 200, body: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }], usage: {} } })
    expect(await ask(p)).toMatchObject({ text: '', stopReason: 'refusal' })
    fake.respond = () => ({ status: 200, body: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage: {} } })
    expect(await ask(p)).toMatchObject({ stopReason: 'max_tokens' })
  })
})

describe('how long the game waits', () => {
  it('a model that may think for long before it speaks is not one that streams', async () => {
    const streams = (m) => provider(m).capabilities.streams === true
    expect(['gpt-6-luna', 'gpt-6.2-sol'].map(streams)).toEqual([true, true])
    expect(streams('gpt-5.5-pro')).toBe(false)
    // The model's own default effort, unknown to us.
    fake.models['gpt-5.4-new'] = { efforts: ['high'], chatTools: 'never' }
    await ask(provider('gpt-5.4-new'))
    expect(streams('gpt-5.4-new')).toBe(false)
    expect(provider('gpt-5.4-new').capabilities.toolSteps).toBe(true)
    fake.noStream = true
    await ask(provider('gpt-6.2-sol'))
    expect(streams('gpt-6.2-sol')).toBe(false)
  })
})

describe('failures on /v1/responses', () => {
  const fail = (p = provider('gpt-6.2-sol'), extra) => ask(p, extra).then(() => { throw new Error('answered') }, e => e)

  it('wrong key, no credit, model gone and rate limit are told apart as before', async () => {
    const wrongKey = await fail(provider('gpt-6.2-sol', { apiKey: 'sk-bad' }))
    expect(wrongKey.status).toBe(401)
    expect(isKeyRefusedError(wrongKey)).toBe(true)
    const gone = await fail(provider('gpt-6.9-none'))
    expect(gone.status).toBe(404)
    expect(isModelUnavailableError(gone)).toBe(true)
    fake.respond = () => ({ status: 429, body: { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } } })
    expect(isByokQuotaError(await fail(), 'openai')).toBe(true)
    fake.respond = () => ({ status: 429, headers: { 'retry-after': '7' }, body: { error: { message: 'Rate limit reached', type: 'requests', code: 'rate_limit_exceeded' } } })
    const limited = await fail()
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('7')
    expect(isByokQuotaError(limited, 'openai')).toBe(false)
  })

  it('an error event inside the stream carries the status it stands for', async () => {
    const failed = (code) => () => ({ events: [{ type: 'response.failed', response: { status: 'failed', error: { code, message: code } } }] })
    for (const [code, status] of [['rate_limit_exceeded', 429], ['insufficient_quota', 429], ['server_error', 500], ['invalid_prompt', 400]]) {
      fake.respond = failed(code)
      expect((await fail()).status, code).toBe(status)
    }
    fake.respond = failed('insufficient_quota')
    expect(isByokQuotaError(await fail(), 'openai')).toBe(true)
  })

  it('a broken stream is never a finished turn', async () => {
    const half = responseEvents([{ text: 'half a line' }]).slice(0, -2)
    for (const end of ['close', 'drop']) {
      fake.respond = () => ({ events: half, end })
      expect((await fail()).message, end).toMatch(/connection error|terminated/)
    }
  })

  it('a stalled answer times out, a cancel stays a cancel', async () => {
    fake.respond = () => ({ events: responseEvents([{ text: 'x' }]).slice(0, 2), end: 'stall' })
    const slow = await fail(provider('gpt-6.2-sol', { defaultTimeoutMs: 150 }))
    expect(slow).toMatchObject({ isTimeout: true, message: 'openai call exceeded 150ms budget' })
    const c = new AbortController()
    const cut = fail(provider('gpt-6.2-sol'), { signal: c.signal })
    // Both requests have arrived, so neither turns up in the next test.
    await vi.waitFor(() => expect(fake.requests).toHaveLength(2), { timeout: 4000 })
    c.abort()
    const cancelled = await cut
    expect(cancelled.name).toBe('AbortError')
    expect(cancelled.isTimeout).toBeUndefined()
    expect((await fail(provider('gpt-6.2-sol'), { signal: AbortSignal.abort() })).name).toBe('AbortError')
  })
})
