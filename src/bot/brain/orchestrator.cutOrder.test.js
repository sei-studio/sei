// 261230 (T856): an order answered with an action alone (no setGoal) used to
// vanish when a later line cut that action off: "make yourself a wooden
// pickaxe" -> gather, "build a small wall here" -> build, and nothing after
// the wall said the logs had been for the pickaxe. She is now told what was
// said and started, once per cut, with the result of the newer job; the rest
// of this file is when she must not be told.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

let skew = 0
const realNow = Date.now.bind(Date)
afterEach(() => { vi.restoreAllMocks(); skew = 0 })

const LONG = new Set(['gather', 'build'])
const RESULT = {
  gather: (a) => `gathered ${a.count ?? 4}/${a.count ?? 4} ${a.name}`,
  build: () => 'built 6/6 dirt',
  consumeItem: () => 'ate bread',
  craft: (a) => `crafted 1 ${a.item}`,
  attackEntity: () => 'killed zombie (3 hits).',
}
const ITEMS = { gather: (a) => [a.name], craft: (a) => [a.item] }

function makeAdapter(state, extra) {
  const ACTIONS = ['gather', 'build', 'craft', 'consumeItem', 'attackEntity', 'goTo', 'follow', 'unfollow', 'come', 'attack', 'flee', 'find']
  return {
    listActions: () => ACTIONS,
    getActionSchema: () => z.object({}).passthrough(),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: (o) => { state.hideNext ||= o.hideNext; return 'SNAPSHOT' } }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, args, opts = {}) => {
      state.ran.push(name)
      const text = RESULT[name]?.(args) ?? `${name} ok`
      if (!LONG.has(name)) return Promise.resolve(text)
      return new Promise((resolve, reject) => {
        state.finish = () => resolve(text)
        state.breakOff = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        opts.signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    },
    ...extra,
  }
}
const MC = {
  workItems: (name, args) => ITEMS[name]?.(args) ?? [],
  namedItems: (line, items = ['oak_log', 'cobblestone', 'sand', 'glass', 'dirt', 'wooden_pickaxe']) => items.filter((i) => line.includes(i.split('_').pop())),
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
      async call(args) { calls.push(args); const r = Array.isArray(next) ? (next.shift() ?? END) : next; if (!Array.isArray(next)) next = END; if (r instanceof Error) throw r; return r },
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
      if (!extra.recorded) orch.recordIncomingChat(who, text)
      skew += 10
      await orch.handleDispatch('sei:chat_received', { text, username: who, playerSpoke: true, ts: Date.now(), ...extra })
    }),
    finish: (reply = [END]) => step(reply, async () => state.finish?.()),
    breakOff: (reply = [END]) => step(reply, async () => state.breakOff?.()),
    idle: (reply = [END]) => step(reply, () => orch.handleDispatch('sei:idle', { quietMs: 5000 })),
    // brain/index.js records a hit and a death before it queues them.
    hit: (reply) => step(reply, () => {
      const data = { attackerKind: 'mob', attackerLabel: 'zombie', attacker: { id: 7, name: 'zombie' }, health: 15 }
      orch.recordGameEvent('attacked', data)
      return orch.handleDispatch('sei:attacked', data)
    }),
    tick: (reply) => step(reply, () => orch.handleDispatch('sei:action_tick', { elapsedMs: 10_000 })),
    die: () => step([END], () => { orch.recordGameEvent('death', {}); return orch.handleDispatch('sei:death', { cause: 'fell' }) }),
    // What a request put in front of her: its newest snapshot.
    note: (c) => (c.messages.at(-1).content ?? []).map((b) => b.text ?? (typeof b.content === 'string' ? b.content : '')).join('\n').split('SNAPSHOT').slice(1).join('\n'),
    // The requests from number `from` on whose snapshot quotes the line.
    shown(line, from = 0) { return calls.slice(from).filter((c) => this.note(c).includes(`"${line}"`)).length },
  }
}
const PICK = 'make yourself a wooden pickaxe'
const WALL = 'build a small wall here out of dirt'
const GATHER = act('gather', { name: 'oak_log', count: 4 })
const BUILD = act('build', { block: 'dirt', from: { x: 1, y: 71, z: 0 }, to: { x: 3, y: 72, z: 0 } })
const pickThenWall = async (s, wall = [turn(say('wall time'), BUILD)]) => {
  await s.hear(PICK, [turn(say('on it'), GATHER)])
  await s.hear(WALL, wall)
}

