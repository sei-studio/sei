// 261230 (T857)
import { describe, it, expect, vi } from 'vitest'
import { isRefusedStop, refusalCategory, refusedError } from './refusedAnswer.js'
import { openAIResponseToAnthropic, geminiResponseToAnthropic } from './messageMappers.js'
import { createOwedLine } from '../owedLine.js'
import { tag } from '../lineTags.js'

const createMock = vi.fn()
vi.mock('@anthropic-ai/sdk', () => ({ default: class { constructor() { this.messages = { create: createMock } } } }))
const { createAnthropicClient } = await import('../anthropicClient.js')
async function* streamOf(events) { for (const e of events) yield e }

describe('a refused answer', () => {
  it('is known by its stop reason, whoever the provider is', () => {
    for (const s of ['refusal', 'content_filter', 'SAFETY', 'PROHIBITED_CONTENT']) expect(isRefusedStop(s)).toBe(true)
    for (const s of ['end_turn', 'tool_use', 'max_tokens', 'STOP', null, undefined]) expect(isRefusedStop(s)).toBe(false)
    expect(isRefusedStop(openAIResponseToAnthropic({ choices: [{ message: { refusal: 'I cannot' }, finish_reason: 'stop' }] }).stopReason)).toBe(true)
    expect(isRefusedStop(geminiResponseToAnthropic({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }).stopReason)).toBe(true)
    expect(isRefusedStop(geminiResponseToAnthropic({ candidates: [{ content: { parts: [{ text: 'hi' }] } }] }).stopReason)).toBe(false)
  })

  it('is filed under the category name, never the explanation', () => {
    expect(refusalCategory('refusal', { category: 'cyber', explanation: 'they said boom' })).toBe('cyber')
    expect(refusalCategory('refusal', { category: null })).toBe('none')
    expect(refusalCategory('refusal', { category: 'They said "boom"' })).toBe('none')
    expect(refusalCategory('SAFETY')).toBe('safety')
    expect(refusedError({ stopReason: 'refusal', text: 'secret words', stopDetails: { category: 'bio' } }).message).not.toContain('secret')
  })

  it('the client hands the category on, streamed or not', async () => {
    const c = createAnthropicClient({ anthropic: { model: 'claude-haiku-5-5', timeout_ms: 10_000, cloudMode: { baseURL: 'https://api.sei.gg', authToken: 'jwt' } } })
    const base = { systemBlocks: [{ type: 'text', text: 'sys' }], tools: [], messages: [{ role: 'user', content: 'hi' }] }
    const stop_details = { type: 'refusal', category: 'cyber' }
    createMock.mockResolvedValueOnce({ content: [], usage: {}, stop_reason: 'refusal', stop_details })
    expect(await c.call(base)).toMatchObject({ stopReason: 'refusal', stopDetails: { category: 'cyber' } })
    createMock.mockResolvedValueOnce(streamOf([{ type: 'message_start', message: { usage: {} } }, { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details } }, { type: 'message_stop' }]))
    expect(await c.call({ ...base, onSay: () => {} })).toMatchObject({ stopReason: 'refusal', stopDetails: { category: 'cyber' } })
  })
})

it('a refused line is tried once more, whatever else went wrong with it', () => {
  vi.useFakeTimers()
  const sent = []; const ends = []; const withheld = []
  const owed = createOwedLine({ send: () => sent.push(1), canCall: () => true, rateLimitWaitMs: () => 0, note: (n) => n.end && ends.push(n.end), refusedLines: (l) => withheld.push(...l), random: () => 0.5 })
  const rec = owed.openLine({ text: tag('p1', 'one'), data: {} })
  const no = Object.assign(new Error('no'), { refused: true })
  owed.failed(no); vi.advanceTimersByTime(60_000); owed.taken(rec)
  expect(sent).toHaveLength(1)
  owed.failed(no); vi.advanceTimersByTime(60_000)
  expect(sent).toHaveLength(1)
  expect([ends, withheld]).toEqual([['refused'], ['p1']])
  vi.useRealTimers()
})
