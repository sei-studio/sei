// 261221 (T757, o4 class-2 report M2): a walk to the player keeps the line it
// was for. "Put the table down here" from afar was answered with goTo, and
// the walk's arrival turn carried only the hand-over note for older lines
// ("give it before anything they asked for since"); she placed the table on
// 4 of 8 arrivals. The arrival turn now leads with the line the walk
// answered, the hand-over note second. Pinned here:
//  - the arrival leads with the walk's line, the hand-over list second, and
//    the hand-over stays in the same turn (not pushed behind the place)
//  - a plain "come here" arrival with nothing else on it is unchanged
//  - a later walk on a new line ("hurry up") keeps the first line
//  - a stop (or a stop + new walk) drops the old line; other work drops it
//  - put-off lines a completion note brought back and that she answered
//    with a walk lead that walk's arrival

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import { NUDGES } from './promptLibrary.js'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

afterEach(() => { vi.restoreAllMocks() })

const ITEMS = { coal_ore: ['coal'], coal: ['coal'], oak_log: ['oak_log'] }
function makeAdapter({ inv, held = new Set() }) {
  const ACTIONS = ['gather', 'give', 'goTo', 'follow', 'stop', 'craft', 'placeBlock']
  const holds = {}
  const a = {
    listActions: () => ACTIONS,
    getActionSchema: () => z.object({ item: z.string().optional(), name: z.string().optional(), block: z.string().optional(), near: z.string().optional(), count: z.number().optional(), player: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, args, opts) => {
      if (held.has(name)) {
        return new Promise((resolve) => {
          holds[name] = resolve
          opts?.signal?.addEventListener?.('abort', () => resolve('aborted'), { once: true })
        })
      }
      if (name === 'give') {
        const n = inv[args?.item] ?? 0
        delete inv[args?.item]
        return Promise.resolve(`gave ${n} ${args?.item} to ${args?.player ?? 'Steve'}, tossed at their feet; you have 0 ${args?.item} left`)
      }
      if (name === 'goTo') return Promise.resolve('reached Steve (1m away)')
      return Promise.resolve(`${name} ok`)
    },
    handOverResult: (name, r) => (name === 'give' ? /^gave \d/.test(String(r ?? '')) : null),
    handOverDetail: (name, r) => {
      if (name !== 'give') return null
      const m = /^gave (\d+) (\S+) to (.+?), tossed/.exec(String(r ?? ''))
      return m ? { item: m[2], n: Number(m[1]), to: m[3] } : null
    },
    workItems: (name, args) => (['gather', 'find'].includes(name) ? ITEMS[args?.name] ?? [] : name === 'craft' ? [args?.item] : []),
    carriedCounts: (names) => Object.fromEntries(names.filter((n) => inv[n] > 0).map((n) => [n, inv[n]])),
  }
  a.finish = (name, result) => holds[name]?.(result)
  return a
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
      memory_md_path: path.join(os.tmpdir(), `sei-t757-mem-${tag}.md`),
      heartbeat_md_path: path.join(os.tmpdir(), `sei-t757-hb-${tag}.md`),
      iteration_cap: 30,
    },
  }
}

function makeProvider(script, { early = false, settleFirst = false, onEarly = () => {} } = {}) {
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
      const out = typeof r === 'function' ? r(args) : r
      if (early) {
        if (settleFirst) await flush()
        // T789: like the streaming client, offer the say() as its block closes.
        const at = (out?.toolUses ?? []).findIndex((u) => u.name === 'say')
        if (at >= 0) onEarly(args.onSay?.(out.toolUses[at].input.text, out.toolUses[at].id, { input: out.toolUses[at].input, prior: out.toolUses.slice(0, at) }))
        await new Promise((res) => setTimeout(res, 5))
      }
      return out
    },
  }
}

const say = (id, text) => ({ id, name: 'say', input: { text } })
const act = (id, name, input = {}) => ({ id, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })
const allText = (call) => JSON.stringify(call?.messages ?? [])
const line = (text) => ({ text, username: 'Steve', playerSpoke: true, ts: Date.now() })
const DRAINED = new Set(['sei:action_complete', 'sei:chat_received', 'sei:action_tick'])
const flush = () => new Promise((r) => setTimeout(r, 5))

