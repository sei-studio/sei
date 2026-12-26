// 261227 (T820): slow is not stuck. At the time limit a streamed answer that
// is still coming in may finish; a silent one is cut as before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

let play
vi.mock('./log.js', () => ({ logHaikuQuery: () => {}, logHaikuResponse: () => {}, logHaikuError: () => {} }))
vi.mock('@anthropic-ai/sdk', () => ({ default: class { constructor() { this.messages = { create: (req, opts) => play(req, opts) } } } }))
const { createAnthropicClient } = await import('./anthropicClient.js')

const aborted = () => Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })
const wait = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(done, ms)
  function done() { clearTimeout(t); resolve() }
  signal?.addEventListener('abort', done, { once: true })
})
/** A stream whose events come at these times (ms from the request). */
const streamAt = (times, type = 'content_block_delta') => async (_req, { signal }) => {
  const t0 = Date.now()
  await wait(times[0], signal)
  if (signal.aborted) throw aborted()
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'message_start', message: { usage: {} } }
      yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
      for (const at of times.slice(1)) {
        await wait(t0 + at - Date.now(), signal)
        if (signal.aborted) return
        yield type === 'ping' ? { type: 'ping' } : { type, index: 0, delta: { type: 'text_delta', text: 'x' } }
      }
      yield { type: 'content_block_stop', index: 0 }
      yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} }
      yield { type: 'message_stop' }
    },
  }
}
async function run(opts = {}) {
  const client = createAnthropicClient({ anthropic: { model: 'claude-haiku-4-5', timeout_ms: 12_000, cloudMode: { baseURL: 'https://stub.invalid', authToken: 't' } } })
  const t0 = Date.now()
  let out = null
  client.call({ systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'hi' }], onSay: () => true, ...opts })
    .then(() => { out = { ok: true, ms: Date.now() - t0 } }, (e) => { out = { ok: false, timeout: e.isTimeout === true, ms: Date.now() - t0 } })
  await vi.advanceTimersByTimeAsync(60_000)
  return out
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('anthropicClient time limit', () => {
  it('lets an answer that is still coming in finish after 12 s', async () => {
    play = streamAt([4000, 8000, 11_000, 14_000, 16_000])
    expect(await run()).toEqual({ ok: true, ms: 16_000 })
  })
  it('cuts a call that has sent nothing at 12 s, as before', async () => {
    play = streamAt([600_000])
    expect(await run()).toEqual({ ok: false, timeout: true, ms: 12_000 })
  })
  it('cuts an answer that went quiet: at 12 s, or 6 s after its last event', async () => {
    play = streamAt([1000, 3000, 600_000])
    expect(await run()).toEqual({ ok: false, timeout: true, ms: 12_000 })
    play = streamAt([1000, 10_000, 600_000])
    expect(await run()).toEqual({ ok: false, timeout: true, ms: 16_000 })
  })
  it('never waits longer than twice the limit', async () => {
    play = streamAt(Array.from({ length: 40 }, (_, i) => 1000 + i * 1000))
    expect(await run()).toEqual({ ok: false, timeout: true, ms: 24_000 })
  })
  it('pings do not count as an answer coming in', async () => {
    play = streamAt(Array.from({ length: 40 }, (_, i) => 1000 + i * 1000), 'ping')
    expect(await run()).toEqual({ ok: false, timeout: true, ms: 12_000 })
  })
  it('takes a lower end for a slow answer, and fewer tries, from the caller', async () => {
    play = streamAt(Array.from({ length: 40 }, (_, i) => 1000 + i * 1000))
    expect(await run({ slowLimitMs: 12_000 })).toEqual({ ok: false, timeout: true, ms: 12_000 })
    expect(await run({ slowLimitMs: 15_000 })).toEqual({ ok: false, timeout: true, ms: 15_000 })
    let asked = 0
    play = async () => { asked += 1; throw Object.assign(new Error('503'), { status: 503, headers: { get: () => null } }) }
    await run()
    expect(asked).toBe(3)
    await run({ maxRetries: 0 })
    expect(asked).toBe(4)
  })
})
