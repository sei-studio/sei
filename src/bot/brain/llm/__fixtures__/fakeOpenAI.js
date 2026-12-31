// A local stand-in for OpenAI (issue #65). It refuses what OpenAI's docs say
// it refuses (read 261231), so a request that passes here is one the docs
// allow. It proves nothing about the real service:
// scripts/openai-own-key-check.ts does that, with a key.
//
//   - "Starting with GPT-5.4, Chat Completions does not support tool calling
//     with reasoning_effort values other than none" (migrate-to-responses)
//   - "Tool calling requires the Responses API" (gpt-6.1-sol, gpt-6.1-terra,
//     gpt-6-astra; changelog for gpt-6.2-astra and gpt-6.2-sol)
//   - the reasoning efforts each model page lists
//   - reasoning models refuse `max_tokens` and `stop` on Chat Completions
//
// `noStream` plays an organisation OpenAI has not verified: it refuses
// `stream: true` with the 400 people have reported for o3 and gpt-5.

import http from 'node:http'

const NONE_UP = ['none', 'low', 'medium', 'high', 'xhigh']
const LOW_UP = ['low', 'medium', 'high', 'xhigh', 'max']

/** chatTools: 'any' | 'none' (only with that effort) | 'never'. */
export const FAKE_MODELS = {
  'gpt-4o': { efforts: null, chatTools: 'any' },
  'gpt-4.1': { efforts: null, chatTools: 'any' },
  'gpt-5-mini': { efforts: ['minimal', 'low', 'medium', 'high'], chatTools: 'any' },
  'gpt-5.2': { efforts: NONE_UP, chatTools: 'any' },
  'gpt-5.4': { efforts: NONE_UP, chatTools: 'none' },
  'gpt-5.4-mini': { efforts: NONE_UP, chatTools: 'none' },
  'gpt-5.4-pro': { efforts: ['medium', 'high', 'xhigh'], chatTools: 'never', noChat: true },
  'gpt-5.5': { efforts: NONE_UP, chatTools: 'none' },
  'gpt-5.6-luna': { efforts: [...NONE_UP, 'max'], chatTools: 'none' },
  'gpt-6-luna': { efforts: [...NONE_UP, 'max'], chatTools: 'none' },
  'gpt-6.1-terra': { efforts: [...NONE_UP, 'max'], chatTools: 'never' },
  'gpt-6.1-sol': { efforts: LOW_UP, chatTools: 'never' },
  'gpt-6.2-sol': { efforts: LOW_UP, chatTools: 'never' },
  'gpt-6.3-astra': { efforts: LOW_UP, chatTools: 'never' },
}

const bad = (message, param, code = null, status = 400) => ({ status, body: { error: { message, type: 'invalid_request_error', param, code } } })

function checkChat(b, m) {
  if (m.noChat) return bad('This model is only supported in v1/responses and not in v1/chat/completions.', 'model', null, 404)
  if (m.efforts) {
    if ('max_tokens' in b) return bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", 'max_tokens', 'unsupported_parameter')
    if ('stop' in b) return bad("Unsupported parameter: 'stop' is not supported with this model.", 'stop', 'unsupported_parameter')
    if (b.reasoning_effort !== undefined && !m.efforts.includes(b.reasoning_effort)) {
      return bad(`Unsupported value: 'reasoning_effort' does not support '${b.reasoning_effort}' with this model.`, 'reasoning_effort', 'unsupported_value')
    }
    if (b.tools?.length && (m.chatTools === 'never' || (m.chatTools === 'none' && b.reasoning_effort !== 'none'))) {
      return bad(`Function tools with reasoning_effort are not supported for ${b.model} in /v1/chat/completions.`, 'reasoning_effort')
    }
  } else if ('reasoning_effort' in b) return bad("Unrecognized request argument supplied: reasoning_effort", 'reasoning_effort')
  return null
}

