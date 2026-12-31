// 261231 (T891): own-computer models in a game. One context size per session,
// the warm-up before the first line, and telling a slow model from a fast one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createOllamaProvider, OLLAMA_PROMPT_TOO_LONG } from './ollamaProvider.js'
import { clearOllamaSessions, setOllamaNoticeSink, sessionNumCtx, ollamaSession, isOllamaCloudModel, turnEstimateMs, speeds, SLOW_TURN_MS, TURN_ROOM_TOKENS, WARMUP_LIMIT_MS, WARMUP_WAIT_MS } from './ollamaSession.js'
import { fakeOllama } from './__fixtures__/fakeOllama.js'
import { sessionActionStats } from '../actionStats.js'

const URL = 'http://localhost:11434'
const words = (tokens) => 'word '.repeat(Math.round((tokens * 4.1) / 5))
/** The size of a real Minecraft prompt: 6,000 system, 7,000 tools. */
const SYSTEM = [{ type: 'text', text: `You are Rin.\n${words(6000)}` }]
const TOOLS = [{ name: 'say', description: words(7000), input_schema: { type: 'object', properties: {} } }]
const prompt = () => ({ systemBlocks: SYSTEM, tools: TOOLS })
const turn = (tokens, extra = {}) => ({ systemBlocks: SYSTEM, tools: TOOLS, messages: [{ role: 'user', content: words(tokens) }], maxTokens: 1024, localTurn: { state: { cut: 0, lines: [{ at: 0, text: 'player: hi' }] }, judge: true }, ...extra })
/** Every line brings other text, so all of it is new. */
const line = (n, tokens = 2300) => turn(1, { messages: [{ role: 'user', content: `${n} ${words(tokens)}` }] })

let notices
const provider = (ollama, model = 'qwen3:8b') =>
  createOllamaProvider({ anthropic: { timeout_ms: 12_000 }, llm: { provider: 'ollama', providers: { ollama: { base_url: URL, model } } } }, { fetchImpl: ollama.fetch })
const facts = () => sessionActionStats.snapshot().ollama ?? {}
/** Run a promise while the fake timers move. */
async function done(p, ms = 400_000) {
  let out
  const end = Promise.resolve(p).then((v) => { out = { v } }, (e) => { out = { e } })
  for (let t = 0; t < ms && !out; t += 500) await vi.advanceTimersByTimeAsync(500)
  await Promise.race([end, Promise.resolve()])
  if (!out) throw new Error('still running')
  if (out.e) throw out.e
  return out.v
}