describe('an order whose action a later line cut off', () => {
  it('the recorded case: told with the result of the meal and of the wall, not on their next line', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('need logs first'), GATHER)])
    await s.hear('you should eat', [turn(say('eating'), act('consumeItem', { item: 'bread' })), turn(GATHER)])
    expect(s.shown(PICK)).toBe(1)
    await s.hear(WALL, [turn(act('stop'), say('logs can wait')), turn(BUILD)])
    expect(s.state.ran).toEqual(['gather', 'consumeItem', 'gather', 'build'])
    expect(s.shown(PICK)).toBe(1)
    s.state.hideNext = false
    await s.finish([turn(say("wall's up"))])
    expect(s.shown(PICK)).toBe(2)
    const last = s.calls.at(-1)
    expect(JSON.stringify(last.messages.at(-1))).toContain('built 6/6 dirt')
    expect(s.note(last)).toContain(`after Steve said "${PICK}" you started gather 4 oak_log, and you left it`)
    expect(s.note(last)).toContain('ago when Steve said something else')
    // The line she has answered already is not put to her again.
    expect(s.note(last)).not.toContain(WALL)
    expect(s.state.hideNext).toBe(true)
    await s.hear('ok wait right here', [turn(say('waiting'))])
    await s.idle()
    await s.idle()
    expect(s.shown(PICK)).toBe(2)
  })
  it('works without item knowledge too (Stardew, Don\'t Starve)', async () => {
    const s = setup({ adapter: { gameName: 'Stardew Valley' } })
    await s.hear('get some hay', [turn(say('ok'), act('gather', { item: 'hay' }))])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    await s.idle()
    expect(s.shown('get some hay')).toBe(1)
  })
  it('names the player who asked and the one who cut it off', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)], 'Robin')
    await s.hear(WALL, [turn(say('ok'), BUILD)], 'Steve')
    await s.finish()
    expect(s.note(s.calls.at(-1))).toContain(`after Robin said "${PICK}"`)
    expect(s.note(s.calls.at(-1))).toContain('ago when Steve said something else')
  })
  it('waits while something near is pressing, and asks for no turn of its own', async () => {
    let pressing = 'threat'
    const s = setup({ adapter: { ...MC, pressing: () => pressing } })
    await pickThenWall(s)
    await s.finish([turn(act('gather', { name: 'sand', count: 3 }))])
    expect(s.queue).toEqual([])
    expect(s.shown(PICK)).toBe(0)
    pressing = null
    await s.finish()
    expect(s.shown(PICK)).toBe(1)
  })
  it('names the action that was cut, not one of the same line that was finished', async () => {
    const s = setup()
    await s.hear('get 4 logs and 8 cobblestone', [turn(say('ok'), GATHER, act('gather', { name: 'cobblestone', count: 8 }))])
    await s.finish()
    expect(s.state.ran).toEqual(['gather', 'gather'])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    expect(s.note(s.calls.at(-1))).toContain('you started gather 8 cobblestone, and')
    expect(s.note(s.calls.at(-1))).not.toContain('oak_log')
  })
  it('a search first: the gather after it is for the same line, one after that is not', async () => {
    const s = setup({ adapter: { ...MC, lookupActions: ['find'] } })
    await s.hear(PICK, [turn(say('on it'), act('find', { name: 'oak_log' })), turn(GATHER)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    expect(s.shown(PICK)).toBe(1)
    const own = setup({ adapter: { ...MC, lookupActions: ['find'] } })
    await own.hear(PICK, [turn(say('on it'), act('find', { name: 'oak_log' })), turn(GATHER)])
    await own.finish([turn(act('gather', { name: 'cobblestone', count: 9 }))])
    await own.hear(WALL, [turn(say('ok'), BUILD)])
    await own.finish()
    expect(own.shown(PICK)).toBe(0)
  })
  it('also after a long job she was asked about in between', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.tick([turn(say('still building'))])
    expect(s.shown(PICK)).toBe(0)
    await s.finish([turn(say("wall's up"))])
    expect(s.shown(PICK)).toBe(1)
  })
  it('a newer job that broke off is not done', async () => {
    const s = setup()
    await pickThenWall(s)
    const from = s.calls.length
    await s.breakOff([turn(BUILD)])
    expect(s.calls.length).toBeGreaterThan(from)
    expect(s.shown(PICK)).toBe(0)
    await s.finish()
    expect(s.shown(PICK)).toBe(1)
  })
  it('a search is not the newer job done', async () => {
    const s = setup({ adapter: { ...MC, lookupActions: ['find'] } })
    await pickThenWall(s, [turn(say('ok'), act('find', { name: 'dirt' })), turn(BUILD)])
    expect(s.shown(PICK)).toBe(0)
    await s.finish()
    expect(s.shown(PICK)).toBe(1)
  })
  it('stays on its turn when that request is sent again after a timeout', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([Object.assign(new Error('timeout'), { name: 'AbortError', isTimeout: true }), turn(say("wall's up"))])
    expect(s.shown(PICK)).toBe(2)
    expect(s.note(s.calls.at(-1)).split(`"${PICK}"`)).toHaveLength(2)
  })
})

