// src/bot/brain/anthropicClient.streamEnd.test.js
//
// 261224 (T789 review): how a STREAMED call ends when it does not end with
// message_stop. Runs the REAL @anthropic-ai/sdk against a local SSE server,
// because the failure was in what the SDK does, not in our code:
//   - an abort after the first bytes ends the SDK's event loop QUIETLY (no
//     throw, core/streaming.js), so call() resolved with the partial turn and
//     stopReason null. A timeout or a player preempt after the early say left
//     the line said and the tool calls after it dropped, with no retry;
//   - a mid-stream `event: error` arrives as an APIError with no status, and a
//     dropped connection as `TypeError: terminated`; both were final;
//   - a stream closed without an error event resolved as a finished turn.
// Each must behave like the same failure on a plain (non-streamed) request.

import http from 'node:http'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'

vi.mock('./log.js', () => ({
  logHaikuQuery: () => {},
  logHaikuResponse: () => {},
  logHaikuError: () => {},
}))

const { createAnthropicClient } = await import('./anthropicClient.js')

/** What each incoming request does, in order: 'ok' | 'stall' | 'error:<type>' | 'drop' | 'close'. */
let modes = []
let requests = 0
let server
let port

const send = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)

function handle(req, res) {
  req.resume()
  req.on('end', async () => {
    const mode = modes[requests] ?? 'ok'
    requests += 1
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    send(res, 'message_start', { message: { id: `m${requests}`, type: 'message', role: 'assistant', content: [], usage: { input_tokens: 100, output_tokens: 1 } } })
    send(res, 'content_block_start', { index: 0, content_block: { type: 'tool_use', id: `tu_say${requests}`, name: 'say', input: {} } })
    send(res, 'content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: `{"text":"on my way ${requests}"}` } })
    send(res, 'content_block_stop', { index: 0 })
    send(res, 'content_block_start', { index: 1, content_block: { type: 'tool_use', id: `tu_come${requests}`, name: 'come', input: {} } })
    if (mode === 'stall') return // never finishes: the client aborts
    await new Promise((r) => setTimeout(r, 30))
    if (mode.startsWith('error:')) {
      send(res, 'error', { error: { type: mode.slice(6), message: 'mid-stream error' } })
      res.end()
      return
    }
    if (mode === 'drop') { res.socket.destroy(); return }
    if (mode === 'close') { res.end(); return }
    send(res, 'content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } })
    send(res, 'content_block_stop', { index: 1 })
    send(res, 'message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } })
    send(res, 'message_stop', {})
    res.end()
  })
}

beforeAll(async () => {
  server = http.createServer(handle)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  port = server.address().port
})
afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise((r) => server.close(r))
})
beforeEach(() => { modes = []; requests = 0 })

function client(timeoutMs = 10_000) {
  return createAnthropicClient({
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: timeoutMs, cloudMode: { baseURL: `http://127.0.0.1:${port}`, authToken: 'test' } },
  })
}

const REQ = {
  systemBlocks: [{ type: 'text', text: 's' }],
  tools: [{ name: 'say', description: 'd', input_schema: { type: 'object' } }],
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
}

describe('a streamed call that does not reach message_stop (real SDK)', () => {
  it('a preempt after the early say rejects as an abort; it never resolves with the partial turn', async () => {
    modes = ['stall']
    const ac = new AbortController()
    const said = []
    // Aborted once the say has streamed (after the first bytes, the case the
    // SDK ends quietly); an abort before the response starts is a plain
    // request's abort and already threw.
    const p = client().call({ ...REQ, signal: ac.signal, onSay: (t) => { said.push(t); setTimeout(() => ac.abort(), 20) } })
    const err = await p.then(() => null, (e) => e)
    expect(err?.name).toBe('AbortError')
    expect(err?.isTimeout).toBeUndefined()
    expect(said).toEqual(['on my way 1'])
    expect(requests).toBe(1)
  })

  it('a budget timeout after the early say rejects as a timeout (the caller retries the turn)', async () => {
    modes = ['stall']
    const said = []
    const err = await client(300).call({ ...REQ, onSay: (t) => { said.push(t) } }).then(() => null, (e) => e)
    expect(err?.name).toBe('AbortError')
    expect(err?.isTimeout).toBe(true)
    expect(said).toEqual(['on my way 1'])
  })

  it.each([
    ['error:overloaded_error'],
    ['error:api_error'],
    ['error:rate_limit_error'],
    ['drop'],
    ['close'],
  ])('%s mid-stream is retried; the spoken line is replayed and the tool call after it recovered', async (mode) => {
    modes = [mode, 'ok']
    const said = []
    const r = await client().call({ ...REQ, onSay: (t) => { said.push(t) } })
    expect(requests).toBe(2)
    expect(said).toEqual(['on my way 1'])
    expect(r.stopReason).toBe('tool_use')
    expect(r.toolUses).toEqual([
      { id: 'tu_say1', name: 'say', input: { text: 'on my way 1' } },
      { id: 'tu_come2', name: 'come', input: {} },
    ])
  })

  it('a mid-stream error of a non-retryable type stays final', async () => {
    modes = ['error:invalid_request_error', 'ok']
    const err = await client().call({ ...REQ, onSay: () => {} }).then(() => null, (e) => e)
    expect(err).toBeTruthy()
    expect(err.name).not.toBe('AbortError')
    expect(requests).toBe(1)
  })

  it('a mid-stream overloaded_error that keeps coming ends as a 529 after the retries', async () => {
    modes = ['error:overloaded_error', 'error:overloaded_error', 'error:overloaded_error']
    const err = await client().call({ ...REQ, onSay: () => {} }).then(() => null, (e) => e)
    expect(err?.status).toBe(529)
    expect(requests).toBe(3)
  })
})