beforeEach(() => {
  vi.useFakeTimers()
  clearOllamaSessions()
  sessionActionStats._reset()
  notices = []
  setOllamaNoticeSink((n) => notices.push(n))
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  setOllamaNoticeSink(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('one context size for the session', () => {
  it('holds a whole session at one size: turns of 3,000 to 6,500 tokens load the model once', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} })
    const p = provider(ollama)
    for (const n of [3000, 6500, 1200, 4000, 1200, 1200, 1200, 1200, 1200, 6500]) await done(p.call(turn(n)))
    expect(ollama.loads).toHaveLength(1)
    expect(new Set(ollama.chats.map((c) => c.options.num_ctx)).size).toBe(1)
    expect(ollama.cut).toBe(0)
    expect(facts()).toMatchObject({ num_ctx: ollama.loads[0].ctx })
    expect(facts().ctx_grows).toBeUndefined()
  })

  it('a bigger one left over from an earlier session, partly outside graphics memory: the new session starts at its own size', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { vram: 0.7 } })
    ollama.loaded.set('qwen3:8b', 36_864)
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(60_000)
    for (const n of [3000, 1200, 6000]) await done(p.call(turn(n)))
    expect(ollama.loads).toHaveLength(1)
    expect(ollama.loads[0].ctx).toBeLessThan(28_000)
  })

  it.each([['all in graphics memory', 1], ['on the processor alone', 0]])('a bigger one left over, %s: kept, a reload gains nothing', async (_name, vram) => {
    const ollama = fakeOllama({ 'qwen3:8b': { vram } })
    ollama.loaded.set('qwen3:8b', 36_864)
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(290_000)
    await done(p.call(turn(3000)))
    expect(ollama.loads).toEqual([])
  })

  it('grows once when a turn needs more, not past 32,768, and is back at its own size at the next load', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} })
    const p = provider(ollama)
    for (const n of [3000, 11_000, 11_500, 12_500, 1000]) await done(p.call(turn(n)))
    expect(ollama.loads.map((l) => l.ctx)).toEqual([24_576, 32_768])
    expect(ollama.cut).toBe(0)
    expect(facts().ctx_grows).toBe(1)
    ollama.loaded.clear()
    await done(p.call(turn(3000)))
    expect(ollama.loads.at(-1).ctx).toBe(24_576)
  })

  it('uses a bigger one that is already loaded instead of loading again', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { max: 131_072 } })
    ollama.loaded.set('qwen3:8b', 65_536)
    await done(provider(ollama).call(turn(3000)))
    expect(ollama.loads).toEqual([])
    expect(ollama.chats[0].options.num_ctx).toBe(65_536)
  })

  it('a prompt Ollama counts higher than we do is asked again bigger, not cut', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { scale: 1.6, max: 131_072 } })
    const p = provider(ollama)
    const out = await done(p.call(turn(6000)))
    expect(out.text).toBe('hi')
    expect(ollama.cut).toBe(0)
    expect(ollama.chats.map((c) => c.truncate)).toEqual([false, false])
    // It is remembered: the next turn fits at once.
    await done(p.call(turn(6000)))
    expect(ollama.chats).toHaveLength(3)
  })

  it('a prompt that cannot fit is an error with its own code, never a cut one', async () => {
    const ollama = fakeOllama({ 'llama3:8b': { max: 24_576 } })
    const p = provider(ollama, 'llama3:8b')
    await p.visionReady
    await expect(done(p.call(turn(12_000)))).rejects.toMatchObject({ code: OLLAMA_PROMPT_TOO_LONG })
    // Only the fixed part, for Ollama's own count of it.
    expect(ollama.chats.map((c) => c.options.num_predict)).toEqual([1])
    expect(facts().ctx_over).toBe(1)
    // Her answer to a line ended there: said once.
    expect(notices.map((n) => n.reason)).toEqual(['too_small'])
    await expect(done(p.call(turn(12_000)))).rejects.toMatchObject({ code: OLLAMA_PROMPT_TOO_LONG })
    expect(notices).toHaveLength(1)
    expect((await done(p.call(turn(3000)))).text).toBe('hi')
  })

  it('a model that cannot hold a game at all is told once', async () => {
    const ollama = fakeOllama({ 'llama3:8b': { max: 8192 } })
    const p = provider(ollama, 'llama3:8b')
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(done(p.call(turn(3000)))).rejects.toMatchObject({ code: OLLAMA_PROMPT_TOO_LONG })
    // Ollama was asked for its own count first, and only that.
    expect(ollama.chats).toHaveLength(1)
    expect(notices.map((n) => n.reason)).toEqual(['too_small'])
    expect(facts().warmup).toBe('too_small')
  })

  it.each([['with', true], ['without', false]])('a prompt we count double (Russian, Japanese) is not called too long, %s a warm-up', async (_name, warm) => {
    const ollama = fakeOllama({ 'llama3:8b': { max: 16_384, scale: 0.5 } })
    const p = provider(ollama, 'llama3:8b')
    if (warm) p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect((await done(p.call(turn(3000)))).text).toBe('hi')
    expect((await done(p.call(turn(6000)))).text).toBe('hi')
    expect(notices).toEqual([])
    expect(new Set(ollama.loads.map((l) => l.ctx))).toEqual(new Set([16_384]))
  })

  // A lot of knowledge in Russian: 62,000 tokens by our count, 25,000 really.
  const russian = () => turn(3000, { systemBlocks: [{ type: 'text', text: words(55_000) }] })
  it('asks for the real count at a normal size, not at the most the model can hold', async () => {
    const ollama = fakeOllama({ 'llama3:8b': { max: 131_072, scale: 0.4 } })
    const p = provider(ollama, 'llama3:8b')
    await p.visionReady
    expect((await done(p.call(russian()))).text).toBe('hi')
    expect(ollama.chats.map((c) => c.options.num_predict)).toEqual([1, 1024])
    expect(ollama.loads.map((l) => l.ctx)).toEqual([32_768])
    expect(notices).toEqual([])
  })

  it('the question for the real count ends with the time a call has, and is asked again', async () => {
    const ollama = fakeOllama({ 'llama3:8b': { max: 131_072, scale: 0.4 } }, { hang: true })
    const p = provider(ollama, 'llama3:8b')
    await p.visionReady
    await expect(done(p.call(russian()))).rejects.toMatchObject({ isTimeout: true })
    expect(notices).toEqual([])
    ollama.hang = false
    expect((await done(p.call(russian()))).text).toBe('hi')
  })

  it('an old Ollama, whose count may be of a cut prompt, does not lower ours', async () => {
    const ollama = fakeOllama({ 'llama3:8b': { max: 8192 } }, { old: true })
    const p = provider(ollama, 'llama3:8b')
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(notices.map((n) => n.reason)).toEqual(['too_small'])
    await expect(done(p.call(turn(3000)))).rejects.toMatchObject({ code: OLLAMA_PROMPT_TOO_LONG })
  })

  it('a long job: the oldest steps are left out, in a few big pieces, and every request goes through', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { max: 32_768 } })
    const p = provider(ollama)
    const state = { cut: 0, lines: [{ at: 0, text: 'Alex: get 60 logs' }] }
    const messages = [{ role: 'user', content: [{ type: 'text', text: `Alex: get 60 logs. ${words(3500)}` }] }]
    const cuts = new Set()
    for (let i = 0; i < 60; i++) {
      messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'gather', input: { n: i } }] })
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `step ${i} ${words(500)}` }] })
      await done(p.call({ ...turn(1), messages, localTurn: { state, judge: true } }))
      cuts.add(state.cut)
      const sent = JSON.stringify(ollama.chats.at(-1).messages)
      expect(sent).toContain('get 60 logs')
      expect(sent).toContain(`step ${i} `)
    }
    expect(ollama.cut).toBe(0)
    expect(cuts.size).toBeLessThan(7)
    expect(ollama.loads.length).toBeLessThanOrEqual(2)
    expect(notices).toEqual([])
  })

  it('an Ollama that does not report the loaded context keeps the size we sent', () => {
    const s = ollamaSession(URL, 'm')
    const ask = (promptTokens) => sessionNumCtx(s, { fixedTokens: 13_000, promptTokens, maxTokens: 1024, turn: true, probe: { kind: 'unknown' } }).numCtx
    const first = ask(16_000)
    expect(first).toBeGreaterThanOrEqual(13_000 + TURN_ROOM_TOKENS + 1024)
    expect([ask(14_000), ask(19_000), ask(14_000)]).toEqual([first, first, first])
  })
})

