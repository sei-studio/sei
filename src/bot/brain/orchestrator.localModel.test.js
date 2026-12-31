// 261231 (T891): the brain with a model on the player's own computer, from the
// join to the answer, with the real Ollama provider and a stand-in Ollama.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { ConfigSchema } from '../config.js'
import { applyLlmInit } from '../llmInit.js'
import { clearOllamaSessions, setOllamaNoticeSink } from './llm/ollamaSession.js'
import { STEPS_LEFT_OUT } from './llm/ollamaTrim.js'
import { fakeOllama } from './llm/__fixtures__/fakeOllama.js'
import { sessionActionStats } from './actionStats.js'

const realSetTimeout = globalThis.setTimeout
const realTick = (ms = 1) => new Promise((r) => realSetTimeout(r, ms))
const ACTIONS = ['follow', 'goTo', 'gather']
const MODEL = 'qwen3:8b'

let notices
let samples
const say = (text) => ({ content: '', tool_calls: [{ function: { name: 'say', arguments: { text } } }] })
const facts = () => sessionActionStats.snapshot().ollama ?? {}

function setup(provider = 'ollama', { inWorld = true, result = 'done' } = {}) {
  _setTickIntervalForTests(10_000_000)
  const raw = {
    player_username: 'Steve', realistic_typing: false,
    persona: { name: 'Rin', expanded: 'A sharp little companion.' },
    anthropic: { api_key: 'sk' },
    adapter: { kind: 'minecraft', minecraft: { host: '127.0.0.1', port: 25565, auth: 'offline', username: 'Rin' } },
    memory: { memory_md_path: path.join(os.tmpdir(), `sei-local-model-${process.pid}-${Math.random()}.md`) },
  }
  const llm = provider === 'ollama' ? { provider, model: MODEL, base_url: 'http://localhost:11434' } : { provider, model: 'gpt-5-mini', api_key: 'sk' }
  const config = ConfigSchema.parse(applyLlmInit(raw, llm, 'sk'))
  config.llm.rate_limit_per_min = 1000 // the stand-in answers in no time
  const chat = vi.fn()
  const queued = []
  const orch = createOrchestrator({
    adapter: {
      lookupActions: [], listActions: () => ACTIONS, getActionSchema: () => z.object({}).passthrough(), getActionDescription: (n) => `do ${n}`,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'WORLD' }),
      chat, closeAnySessions: async () => {}, executeAction: async () => result,
    },
    config,
    reenqueue: (ev, d) => { queued.push([ev, d]) },
    onTerminalError: () => {},
  })
  if (inWorld) orch.startLocalModel()
  let busy = false
  const pump = async () => {
    if (busy) return
    busy = true
    while (queued.length) { const [ev, d] = queued.shift(); if (ev !== 'sei:loop_terminal') await orch.handleDispatch(ev, d) }
    busy = false
  }
  const run = async (ms) => { for (let t = 0; t < ms; t += 250) { await vi.advanceTimersByTimeAsync(250); void pump(); await realTick() } }
  /** Say a line and wait (in real time: the memory files are read) until the model has been asked. */
  const line = async (text, { asked = true } = {}) => {
    orch.recordIncomingChat('Steve', text)
    sessionActionStats.notePlayerChat?.({ text })
    const before = ollama.chats.length
    void orch.handleDispatch('sei:chat_received', { text, username: 'Steve', playerSpoke: true, ts: Date.now() })
    for (let i = 0; asked && ollama.chats.length === before && i < 3000; i += 1) { await vi.advanceTimersByTimeAsync(1); await realTick() }
  }
  return { orch, run, line, said: () => chat.mock.calls.map((c) => c[0]) }
}

