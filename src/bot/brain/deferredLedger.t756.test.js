// 261221 (T756): the put-off player lines live in one session ledger that
// never drops a line she has not seen again (o4-class2 report, 12-20 trend
// night, mechanism M1). Replays the load timings that lost orders:
//   M1a  an order, then three chatter lines while she is busy: the old
//        3-slot list pushed the order out before the completion turn.
//   M1b  a later line answered with a switch (stop, or a new action) wiped
//        every put-off line.
//   M1c  a walk back to the player carried an order only toward a give, and
//        the next reply in words overwrote it.
// And the opposite failures: answered chatter is not brought back again, a
// player stop still clears, a line older than the TTL goes (counted), and
// no line is shown twice as new.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { sessionActionStats } from './actionStats.js'

function makeProvider(script) {
  let i = 0
  const calls = []
  return {
    calls,
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call(args) {
      calls.push(args)
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      return typeof r === 'function' ? r(args) : r
    },
  }
}

// gather, dig and goTo run until settled or aborted; everything else is instant.
const LONG = new Set(['gather', 'dig', 'goTo'])
function makeAdapter(executed, running, aborted) {
  const ACTIONS = ['gather', 'dig', 'give', 'goTo', 'follow', 'unfollow', 'placeBlock', 'craft', 'look']
  return {
    listActions: () => ACTIONS,
    getActionSchema: () => z.object({ name: z.string().optional(), item: z.string().optional(), player: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    handOverResult: (name, r) => (name === 'give' ? /^gave \d/.test(String(r ?? '')) : null),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, _args, opts = {}) => {
      executed.push(name)
      if (name === 'follow') return new Promise(() => {})
      if (!LONG.has(name)) return Promise.resolve(`${name} ok`)
      return new Promise((resolve) => {
        running[name] = resolve
        opts.signal?.addEventListener?.('abort', () => { aborted.push(name); resolve(`aborted ${name}`) }, { once: true })
      })
    },
  }
}

let seq = 0
const config = (memory = {}) => {
  const tag = `${process.pid}-${Date.now()}-${seq++}`
  return {
    player_username: 'Steve',
    preferred_name: 'Steve',
    persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 600, debounce_ms: 0, max_hops: 5 },
    memory: {
      memory_md_path: path.join(os.tmpdir(), `sei-t756-mem-${tag}.md`),
      heartbeat_md_path: path.join(os.tmpdir(), `sei-t756-hb-${tag}.md`),
      iteration_cap: 60,
      ...memory,
    },
  }
}

const say = (id, text) => ({ id, name: 'say', input: { text } })
const act = (id, name, input = {}) => ({ id, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })
const line = (text) => ({ text, username: 'Steve', playerSpoke: true, ts: Date.now() })
const DRAINED = new Set(['sei:action_complete', 'sei:chat_received', 'sei:action_tick'])
const flush = () => new Promise((r) => setTimeout(r, 5))
const lastUserText = (call) => JSON.stringify((call?.messages ?? []).slice(-1))
const allText = (call) => JSON.stringify(call?.messages ?? [])
const count = (hay, needle) => hay.split(needle).length - 1

function setup(script, cfg = config()) {
  _setTickIntervalForTests(10_000_000)
  const executed = []
  const running = {}
  const aborted = []
  const queue = []
  const provider = makeProvider(script)
  const orch = createOrchestrator({
    adapter: makeAdapter(executed, running, aborted), config: cfg,
    reenqueue: (event, data) => queue.push({ event, data }),
    _anthropicOverride: provider,
  })
  const drain = async () => {
    for (let guard = 0; queue.length && guard < 40; guard++) {
      const next = queue.shift()
      if (DRAINED.has(next.event)) await orch.handleDispatch(next.event, next.data)
    }
  }
  const settle = async (name, result) => {
    running[name](result)
    await flush()
    await drain()
    await flush()
  }
  const chat = async (text) => {
    await orch.handleDispatch('sei:chat_received', line(text))
    await flush()
  }
  const idle = async () => {
    await orch.handleDispatch('sei:idle', { quietMs: 7000 })
    await flush()
  }
  return { orch, provider, executed, running, aborted, queue, drain, settle, chat, idle }
}

const ORDER = 'need 5 logs, can you chop some'
const CHATTER = ['nice', 'this cave is creepy lol', 'whats ur favorite block']
const stat = (k) => sessionActionStats.snapshot().counters[k] ?? 0
// The turns that brought the line back as new (in the completion note, not
// the earlier-ask snapshot line).
const newShowings = (calls, text) => calls.filter((c) => (lastUserText(c).match(/While it ran[^}]*/g) ?? []).some((m) => m.includes(text))).length

