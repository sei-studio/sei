// scripts/mc-sweep/lib/fakeLlm.mjs: a stand-in Ollama server for the
// companion's brain. The bot runs its real Ollama provider (the full app path:
// composer, orchestrator, FSM, snapshot), pointed at this server, so the
// sweep costs nothing and every turn is scripted:
//
//   llm.push({ name: 'follow', input: { player: 'Alex' } })   next turn calls this
//   llm.policy = (turnText) => [{ name, input }] | null      reactive answers
//
// With nothing queued and no policy answer, a turn calls end_loop (the brain's
// "nothing to do" tool). Every turn's new input (event text, snapshot, tool
// results) is kept in `turns` so a check can read what the model would have
// been told.

import http from 'node:http'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { WARMUP_MAX_TOKENS } from '../../../src/bot/brain/llm/ollamaSession.js'

export function startFakeLlm({ port = 0, log = () => {}, turnsFile = null, delayMs = 0 } = {}) {
  const state = {
    // Answer each /api/chat this much later (a model call stays in flight).
    delayMs,
    queue: [],
    policy: null,
    turns: [],
    /** @param {{name:string,input?:object}|Array} calls */
    push(calls) { this.queue.push(Array.isArray(calls) ? calls : [calls]) },
    clear() { this.queue = []; this.policy = null },
    /** Turns since t whose text matches re. */
    heard(re, since = 0) { return this.turns.filter((x) => x.t >= since && re.test(x.text)) },
    server: null,
    url: null,
  }

  function newInput(messages) {
    // Everything after the last assistant message: the event, the snapshot
    // and any tool results this turn answers.
    let i = messages.length - 1
    while (i >= 0 && messages[i].role !== 'assistant') i--
    return messages.slice(i + 1).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n---\n')
  }

  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
      if (req.url === '/api/show') return send({ capabilities: ['completion', 'tools'], model_info: { 'general.context_length': 131072 } })
      if (req.url === '/api/ps') return send({ models: [] })
      if (req.url === '/api/version') return send({ version: '0.40.2' })
      if (req.url === '/api/tags') return send({ models: [{ name: 'sweep-stub' }] })
      if (req.url !== '/api/chat') { res.writeHead(404); return res.end('not found') }
      let j = {}
      try { j = JSON.parse(body) } catch {}
      // The warm-up at the join (T891) is not a turn: it takes nothing from the script.
      if (j.options?.num_predict === WARMUP_MAX_TOKENS) return send({ message: { role: 'assistant', content: 'hello' }, done: true, done_reason: 'length' })
      const text = newInput(j.messages ?? [])
      const t = Date.now()
      let calls = null
      if (state.queue.length) calls = state.queue.shift()
      else if (state.policy) { try { calls = state.policy(text) } catch (e) { log(`policy threw: ${e?.message}`) } }
      if (!calls || !calls.length) calls = [{ name: 'end_loop', input: {} }]
      state.turns.push({ t, text, calls })
      if (turnsFile) { try { fs.appendFileSync(turnsFile, JSON.stringify({ t, calls, text }) + '\n') } catch {} }
      log(`turn -> ${calls.map((c) => `${c.name}(${JSON.stringify(c.input ?? {})})`).join(', ')}`)
      const reply = () => send({
        model: j.model ?? 'sweep-stub',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: calls.map((c) => ({ id: `call_${randomUUID()}`, function: { name: c.name, arguments: c.input ?? {} } })),
        },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 1,
        eval_count: 1,
      })
      if (state.delayMs > 0) setTimeout(() => { try { reply() } catch {} }, state.delayMs)
      else reply()
    })
  })
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      state.server = server
      state.url = `http://127.0.0.1:${server.address().port}`
      resolve(state)
    })
  })
}
