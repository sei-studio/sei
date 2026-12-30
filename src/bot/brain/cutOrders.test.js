// 261230 (T856): an order answered with an action alone (no setGoal) used to
// vanish when a later line cut that action off: "make yourself a wooden
// pickaxe" -> gather, "build a small wall here" -> build, and the turn after
// the wall had nothing about the pickaxe in its snapshot. The first describe
// fails on the code before; the rest are the opposite failures.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { createCutOrders, CUT_ORDER_MAX, CUT_ORDER_MS, CUT_ORDER_SHOWN_MAX } from './cutOrders.js'

let skew = 0
const realNow = Date.now.bind(Date)
afterEach(() => { vi.restoreAllMocks(); skew = 0 })

const LONG = new Set(['gather', 'build', 'water'])
const RESULT = {
  gather: (a) => `gathered ${a.count ?? 4}/${a.count ?? 4} ${a.name}`,
  build: () => 'built 6/6 dirt',
  water: () => 'watered 12 crops',
  consumeItem: () => 'ate bread',
  craft: (a) => `crafted 1 ${a.item}`,
  attackEntity: () => 'killed zombie (3 hits).',
}
const ITEMS = { gather: (a) => [a.name], craft: (a) => [a.item] }

function makeAdapter(state, extra) {
  const ACTIONS = ['gather', 'build', 'craft', 'consumeItem', 'attackEntity', 'goTo', 'follow', 'unfollow', 'water']
  return {
    listActions: () => ACTIONS,
    getActionSchema: () => z.object({}).passthrough(),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: (o) => { state.hideNext = o.hideNext; return 'SNAPSHOT' } }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, args, opts = {}) => {
      state.ran.push(name)
      const text = RESULT[name]?.(args) ?? `${name} ok`
      if (!LONG.has(name)) return Promise.resolve(text)
      return new Promise((resolve, reject) => {
        state.finish = () => resolve(text)
        opts.signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    },
    ...extra,
  }
}
const MC = {
  workItems: (name, args) => ITEMS[name]?.(args) ?? [],
  namedItems: (line, items) => items.filter((i) => line.includes(i.split('_').pop())),
}

const say = (text) => ({ name: 'say', input: { text } })
const act = (name, input = {}) => ({ name, input })
let ids = 0
const turn = (...uses) => ({ text: '', toolUses: uses.map((u) => ({ id: `t${++ids}`, ...u })) })
const END = turn(act('end_loop'))
const flush = () => new Promise((r) => setTimeout(r, 5))