describe('M1a: an order and three chatter lines while she is busy', () => {
  it('the completion turn brings the order back with all three lines, once', async () => {
    const shownBefore = stat('orders_deferred_shown')
    const droppedBefore = stat('orders_dropped_unseen')
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'logs after this stone')),
      turn(say('s3', 'right?')),
      turn(say('s4', 'kinda')),
      turn(say('s5', 'moss lol')),
      // the stone gather's completion turn starts the logs
      turn(say('s6', 'logs now'), act('a2', 'gather', { name: 'oak_log' })),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('get me some stone')
    await h.chat(ORDER)
    for (const c of CHATTER) await h.chat(c)
    expect(h.orch._internal.deferredLines({ unshown: true })).toEqual([ORDER, ...CHATTER])
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 8/8 stone')
    const text = lastUserText(h.provider.calls[n])
    expect(text).toContain('previous action completed: gather')
    expect(text).toContain(ORDER)
    for (const c of CHATTER) expect(text).toContain(c)
    // once in that turn: the event text, not again in the snapshot line
    expect(count(text, ORDER)).toBe(1)
    expect(text).not.toContain('asked earlier')
    expect(stat('orders_deferred_shown') - shownBefore).toBe(4)
    expect(stat('orders_dropped_unseen') - droppedBefore).toBe(0)
    // she started work on it: the lines are settled and never come back
    expect(h.executed).toEqual(['gather', 'gather'])
    expect(h.orch._internal.deferredLines()).toEqual([])
    await h.settle('gather', 'gathered 5/5 oak_log')
    await h.idle()
    for (const c of h.provider.calls.slice(n + 1)) {
      expect(allText(c).includes('asked earlier')).toBe(false)
    }
    expect(newShowings(h.provider.calls, ORDER)).toBe(1)
  })
})