describe('finding 1: an order that is finished is not brought up', () => {
  it('cut by a fight, taken up on the kill turn and finished', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hit([turn(act('attackEntity', { entity: 'zombie' })), turn(GATHER)])
    expect(s.state.ran).toEqual(['gather', 'attackEntity', 'gather'])
    await s.finish()
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('asked for again and done on that line', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hear('ok now make the pickaxe', [turn(act('craft', { item: 'wooden_pickaxe' })), turn(say('pickaxe!'))])
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('delivered, then a run of her own in the same loop is cut', async () => {
    const s = setup()
    await s.hear('get me 4 logs', [turn(say('ok'), GATHER)])
    await s.finish([turn(act('gather', { name: 'cobblestone', count: 9 }))])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    await s.idle()
    expect(s.shown('get me 4 logs')).toBe(0)
  })
  it('taken up and finished by herself with the result of the newer job', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(GATHER)])
    const from = s.calls.length
    await s.finish([turn(act('craft', { item: 'wooden_pickaxe' })), END])
    await s.hear('get me some sand', [turn(say('ok'), act('gather', { name: 'sand', count: 3 }))])
    await s.finish()
    expect(s.shown(PICK, from)).toBe(0)
  })
  it('its last step done right after the newer job', async () => {
    let pressing = 'threat'
    const s = setup({ adapter: { ...MC, pressing: () => pressing } })
    await pickThenWall(s)
    await s.finish([turn(act('craft', { item: 'wooden_pickaxe' })), turn(act('gather', { name: 'sand', count: 3 }))])
    pressing = null
    await s.finish()
    expect(s.shown(PICK)).toBe(0)
  })
})