function setup(script, adapterOpts, providerOpts) {
  _setTickIntervalForTests(10_000_000)
  const queue = []
  const provider = makeProvider(script, providerOpts)
  const adapter = makeAdapter(adapterOpts)
  const orch = createOrchestrator({
    adapter, config: config(),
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
  const send = async (text) => {
    await orch.handleDispatch('sei:chat_received', line(text))
    await flush()
    await drain()
  }
  const arrive = async () => {
    adapter.finish('goTo', 'reached Steve (1m away)')
    await flush()
    await drain()
  }
  return { provider, send, drain, adapter, arrive }
}

const arrivalCalls = (provider) => provider.calls.filter((c) => /reached Steve/.test(allText(c)))
const lastArrival = (provider) => allText(arrivalCalls(provider).at(-1))

// The texts as they read inside the JSON of the request.
const json = (t) => JSON.stringify(t).slice(1, -1)
const LEAD_TAIL = 'If they asked you to do something once you got here, do it now, unless they called it off since.'
const lead = (...lines) => json(NUDGES.arrivedFor({ who: 'Steve', lines }))
const TABLE = 'put the crafting table down here'
const OLD_STYLE = 'You are next to Steve now. You are carrying'
const BEFORE_ANYTHING = 'give it before you start anything they asked for since'

describe('NUDGES (T757)', () => {
  it('arrivedFor quotes the walk\'s line and leaves a call-off to her', () => {
    expect(NUDGES.arrivedFor({ who: 'Alex', lines: [TABLE] })).toBe(`You are next to Alex now. You walked over because they said "${TABLE}". ${LEAD_TAIL}`)
    expect(NUDGES.arrivedFor({ who: 'Alex', lines: [TABLE, 'hurry up'] })).toContain(`they said "${TABLE}" and then "hurry up".`)
    expect(NUDGES.arrivedFor({ who: null, lines: ['x'] })).toMatch(/^You are next to the player now\./)
  })
  it('the hand-over note comes second when the walk had its own line', () => {
    const asks = [{ line: 'grab me some coal', items: [{ item: 'coal', n: 6 }] }]
    const second = NUDGES.arrivedCarrying({ who: 'Alex', asks, newer: true, purpose: true })
    expect(second).toMatch(/^You are also carrying coal×6/)
    expect(second).toContain('give it in this same turn, before you start anything else they asked for since.')
    expect(second).not.toContain('You are next to')
    expect(NUDGES.arrivedCarrying({ who: 'Alex', asks, purpose: true })).not.toContain('same turn')
    expect(NUDGES.arrivedAsks({ who: 'Alex', purpose: true })).toMatch(/^Also look back at what else they asked you for/)
    // Without a purpose, both read as before.
    expect(NUDGES.arrivedCarrying({ who: 'Alex', asks })).toMatch(/^You are next to Alex now\. You are carrying/)
    expect(NUDGES.arrivedAsks({ who: 'Alex' })).toMatch(/^You are next to Alex now\. Look back/)
  })
  it('the new texts are plain (no dashes)', () => {
    const asks = [{ line: 'grab me some coal', items: [{ item: 'coal', n: 6 }] }]
    for (const t of [NUDGES.arrivedFor({ who: 'A', lines: ['b'] }), NUDGES.arrivedCarrying({ who: 'A', asks, newer: true, purpose: true }), NUDGES.arrivedAsks({ who: 'A', purpose: true })]) {
      expect(t).not.toMatch(/[—–]/)
    }
  })
})

describe('orchestrator: a walk to the player keeps the line it was for (T757)', () => {
  it('"put the table down here" answered with a walk: the arrival leads with it, the coal hand-over second', async () => {
    const inv = { coal: 6, crafting_table: 1 }
    const { send, provider, arrive } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(act('p1', 'placeBlock', { block: 'crafting_table' })),
      turn(act('e2', 'end_loop')),
    ], { inv, held: new Set(['goTo']) })
    await send('grab me some coal and bring it back here')
    await send(TABLE)
    await arrive()
    const arrival = lastArrival(provider)
    expect(arrival).toContain(`${lead(TABLE)} You are also carrying coal×6`)
    expect(arrival).not.toContain(OLD_STYLE)
    expect(arrival.indexOf(lead(TABLE))).toBeLessThan(arrival.indexOf('coal×6'))
  })

  it('a put-off order during the walk keeps the hand-over in the same turn as the place', async () => {
    const inv = { coal: 6, crafting_table: 1 }
    const { send, provider, arrive } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(say('s3', 'sure, logs after this')),
      turn(act('e2', 'end_loop')),
    ], { inv, held: new Set(['goTo']) })
    await send('grab me some coal and bring it back here')
    await send(TABLE)
    await send('then get me 8 logs')
    await arrive()
    const arrival = lastArrival(provider)
    expect(arrival).toContain(lead(TABLE))
    expect(arrival).toContain('give it in this same turn, before you start anything else they asked for since.')
    expect(arrival).not.toContain(BEFORE_ANYTHING)
  })

  it('a plain "come here" arrival with nothing else on it is unchanged', async () => {
    const { send, provider } = setup([
      turn(say('s1', 'coming'), act('a1', 'goTo', { player: 'Steve' })),
      turn(act('a2', 'end_loop')),
    ], { inv: {} })
    await send('come here')
    const arrival = lastArrival(provider)
    expect(arrival).toContain('reached Steve')
    expect(arrival).not.toContain('You walked over because')
    expect(arrival).not.toContain('You are next to Steve now')
  })

  it('a new walk on a later line ("hurry up") keeps the first line too', async () => {
    const inv = { coal: 6, crafting_table: 1 }
    const { send, provider, arrive } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(say('s3', 'running'), act('w2', 'goTo', { player: 'Steve' })),
      turn(act('e2', 'end_loop')),
    ], { inv, held: new Set(['goTo']) })
    await send('grab me some coal and bring it back here')
    await send(TABLE)
    await send('hurry up')
    await arrive()
    expect(lastArrival(provider)).toContain(lead(TABLE, 'hurry up'))
  })

  it('a stop with a new walk drops the old line: only the new one leads', async () => {
    const inv = { coal: 6, crafting_table: 1 }
    const { send, provider, arrive } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(say('s3', 'ok'), act('st', 'stop'), act('w2', 'goTo', { player: 'Steve' })),
      turn(act('e2', 'end_loop')),
    ], { inv, held: new Set(['goTo']) })
    await send('grab me some coal and bring it back here')
    await send(TABLE)
    await send('wait no stop, just come here')
    await arrive()
    const arrival = lastArrival(provider)
    expect(arrival).toContain(lead('wait no stop, just come here'))
    expect(arrival).not.toContain(json(`they said "${TABLE}"`))
  })

  it('a stop ends it, and her own later walk to the player does not bring it back', async () => {
    const inv = { coal: 6, crafting_table: 1 }
    const { send, provider, arrive } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(say('s3', 'ok stopping'), act('st', 'stop')),
      turn(act('e3', 'end_loop')),
      // her own walk (an idle-style turn on a line she answers with no walk
      // of her own first): "lol" gets words, then she walks on her own turn
      turn(say('s4', 'lol'), act('w3', 'follow', { player: 'Steve' })),
    ], { inv, held: new Set(['goTo']) })
    await send('grab me some coal and bring it back here')
    await send(TABLE)
    await send('stop')
    await arrive()
    // The aborted walk never arrives; no turn quoted the table line as a purpose.
    for (const c of provider.calls) expect(allText(c)).not.toContain('You walked over because')
  })

  it('other work that replaces the walk drops the line', async () => {
    const inv = { coal: 6, crafting_table: 1 }
    const { send, provider, arrive, adapter, drain } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s2', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(say('s3', 'logs it is'), act('g1', 'gather', { name: 'oak_log', count: 4 })),
      turn(act('w2', 'goTo', { player: 'Steve' })),
      turn(act('e2', 'end_loop')),
    ], { inv, held: new Set(['goTo', 'gather']) })
    await send('grab me some coal and bring it back here')
    // the coal gather is held: finish it
    adapter.finish('gather', 'gathered 6/6 coal')
    await flush(); await drain()
    await send(TABLE)
    await send('actually get me 4 logs first')
    inv.oak_log = 4
    adapter.finish('gather', 'gathered 4/4 oak_log')
    await flush(); await drain()
    await arrive()
    expect(arrivalCalls(provider).length).toBeGreaterThan(0)
    expect(lastArrival(provider)).not.toContain('You walked over because')
  })

  it('a put-off line brought back on completion and answered with a walk leads that walk\'s arrival', async () => {
    const inv = { crafting_table: 1 }
    const { send, provider, adapter, drain, arrive } = setup([
      turn(say('s1', 'on it'), act('a1', 'gather', { name: 'oak_log', count: 4 })),
      turn(say('s2', 'after these logs')),
      turn(say('s3', 'logs done, coming to you'), act('w1', 'goTo', { player: 'Steve' })),
      turn(act('p1', 'placeBlock', { block: 'crafting_table' })),
      turn(act('e2', 'end_loop')),
    ], { inv, held: new Set(['goTo', 'gather']) })
    await send('get me 4 logs')
    await send('set that table down near me')
    inv.oak_log = 4
    adapter.finish('gather', 'gathered 4/4 oak_log')
    await flush(); await drain()
    await arrive()
    expect(lastArrival(provider)).toContain(lead('set that table down near me'))
  })
})