describe('M1b: a later line answered with a switch', () => {
  it('a new action on a newer line keeps the order she has not seen again', async () => {
    const h = setup([
      turn(say('s1', 'coal, on it'), act('a1', 'dig', { name: 'coal_ore' })),
      turn(say('s2', 'coal first then stone')),
      // "go get wood": she switches straight to it
      turn(say('s3', 'wood it is'), act('a2', 'gather', { name: 'oak_log' })),
      // the wood gather's completion turn
      turn(say('s4', 'now the stone'), act('a3', 'gather', { name: 'stone' })),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('grab me some coal')
    await h.chat('now grab some stone pls')
    await h.chat('actually go get wood first')
    expect(h.executed).toEqual(['dig', 'gather'])
    expect(h.orch._internal.deferredLines({ unshown: true })).toEqual(['now grab some stone pls'])
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 4/4 oak_log')
    const text = lastUserText(h.provider.calls[n])
    expect(text).toContain('now grab some stone pls')
    expect(text).toContain('start it now')
    expect(h.executed).toEqual(['dig', 'gather', 'gather'])
  })

  it('a stop she calls to switch (one more call) keeps it too', async () => {
    const h = setup([
      turn(say('s1', 'coal, on it'), act('a1', 'dig', { name: 'coal_ore' })),
      turn(say('s2', 'coal first then stone')),
      // "go get wood": stop alone, and the call after it starts the wood
      turn(say('s3', 'ok switching'), act('x1', 'stop')),
      turn(act('a2', 'gather', { name: 'oak_log' })),
      turn(say('s4', 'stone now'), act('a3', 'gather', { name: 'stone' })),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('grab me some coal')
    await h.chat('now grab some stone pls')
    await h.chat('go get wood')
    await h.drain()
    await flush()
    expect(h.executed).toContain('gather')
    // the call after the stop had nothing running, so it saw the line as an
    // earlier ask; the wood answered the newer line, so the line stays
    expect(h.orch._internal.deferredLines()).toEqual(['now grab some stone pls'])
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 4/4 oak_log')
    const text = lastUserText(h.provider.calls[n])
    expect(text).toContain('asked earlier')
    expect(text).toContain('now grab some stone pls')
    expect(h.executed).toEqual(['dig', 'gather', 'gather'])
    expect(h.orch._internal.deferredLines()).toEqual([])
  })
})

describe('M1c: a walk back to the player, then a reply in words', () => {
  it('the order rides the walk and comes back on its arrival turn', async () => {
    const TABLE = 'set that table down near me'
    const h = setup([
      turn(say('s1', 'iron, on it'), act('a1', 'gather', { name: 'iron_ore' })),
      turn(say('s2', 'finishing the iron first')),
      // the iron's completion turn walks back to the player first
      turn(say('s3', 'coming'), act('w1', 'goTo', { player: 'Steve' })),
      // "is it placed?" during the walk, answered in words
      turn(say('s4', 'almost there')),
      // the arrival turn places it
      turn(say('s5', 'here'), act('p1', 'placeBlock', { name: 'crafting_table' })),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('get me some iron')
    await h.chat(TABLE)
    let n = h.provider.calls.length
    await h.settle('gather', 'gathered 3/3 iron_ore')
    expect(lastUserText(h.provider.calls[n])).toContain(TABLE)
    expect(h.executed).toContain('goTo')
    await h.chat('is it placed?')
    // the old walk carry was overwritten here; the ledger keeps it
    expect(h.orch._internal.deferredLines()).toContain(TABLE)
    n = h.provider.calls.length
    await h.settle('goTo', 'reached Steve (1.4m away)')
    const arrival = lastUserText(h.provider.calls[n])
    expect(arrival).toContain('previous action completed: goTo')
    expect(arrival).toContain('asked earlier')
    expect(arrival).toContain(TABLE)
    // "is it placed?" came back as new, the table line as the earlier ask
    expect(newShowings(h.provider.calls, TABLE)).toBe(1)
    expect(h.executed).toContain('placeBlock')
    expect(h.orch._internal.deferredLines()).toEqual([])
  })
})

describe('opposite failures', () => {
  it('chatter answered on the completion turn is not brought back again', async () => {
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'moss, obviously')),
      // the completion turn answers in words only
      turn(say('s3', 'stone is done, and yes moss')),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('get me some stone')
    await h.chat('whats ur favorite block')
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 8/8 stone')
    expect(lastUserText(h.provider.calls[n])).toContain('whats ur favorite block')
    expect(h.orch._internal.deferredLines()).toEqual([])
    const m = h.provider.calls.length
    await h.idle()
    expect(h.provider.calls.length).toBeGreaterThan(m)
    for (const c of h.provider.calls.slice(m)) expect(lastUserText(c)).not.toContain('whats ur favorite block')
  })

  it('a silent completion turn settles the lines it showed', async () => {
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'haha yeah')),
      turn(act('e1', 'end_loop')),
      turn(act('e2', 'end_loop')),
    ])
    await h.chat('get me some stone')
    await h.chat('lol this is fun')
    await h.settle('gather', 'gathered 8/8 stone')
    expect(h.orch._internal.deferredLines()).toEqual([])
  })

  it('the player saying stop still clears every put-off line', async () => {
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'logs after this')),
      turn(say('s3', 'stopping'), act('x1', 'stop')),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('get me some stone')
    await h.chat(ORDER)
    expect(h.orch._internal.deferredLines()).toEqual([ORDER])
    await h.chat('stop')
    await h.drain()
    expect(h.aborted).toContain('gather')
    expect(h.orch._internal.deferredLines()).toEqual([])
    const m = h.provider.calls.length
    await h.idle()
    for (const c of h.provider.calls.slice(m)) expect(allText(c)).not.toContain(ORDER)
  })

  it('a bare stop answered only in words clears them too', async () => {
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'logs after this')),
      turn(say('s3', 'ok ok stopping')),
      turn(act('e1', 'end_loop')),
    ])
    await h.chat('get me some stone')
    await h.chat(ORDER)
    await h.chat('actually stop')
    await h.drain()
    expect(h.orch._internal.deferredLines()).toEqual([])
  })

  it('a line older than the TTL is dropped and counted', async () => {
    const before = stat('orders_dropped_unseen')
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'logs after this')),
      turn(say('s3', 'done'), act('e1', 'end_loop')),
      turn(act('e2', 'end_loop')),
    ], config({ deferred_line_note_ms: 40 }))
    await h.chat('get me some stone')
    await h.chat(ORDER)
    await new Promise((r) => setTimeout(r, 60))
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 8/8 stone')
    expect(lastUserText(h.provider.calls[n])).not.toContain(ORDER)
    expect(stat('orders_dropped_unseen') - before).toBe(1)
  })

  it('no count limit drops a line she has not seen again', async () => {
    const before = stat('orders_dropped_unseen')
    const lines = Array.from({ length: 25 }, (_, i) => `line number ${i + 1}`)
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      ...[ORDER, ...lines].map((_, i) => turn(say(`r${i}`, 'mhm'))),
      turn(say('s9', 'ok'), act('a2', 'gather', { name: 'oak_log' })),
    ])
    await h.chat('get me some stone')
    await h.chat(ORDER)
    for (const l of lines) await h.chat(l)
    expect(h.orch._internal.deferredLines({ unshown: true })).toEqual([ORDER, ...lines])
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 8/8 stone')
    const text = lastUserText(h.provider.calls[n])
    expect(text).toContain(ORDER)
    expect(text).toContain('line number 25')
    expect(stat('orders_dropped_unseen') - before).toBe(0)
  })

  it('a line the reply started work for is never put off', async () => {
    const h = setup([
      turn(say('s1', 'stone, on it'), act('a1', 'gather', { name: 'stone' })),
      turn(say('s2', 'switching to logs'), act('a2', 'gather', { name: 'oak_log' })),
      turn(say('s3', 'done'), act('e1', 'end_loop')),
    ])
    await h.chat('get me some stone')
    await h.chat(ORDER)
    expect(h.orch._internal.deferredLines()).toEqual([])
    const n = h.provider.calls.length
    await h.settle('gather', 'gathered 5/5 oak_log')
    expect(lastUserText(h.provider.calls[n])).not.toContain('While it ran')
  })
})