describe('finding 2: small talk is not an order', () => {
  it('"yeah sounds good" and a gather of her own', async () => {
    const s = setup()
    await s.hear('yeah sounds good', [turn(say('nice'), GATHER)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    await s.idle()
    expect(s.shown('yeah sounds good')).toBe(0)
  })
  it('small talk that names an item is not called a request', async () => {
    const s = setup()
    const LINE = 'the sand looks so nice here'
    await s.hear(LINE, [turn(say('right?'), act('gather', { name: 'sand', count: 3 }))])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    const note = s.note(s.calls.at(-1))
    expect(note).toContain(`after Steve said "${LINE}" you started gather 3 sand`)
    expect(note).not.toMatch(/asked|wanted|started on it|unfinished/)
  })
})

describe('finding 3: what the player says after the cut wins', () => {
  it('a call-off that two more lines follow', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hear('forget the pickaxe', [turn(say('ok'))])
    await s.hear('nice wall', [turn(say('ty'))])
    await s.hear('how are you', [turn(say('good'))])
    await s.finish()
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('"stop, come here", also after she started something and after minutes', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('stop, come here', [turn(act('stop'), act('goTo', { player: 'Steve' }), say('coming')), END])
    await s.idle([turn(act('gather', { name: 'cobblestone', count: 3 }))])
    await s.finish()
    await s.idle()
    skew += 200_000
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('any line at all, also one that arrives while the newer one is being answered', async () => {
    const s = setup()
    await pickThenWall(s)
    s.orch.recordIncomingChat('Steve', 'and no pickaxe pls')
    await s.finish()
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('a line that was already waiting when the newer job started', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    s.orch.recordIncomingChat('Steve', WALL)
    s.orch.recordIncomingChat('Steve', 'forget the pickaxe')
    await s.hear(WALL, [turn(say('ok'), BUILD)], 'Steve', { recorded: true })
    await s.hear('forget the pickaxe', [turn(say('ok'))], 'Steve', { recorded: true })
    await s.finish()
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('stop and a bite to eat, also after she started something else', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('stop and eat something', [turn(act('stop'), act('consumeItem', { item: 'bread' })), END])
    await s.idle([turn(act('gather', { name: 'cobblestone', count: 3 }))])
    await s.finish()
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('stop on its own, by her tool or in her words', async () => {
    for (const answer of [turn(act('stop'), say('stopped')), turn(say('ok ok'))]) {
      const s = setup()
      await s.hear(PICK, [turn(say('on it'), GATHER)])
      await s.hear('ok stop', [answer])
      skew += 200_000
      await s.idle()
      expect(s.shown(PICK)).toBe(0)
    }
  })
  it('a line she answers by clearing or writing a goal', async () => {
    for (const goal of [act('clearGoal', { text: 'pickaxe' }), act('setGoal', { text: 'Build the wall Steve asked for. Done when it stands.', for_player: true })]) {
      const s = setup()
      await s.hear(PICK, [turn(say('on it'), GATHER)])
      await s.hear('no pickaxe, build a wall', [turn(goal, BUILD)])
      await s.finish()
      await s.idle()
      expect(s.shown(PICK)).toBe(0)
    }
  })
})

describe('finding 4: not in danger and not in company', () => {
  const dst = { gameName: "Don't Starve Together" }
  const GRASS = 'get me some grass'
  const PICK_GRASS = act('gather', { item: 'cutgrass' })
  it('after getting away from a hit (Minecraft walks to coordinates)', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hit([turn(act('goTo', { x: 40, y: 71, z: 9 })), END])
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('after a hit during the newer job', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hit([turn(act('goTo', { x: 40, y: 71, z: 9 })), END])
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it("after flee and after attack (Don't Starve)", async () => {
    for (const [line, use] of [['run', act('flee', { seconds: 6 })], ['kill that spider', act('attack', { target: '#4' })]]) {
      const s = setup({ adapter: dst })
      await s.hear(GRASS, [turn(say('ok'), PICK_GRASS)])
      await s.hear(line, [turn(use), END])
      await s.idle()
      expect(s.shown(GRASS)).toBe(0)
    }
  })
  it('after a fight she starts herself', async () => {
    let pressing = 'threat'
    const s = setup({ adapter: { ...dst, pressing: () => pressing } })
    await s.hear(GRASS, [turn(say('ok'), PICK_GRASS)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish([turn(act('attack', { target: '#4' })), turn(act('gather', { item: 'twigs' }))])
    pressing = null
    await s.finish()
    expect(s.shown(GRASS)).toBe(0)
  })
  it('while she follows them, whether that cut the order or came after the newer job', async () => {
    const a = setup()
    await a.hear(PICK, [turn(say('on it'), GATHER)])
    await a.hear('follow me', [turn(act('follow', { player: 'Steve' }), say('ok')), END])
    await a.idle()
    expect(a.shown(PICK)).toBe(0)
    const b = setup()
    await pickThenWall(b)
    await b.finish([turn(say("wall's up"))])
    const from = b.calls.length
    await b.hear('follow me', [turn(act('follow', { player: 'Steve' }), say('ok')), END])
    await b.idle()
    expect(b.shown(PICK, from)).toBe(0)
  })
  it('after "come here", with goTo and with come', async () => {
    for (const [adapter, use] of [[MC, act('goTo', { player: 'Steve' })], [dst, act('come')]]) {
      const s = setup({ adapter })
      await s.hear('get me some sand', [turn(say('ok'), act('gather', { name: 'sand' }))])
      await s.hear('come here', [turn(use, say('coming')), END])
      await s.idle()
      expect(s.shown('get me some sand')).toBe(0)
    }
  })
})

describe('finding 5 and the rest', () => {
  it('between two steps of the newer job it puts that job first, and comes once', async () => {
    const s = setup()
    await s.hear(PICK, [turn(say('on it'), GATHER)])
    await s.hear('make some glass', [turn(say('ok'), act('gather', { name: 'sand', count: 3 }))])
    await s.finish([turn(act('craft', { item: 'glass' })), turn(say('glass!'))])
    const with_ = s.calls.filter((c) => s.note(c).includes(`"${PICK}"`))
    expect(with_).toHaveLength(1)
    expect(s.note(with_[0])).toMatch(/when Steve said something else\. If that newer line still needs something from you, finish that first\. Then pick the earlier thing up again/)
    expect(s.state.ran).toEqual(['gather', 'gather', 'craft'])
    await s.idle()
    expect(s.shown(PICK)).toBe(1)
  })
  it('not on a check-in, a hit or a line while the newer job runs', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.tick([turn(say('still building'))])
    await s.hear('looking good', [turn(say('right?'))])
    await s.hit([turn(say('ow'))])
    expect(s.shown(PICK)).toBe(0)
  })
  it('comes once per cut', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.finish([turn(say('right, the logs'), GATHER)])
    await s.hear('get me some sand', [turn(say('sand'), act('gather', { name: 'sand', count: 3 }))])
    expect(s.shown(PICK)).toBe(1)
    await s.finish([turn(act('gather', { name: 'cobblestone', count: 2 }))])
    expect(s.shown(PICK)).toBe(2)
    await s.finish()
    expect(s.shown(PICK)).toBe(2)
  })
  it('only the last order cut off is kept', async () => {
    const s = setup()
    await pickThenWall(s)
    await s.hear('get me some sand', [turn(say('sand'), act('gather', { name: 'sand', count: 3 }))])
    await s.finish()
    await s.idle()
    expect([s.shown(PICK), s.shown(WALL)]).toEqual([0, 1])
  })
  it('a new amount for the same work is not a cut', async () => {
    const s = setup()
    await s.hear('get me 4 logs', [turn(say('ok'), GATHER)])
    await s.hear('make that 12', [turn(say('12'), act('gather', { name: 'oak_log', count: 12 }))])
    await s.finish()
    await s.idle()
    expect(s.shown('get me 4 logs')).toBe(0)
  })
  it('her own work that a line cut off is not an order', async () => {
    const s = setup()
    await s.idle([turn(GATHER)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    await s.idle()
    expect(s.note(s.calls.at(-1))).not.toContain('earlier: ')
  })
  it('a written task keeps its own note and gets no second one', async () => {
    const s = setup()
    await s.hear('get me logs', [turn(act('setGoal', { text: 'Get 4 oak_log for Steve. Done when 4 oak_log are handed to Steve.', for_player: true }), GATHER)])
    await s.hear(WALL, [turn(say('ok'), BUILD)])
    await s.finish()
    await s.idle()
    expect(s.note(s.calls.at(-1))).toContain('switched: ')
    expect(s.shown('get me logs')).toBe(0)
  })
  it('a task written for it later takes over, also once it is crossed off', async () => {
    let pressing = 'threat'
    const s = setup({ adapter: { ...MC, pressing: () => pressing } })
    const TASK = 'Craft the wooden pickaxe Steve asked for. Done when it is crafted.'
    await pickThenWall(s)
    await s.finish([turn(act('setGoal', { text: TASK, for_player: true })), END])
    pressing = null
    await s.idle([turn(act('clearGoal', { text: TASK }), act('gather', { name: 'sand', count: 3 }))])
    await s.finish()
    expect(s.shown(PICK)).toBe(0)
  })
  it('a line in a group call, which may be for someone else, starts and cuts nothing', async () => {
    const s = setup()
    s.orch.setCompanions(['Lyra'])
    s.orch.setVoiceCall(true)
    await s.hear(PICK, [turn(say('on it'), GATHER)], 'Steve', { voice: true })
    await s.hear(WALL, [turn(say('ok'), BUILD)], 'Steve', { voice: true })
    await s.finish()
    await s.idle()
    expect(s.shown(PICK)).toBe(0)
  })
  it('is dropped when the moment does not come for minutes, and after a death', async () => {
    const late = setup()
    await pickThenWall(late)
    skew += 180_000
    await late.finish()
    await late.idle()
    expect(late.shown(PICK)).toBe(0)
    const dead = setup()
    await pickThenWall(dead)
    await dead.die()
    await dead.idle()
    expect(dead.shown(PICK)).toBe(0)
  })
})