// 261226 (T805): the line of a turn goes out while the turn is still being
// written (T789), so before the walk or the place it announces has started.
// What must hold: the walk still keeps its line, and a place near the player
// that fails comes back to her on a completion turn that says nothing was
// placed, after a line that said it was going down.
describe('early say with a walk or a place near the player (T805)', () => {
  const said = (adapter) => adapter.chat.mock.calls.map((c) => c[0])

  it('an early line does not lose the walk\'s purpose, and is said once', async () => {
    const took = []
    const { send, provider, adapter, arrive } = setup([
      turn(say('s0', 'on it'), act('a1', 'gather', { name: 'coal_ore', count: 6 })),
      turn(act('e1', 'end_loop')),
      turn(say('s1', 'coming over'), act('w1', 'goTo', { player: 'Steve' })),
      turn(say('s2', 'going down now'), act('p1', 'placeBlock', { block: 'crafting_table' })),
      turn(act('e2', 'end_loop')),
    ], { inv: { coal: 6, crafting_table: 1 }, held: new Set(['goTo']) }, { early: true, onEarly: (v) => took.push(v) })
    await send('grab me some coal and bring it back here')
    await send(TABLE)
    expect(said(adapter)).toEqual(['on it', 'coming over'])
    await arrive()
    expect(took).toEqual([true, true, true])
    expect(allText(arrivalCalls(provider)[0])).toContain(`${lead(TABLE)} You are also carrying coal×6`)
    expect(said(adapter)).toEqual(['on it', 'coming over', 'going down now'])
  })

  it('a place near them that fails after the early line: the next turn reads the failure and answers it', async () => {
    const FAIL = 'could not get to Steve (9.0m away), so nothing was placed; the crafting_table is still in your inventory. The walk ended: cant_reach.'
    const { send, drain, provider, adapter } = setup([
      turn(say('s1', 'table is down by you'), act('p1', 'placeBlock', { block: 'crafting_table', near: 'Steve' })),
      turn(say('s2', 'wait, could not get to you')),
      turn(act('e1', 'end_loop')),
    ], { inv: { crafting_table: 1 }, held: new Set(['placeBlock']) }, { early: true })
    await send(TABLE)
    // The claim is out while the place has not finished (as before T789).
    expect(said(adapter)).toEqual(['table is down by you'])
    expect(provider.calls).toHaveLength(1)
    adapter.finish('placeBlock', FAIL)
    await flush()
    await drain()
    expect(allText(provider.calls[1])).toContain(json(FAIL))
    expect(said(adapter)).toEqual(['table is down by you', 'wait, could not get to you'])
  })

  it('a line about the place written while it runs is not sent early once the place has settled', async () => {
    const took = []
    const fx = setup([
      turn(say('s1', 'on it'), act('p1', 'placeBlock', { block: 'crafting_table', near: 'Steve' })),
      () => { fx.adapter.finish('placeBlock', 'could not get to Steve (9.0m away), so nothing was placed'); return turn(say('s2', 'yep it is down')) },
      turn(say('s3', 'could not get to you')),
      turn(act('e1', 'end_loop')),
    ], { inv: { crafting_table: 1 }, held: new Set(['placeBlock']) }, { early: true, settleFirst: true, onEarly: (v) => took.push(v) })
    await fx.send(TABLE)
    await fx.send('is it down?')
    await fx.drain()
    expect(took.slice(0, 2)).toEqual([true, false])
    expect(said(fx.adapter)).not.toContain('yep it is down')
    expect(said(fx.adapter)).toContain('could not get to you')
  })
})