const RESPONSES_FIELDS = new Set(['model', 'input', 'instructions', 'store', 'stream', 'tools', 'tool_choice', 'reasoning', 'max_output_tokens'])

function checkResponses(b, m) {
  for (const k of Object.keys(b)) if (!RESPONSES_FIELDS.has(k)) return bad(`Unsupported parameter: '${k}'`, k, 'unsupported_parameter')
  const effort = b.reasoning?.effort
  if (b.reasoning && !m.efforts) return bad("Unsupported parameter: 'reasoning.effort' is not supported with this model.", 'reasoning.effort', 'unsupported_parameter')
  if (effort !== undefined && !m.efforts.includes(effort)) {
    return bad(`Unsupported value: '${effort}' is not supported with the '${b.model}' model.`, 'reasoning.effort', 'unsupported_value')
  }
  if (b.max_output_tokens !== undefined && !(b.max_output_tokens >= 16)) return bad('Expected a value >= 16', 'max_output_tokens', 'integer_below_min_value')
  const names = []
  for (const [i, t] of (b.tools ?? []).entries()) {
    if (t.type !== 'function' || typeof t.name !== 'string') return bad(`Missing required parameter: 'tools[${i}].name'.`, `tools[${i}].name`)
    names.push(t.name)
  }
  if (b.tool_choice && !names.includes(b.tool_choice.name)) return bad('Tool choice not found in tools', 'tool_choice')
  const open = new Set()
  for (const [i, it] of (b.input ?? []).entries()) {
    if (it.type === 'function_call') open.add(it.call_id)
    else if (it.type === 'function_call_output') {
      if (!open.delete(it.call_id)) return bad(`No tool call found for function call output with call_id ${it.call_id}.`, 'input')
    } else if (it.type === 'message') {
      for (const c of it.content) {
        const ok = it.role === 'assistant' ? c.type === 'output_text' : c.type === 'input_text' || (c.type === 'input_image' && /^data:image\//.test(c.image_url))
        if (!ok) return bad(`Invalid value: '${c.type}'`, `input[${i}].content`)
      }
    } else return bad(`Invalid value: '${it.type}'`, `input[${i}]`)
  }
  if (open.size) return bad(`No tool output found for function call ${[...open][0]}.`, 'input')
  return null
}

export const NOT_VERIFIED = 'Your organization must be verified to stream this model. Please go to: https://platform.openai.com/settings/organization/general and click on Verify Organization.'

/** Exactly what a fake model answers: the forced tool, else the first tool, else a line once it has a tool result. */
function answer(tools, forced, sawResult) {
  const tool = forced ?? (sawResult ? null : tools[0]) ?? null
  return tool ? { tool, args: JSON.stringify({ text: 'on my way' }) } : { text: 'one two\nAlex: three' }
}

/** Response events for a list of output parts ({text} or {tool, args}). */
export function responseEvents(parts, usage = { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 30 } }) {
  const ev = [{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } }]
  const output = [{ type: 'reasoning', id: 'rs_1', summary: [] }]
  ev.push({ type: 'response.output_item.added', output_index: 0, item: output[0] }, { type: 'response.output_item.done', output_index: 0, item: output[0] })
  for (const p of parts) {
    const i = output.length
    if (p.tool) {
      const item = { type: 'function_call', id: `fc_${i}`, call_id: `call_${i}`, name: p.tool, arguments: p.args, status: 'completed' }
      ev.push({ type: 'response.output_item.added', output_index: i, item: { ...item, arguments: '' } })
      ev.push({ type: 'response.function_call_arguments.delta', output_index: i, item_id: item.id, delta: p.args })
      ev.push({ type: 'response.output_item.done', output_index: i, item })
      output.push(item)
    } else {
      const item = { type: 'message', id: `msg_${i}`, role: 'assistant', content: [{ type: 'output_text', text: p.text }] }
      ev.push({ type: 'response.output_item.added', output_index: i, item: { ...item, content: [] } })
      for (const d of p.text.match(/[\s\S]{1,5}/g) ?? []) ev.push({ type: 'response.output_text.delta', output_index: i, item_id: item.id, delta: d })
      ev.push({ type: 'response.output_item.done', output_index: i, item })
      output.push(item)
    }
  }
  ev.push({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', output, usage } })
  return ev
}

/**
 * `noStream` refuses every request that asks for a stream.
 * `requests` holds {url, path, headers, body, raw} of everything that came in.
 * `respond(request)` may take a request over: {status, body, headers} for an
 * answer, {events, end: 'close' | 'drop' | 'stall'} for a stream.
 * `fetchImpl` sends any URL here, so the code under test keeps its real one.
 */
export async function startFakeOpenAI() {
  /** @type {any} */
  const fake = { requests: [], respond: null, noStream: false, key: 'sk-good', models: { ...FAKE_MODELS } }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', d => { raw += d })
    req.on('end', () => {
      const url = String(req.headers['x-real-url'])
      const path = new URL(url).pathname
      const body = JSON.parse(raw)
      const r = { url, path, headers: req.headers, body, raw }
      fake.requests.push(r)
      const json = (status, obj, headers = {}) => {
        const text = typeof obj === 'string' ? obj : JSON.stringify(obj)
        res.writeHead(status, { 'content-type': typeof obj === 'string' ? 'text/html' : 'application/json', ...headers })
        res.end(text)
      }
      const stream = (events, end = 'close') => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const e of events) res.write(`${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`)
        if (end === 'drop') setTimeout(() => res.socket?.destroy(), 20)
        else if (end !== 'stall') res.end()
      }
      const own = fake.respond?.(r)
      if (own?.events) return stream(own.events, own.end)
      if (own) return json(own.status, own.body, own.headers)
      if (req.headers.authorization !== `Bearer ${fake.key}`) return json(401, { error: { message: 'Incorrect API key provided: sk-bad.', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } })
      const m = fake.models[body.model.replace(/^openai\//, '')]
      if (!m) return json(404, { error: { message: `The model \`${body.model}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } })
      if (fake.noStream && body.stream) return json(400, { error: { message: NOT_VERIFIED, type: 'invalid_request_error', param: 'stream', code: 'unsupported_value' } })
      if (path.endsWith('/responses')) {
        const no = checkResponses(body, m)
        if (no) return json(no.status, no.body)
        const sawResult = body.input.some(i => i.type === 'function_call_output')
        const a = answer((body.tools ?? []).map(t => t.name), body.tool_choice?.name, sawResult)
        const events = responseEvents([a])
        return body.stream ? stream(events) : json(200, events.at(-1).response)
      }
      const no = checkChat(body, m)
      if (no) return json(no.status, no.body)
      const a = answer((body.tools ?? []).map(t => t.function.name), body.tool_choice?.function?.name, body.messages.some(x => x.role === 'tool'))
      const calls = a.tool ? [{ index: 0, id: 'call_1', type: 'function', function: { name: a.tool, arguments: a.args } }] : undefined
      const usage = { prompt_tokens: 100, completion_tokens: 20 }
      const finish_reason = calls ? 'tool_calls' : 'stop'
      if (body.stream) return stream([{ choices: [{ delta: { content: a.text, tool_calls: calls }, finish_reason }], usage }])
      return json(200, { choices: [{ message: { content: a.text ?? null, tool_calls: calls }, finish_reason }], usage })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', () => r()))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  fake.fetchImpl = (url, init) => fetch(`http://127.0.0.1:${port}/`, { ...init, headers: { ...init.headers, 'x-real-url': String(url) } })
  fake.reset = () => { fake.requests = []; fake.respond = null; fake.noStream = false; fake.models = { ...FAKE_MODELS } }
  fake.close = async () => {
    server.closeAllConnections()
    await new Promise(r => server.close(() => r()))
  }
  return fake
}