let ollama
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  clearOllamaSessions()
  sessionActionStats._reset()
  notices = []
  samples = []
  setOllamaNoticeSink((n) => notices.push(n))
  sessionActionStats.setReplySink?.((s) => samples.push(s))
  ollama = fakeOllama({ [MODEL]: {} })
  ollama.reply = say('hey you')
  vi.stubGlobal('fetch', ollama.fetch)
})
afterEach(() => {
  setOllamaNoticeSink(null)
  sessionActionStats.setReplySink?.(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a model on the player\'s computer joins a game', () => {
  it('is loaded and has read the fixed prompt before the first line, with exactly the prompt a turn sends', async () => {
    const t = setup()
    await t.run(10_000)
    expect(ollama.chats).toHaveLength(1)
    await t.line('hi rin')
    await t.run(5000)
    expect(t.said()[0]).toBe('hey you')
    const [warm, first] = ollama.chats
    expect(first.messages[0]).toEqual(warm.messages[0])
    expect(first.tools).toEqual(warm.tools)
    expect(first.options.num_ctx).toBe(warm.options.num_ctx)
    expect(ollama.loads).toHaveLength(1)
    expect(notices).toEqual([])
  })

  it('an answer after 26 s still reaches the player, and is counted as late', async () => {
    const t = setup()
    await t.run(10_000)
    ollama.slowMs = 26_000
    await t.line('what are you up to')
    await t.run(24_000)
    expect(t.said()).toEqual([])
    await t.run(4000)
    expect(t.said()[0]).toBe('hey you')
    expect(facts().late_replies).toBe(1)
    expect(facts().unfinished).toBeUndefined()
    expect(notices).toEqual([])
  })

  it('no answer after 45 s: the player is told once, and the answer still comes', async () => {
    const t = setup()
    await t.run(10_000)
    ollama.slowMs = 80_000
    await t.line('what are you up to')
    await t.run(44_000)
    expect(notices).toEqual([])
    await t.run(2000)
    expect(notices).toEqual([{ type: 'ollama-notice', reason: 'unfinished', model: MODEL, base_url: 'http://localhost:11434' }])
    await t.run(40_000)
    expect(t.said()[0]).toBe('hey you')
    await t.line('and now')
    await t.run(60_000)
    expect(notices).toHaveLength(1)
  })

  it('leaving while the model loads: the load is cancelled and nothing is told', async () => {
    ollama = fakeOllama({ [MODEL]: { loadMs: 60_000 } })
    vi.stubGlobal('fetch', ollama.fetch)
    const t = setup()
    await t.run(5000)
    await t.line('hi', { asked: false })
    await t.run(1000)
    t.orch.abortActive()
    t.orch.leaveLocalModel()
    await t.run(120_000)
    expect(ollama.cancelled).toBe(1)
    expect(ollama.loads).toHaveLength(1)
    expect(notices).toEqual([])
    expect(facts().warmup).toBe('cancelled')
  })

  it('switching to Sei in the middle: the warm-up stops and the slow model is not talked about', async () => {
    ollama = fakeOllama({ [MODEL]: { readTps: 20 } })
    vi.stubGlobal('fetch', ollama.fetch)
    const t = setup()
    await t.run(20_000)
    t.orch.setBackend({ cloudMode: { baseURL: 'http://localhost:9', authToken: 'jwt' } })
    await t.run(400_000)
    expect(ollama.cancelled).toBe(1)
    expect(ollama.chats).toHaveLength(1)
    expect(notices).toEqual([])
  })

  it('nothing is loaded before she is in the world: the join comes first', async () => {
    const t = setup('ollama', { inWorld: false })
    // Another model picked while she is still joining does not start it either.
    t.orch.setBackend({ api_key: '', llm: { provider: 'ollama', model: MODEL, base_url: 'http://localhost:11434' } })
    await t.run(20_000)
    expect(ollama.chats).toEqual([])
    t.orch.startLocalModel()
    t.orch.startLocalModel() // every respawn
    await t.run(10_000)
    expect(ollama.chats).toHaveLength(1)
    expect(facts().warmup).toBe('ok')
  })

  it('a slow disk: she says the model is still loading, not that it did not answer', async () => {
    ollama = fakeOllama({ [MODEL]: { loadMs: 75_000 } })
    ollama.reply = say('hey you')
    vi.stubGlobal('fetch', ollama.fetch)
    const t = setup()
    await t.run(1000)
    await t.line('hi rin', { asked: false })
    await t.run(60_000)
    expect(notices.map((n) => n.reason)).toEqual(['loading'])
    await t.run(30_000)
    expect(t.said()[0]).toBe('hey you')
    expect(notices.map((n) => n.reason)).toEqual(['loading', 'answered'])
    expect(facts().unfinished).toBeUndefined()
  })

  it('a line that waits for the warm-up when the player switches to Sei goes to Sei, not to Ollama', async () => {
    ollama = fakeOllama({ [MODEL]: { loadMs: 50_000 } })
    const sei = []
    vi.stubGlobal('fetch', async (url, init) => {
      if (!String(url).startsWith('http://localhost:9/')) return ollama.fetch(url, init)
      sei.push(String(init.body))
      return new Response('{}', { status: 503 })
    })
    const t = setup()
    await t.run(1000)
    await t.line('hi rin', { asked: false })
    await t.run(1000)
    t.orch.setBackend({ cloudMode: { baseURL: 'http://localhost:9', authToken: 'jwt' } })
    await t.run(60_000)
    expect(ollama.chats).toHaveLength(1)
    expect(sei.length).toBeGreaterThan(0)
    expect(sei[0]).toContain('hi rin')
  })

  it('a long job: after 60 actions she still answers, knows her orders and what she was asked for', async () => {
    ollama = fakeOllama({ [MODEL]: { max: 32_768 } })
    let acts = 0
    ollama.reply = (body) => {
      if (body.options.num_predict < 100) return { content: 'hi' }
      if (JSON.stringify(body.messages).includes('how far are you now')) return say('nearly done')
      acts += 1
      return { content: '', tool_calls: [{ function: { name: 'gather', arguments: { block: `log_${acts % 7}`, count: acts } } }] }
    }
    vi.stubGlobal('fetch', ollama.fetch)
    // About 700 tokens an action: 60 of them are more than the model can hold.
    const t = setup('ollama', { result: `got some. ${'She stands between two trees at the river. '.repeat(70)}` })
    await t.run(10_000)
    await t.line('get me sixty logs please')
    for (let i = 0; i < 400 && acts < 60; i++) await t.run(1000)
    expect(acts).toBeGreaterThanOrEqual(60)
    expect(t.said()).toEqual([])
    await t.line('how far are you now')
    await t.run(10_000)
    expect(t.said()).toEqual(['nearly done'])
    const last = ollama.chats.at(-1)
    expect(last.messages[0]).toEqual(ollama.chats[0].messages[0])
    expect(last.tools).toEqual(ollama.chats[0].tools)
    const sent = JSON.stringify(last.messages)
    expect(sent).toContain('get me sixty logs please')
    expect(sent).toContain('how far are you now')
    expect(sent).toContain(STEPS_LEFT_OUT)
    expect(ollama.cut).toBe(0)
    expect(ollama.loads.length).toBeLessThanOrEqual(2)
    expect(notices).toEqual([])
  }, 60_000)

  it('a long job does not make her say hello or answer again once her words are left out', async () => {
    ollama = fakeOllama({ [MODEL]: { max: 32_768 } })
    let acts = 0
    let hellos = 0
    let counts = 0
    // Does what the prompt says: speaks whenever it sees no answer of its own, in new words each time.
    ollama.reply = (body) => {
      if (body.options.num_predict < 100) return { content: 'hi' }
      const seen = JSON.stringify(body.messages)
      const calls = []
      if (!/hey, on it \d/.test(seen)) calls.push({ function: { name: 'say', arguments: { text: `hey, on it ${++hellos}` } } })
      else if (seen.includes('how many so far') && !/got \d+ of them/.test(seen)) calls.push({ function: { name: 'say', arguments: { text: `got ${++counts} of them` } } })
      acts += 1
      calls.push({ function: { name: 'gather', arguments: { block: `log_${acts % 7}`, count: acts } } })
      return { content: '', tool_calls: calls }
    }
    vi.stubGlobal('fetch', ollama.fetch)
    const t = setup('ollama', { result: `got some. ${'She stands between two trees at the river. '.repeat(70)}` })
    await t.run(10_000)
    await t.line('get me sixty logs please')
    for (let i = 0; i < 400 && acts < 40; i++) await t.run(1000)
    await t.line('how many so far')
    for (let i = 0; i < 800 && acts < 120; i++) await t.run(1000)
    expect(acts).toBeGreaterThanOrEqual(120)
    expect(JSON.stringify(ollama.chats.at(-1).messages)).toContain(STEPS_LEFT_OUT)
    expect(t.said()).toEqual(['hey, on it 1', 'got 1 of them'])
    expect(notices).toEqual([])
  }, 90_000)

  // What the first turn says about the talk once steps are left out, after `before` and 60 actions.
  async function longJob({ speech, during = async () => {} }) {
    ollama = fakeOllama({ [MODEL]: { max: 32_768 } })
    let acts = 0
    ollama.reply = (body) => {
      if (body.options.num_predict < 100) return { content: 'hi' }
      acts += 1
      const calls = [{ function: { name: 'gather', arguments: { block: `log_${acts % 7}`, count: acts } } }]
      for (const text of speech(acts)) calls.unshift({ function: { name: 'say', arguments: { text } } })
      return { content: '', tool_calls: calls }
    }
    vi.stubGlobal('fetch', ollama.fetch)
    const t = setup('ollama', { result: `got some. ${'She stands between two trees at the river. '.repeat(70)}` })
    await t.run(10_000)
    await t.line('get me sixty logs please')
    await during(t, () => acts)
    for (let i = 0; i < 400 && acts < 60; i++) await t.run(1000)
    const first = JSON.stringify(ollama.chats.at(-1).messages[1])
    expect(first).toContain(STEPS_LEFT_OUT)
    return { t, first }
  }

  it('a say() of which nothing was sent does not count as said', async () => {
    const { t, first } = await longJob({ speech: (n) => (n === 1 ? ['(silence)'] : []) })
    expect(t.said()).toEqual([])
    expect(first).not.toContain('already greeted')
  }, 60_000)

  it('of two say() in one turn only the one that was sent counts as said', async () => {
    const { t, first } = await longJob({ speech: (n) => (n === 1 ? ['second one', 'on it'] : []) })
    expect(t.said()).toEqual(['on it'])
    expect(first).toContain('you: on it')
    expect(first).not.toContain('second one')
  }, 60_000)

  it('the prompt Sei writes when a call connects is not listed as the player\'s words', async () => {
    const greeting = '[A voice call with the player just connected. Say hello.]'
    const { first } = await longJob({
      speech: (n) => (n % 5 === 0 ? [`line ${n}`] : []),
      during: async (t, acts) => {
        for (let i = 0; i < 100 && acts() < 6; i++) await t.run(1000)
        void t.orch.handleDispatch('sei:chat_received', { username: 'sei', text: greeting, message: greeting, addressed: true, playerSpoke: true, seiChat: true, ownPrompt: true })
        await t.run(1000)
        await t.line('and some birch')
      },
    })
    expect(first).toContain('and some birch')
    expect(first).not.toContain('A voice call with')
  }, 60_000)

  it('a model too small for the game: the line gets one notice and is not tried again', async () => {
    ollama = fakeOllama({ [MODEL]: { max: 4096 } })
    vi.stubGlobal('fetch', ollama.fetch)
    const t = setup()
    await t.run(5000)
    const before = ollama.chats.length
    await t.line('hi rin', { asked: false })
    await t.run(120_000)
    expect(ollama.chats.length).toBe(before)
    expect(notices.map((n) => n.reason)).toEqual(['too_small'])
    expect(facts().ctx_over).toBe(1)
  })

  it('switching to Ollama in the middle warms that model up', async () => {
    const t = setup('openai')
    await t.run(1000)
    expect(ollama.chats).toEqual([])
    t.orch.setBackend({ api_key: '', llm: { provider: 'ollama', model: MODEL, base_url: 'http://localhost:11434' } })
    await t.run(10_000)
    expect(ollama.chats).toHaveLength(1)
    expect(facts().warmup).toBe('ok')
  })
})

it('any other provider: no request at the join, nothing measured', async () => {
  const seen = []
  vi.stubGlobal('fetch', async (url) => { seen.push(String(url)); throw new Error('offline') })
  const t = setup('openai')
  await t.run(60_000)
  expect(seen).toEqual([])
  expect(facts()).toEqual({})
})