describe('warm-up', () => {
  it('loads the model at the size the game then uses, and the first line only reads what is new', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ollama.loads).toHaveLength(1)
    const out = await done(p.call(turn(3000)))
    expect(ollama.loads).toHaveLength(1)
    expect(out.localNumbers.load_ms).toBeLessThan(100)
    expect(out.localNumbers.cached_tokens).toBeGreaterThan(12_000)
    expect(notices).toEqual([])
    expect(facts()).toMatchObject({ warmup: 'ok', slow: 'no', version: '0.40.2', vram_pct: 100, model_mb: 6000, params_m: 8000, load_ms: 3000 })
  })

  it('a line during the warm-up waits for it and does not cancel the load', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { loadMs: 25_000 } })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(2000)
    // Three lines in a row: each cuts the turn before it.
    for (let i = 0; i < 3; i++) {
      const c = new AbortController()
      const cut = p.call(turn(3000, { signal: c.signal })).catch((e) => e.name)
      await vi.advanceTimersByTimeAsync(1000)
      c.abort()
      expect(await cut).toBe('AbortError')
    }
    expect((await done(p.call(turn(3000)))).text).toBe('hi')
    expect(ollama.loads).toHaveLength(1)
    expect(ollama.cancelled).toBe(0)
  })

  it('a warm-up that hangs holds a line back for a minute at most and ends by itself', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} }, { hang: true })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(5000)
    p.call(turn(3000)).catch(() => {})
    await vi.advanceTimersByTimeAsync(WARMUP_WAIT_MS - 6000)
    expect(ollama.chats).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(ollama.chats).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(WARMUP_LIMIT_MS)
    expect(facts().warmup).toBe('timeout')
  })

  it('a second brain on the same model does not warm it again (a rejoin)', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} })
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ollama.chats).toHaveLength(1)
  })

  it('a rejoin after Ollama unloaded the model warms it up again', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} })
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    ollama.loaded.clear()
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ollama.loads).toHaveLength(2)
  })

  it('a call that was already cut does not wait for it', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { loadMs: 50_000 } })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(1000)
    const c = new AbortController()
    c.abort()
    const how = vi.fn()
    p.call(turn(3000, { signal: c.signal })).catch((e) => how(e.name))
    await vi.advanceTimersByTimeAsync(10)
    expect(how).toHaveBeenCalledWith('AbortError')
  })

  it('switched away during it: a line that was waiting is not sent to Ollama', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { loadMs: 50_000 } })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(1000)
    const how = vi.fn()
    p.call(turn(3000)).then(() => how('answered'), (e) => how(e.name))
    await vi.advanceTimersByTimeAsync(1000)
    p.dispose()
    await vi.advanceTimersByTimeAsync(100_000)
    expect(how).toHaveBeenCalledWith('AbortError')
    expect(ollama.chats).toHaveLength(1)
  })

  it('a model on Ollama\'s own servers is not warmed up: every call uses up the player\'s allowance', async () => {
    const ollama = fakeOllama({ 'gpt-oss:120b-cloud': {} })
    provider(ollama, 'gpt-oss:120b-cloud').warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ollama.chats).toEqual([])
    expect(['gpt-oss:120b-cloud', 'glm-4.6:cloud', 'qwen3:8b', 'cloudy:7b'].map(isOllamaCloudModel)).toEqual([true, true, false, false])
  })

  it('leaving the game cancels it, and nothing is told', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { readTps: 40 } })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(30_000)
    p.dispose()
    await vi.advanceTimersByTimeAsync(WARMUP_LIMIT_MS)
    expect(ollama.cancelled).toBe(1)
    expect(facts().warmup).toBe('cancelled')
    expect(notices).toEqual([])
  })

  it('Ollama not running: no notice about speed, and the call says so itself', async () => {
    const p = provider(fakeOllama({}, { down: true }))
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(5000)
    expect(facts().warmup).toBe('error')
    await expect(done(p.call(turn(3000)))).rejects.toMatchObject({ code: 'OLLAMA_UNREACHABLE' })
    expect(notices).toEqual([])
  })

  it('an old Ollama: missing numbers are left out, never 0, and nothing breaks', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {} }, { old: true })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    const out = await done(p.call(turn(3000)))
    expect(out.localNumbers).not.toHaveProperty('cached_tokens')
    expect(facts()).not.toHaveProperty('version')
    expect(facts().warmup).toBe('ok')
    expect(ollama.loads).toHaveLength(1)
    expect(ollama.cut).toBe(0)
  })

  it('two companions with different models: each has its own size and verdict', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': {}, 'big:70b': { readTps: 50, writeTps: 2 } })
    const a = provider(ollama)
    const b = provider(ollama, 'big:70b')
    a.warmUp(prompt)
    b.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(290_000)
    await done(a.call(turn(3000)))
    await done(b.call(line(1)))
    expect(ollama.loads.map((l) => l.model).sort()).toEqual(['big:70b', 'qwen3:8b'])
    expect(notices.map((n) => [n.reason, n.model])).toEqual([['slow', 'big:70b']])
  })
})

