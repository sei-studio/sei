// 261216 (T701): the orchestrator's hooks for the field metrics: player
// task lifecycle (setGoal / clearGoal / actions) and the held-back say()
// path, driven through the real orchestrator against sessionActionStats.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { sessionActionStats } from './actionStats.js'

afterEach(() => { vi.restoreAllMocks() })
beforeEach(() => { sessionActionStats._reset() })

function makeProvider(script) {
  let i = 0
  const calls = []
  return {
    calls,
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call(args) {
      calls.push(JSON.parse(JSON.stringify({ messages: args.messages ?? [] })))
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      return typeof r === 'function' ? r(args) : r
    },
  }
}

function makeAdapter(running) {
  return {
    listActions: () => ['gather', 'goTo'],
    getActionSchema: () => z.object({ name: z.string().optional(), count: z.number().optional(), player: z.string().optional() }),
    getActionDescription: (a) => `do ${a}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, _args, opts = {}) => {
      if (name !== 'gather') return Promise.resolve(`${name} ok`)
      return new Promise((resolve) => {
        running[name] = resolve
        opts.signal?.addEventListener?.('abort', () => resolve('aborted'), { once: true })
      })
    },
  }
}

let seq = 0
function config() {
  const tag = `${process.pid}-${Date.now()}-${seq++}`
  return {
    player_username: 'Steve',
    preferred_name: 'Steve',
    persona: { name: 'Sei', expanded: 'You are a sharp little companion.', proactiveness: 2 },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
    memory: {
      memory_md_path: path.join(os.tmpdir(), `sei-t701-mem-${tag}.md`),
      heartbeat_md_path: path.join(os.tmpdir(), `sei-t701-hb-${tag}.md`),
      iteration_cap: 30,
    },
    web: { enabled: false },
  }
}

const say = (id, text) => ({ id, name: 'say', input: { text } })
const act = (id, name, input = {}) => ({ id, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })
const lastUser = (call) => JSON.stringify(call.messages.slice(-1))
const allText = (call) => JSON.stringify(call.messages)
const line = (text) => ({ text, username: 'Steve', playerSpoke: true, ts: Date.now() })
const DRAINED = new Set(['sei:action_complete', 'sei:chat_received', 'sei:action_tick'])
const flush = () => new Promise((r) => setTimeout(r, 5))

function setup(script) {
  _setTickIntervalForTests(10_000_000)
  const running = {}
  const queue = []
  const provider = makeProvider(script)
  const orch = createOrchestrator({
    adapter: makeAdapter(running), config: config(),
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    reenqueue: (event, data) => queue.push({ event, data }),
    _anthropicOverride: provider,
  })
  const drain = async () => {
    for (let guard = 0; queue.length && guard < 20; guard++) {
      const next = queue.shift()
      if (DRAINED.has(next.event)) await orch.handleDispatch(next.event, next.data)
    }
  }
  return { orch, provider, running, drain }
}

const k = () => sessionActionStats.snapshot().counters

describe('orchestrator -> player task counters (T701)', () => {
  it('set on the line, worked by a linked gather, cleared = done', async () => {
    const { orch, running, drain } = setup([
      turn(act('g1', 'setGoal', { text: 'get Steve 8 oak logs', for_player: true }), say('s1', 'on it'), act('a1', 'gather', { name: 'oak_log', count: 8 })),
      turn(act('c1', 'clearGoal', { text: 'get Steve 8 oak logs' }), say('s2', 'done, 8 logs'), act('e1', 'end_loop')),
      turn(act('e2', 'end_loop')),
    ])
    orch.recordIncomingChat('Steve', 'get me 8 logs')
    await orch.handleDispatch('sei:chat_received', line('get me 8 logs'))
    await flush()
    expect(k()).toMatchObject({ player_tasks_set: 1, player_tasks_open_at_end: 1 })
    running.gather('gathered 8/8 oak_log')
    await flush(); await drain(); await flush()
    expect(k()).toMatchObject({ player_tasks_set: 1, player_tasks_done: 1, player_tasks_dropped: 0, player_tasks_open_at_end: 0 })
  })

  it('replaced by her own goal on her own turn: superseded, then dropped', async () => {
    const { orch, drain } = setup([
      turn(act('g1', 'setGoal', { text: 'get Steve 8 oak logs', for_player: true }), say('s1', 'sure, later'), act('e1', 'end_loop')),
      turn(act('g2', 'setGoal', { text: 'Build a furnace. Done when it is placed.' }), act('c1', 'clearGoal', { text: 'get Steve 8 oak logs' }), act('e2', 'end_loop')),
      turn(act('e3', 'end_loop')),
    ])
    orch.recordIncomingChat('Steve', 'get me 8 logs')
    await orch.handleDispatch('sei:chat_received', line('get me 8 logs'))
    await flush(); await drain(); await flush()
    await orch.handleDispatch('sei:idle', {})
    await flush(); await drain(); await flush()
    expect(k()).toMatchObject({ player_tasks_set: 1, player_tasks_superseded: 1, player_tasks_dropped: 1, player_tasks_cancelled: 0, player_tasks_done: 0 })
  })

  it('called off by the player before she started = cancelled', async () => {
    const { orch, drain } = setup([
      turn(act('g1', 'setGoal', { text: 'get Steve 8 oak logs', for_player: true }), say('s1', 'sure'), act('e1', 'end_loop')),
      turn(act('c1', 'clearGoal', { text: 'get Steve 8 oak logs' }), say('s2', 'ok, no logs'), act('e2', 'end_loop')),
      turn(act('e3', 'end_loop')),
    ])
    orch.recordIncomingChat('Steve', 'get me 8 logs')
    await orch.handleDispatch('sei:chat_received', line('get me 8 logs'))
    await flush(); await drain(); await flush()
    orch.recordIncomingChat('Steve', 'actually nvm')
    await orch.handleDispatch('sei:chat_received', line('actually nvm'))
    await flush(); await drain(); await flush()
    expect(k()).toMatchObject({ player_tasks_set: 1, player_tasks_cancelled: 1, player_tasks_dropped: 0 })
  })

  it('setting the same task again is not a second task', async () => {
    const { orch, drain } = setup([
      turn(act('g1', 'setGoal', { text: 'get Steve 8 oak logs', for_player: true }), say('s1', 'sure'), act('e1', 'end_loop')),
      turn(act('g2', 'setGoal', { text: 'get Steve 8 oak logs', for_player: true }), say('s2', 'still on it'), act('e2', 'end_loop')),
      turn(act('e3', 'end_loop')),
    ])
    for (const t of ['get me 8 logs', 'logs pls']) {
      orch.recordIncomingChat('Steve', t)
      await orch.handleDispatch('sei:chat_received', line(t))
      await flush(); await drain(); await flush()
    }
    expect(k()).toMatchObject({ player_tasks_set: 1, player_tasks_open_at_end: 1 })
  })
})

describe('orchestrator -> held-back say() is not a strict reply (T701)', () => {
  it('a say() held back on her idle turn (repeat / idle floor) counts for the old rule only', async () => {
    const { orch, provider, drain } = setup([
      turn(say('s1', 'want me to grab some wood?'), act('e1', 'end_loop')),
      turn(say('s2', 'want me to grab some wood?'), act('e2', 'end_loop')),
      turn(act('e3', 'end_loop')),
    ])
    orch.recordIncomingChat('Steve', 'hey')
    sessionActionStats.notePlayerChat()
    await orch.handleDispatch('sei:chat_received', line('hey'))
    await flush(); await drain(); await flush()
    expect(k()).toMatchObject({ replied: 1, replied_strict: 1 })
    // A line counted for telemetry that the repeat check has not seen (it
    // came in while her last line was still going out), then an idle turn
    // says the same line again.
    sessionActionStats.notePlayerChat()
    await orch.handleDispatch('sei:idle', {})
    await flush(); await drain(); await flush()
    expect(provider.calls.length).toBeGreaterThanOrEqual(2)
    // Held back (exact repeat or idle floor): the old rule counts the line replied,
    // the strict rule keeps waiting for a real reply.
    expect(k()).toMatchObject({ replied: 2, replied_strict: 1, pending_strict: 1 })
  })
})