let seq = 0
function setup({ adapter = MC } = {}) {
  Date.now = () => realNow() + skew
  _setTickIntervalForTests(10_000_000)
  const tag = `${process.pid}-${realNow()}-${seq++}`
  const state = { ran: [], finish: null, hideNext: null }
  const queue = []
  const calls = []
  let next = END
  const orch = createOrchestrator({
    adapter: makeAdapter(state, adapter),
    config: {
      player_username: 'Steve', preferred_name: 'Steve',
      persona: { name: 'Sei', expanded: 'You are a sharp little companion.', proactiveness: 2 },
      anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
      llm: { provider: 'anthropic', rate_limit_per_min: 600, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-cut-mem-${tag}.md`), heartbeat_md_path: path.join(os.tmpdir(), `sei-cut-hb-${tag}.md`), iteration_cap: 30 },
    },
    reenqueue: (event, data) => queue.push({ event, data }),
    _anthropicOverride: {
      buildCachedSystem: (b) => b, setAuthToken() {}, setBackend() {},
      async call(args) { calls.push(args); const r = Array.isArray(next) ? (next.shift() ?? END) : next; if (!Array.isArray(next)) next = END; return r },
    },
  })
  const drain = async () => {
    await flush()
    for (let g = 0; queue.length && g < 30; g++) {
      const e = queue.shift()
      if (['sei:action_complete', 'sei:chat_received', 'sei:action_tick', 'sei:attacked', 'sei:death'].includes(e.event)) await orch.handleDispatch(e.event, e.data)
      await flush()
    }
  }
  const step = async (reply, fn) => { skew += 2000; next = reply; await fn(); await drain() }
  return {
    orch, calls, state, queue,
    hear: (text, reply, who = 'Steve', extra = {}) => step(reply, async () => {
      orch.recordIncomingChat(who, text)
      skew += 10
      await orch.handleDispatch('sei:chat_received', { text, username: who, playerSpoke: true, ts: Date.now(), ...extra })
    }),
    finish: (reply = [END]) => step(reply, async () => state.finish?.()),
    idle: (reply = [END]) => step(reply, () => orch.handleDispatch('sei:idle', { quietMs: 5000 })),
    hit: (reply) => step(reply, () => orch.handleDispatch('sei:attacked', { attackerKind: 'mob', attackerLabel: 'zombie', attacker: { id: 7, name: 'zombie' }, health: 15 })),
    tick: (reply) => step(reply, () => orch.handleDispatch('sei:action_tick', { elapsedMs: 10_000 })),
    die: () => step([END], () => orch.handleDispatch('sei:death', { cause: 'fell' })),
    // What the last request put in front of her.
    last: () => (calls.at(-1).messages.at(-1).content ?? []).map((b) => b.text ?? (typeof b.content === 'string' ? b.content : '')).join('\n'),
  }
}
const PICK = 'make yourself a wooden pickaxe'
const WALL = 'build a small wall here out of dirt'
const GATHER = act('gather', { name: 'oak_log', count: 4 })
const BUILD = act('build', { block: 'dirt', from: { x: 1, y: 71, z: 0 }, to: { x: 3, y: 72, z: 0 } })
const NOTE = /unfinished: (\S+) asked you "([^"]*)"/g
const orders = (s) => [...s.last().matchAll(NOTE)].map((m) => m[2])
const pickThenWall = async (s, wall = [turn(say('wall time'), BUILD)]) => {
  await s.hear(PICK, [turn(say('on it'), GATHER)])
  await s.hear(WALL, wall)
}

describe('an order whose action a later line cut off', () => {
  it('is in front of her when the newer job is done, with the lines and the work', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say("wall's up"))])
    const t = s.last()
    expect(t).toContain(`unfinished: Steve asked you "${PICK}". You were working on it (gather 4 oak_log)`)
    expect(t).toContain(`when Steve said "${WALL}"`)
    expect(s.state.hideNext).toBe(true)
  })
  it('also when she stopped first and started the newer job on the next call', async () => {
    const s = setup()
    await pickThenWall(s, [turn(act('stop'), say('ok wall')), turn(BUILD)])
    expect(s.state.ran).toEqual(['gather', 'build'])
    await s.finish()
    expect(orders(s)).toEqual([PICK])
  })
  it('is there on a later quiet turn, with what was said since', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say("wall's up"))])
    await s.hear('stay here from now on', [turn(say('ok, staying'))])
    await s.idle()
    expect(orders(s)).toEqual([PICK])
    expect(s.last()).toContain('Also said since they asked: Steve "stay here from now on".')
  })
  it('a bite to eat in between is a cut too', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('eat something', [turn(say('munch'), act('consumeItem', { item: 'bread' })), END])
    expect(orders(s)).toEqual([PICK])
  })
  it('two interruptions keep both orders, oldest first', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hear('get me some sand', [turn(say('sand then'), act('gather', { name: 'sand', count: 3 }))])
    await s.finish()
    expect(orders(s)).toEqual([PICK, WALL])
  })
  it('a fight that takes over cuts it off, and the kill turn has only the fight note', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hit([turn(act('attackEntity', { entity: 'zombie' })), turn(say('got it'))])
    expect(s.state.ran).toEqual(['gather', 'attackEntity'])
    expect(orders(s)).toEqual([])
    await s.idle()
    expect(orders(s)).toEqual([PICK])
    expect(s.last()).toContain('because of a fight')
  })
  it('keeps what was already finished for it', async () => {
    const s = setup()
    await s.hear('build me a hut', [turn(say('ok'), act('gather', { name: 'dirt', count: 9 }))])
    await s.finish([turn(BUILD)])
    await s.hear('get me some sand', [turn(say('sand'), act('gather', { name: 'sand', count: 3 }))])
    await s.finish()
    expect(s.last()).toContain('Finished for it before that: gathered 9/9 dirt.')
  })
})

describe('the opposite failures', () => {
  it('nothing is shown while the newer job runs, or on the turn that answers a line or a hit', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hear('looking good', [turn(say('right?'))])
    expect(orders(s)).toEqual([])
    await s.hit([turn(say('ow'))])
    expect(orders(s)).toEqual([])
    await s.finish([turn(say("wall's up"))])
    await s.hear('thanks', [turn(say('np'))])
    expect(orders(s)).toEqual([])
  })
  it('a check-in while the newer job runs does not bring it up', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.tick([turn(say('still building'))])
    expect(s.calls).toHaveLength(3)
    expect(orders(s)).toEqual([])
  })
  it('a line in a group call, which may be for someone else, cuts nothing off and starts no order', async () => {
    const s = setup()
    s.orch.setCompanions(['Lyra'])
    s.orch.setVoiceCall(true)
    await s.hear(PICK, [turn(say('on it'), GATHER)], 'Steve', { voice: true })
    await s.hear(WALL, [turn(say('ok'), BUILD)], 'Steve', { voice: true })
    await s.finish()
    expect(orders(s)).toEqual([])
  })
  it('a stop that starts nothing ends every cut order', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hear('stop', [turn(act('stop'), say('stopped'))])
    skew += 200_000
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('a bare stop answered only in words ends it too', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say('done'))])
    await s.hear('ok stop', [turn(say('ok ok'))])
    skew += 200_000
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('clearGoal on their line ends it when no task is written down, and the new job is the order', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('forget the pickaxe, build a wall', [turn(act('clearGoal', { text: 'pickaxe' }), BUILD)])
    await s.hear('get me some sand', [turn(say('sand'), act('gather', { name: 'sand', count: 3 }))])
    await s.finish()
    expect(orders(s)).toEqual(['forget the pickaxe, build a wall'])
  })
  it('is not shown while she holds after "come here" answered with stop and a walk', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('forget it, just come here', [turn(act('stop'), act('goTo', { player: 'Steve' }), say('coming')), END])
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('coming over is not cut short: it waits for the quiet turn after', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('come over here for a second', [turn(act('goTo', { player: 'Steve' }), say('coming')), END])
    expect(s.last()).toContain('goTo ok')
    expect(orders(s)).toEqual([])
    await s.idle()
    expect(orders(s)).toEqual([PICK])
  })
  it('is not shown while she follows them on their word, only once she does something else', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('follow me', [turn(act('follow', { player: 'Steve' }), say('ok')), END])
    await s.idle()
    expect(orders(s)).toEqual([])
    await s.hear('eat something', [turn(say('munch'), act('consumeItem', { item: 'bread' })), END])
    expect(orders(s)).toEqual([PICK])
  })
  it('taking the work up again ends the note, and finishing it leaves nothing', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say('back to the logs'), GATHER)])
    await s.finish([turn(act('craft', { item: 'wooden_pickaxe' })), turn(say('pickaxe!'))])
    expect(orders(s)).toEqual([])
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('the craft the line asked for ends it as well', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(act('craft', { item: 'wooden_pickaxe' })), END])
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('a new amount for the same work is not a cut', async () => {
    const s = setup()
    await s.hear('get me 4 logs', [turn(say('ok'), GATHER)])
    await s.hear('make that 12', [turn(say('12 it is'), act('gather', { name: 'oak_log', count: 12 }))])
    await s.finish()
    expect(orders(s)).toEqual([])
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('the fetched thing itself, brought in under a later line, ends it', async () => {
    const s = setup()
    await s.hear('get me a sand', [turn(say('ok'), act('gather', { name: 'sand' }))])
    await s.hear(WALL, [turn(say('wall'), BUILD)])
    await s.finish([turn(say('done'))])
    await s.hear('now the other thing', [turn(say('ok'), act('gather', { name: 'sand' }))])
    await s.finish()
    expect(orders(s)).toEqual([])
  })
  it('her own work that a line cut off is not an order', async () => {
    const s = setup()
    await s.idle([turn(GATHER)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    expect(orders(s)).toEqual([])
  })
  it('a written task keeps its own note and gets no second one', async () => {
    const s = setup()
    await s.hear('get me logs', [turn(act('setGoal', { text: 'Get 4 oak_log for Steve. Done when 4 oak_log are handed to Steve.', for_player: true }), GATHER)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    expect(s.last()).toContain('switched: ')
    expect(orders(s)).toEqual([])
  })
  it('a goal set for it later takes over', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(act('setGoal', { text: 'Get oak_log and craft the wooden pickaxe Steve asked for. Done when it is crafted.', for_player: true })), END])
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it(`is gone after ${CUT_ORDER_SHOWN_MAX} loops that showed it`, async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say("wall's up"))])
    for (let i = 1; i < CUT_ORDER_SHOWN_MAX; i++) { await s.idle(); expect(orders(s)).toEqual([PICK]) }
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('is gone when it is old', async () => {
    const s = setup()
    await pickThenWall(s)
    skew += CUT_ORDER_MS
    await s.finish()
    expect(orders(s)).toEqual([])
  })
  it('is gone after a death', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.die()
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('names the player who asked and the one who cut it off', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)], 'Robin')
    await s.hear(WALL, [turn(say('ok'), BUILD)], 'Steve')
    await s.finish()
    expect(s.last()).toContain(`unfinished: Robin asked you "${PICK}"`)
    expect(s.last()).toContain(`when Steve said "${WALL}"`)
  })
  it('pausing or stopping the game records nothing', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    s.orch.setGamePaused(true)
    s.orch.setGamePaused(false)
    s.queue.length = 0
    await s.idle()
    expect(orders(s)).toEqual([])
  })
  it('asks for no extra turn', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say("wall's up"))])
    expect(s.calls).toHaveLength(3)
    expect(s.queue.filter((e) => e.event === 'sei:idle')).toEqual([])
  })
})

describe('a game without item knowledge (Stardew, Don\'t Starve)', () => {
  it('keeps the order by its action and target', async () => {
    const s = setup({ adapter: { gameName: 'Stardew Valley' } })
    await s.hear('water the crops please', [turn(say('ok'), act('water', { target: 'crops' }))])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish([turn(say('done'))])
    expect(orders(s)).toEqual(['water the crops please'])
    await s.idle([turn(act('water', { target: 'crops' }))])
    await s.finish()
    expect(orders(s)).toEqual([])
  })
})

describe('createCutOrders', () => {
  const make = () => createCutOrders({ workItemsOf: () => [], label: (n) => n })
  it('never holds more than the cap, newest kept', () => {
    const c = make()
    for (let i = 0; i < CUT_ORDER_MAX + 2; i++) c.cut({ name: 'dig', input: { x: i }, order: c.begin({ line: `order ${i}` }) }, null)
    expect(c.size).toBe(CUT_ORDER_MAX)
    expect(c.toShow({ turn: 1 }).map((o) => o.line)).toEqual(['order 2', 'order 3', 'order 4'])
  })
  it('the same line cut twice is one entry', () => {
    const c = make()
    const running = { name: 'dig', input: { x: 1 }, order: c.begin({ line: 'dig here' }) }
    c.cut(running, null); c.cut(running, { fight: true })
    expect(c.toShow({ turn: 1 })).toHaveLength(1)
  })
  it('several snapshots of one loop count as one showing', () => {
    const c = make()
    c.cut({ name: 'dig', input: { x: 1 }, order: c.begin({ line: 'dig here' }) }, null)
    for (let i = 0; i < 10; i++) expect(c.toShow({ turn: 1 })).toHaveLength(1)
  })
  it('the same action elsewhere is other work, with a new amount it is the same', () => {
    const c = make()
    expect(c.sameWork({ name: 'dig', input: { x: 1, count: 2 } }, 'dig', { x: 1, count: 9 })).toBe(true)
    expect(c.sameWork({ name: 'dig', input: { x: 1 } }, 'dig', { x: 5 })).toBe(false)
  })
})
