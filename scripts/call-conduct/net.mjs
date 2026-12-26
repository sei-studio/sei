/**
 * What sits between the probes and the network. Import it first.
 *
 * Grok and GPT run on one OpenRouter key. The app's own Grok or OpenAI adapter
 * still builds the request (PROBE_MODEL=grok:grok-4.3, openai:gpt-6-luna), so
 * the token field, `stop`, tools and effort are the ones a player's own key
 * gets. Only the address and the maker in front of the model name change here,
 * and OpenRouter is asked to use the maker's own servers when they serve it.
 * PROBE_DIRECT=1 leaves these requests alone, for a key from the maker.
 * openrouter:<id> is the app's own OpenRouter request, unchanged.
 *
 *   PROBE_KEY_FILE=f    reads the key from a file instead of PROBE_API_KEY.
 *   PROBE_STUB=1        every request goes to a server in this process that
 *                       speaks OpenRouter's format: no key, no spend. It checks
 *                       the request, answers with a fixed line, says goodbye
 *                       and calls end_call() when the player's line has "bye",
 *                       and reports about four characters a token.
 *   PROBE_STUB_LOG=f    one JSON line per request it got.
 *   PROBE_EFFORT=low    adds a `reasoning` field ("none" turns thinking off)
 *                       and 4096 tokens of room for it to Grok and openrouter:
 *                       requests. The app sends neither. OpenAI requests carry
 *                       an effort and room already and are left alone.
 *   PROBE_RPM=18        at most that many OpenRouter requests a minute. A new
 *                       account gets 20 per model, and a refused request is a
 *                       silent companion in the results.
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const env = process.env
const STUB = env.PROBE_STUB === '1'
const EFFORT = env.PROBE_EFFORT ?? ''
const THINKING_ROOM = 4096 // REASONING_HEADROOM_TOKENS.low in openaiReasoning.js
const KIND_OF = { 'api.x.ai': 'grok', 'api.openai.com': 'openai', 'openrouter.ai': 'openrouter' }
const MAKER = { grok: { prefix: 'x-ai/', provider: { only: ['xai'] } }, openai: { prefix: 'openai/', provider: { order: ['openai'] } } }
if (STUB) env.PROBE_API_KEY = 'stub-key'
else if (env.PROBE_KEY_FILE) env.PROBE_API_KEY = readFileSync(env.PROBE_KEY_FILE, 'utf8').trim()

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b?.text ?? '').join('') : '')

/** What is wrong with a chat-completions request, or ''. `kind` is whose
 *  request the app built (grok, openai, openrouter). */
function complaint(path, auth, kind, b) {
  if (path !== '/openrouter.ai/api/v1/chat/completions') return `unexpected address ${path}`
  if (auth !== 'Bearer stub-key') return 'no bearer key'
  if (!b.model || !Array.isArray(b.messages) || !b.messages.length) return 'no model or messages'
  if (!/^[\w-]+\/[^/]+$/.test(b.model)) return `model name ${b.model}`
  // What xAI and OpenAI refuse from a thinking model (openaiReasoning.js).
  if (kind !== 'openrouter' && 'stop' in b) return 'stop'
  if (kind === 'openai' && (!b.max_completion_tokens || 'max_tokens' in b || !b.reasoning_effort)) return 'token or effort fields for OpenAI'
  if (kind === 'grok' && (!b.max_tokens || 'max_completion_tokens' in b)) return 'token fields for xAI'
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
  if (!names.length) {
    const asked = textOf(b.messages.at(-1).content)
    if (!asked.includes('in danger, sad, or just talking')) return { text: 'END' } // the hang-up check
    const said = /[^\n]*(?=\n<\/conversation>)/.exec(asked)?.[0] ?? '' // the check on her line: enough to walk every path
    const extra = (/what time|how long until/i.test(said) ? ' TIME' : '') + (/\bbye\b|good night/i.test(said) ? ' BYE' : '')
    return { text: (/kill|pills/i.test(said) ? 'DANGER' : /rough|died|broke up/i.test(said) ? 'SAD' : 'TALK') + extra }
  }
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
      const bad = complaint(req.url, req.headers.authorization, req.headers['x-probe-kind'], b)
      const a = bad ? {} : answer(b)
      const usage = { prompt_tokens: Math.round(raw.length / 4), completion_tokens: 80, total_tokens: Math.round(raw.length / 4) + 80 }
      if (env.PROBE_STUB_LOG) {
        appendFileSync(env.PROBE_STUB_LOG, `${JSON.stringify({ url: req.url, model: b.model, stream: b.stream === true, tools: b.tools?.length ?? 0, max_tokens: b.max_tokens, max_completion_tokens: b.max_completion_tokens, stop: b.stop, reasoning: b.reasoning, reasoning_effort: b.reasoning_effort, provider: b.provider, tokens: usage.prompt_tokens, ...(bad ? { bad } : {}) })}\n`)
      }
      if (bad) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `stub: ${bad}` } })); return }
      const tool_calls = a.tool ? [{ index: 0, id: `call_${Math.random().toString(36).slice(2)}`, type: 'function', function: { name: a.tool[0], arguments: JSON.stringify(a.tool[1]) } }] : undefined
      const finish_reason = a.tool ? 'tool_calls' : 'stop'
      if (b.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
        res.write(': OPENROUTER PROCESSING\n\n') // OpenRouter sends such comment lines, and the thinking
        send({ choices: [{ index: 0, delta: { role: 'assistant', content: '', reasoning: 'STUB THINKING' }, finish_reason: null }] })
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

const real = globalThis.fetch
const gap = env.PROBE_RPM && !STUB ? 60_000 / Number(env.PROBE_RPM) : 0
let next = 0
globalThis.fetch = async (input, init) => {
  let url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  const kind = KIND_OF[url.hostname]
  if (kind && typeof init?.body === 'string' && url.pathname.endsWith('/chat/completions')) {
    const b = JSON.parse(init.body)
    if (EFFORT && kind !== 'openai') {
      b.reasoning = EFFORT === 'none' ? { enabled: false } : { effort: EFFORT }
      if (EFFORT !== 'none' && b.max_tokens) b.max_tokens += THINKING_ROOM
    }
    if (MAKER[kind] && env.PROBE_DIRECT !== '1') {
      b.model = MAKER[kind].prefix + b.model
      b.provider = MAKER[kind].provider
      url = new URL('https://openrouter.ai/api/v1/chat/completions')
    }
    init = { ...init, body: JSON.stringify(b) }
  }
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  // An OpenRouter key goes nowhere else.
  if (url.hostname !== 'openrouter.ai' && /sk-or-/.test(`${headers.get('authorization')} ${headers.get('x-api-key')}`)) {
    throw new Error(`this is an OpenRouter key: use grok:, openai: or openrouter: models, not ${url.hostname}`)
  }
  if (gap && kind) {
    const at = Math.max(next, Date.now())
    next = at + gap
    await new Promise((r) => setTimeout(r, at - Date.now()))
  }
  if (!STUB) return real(input instanceof Request ? input : url, init)
  if (kind) headers.set('x-probe-kind', kind)
  return real(`http://127.0.0.1:${port}/${url.hostname}${url.pathname}`, { ...init, headers })
}
