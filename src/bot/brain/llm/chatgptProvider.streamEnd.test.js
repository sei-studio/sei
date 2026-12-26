// src/bot/brain/llm/chatgptProvider.streamEnd.test.js
//
// 261225 (T794, follow-up to T789): how a streamed ChatGPT-plan call ends
// when it does not end with `response.completed`. Runs the provider with the
// REAL fetch (undici) against a local SSE server, so a dropped socket and an
// abort arrive the way they do in the app, not as hand-built errors:
//   - a stream closed with no terminal event, and a dropped connection
//     (`TypeError: terminated`), must be retried like a connection blip, never
//     returned as a finished (truncated or empty) turn;
//   - a mid-stream `error` / `response.failed` event gets the status its code
//     stands for, so a server_error is retried, a rate limit keeps status 429
//     for the orchestrator's redrive, and a terminal plan answer stays final;
//   - a preempt or a budget timeout after the early say rejects as an abort
//     (timeout vs preempt kept apart), never with the partial turn;
//   - a retry after the early say never speaks a second line: the spoken say
//     is replayed onto the retried response and the tool call after it is
//     recovered.
// No real ChatGPT endpoint is called.

import http from 'node:http'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'

vi.mock('../log.js', () => ({
  logHaikuQuery: () => {},
  logHaikuResponse: () => {},
  logHaikuError: () => {},
}))

const { createChatgptProvider } = await import('./chatgptProvider.js')
const { _resetChatgptTokenBridgeForTests } = await import('./chatgptTokenBridge.js')
const { TOOL_NAMESPACE } = await import('./responsesWire.js')

/**
 * What each incoming request does, in order: 'ok' | 'stall' | 'close' | 'drop'
 * | 'error:<code>' (a top-level `error` event) | 'nested:<type>' (an `error`
 * event with a nested error object) | 'failed:<code>' (response.failed).
 */
let modes = []
let requests = 0
let server
let port

const send = (res, ev) => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
const fc = (n, callId, name) => ({ type: 'function_call', id: `fc_${callId}`, call_id: callId, name, namespace: TOOL_NAMESPACE })

