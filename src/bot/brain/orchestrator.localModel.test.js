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

function setup(provider = 'ollama') {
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
  const chat = vi.fn()
  const queued = []
  const orch = createOrchestrator({
    adapter: {
      lookupActions: [], listActions: () => ACTIONS, getActionSchema: () => z.object({}).passthrough(), getActionDescription: (n) => `do ${n}`,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'WORLD' }),
      chat, closeAnySessions: async () => {}, executeAction: async () => 'done',
    },
    config,
    reenqueue: (ev, d) => { queued.push([ev, d]) },
    onTerminalError: () => {},
  })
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
