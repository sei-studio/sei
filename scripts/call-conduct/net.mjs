/**
 * What sits between the probes and the network. Import it first.
 *
 *   PROBE_STUB=1        every request goes to a server in this process that
 *                       speaks OpenRouter's format: no key, no spend. It checks
 *                       the request, answers with a fixed line, says goodbye
 *                       and calls end_call() when the player's line has "bye",
 *                       and reports about four characters a token.
 *   PROBE_STUB_LOG=f    one JSON line per request it got.
 *   PROBE_EFFORT=low    adds OpenRouter's `reasoning` field ("none" turns
 *                       thinking off) and room for it. The app does not send
 *                       this to OpenRouter; it does send the like of it to a
 *                       maker directly, so this is what stands for "a player
 *                       on their own OpenAI key" and so on. Leave it out to
 *                       measure an OpenRouter player.
 */
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'

const STUB = process.env.PROBE_STUB === '1'
const EFFORT = process.env.PROBE_EFFORT ?? ''
const THINKING_ROOM = 4096 // REASONING_HEADROOM_TOKENS.low in openaiReasoning.js
if (STUB) process.env.PROBE_API_KEY = 'stub-key'

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text ?? '').join('') : '')

/** What is wrong with a chat-completions request, or ''. */
function complaint(path, auth, b) {
  if (path !== '/openrouter.ai/api/v1/chat/completions') return `unexpected address ${path}`
  if (auth !== 'Bearer stub-key') return 'no bearer key'
  if (!b.model || !Array.isArray(b.messages) || !b.messages.length) return 'no model or messages'
  const calls = new Set(b.messages.flatMap((m) => (m.tool_calls ?? []).map((t) => t.id)))
  for (const m of b.messages) {
    if (!['system', 'user', 'assistant', 'tool'].includes(m.role)) return `role ${m.role}`
    if (m.role === 'tool' && !calls.has(m.tool_call_id)) return 'a tool result without its call'
  }
  return ''
}

/** A filled-in answer for a grading tool: every mark 0. */
const zeros = (s) => (s.type === 'object' ? Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, zeros(v)])) : s.type === 'array' ? [] : 0)

function answer(b) {
  const names = (b.tools ?? []).map((t) => t.function.name)
  if (b.tool_choice?.function) return { tool: [b.tool_choice.function.name, zeros(b.tools[0].function.parameters)] }
  if (!names.length) return { text: 'END' } // the hang-up check
  const last = b.messages.at(-1)
  if (last.role === 'tool') return names.includes('end_loop') ? { tool: ['end_loop', {}] } : { text: '' }
  const line = /Their line, [^:]*: ([^\n]*)/.exec(textOf(last.content))?.[1] ?? textOf(last.content).split('\n[')[0]
  if (names.includes('end_call') && /\bbye\b/i.test(line)) return names.includes('say') ? { tool: ['end_call', { farewell: 'okay, bye' }] } : { text: 'okay, bye', tool: ['end_call', {}] }
  return names.includes('say') ? { tool: ['say', { text: 'a stub reply' }] } : { text: 'a stub reply' }
}

let port = 0
if (STUB) {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => {
      const b = JSON.parse(raw || '{}')
      const bad = complaint(req.url, req.headers.authorization, b)
      const a = bad ? {} : answer(b)
      const usage = { prompt_tokens: Math.round(raw.length / 4), completion_tokens: 80, total_tokens: Math.round(raw.length / 4) + 80 }
      if (process.env.PROBE_STUB_LOG) {
        appendFileSync(process.env.PROBE_STUB_LOG, `${JSON.stringify({ url: req.url, model: b.model, stream: b.stream === true, tools: b.tools?.length ?? 0, max_tokens: b.max_tokens, stop: b.stop, reasoning: b.reasoning, tokens: usage.prompt_tokens, ...(bad ? { bad } : {}) })}\n`)
      }
      if (bad) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `stub: ${bad}` } })); return }
      const tool_calls = a.tool ? [{ index: 0, id: `call_${Math.random().toString(36).slice(2)}`, type: 'function', function: { name: a.tool[0], arguments: JSON.stringify(a.tool[1]) } }] : undefined
      const finish_reason = a.tool ? 'tool_calls' : 'stop'
      if (b.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
        res.write(': OPENROUTER PROCESSING\n\n') // OpenRouter sends such comment lines
        if (a.text) send({ choices: [{ index: 0, delta: { role: 'assistant', content: a.text }, finish_reason: null }] })
        if (tool_calls) send({ choices: [{ index: 0, delta: { tool_calls }, finish_reason: null }] })
        send({ choices: [{ index: 0, delta: { content: '' }, finish_reason }] })
        send({ choices: [], usage })
        res.end('data: [DONE]\n\n')
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'stub', model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: a.text ?? null, ...(tool_calls ? { tool_calls } : {}) }, finish_reason }], usage }))
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  server.unref()
  port = server.address().port
}

if (STUB || EFFORT) {
  const real = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (EFFORT && url.hostname === 'openrouter.ai' && typeof init?.body === 'string') {
      const b = JSON.parse(init.body)
      b.reasoning = EFFORT === 'none' ? { enabled: false } : { effort: EFFORT }
      if (EFFORT !== 'none' && b.max_tokens) b.max_tokens += THINKING_ROOM
      init = { ...init, body: JSON.stringify(b) }
    }
    if (!STUB) return real(input, init)
    return real(`http://127.0.0.1:${port}/${url.hostname}${url.pathname}`, init)
  }
}