function handle(req, res) {
  req.resume()
  req.on('end', async () => {
    const mode = modes[requests] ?? 'ok'
    requests += 1
    const n = requests
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    send(res, { type: 'response.created', response: { id: `r${n}` } })
    const sayArgs = JSON.stringify({ text: `on my way ${n}` })
    send(res, { type: 'response.output_item.added', output_index: 0, item: { ...fc(n, `call_say${n}`, 'say'), arguments: '' } })
    send(res, { type: 'response.function_call_arguments.done', output_index: 0, item_id: `fc_call_say${n}`, arguments: sayArgs })
    send(res, { type: 'response.output_item.done', output_index: 0, item: { ...fc(n, `call_say${n}`, 'say'), arguments: sayArgs } })
    send(res, { type: 'response.output_item.added', output_index: 1, item: { ...fc(n, `call_come${n}`, 'come'), arguments: '' } })
    if (mode === 'stall') return // never finishes: the caller aborts
    await new Promise((r) => setTimeout(r, 30))
    if (mode.startsWith('error:')) {
      send(res, { type: 'error', code: mode.slice(6), message: 'mid-stream error', param: null })
      res.end()
      return
    }
    if (mode.startsWith('nested:')) {
      send(res, { type: 'error', error: { type: mode.slice(7), code: null, message: 'mid-stream error' } })
      res.end()
      return
    }
    if (mode.startsWith('failed:')) {
      send(res, { type: 'response.failed', response: { id: `r${n}`, status: 'failed', error: { code: mode.slice(7), message: 'failed' } } })
      res.end()
      return
    }
    if (mode === 'drop') { res.socket.destroy(); return }
    if (mode === 'close') { res.end(); return }
    send(res, { type: 'response.function_call_arguments.done', output_index: 1, item_id: `fc_call_come${n}`, arguments: '{}' })
    send(res, { type: 'response.output_item.done', output_index: 1, item: { ...fc(n, `call_come${n}`, 'come'), arguments: '{}' } })
    send(res, { type: 'response.completed', response: { id: `r${n}`, status: 'completed', usage: { input_tokens: 100, output_tokens: 30 } } })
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
beforeEach(() => {
  modes = []
  requests = 0
  _resetChatgptTokenBridgeForTests()
})

function provider(timeoutMs = 10_000) {
  return createChatgptProvider({
    anthropic: { timeout_ms: timeoutMs },
    llm: { provider: 'chatgpt', providers: { chatgpt: { api_key: 'tok-test', token_expires_at: Date.now() + 3_600_000, model: 'gpt-test' } } },
  }, { url: `http://127.0.0.1:${port}/v1/responses` })
}

const REQ = {
  systemBlocks: [{ type: 'text', text: 's' }],
  tools: [
    { name: 'say', description: 'd', input_schema: { type: 'object' } },
    { name: 'come', description: 'd', input_schema: { type: 'object' } },
  ],
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
}

const settle = (p) => p.then((r) => ({ r }), (err) => ({ err }))

describe('a streamed ChatGPT call that does not reach response.completed (real fetch)', () => {
  it('a full stream resolves with both calls (baseline)', async () => {
    const said = []
    const p = provider()
    const r = await p.call({ ...REQ, onSay: (t) => { said.push(t) } })
    p.dispose()
    expect(said).toEqual(['on my way 1'])
    expect(r.toolUses.map((t) => t.name)).toEqual(['say', 'come'])
    expect(requests).toBe(1)
  })

  it('a preempt after the early say rejects as an abort; it never resolves with the partial turn', async () => {
    modes = ['stall']
    const ac = new AbortController()
    const said = []
    const p = provider()
    const { r, err } = await settle(p.call({ ...REQ, signal: ac.signal, onSay: (t) => { said.push(t); setTimeout(() => ac.abort(), 20) } }))
    p.dispose()
    expect(r).toBeUndefined()
    expect(err?.name).toBe('AbortError')
    expect(err?.isTimeout).toBeUndefined()
    expect(said).toEqual(['on my way 1'])
    expect(requests).toBe(1)
  })

  it('a budget timeout after the early say rejects as a timeout (the orchestrator retries the turn)', async () => {
    modes = ['stall']
    const said = []
    const p = provider(300)
    const { r, err } = await settle(p.call({ ...REQ, onSay: (t) => { said.push(t) } }))
    p.dispose()
    expect(r).toBeUndefined()
    expect(err?.name).toBe('AbortError')
    expect(err?.isTimeout).toBe(true)
    expect(said).toEqual(['on my way 1'])
  })

  it.each([
    ['close'],
    ['drop'],
    ['error:server_error'],
    ['nested:server_error'],
    ['failed:server_error'],
    ['failed:server_is_overloaded'],
    ['error:rate_limit_exceeded'],
  ])('%s mid-stream is retried; the spoken line is replayed and the tool call after it recovered', async (mode) => {
    modes = [mode, 'ok']
    const said = []
    const p = provider()
    const r = await p.call({ ...REQ, onSay: (t) => { said.push(t) } })
    p.dispose()
    expect(requests).toBe(2)
    expect(said).toEqual(['on my way 1'])
    expect(r.stopReason).toBe('tool_use')
    expect(r.toolUses).toEqual([
      { id: 'call_say1', name: 'say', input: { text: 'on my way 1' } },
      { id: 'call_come2', name: 'come', input: {} },
    ])
  })

  it('a declined early line is not replayed: the retried response keeps its own say', async () => {
    modes = ['close', 'ok']
    const offered = []
    const p = provider()
    const r = await p.call({ ...REQ, onSay: (t) => { offered.push(t); return false } })
    p.dispose()
    expect(offered).toEqual(['on my way 1'])
    expect(r.toolUses.map((t) => t.id)).toEqual(['call_say2', 'call_come2'])
  })

  it('a stream that keeps ending early fails as CHATGPT_STREAM_INTERRUPTED after the retries, never as a turn', async () => {
    modes = ['close', 'close', 'close', 'ok']
    const p = provider()
    const { r, err } = await settle(p.call({ ...REQ, onSay: () => {} }))
    p.dispose()
    expect(r).toBeUndefined()
    expect(err?.code).toBe('CHATGPT_STREAM_INTERRUPTED')
    expect(requests).toBe(3)
  })

  it('sends one request when the caller says so (another try at an owed player line, T820)', async () => {
    modes = ['close', 'ok']
    const p = provider()
    const { err } = await settle(p.call({ ...REQ, maxRetries: 0 }))
    p.dispose()
    expect(err?.code).toBe('CHATGPT_STREAM_INTERRUPTED')
    expect(requests).toBe(1)
  })

  it('a dropped connection that keeps dropping fails as CHATGPT_CONNECTION_FAILED with the cause kept', async () => {
    modes = ['drop', 'drop', 'drop']
    const p = provider()
    const { err } = await settle(p.call({ ...REQ, onSay: () => {} }))
    p.dispose()
    expect(err?.code).toBe('CHATGPT_CONNECTION_FAILED')
    expect(err?.cause).toBeInstanceOf(TypeError)
    expect(requests).toBe(3)
  })

  it('a mid-stream rate limit that keeps coming ends with status 429 (the orchestrator redrive keys on it)', async () => {
    modes = ['error:rate_limit_exceeded', 'error:rate_limit_exceeded', 'error:rate_limit_exceeded']
    const p = provider()
    const { err } = await settle(p.call({ ...REQ, onSay: () => {} }))
    p.dispose()
    expect(err?.code).toBe('CHATGPT_RATE_LIMITED')
    expect(err?.status).toBe(429)
    expect(requests).toBe(3)
  })

  it('a preempt during the retry sleep rejects as an abort and sends no further request', async () => {
    modes = ['close', 'ok']
    const ac = new AbortController()
    const p = provider()
    const pending = settle(p.call({ ...REQ, signal: ac.signal, onSay: () => {} }))
    // The first stream closes ~30 ms in; the retry sleeps 500 ms.
    setTimeout(() => ac.abort(), 200)
    const { r, err } = await pending
    p.dispose()
    expect(r).toBeUndefined()
    expect(err?.name).toBe('AbortError')
    expect(err?.isTimeout).toBeUndefined()
    expect(requests).toBe(1)
  })

  it('an HTTP 500 before the stream is retried like the same error mid-stream', async () => {
    let n = 0
    const fetchImpl = async (u, init) => {
      n += 1
      if (n === 1) return new Response(JSON.stringify({ error: { code: 'server_error', message: 'boom' } }), { status: 500 })
      return fetch(u, init)
    }
    const p = createChatgptProvider({
      anthropic: { timeout_ms: 10_000 },
      llm: { provider: 'chatgpt', providers: { chatgpt: { api_key: 'tok-test', token_expires_at: Date.now() + 3_600_000 } } },
    }, { url: `http://127.0.0.1:${port}/v1/responses`, fetchImpl })
    const r = await p.call({ ...REQ })
    p.dispose()
    expect(n).toBe(2)
    expect(r.toolUses.map((t) => t.name)).toEqual(['say', 'come'])
  })

  it('a mid-stream usage limit is terminal: no retry, no status', async () => {
    modes = ['failed:subscription_sharing_usage_limit_exceeded', 'ok']
    const p = provider()
    const { err } = await settle(p.call({ ...REQ, onSay: () => {} }))
    p.dispose()
    expect(err?.code).toBe('CHATGPT_USAGE_LIMIT')
    expect(err?.terminal).toBe(true)
    expect(err?.status).toBeUndefined()
    expect(requests).toBe(1)
  })

  it('a mid-stream error with an unknown code stays final (not retried)', async () => {
    modes = ['failed:invalid_prompt', 'ok']
    const p = provider()
    const { err } = await settle(p.call({ ...REQ, onSay: () => {} }))
    p.dispose()
    expect(err?.code).toBe('CHATGPT_HTTP_ERROR')
    expect(err?.name).not.toBe('AbortError')
    expect(requests).toBe(1)
  })

  it('a refused connection (nothing listening) is retried, then fails as CHATGPT_CONNECTION_FAILED', async () => {
    const dead = http.createServer()
    await new Promise((r) => dead.listen(0, '127.0.0.1', r))
    const deadPort = dead.address().port
    await new Promise((r) => dead.close(r))
    const p = createChatgptProvider({
      anthropic: { timeout_ms: 10_000 },
      llm: { provider: 'chatgpt', providers: { chatgpt: { api_key: 'tok-test', token_expires_at: Date.now() + 3_600_000 } } },
    }, { url: `http://127.0.0.1:${deadPort}/v1/responses` })
    const { err } = await settle(p.call({ ...REQ }))
    p.dispose()
    expect(err?.code).toBe('CHATGPT_CONNECTION_FAILED')
  })
})
