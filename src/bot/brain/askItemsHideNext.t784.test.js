// 261224 (T784): items she got for the player's line keep her own `next:`
// milestone out of the snapshot. In the 12-23 held-out furnace runs she
// smelted the iron the player asked for, read "next: get an iron pickaxe ...
// You have 3 iron_ingot" and spent the ingots on her own pickaxe (4 of 9),
// twice around the turn the player asked for a bucket. Also pins the
// capability text: a bucket is a recipe she can craft; filling and pouring
// one is what she cannot do.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { itemsNamedIn, smeltProductOf, workItemsFor } from '../adapter/minecraft/observers/workItems.js'
import { CAPABILITY_PARAGRAPH } from './promptLibrary.js'

afterEach(() => { vi.restoreAllMocks() })

function makeAdapter({ inv, snapshotOpts }) {
  const ACTIONS = ['gather', 'give', 'goTo', 'follow', 'stop', 'craft', 'smeltInput', 'takeSmelted']
  return {
    listActions: () => ACTIONS,
    getActionSchema: () => z.object({ item: z.string().optional(), name: z.string().optional(), count: z.number().optional(), player: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: (opts) => { snapshotOpts.push(opts); return opts?.hideNext ? 'SNAPSHOT' : 'SNAPSHOT\nnext: get an iron pickaxe' } }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, args) => {
      if (name === 'give') {
        const n = inv[args?.item] ?? 0
        delete inv[args?.item]
        return Promise.resolve(`gave ${n} ${args?.item} to ${args?.player ?? 'Steve'}, tossed at their feet; you have 0 ${args?.item} left`)
      }
      if (name === 'smeltInput') { delete inv.raw_iron; inv.iron_ingot = 3 }
      if (name === 'takeSmelted') inv.iron_ingot = 3
      return Promise.resolve(`${name} ok`)
    },
    handOverResult: (name, r) => (name === 'give' ? /^gave \d/.test(String(r ?? '')) : null),
    handOverDetail: (name, r) => {
      if (name !== 'give') return null
      const m = /^gave (\d+) (\S+) to (.+?), tossed/.exec(String(r ?? ''))
      return m ? { item: m[2], n: Number(m[1]), to: m[3] } : null
    },
    workItems: (name, args) => (name === 'craft' ? [args?.item]
      : name === 'smeltInput' ? (smeltProductOf(args?.item) ? [smeltProductOf(args?.item)] : [])
        : name === 'takeSmelted' ? workItemsFor({ _seiFurnaceCooking: { input: '3 raw_iron', output: null } }, name, args) : []),
    namedItems: (l, items) => itemsNamedIn(l, items),
    carriedCounts: (names) => Object.fromEntries(names.filter((n) => inv[n] > 0).map((n) => [n, inv[n]])),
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
      memory_md_path: path.join(os.tmpdir(), `sei-t784-mem-${tag}.md`),
      heartbeat_md_path: path.join(os.tmpdir(), `sei-t784-hb-${tag}.md`),
      iteration_cap: 30,
    },
  }
}

function makeProvider(script) {
  let i = 0
  return {
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call() {
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      return r
    },
  }
}

const say = (id, text) => ({ id, name: 'say', input: { text } })
const act = (id, name, input = {}) => ({ id, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })
const line = (text) => ({ text, username: 'Steve', playerSpoke: true, ts: Date.now() })
const DRAINED = new Set(['sei:action_complete', 'sei:chat_received', 'sei:action_tick'])
const flush = () => new Promise((r) => setTimeout(r, 5))

function setup(script, inv) {
  _setTickIntervalForTests(10_000_000)
  const queue = []
  const snapshotOpts = []
  const orch = createOrchestrator({
    adapter: makeAdapter({ inv, snapshotOpts }),
    config: config(),
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    reenqueue: (event, data) => queue.push({ event, data }),
    _anthropicOverride: makeProvider(script),
  })
  const send = async (text) => {
    await orch.handleDispatch('sei:chat_received', line(text))
    await flush()
    for (let guard = 0; queue.length && guard < 20; guard++) {
      const next = queue.shift()
      if (DRAINED.has(next.event)) await orch.handleDispatch(next.event, next.data)
    }
  }
  return { send, snapshotOpts }
}

