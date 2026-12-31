/**
 * A stand-in Ollama for tests (261231, T891), as a `fetchImpl`. It behaves like
 * the real 0.40.2 where the game depends on it (checked against that version):
 *
 *   - loads a model on first use and again for every other num_ctx; a request
 *     cancelled while it loads throws the load away
 *   - reads only what differs from the last prompt, and reports it
 *   - a prompt longer than the context: 400 with `truncate: false`, else it is
 *     cut and answered as if nothing happened
 *   - one request at a time per model
 *   - `points`: like Qwen3.5 (checked with 0.8b), a prompt is reused only up to
 *     a saved point, 512 tokens before the end of an earlier prompt
 *
 * Delays are timers, so fake timers drive them.
 *
 * @param {Record<string, {max?: number, readTps?: number, writeTps?: number, loadMs?: number, scale?: number, vram?: number, points?: boolean}>} models
 *   scale = how many times our estimate it really counts
 * @param {object} [o]
 * @param {boolean} [o.old]   no cached count, no `truncate`, no context_length, no /api/version
 * @param {boolean} [o.down]  nothing answers
 * @param {boolean} [o.hang]  /api/chat never answers (the model stays loaded)
 * `reply` (on what comes back) is what it answers, or a function of the request.
 * @param {number} [o.slowMs]  each answer takes this long, whatever its timings say
 */
import { estimateOllamaPromptTokens } from '../ollamaContext.js'

export function fakeOllama(models, o = {}) {
  const state = { ...o, chats: [], loads: [], cancelled: 0, loaded: new Map(), cut: 0, reply: { content: 'hi' } }
  const last = new Map()
  const busy = new Map()

  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) })
  const wait = (ms, signal) => new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(t); state.cancelled += 1; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
    if (signal?.aborted) { state.cancelled += 1; return reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) }
    const t = ms === Infinity ? null : setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })

  async function chat(body, signal) {
    const m = { max: 40_960, readTps: 4000, writeTps: 60, loadMs: 3000, scale: 1, vram: 1, ...models[body.model] }
    if (!models[body.model]) return json({ error: `model '${body.model}' not found, try pulling it first` }, 404)
    const ctx = Math.min(body.options.num_ctx, m.max)
    let loadMs = 5
    if (state.loaded.get(body.model) !== ctx) {
      loadMs = m.loadMs
      state.loaded.delete(body.model)
      last.delete(body.model)
      state.loads.push({ model: body.model, ctx })
      await wait(loadMs, signal)
      state.loaded.set(body.model, ctx)
    }
    if (state.hang) await wait(Infinity, signal)
    let tokens = Math.ceil(estimateOllamaPromptTokens(body) * m.scale)
    if (tokens >= ctx) {
      if (body.truncate === false && !state.old) {
        const message = `request (${tokens} tokens) exceeds the available context size (${ctx} tokens), try increasing it`
        return json({ error: JSON.stringify({ error: { code: 400, message, type: 'exceed_context_size_error', n_prompt_tokens: tokens, n_ctx: ctx } }) }, 400)
      }
      state.cut += 1
      tokens = Math.floor(ctx / 2)
    }
    const text = JSON.stringify([body.messages[0], body.tools ?? [], body.messages.slice(1)])
    const before = last.get(body.model) ?? ''
    let same = 0
    if (m.points) {
      const saved = Array.isArray(before) ? before : []
      same = Math.max(0, ...saved.filter((s) => text.startsWith(s)).map((s) => s.length))
      last.set(body.model, [...saved, text.slice(0, Math.max(0, Math.floor(text.length * (1 - 512 / tokens))))])
    } else {
      while (same < before.length && before[same] === text[same]) same += 1
      last.set(body.model, text)
    }
    const cached = Math.floor((tokens * same) / text.length)
    const readMs = ((tokens - cached) / m.readTps) * 1000 + 20
    const out = Math.min(body.options.num_predict, 40)
    const writeMs = (out / m.writeTps) * 1000
    await wait(state.slowMs ?? readMs + writeMs, signal)
    return json({
      message: { role: 'assistant', content: '', ...(typeof state.reply === 'function' ? state.reply(body) : state.reply) },
      done_reason: 'stop',
      load_duration: loadMs * 1e6,
      prompt_eval_count: tokens,
      ...(state.old ? {} : { prompt_eval_cached_count: cached }),
      prompt_eval_duration: readMs * 1e6,
      eval_count: out,
      eval_duration: writeMs * 1e6,
    })
  }

  state.fetch = async (url, init = {}) => {
    if (state.down) throw Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED') })
    const path = new URL(url).pathname
    if (path === '/api/version') return state.old ? json({}, 404) : json({ version: '0.40.2' })
    if (path === '/api/show') {
      const m = models[JSON.parse(init.body).model]
      return m ? json({ capabilities: ['completion', 'tools'], model_info: { 'general.architecture': 'x', 'x.context_length': m.max ?? 40_960 } }) : json({}, 404)
    }
    if (path === '/api/ps') {
      return json({
        models: [...state.loaded].map(([model, ctx]) => ({
          model,
          size: 6e9,
          size_vram: 6e9 * (models[model].vram ?? 1),
          details: { parameter_size: '8.0B' },
          ...(state.old ? {} : { context_length: ctx }),
        })),
      })
    }
    const body = JSON.parse(init.body)
    state.chats.push(body)
    const turn = (busy.get(body.model) ?? Promise.resolve()).then(() => chat(body, init.signal))
    busy.set(body.model, turn.catch(() => {}))
    return turn
  }
  return state
}