describe('too slow for a game', () => {
  const run = async (speed, calls = 1) => {
    const ollama = fakeOllama({ 'qwen3:8b': speed })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(299_000)
    const before = notices.length
    for (let i = 0; i < calls; i++) await done(p.call(line(i)))
    return { before, ollama, p }
  }

  it('a computer with a fast graphics card gets no warning', async () => {
    await run({ readTps: 2500, writeTps: 60 }, 3)
    expect(notices).toEqual([])
    expect(facts().slow).toBe('no')
  })

  it('a model partly on the graphics card (about 20 s an answer) gets no warning', async () => {
    await run({ readTps: 200, writeTps: 15, vram: 0.6 }, 3)
    expect(facts().turn_est_ms).toBeGreaterThan(14_000)
    expect(facts().turn_est_ms).toBeLessThan(SLOW_TURN_MS)
    expect(facts().vram_pct).toBe(60)
    expect(notices).toEqual([])
  })

  it('a model on the processor is told once, after a second measurement', async () => {
    const { before } = await run({ readTps: 60, writeTps: 7, vram: 0 }, 4)
    expect(before).toBe(0)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ type: 'ollama-notice', reason: 'slow', model: 'qwen3:8b', base_url: URL })
    expect(notices[0].seconds).toBeGreaterThan(45)
    expect(facts().slow).toBe('yes')
  })

  it.each([[60, 7, ['slow']], [2500, 60, []]])('an old Ollama that hides what it cached: %i tokens a second read, %i written', async (readTps, writeTps, told) => {
    const ollama = fakeOllama({ 'qwen3:8b': { readTps, writeTps } }, { old: true })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(299_000)
    await done(p.call(turn(3000)))
    expect(notices.map((n) => n.reason)).toEqual(told)
  })

  it.each([[60, 7], [200, 15], [90, 8], [2500, 60]])('old and new versions of Ollama come to the same verdict: %i read, %i written', async (readTps, writeTps) => {
    const verdict = async (old) => {
      clearOllamaSessions()
      notices.length = 0
      const p = provider(fakeOllama({ 'qwen3:8b': { readTps, writeTps } }, { old }))
      p.warmUp(prompt)
      await vi.advanceTimersByTimeAsync(299_000)
      for (let i = 0; i < 3; i++) await done(p.call(line(i)))
      return [notices.map((n) => n.reason), notices[0]?.seconds]
    }
    expect(await verdict(true)).toEqual(await verdict(false))
  })

  it('a memory summary is another prompt: its time says nothing', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { readTps: 250, writeTps: 30 } })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(299_000)
    for (let i = 0; i < 3; i++) await done(p.call({ systemBlocks: [{ type: 'text', text: 'Shorten these.' }], tools: [], messages: [{ role: 'user', content: `${i} ${words(12_000)}` }], maxTokens: 1024 }))
    expect(notices).toEqual([])
  })

  it('reads fast, but reads the whole prompt again for every line: told, from real turns', async () => {
    // 400 tokens a second: 9 s for what a line adds, over 40 s for all of it.
    const lines = async (points) => {
      clearOllamaSessions()
      const ollama = fakeOllama({ 'qwen3.5:9b': { readTps: 400, writeTps: 40, points } })
      const p = provider(ollama, 'qwen3.5:9b')
      p.warmUp(() => ({ systemBlocks: [{ type: 'text', text: 'Another start.' }], tools: TOOLS }))
      await vi.advanceTimersByTimeAsync(299_000)
      expect(notices).toEqual([])
      for (const first of ['a', 'b', 'c']) await done(p.call({ ...turn(1), messages: [{ role: 'user', content: `${first} ${words(3000)}` }] }))
    }
    await lines(false)
    expect(notices).toEqual([])
    await lines(true)
    expect(notices.map((n) => n.reason)).toEqual(['slow'])
    expect(notices[0].seconds).toBeGreaterThan(35)
  })

  it('a prompt read again because Ollama had unloaded the model is not a slow model', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { readTps: 400, writeTps: 40 } })
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(299_000)
    for (let i = 0; i < 3; i++) { ollama.loaded.clear(); await done(p.call(turn(3000 + i))) }
    expect(notices).toEqual([])
  })

  it('slow only while the game was starting: no warning', async () => {
    const speed = { readTps: 60, writeTps: 5 }
    const { p } = await run(speed, 0)
    expect(facts().slow).toBe('once')
    Object.assign(speed, { readTps: 900, writeTps: 40 })
    await done(p.call(turn(3000)))
    expect(notices).toEqual([])
    expect(facts().slow).toBe('no')
  })

  it('slow loading alone is not a slow model', async () => {
    await run({ readTps: 2500, writeTps: 60, loadMs: 90_000 }, 2)
    expect(notices).toEqual([])
    expect(facts()).toMatchObject({ slow: 'no', load_ms: 90_000 })
  })

  it('the warm-up slow, then a turn that runs out of time: told', async () => {
    const { p, ollama } = await run({ readTps: 60, writeTps: 5 }, 0)
    ollama.hang = true
    await expect(done(p.call(turn(3000)))).rejects.toMatchObject({ isTimeout: true })
    expect(notices.map((n) => n.reason)).toEqual(['slow'])
  })

  it('not even read once in five minutes: told, without a number', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { readTps: 20 } })
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(WARMUP_LIMIT_MS + 1000)
    expect(notices).toEqual([{ type: 'ollama-notice', reason: 'slow', model: 'qwen3:8b', base_url: URL }])
  })

  it('still loading after five minutes says nothing about its speed', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { loadMs: 10 * 60_000 } })
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(WARMUP_LIMIT_MS + 1000)
    expect(facts().warmup).toBe('timeout')
    expect(notices).toEqual([])
  })

  it('model already loaded with this prompt read: no speed from the warm-up, two real turns decide', async () => {
    const ollama = fakeOllama({ 'qwen3:8b': { readTps: 60, writeTps: 20 } })
    provider(ollama).warmUp(prompt)
    await vi.advanceTimersByTimeAsync(299_000)
    // The next game: a new bot process, the same Ollama.
    clearOllamaSessions()
    sessionActionStats._reset()
    const p = provider(ollama)
    p.warmUp(prompt)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ollama.loads).toHaveLength(1)
    expect(facts().slow).toBe('unknown')
    await done(p.call(turn(2000)))
    expect(notices).toEqual([])
    await done(p.call({ ...turn(100), messages: [{ role: 'user', content: 'other '.repeat(1500) }] }))
    expect(notices.map((n) => n.reason)).toEqual(['slow'])
  })

  it('too few new tokens give no reading speed', () => {
    expect(speeds({ prompt_tokens: 13_000, cached_tokens: 12_990, prompt_ms: 174, output_tokens: 2, output_ms: 900 })).toEqual({ readTps: null, writeTps: null })
    expect(turnEstimateMs({ prompt_tokens: 13_000, cached_tokens: 12_990, prompt_ms: 174, output_tokens: 2, output_ms: 900 })).toBeNull()
  })
})