describe('T784: items got for the player line hide her own next milestone', () => {
  it('"smelt that raw iron": while she carries the ingots, next: is left out', async () => {
    const inv = { raw_iron: 3, coal: 2 }
    const { send, snapshotOpts } = setup([
      turn(say('s1', 'on it'), act('a1', 'smeltInput', { item: 'raw_iron', count: 3 })),
      turn(act('e1', 'end_loop')),
    ], inv)
    await send('nice, smelt that raw iron')
    expect(inv.iron_ingot).toBe(3)
    // The snapshot after the smelt (ingots in her bag) hides next:.
    expect(snapshotOpts.at(-1)?.hideNext).toBe(true)
  })

  it('"is the iron done? how many ingots" answered with takeSmelted: next: is left out', async () => {
    const inv = {}
    const { send, snapshotOpts } = setup([
      turn(act('t1', 'takeSmelted')),
      turn(act('e1', 'end_loop')),
    ], inv)
    await send('is the iron done? how many ingots')
    expect(inv.iron_ingot).toBe(3)
    expect(snapshotOpts.at(-1)?.hideNext).toBe(true)
  })

  it('a line naming her own smelt work hides next: even when answered with say only', async () => {
    const inv = { raw_iron: 3, coal: 2 }
    const { send, snapshotOpts } = setup([
      turn(say('s1', 'sure'), act('a1', 'smeltInput', { item: 'raw_iron', count: 3 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'already cooking')),
      turn(act('e2', 'end_loop')),
      turn(say('s3', 'ten seconds each')),
      turn(act('e3', 'end_loop')),
    ], inv)
    await send('can you set up a furnace')
    // Her own work: the line named no iron, so nothing hides next: yet.
    expect(snapshotOpts.at(-1)?.hideNext).toBe(false)
    await send('nice, smelt that raw iron')
    const before = snapshotOpts.length
    await send('how long does it take')
    expect(snapshotOpts.length).toBeGreaterThan(before)
    expect(snapshotOpts.slice(before).every((o) => o?.hideNext === true)).toBe(true)
  })

  it('a line that names none of her work leaves next: alone', async () => {
    const inv = { raw_iron: 3, coal: 2 }
    const { send, snapshotOpts } = setup([
      turn(say('s1', 'sure'), act('a1', 'smeltInput', { item: 'raw_iron', count: 3 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'thanks')),
      turn(act('e2', 'end_loop')),
      turn(say('s3', 'ten seconds each')),
      turn(act('e3', 'end_loop')),
    ], inv)
    await send('can you set up a furnace')
    await send('nice work')
    const before = snapshotOpts.length
    await send('how long does it take')
    expect(snapshotOpts.slice(before).every((o) => o?.hideNext === false)).toBe(true)
  })

  it('her own plan on a line that names no item keeps next:', async () => {
    const inv = { wooden_pickaxe: 1 }
    const { send, snapshotOpts } = setup([
      turn(say('s1', 'nice'), act('c1', 'craft', { item: 'wooden_pickaxe' })),
      turn(act('e1', 'end_loop')),
    ], inv)
    await send('yeah sounds good')
    expect(snapshotOpts.length).toBeGreaterThan(0)
    expect(snapshotOpts.every((o) => o?.hideNext === false)).toBe(true)
  })

  it('next: comes back once the ingots are handed over', async () => {
    const inv = { raw_iron: 3, coal: 2 }
    const { send, snapshotOpts } = setup([
      turn(say('s1', 'on it'), act('a1', 'smeltInput', { item: 'raw_iron', count: 3 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'here'), act('g1', 'give', { item: 'iron_ingot', count: 3, player: 'Steve' })),
      turn(act('e2', 'end_loop')),
    ], inv)
    await send('nice, smelt that raw iron')
    expect(snapshotOpts.at(-1)?.hideNext).toBe(true)
    await send('can i have the iron')
    expect(inv.iron_ingot).toBeUndefined()
    expect(snapshotOpts.at(-1)?.hideNext).toBe(false)
  })
})

describe('T784: takeSmelted brings in what the furnace holds or cooks into', () => {
  it('reads the furnace she last used', () => {
    expect(workItemsFor({ _seiFurnaceCooking: { input: '3 raw_iron', output: null } }, 'takeSmelted', {})).toEqual(['iron_ingot'])
    expect(workItemsFor({ _seiFurnaceCooking: { input: '1 raw_iron', output: '2 iron_ingot' } }, 'takeSmelted', {})).toEqual(['iron_ingot'])
    expect(workItemsFor({ _seiFurnaceCooking: { input: null, output: '4 cooked_beef' } }, 'takeSmelted', {})).toEqual(['cooked_beef'])
    expect(workItemsFor({ _seiFurnaceCooking: null }, 'takeSmelted', {})).toEqual([])
    expect(workItemsFor({}, 'takeSmelted', {})).toEqual([])
  })
})

describe('T784: capability text on buckets', () => {
  it('says a bucket can be crafted and only filling or pouring one is out', () => {
    expect(CAPABILITY_PARAGRAPH).toContain('fill and pour a bucket')
    expect(CAPABILITY_PARAGRAPH).toMatch(/a bucket is 3 iron ingots at a crafting table/)
    expect(CAPABILITY_PARAGRAPH).not.toMatch(/or use buckets/)
  })
  it('puts the player request first for the materials she carries', () => {
    expect(CAPABILITY_PARAGRAPH).toContain('what you carry goes to their request first')
  })
})
