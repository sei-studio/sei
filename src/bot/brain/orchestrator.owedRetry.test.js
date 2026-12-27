// 261227 (T820): what a retry of an owed player line must NOT do. Each case
// is one an independent review proved on the first version (65e0b8e3).
// The less sensible models are run over every kind of failure in
// lateAnswer.test.js, section 16.
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { Vec3 } from 'vec3'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { createDefaultRegistry, LOOKUP_ACTIONS } from '../adapter/minecraft/registry.js'
import { NUDGES } from './promptLibrary.js'
import { createOllamaProvider } from './llm/ollamaProvider.js'
import { createOpenAICompatProvider } from './llm/openaiCompatProvider.js'
import { resetThinkingState } from './llm/thinkingBudget.js'
import { createSnapshotComposer as minecraftSnapshot } from '../adapter/minecraft/observers/snapshot.js'
import { createSnapshotComposer as stardewSnapshot } from '../adapter/stardew/observers/snapshot.js'
import { createSnapshotComposer as dstSnapshot } from '../adapter/dontstarve/observers/snapshot.js'
import { createObservationState, createHandleRegistry } from '../adapter/dontstarve/protocol.js'
import { createFakeMod } from '../../../scripts/fake-dst-mod.mjs'

const realSetImmediate = globalThis.setImmediate
const timeout = () => Object.assign(new Error('call exceeded budget'), { name: 'AbortError', isTimeout: true })
const down = () => Object.assign(new Error('503 down'), { status: 503 })
let seq = 0
const tu = (name, input = {}) => ({ id: `${name}-${seq += 1}`, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })
const say = (text) => turn(tu('say', { text }))
const END = turn(tu('end_loop'))
/** A call that hangs until it is aborted. */
const cut = ({ signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }))
const lastTurn = (messages) => {
  const m = messages.findLast((x) => x.role === 'user')
  return typeof m.content === 'string' ? m.content : m.content.map((b) => b.text ?? JSON.stringify(b)).join('\n')
}

/** @param script one answer, error or function per call; the last one repeats */
function setup(script, { composer = { next: () => 'WORLD' }, actions = [], exec = async () => 'done', override, provider = 'openai', lookups = [] } = {}) {
  _setTickIntervalForTests(10_000_000)
  const calls = []
  const queued = []
  const chat = vi.fn()
  const terminal = []
  const orch = createOrchestrator({
    adapter: {
      lookupActions: lookups, listActions: () => actions, getActionSchema: () => z.object({}).passthrough(), getActionDescription: (n) => n,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => composer,
      chat, closeAnySessions: async () => {}, executeAction: exec,
    },
    config: {
      player_username: 'Steve', preferred_name: 'Steve', realistic_typing: false,
      persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
      anthropic: { model: 'm', timeout_ms: 12_000, max_retries: 1 },
      llm: { provider, rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-owed-retry-${process.pid}-${Math.random()}.md`), iteration_cap: 30 },
    },
    reenqueue: (ev, d) => { queued.push([ev, d]) },
    onTerminalError: (i) => terminal.push(i.error),
    _anthropicOverride: override ?? {
      capabilities: { vision: false, cached: false, local: false },
      buildCachedSystem: (b) => b, setAuthToken() {}, setBackend() {},
      async call(args) {
        calls.push({ at: Date.now(), timeoutMs: args.timeoutMs, slowLimitMs: args.slowLimitMs, maxRetries: args.maxRetries, last: lastTurn(args.messages) })
        const s = script[Math.min(calls.length, script.length) - 1]
        const r = typeof s === 'function' ? await s(args) : s
        if (r instanceof Error) throw r
        return r
      },
    },
  })
  // One event at a time, like fsm.js, while the clock goes on.
  let busy = false
  const pump = async () => {
    if (busy) return
    busy = true
    while (queued.length) { const [ev, d] = queued.shift(); if (ev !== 'sei:loop_terminal') await orch.handleDispatch(ev, d) }
    busy = false
  }
  const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => realSetImmediate(r)) }
  const run = async (ms) => { for (let t = 0; t < ms; t += 250) { await vi.advanceTimersByTimeAsync(250); void pump(); await settle() } }
  const data = (text, more = {}) => ({ text, username: 'Steve', playerSpoke: true, ts: Date.now(), ...more })
  const line = (text, more) => { orch.recordIncomingChat('Steve', text); return orch.handleDispatch('sei:chat_received', data(text, more)) }
  /** The line is cut by a hit half a second in, and the hit turn runs. */
  const lineCutByHit = async (text) => {
    const p = line(text)
    await vi.advanceTimersByTimeAsync(500)
    const hit = { attackerKind: 'mob', attackerLabel: 'zombie', attacker: { id: 5 }, health: 18 }
    orch.handlePreempt('sei:attacked', hit)
    await p
    await orch.handleDispatch('sei:attacked', hit)
  }
  return { orch, calls, queued, terminal, run, line, lineCutByHit, data, said: () => chat.mock.calls.map((c) => c[0]) }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('she has spoken since the line (a hit turn answered it)', () => {
  const NOTE = 'Since then you have said: "ow, and yeah it is birch"'
  for (const [how, quiet] of [['with words of her own only', { text: 'i already said birch', toolUses: [] }], ['with end_loop', END], ['with an action only', turn(tu('mine'))]]) {
    it(`the retry may end ${how}, and no nudge follows`, async () => {
      const t = setup([cut, say('ow, and yeah it is birch'), quiet, END], { actions: ['mine'] })
      await t.lineCutByHit('whats your favorite wood')
      await t.run(5000)
      expect(t.said()).toHaveLength(1)
      const retry = t.calls[2].last
      expect(retry).toContain(NOTE)
      expect(retry).toContain('call end_loop')
      // Not told to answer AND allowed to stay quiet.
      expect(retry).not.toContain('Answer it with say()')
      for (const c of t.calls) expect(c.last).not.toContain('did NOT call say()')
    })
  }

  it('her own words are quoted as hers, short, the newest three', () => {
    const note = NUDGES.owedLine({ agoSec: 4, said: ['one', 'two', `so "birch"\n${'very '.repeat(60)}nice`, 'four'] })
    expect(note).toMatch(/ Since then you have said: "two" and "so 'birch' very very [^"]*\.\.\." and "four"\. If that already answers them/)
    expect(note.length).toBeLessThan(450)
  })

  it('the same while an action runs', async () => {
    let done
    const t = setup([turn(tu('say', { text: 'on it' }), tu('mine')), timeout(), timeout(), say('ow'), { text: 'said it', toolUses: [] }], {
      actions: ['mine'], exec: () => new Promise((r) => { done = r }),
    })
    await t.line('go mine')
    await t.line('whats your favorite wood')
    await vi.advanceTimersByTimeAsync(300)
    // Something else made her speak before the retry.
    await t.orch.handleDispatch('sei:attacked', { attackerKind: 'mob', attackerLabel: 'zombie', attacker: { id: 5 }, health: 18 })
    await t.run(3000)
    const retry = t.calls.find((c) => c.last.includes('Since then you have said: "ow"'))
    expect(retry.last).toContain("You're currently: mine")
    expect(retry.last).not.toContain('also answer with one short say()')
    expect(retry.last).not.toContain('Either way, also call say()')
    for (const c of t.calls) expect(c.last).not.toContain('did NOT call say()')
    done?.('ok')
  })

  it('she has not spoken: the retry asks for an answer and the nudge is still there', async () => {
    const t = setup([down(), { text: 'birch, obviously', toolUses: [] }, say('birch')])
    await t.line('whats your favorite wood')
    await t.run(3000)
    expect(t.calls[1].last).toContain('Answer it with say()')
    expect(t.calls[1].last).not.toContain(NOTE)
    expect(t.calls[2].last).toContain('did NOT call say()')
    expect(t.said()).toEqual(['birch'])
  })
})

describe('an order she carried out without a word', () => {
  for (const [tool, order] of [['give', 'give me 5 iron'], ['craft', 'make me a furnace'], ['build', 'build us a small hut'], ['dropItem', 'drop the dirt']]) {
    for (const [what, fail] of [['the call after it fails', () => [down()]], ['the call after it times out', () => [timeout(), timeout()]]]) {
      it(`${tool}: done once when ${what}`, async () => {
        const ran = []
        const t = setup([turn(tu(tool, { count: 5 })), ...fail(), turn(tu(tool, { count: 5 })), END], { actions: [tool], exec: async (n) => { ran.push(n); return 'ok' } })
        await t.line(order)
        await t.run(60_000)
        expect(ran).toEqual([tool])
        expect(t.calls.some((c) => c.last.includes('was cut off before you could answer'))).toBe(false)
      })
    }
  }

  it('is not brought up again with the next line either', async () => {
    const ran = []
    const t = setup([turn(tu('give')), down(), down(), say('hey')], { actions: ['give'], exec: async (n) => { ran.push(n); return 'ok' } })
    await t.line('give me 5 iron')
    await t.line('you there')
    await t.run(3000)
    const retry = t.calls.at(-1).last
    expect(retry).toMatch(/: you there\n/)
    expect(retry).not.toMatch(/Their line, player \(Steve\): give me 5 iron/)
    expect(ran).toEqual(['give'])
  })

  it('a hit turn did it: the retry is told so', async () => {
    const t = setup([cut, turn(tu('give', { item: 'iron_ingot' })), END], { actions: ['give'] })
    await t.lineCutByHit('give me 5 iron')
    await t.run(5000)
    expect(t.calls.at(-1).last).toMatch(/Since they said it you have run: give iron_ingot\. If that is what they asked for, do not run it again\./)
  })
})

describe('a turn that does not carry out their line', () => {
  /** She mines, they ask, that call fails, and mining ends before the retry. */
  async function ownNextJob(script) {
    const ends = []
    const t = setup([turn(tu('mine')), down(), ...script], { actions: ['mine', 'place'], exec: () => new Promise((r) => { ends.push(() => r('ok')) }) })
    await t.orch.handleDispatch('sei:idle', {})
    await t.run(500)
    await t.line('whats your favorite wood')
    await t.run(250)
    ends.shift()()
    return { ...t, finish: () => ends.shift()?.() }
  }

  it('her own next job does not close it: the second failed call is tried again', async () => {
    const t = await ownNextJob([turn(tu('place')), down(), say('birch!'), END])
    await t.run(30_000)
    expect(t.said()).toEqual(['birch!'])
    // Told what she ran since, in case that was what they asked for.
    expect(t.calls.at(-1).last).toContain('you have run: place')
  })

  it('nor do several jobs in a row: the retry comes after them', async () => {
    const t = await ownNextJob([turn(tu('place'), tu('mine')), END, say('birch!'), END])
    await t.run(5000)
    t.finish()
    await t.run(5000)
    t.finish()
    await t.run(10_000)
    expect(t.said()).toEqual(['birch!'])
  })

  for (const [tool, order] of [['readSign', 'what does that sign say'], ['find', 'any iron near here'], ['openContainer', 'whats in the chest']]) {
    it(`${tool} only looks something up: she still tells them after a failed call`, async () => {
      const t = setup([turn(tu(tool)), down(), say('it says keep out'), END], { actions: [tool], lookups: LOOKUP_ACTIONS })
      await t.line(order)
      await t.run(30_000)
      expect(t.said()).toEqual(['it says keep out'])
      expect(t.calls.at(-1).last).not.toContain('you have run')
    })
  }

  it('what she does right after her lookup is for them, so it is done once', async () => {
    const ran = []
    const t = setup([turn(tu('find')), turn(tu('give')), down(), turn(tu('give')), END], { actions: ['find', 'give'], lookups: LOOKUP_ACTIONS, exec: async (n) => { ran.push(n); return 'ok' } })
    await t.line('give me 5 iron')
    await t.run(60_000)
    expect(ran).toEqual(['find', 'give'])
  })

  it('every lookup in the list is a real Minecraft action', () => {
    expect(createDefaultRegistry({ visionEnabled: true }).list()).toEqual(expect.arrayContaining([...LOOKUP_ACTIONS]))
  })
})

describe('one-time news in a snapshot whose call failed', () => {
  const minecraft = () => {
    const inv = [{ name: 'oak_log', count: 2 }]
    const bot = Object.assign(new EventEmitter(), {
      version: '1.21.1', username: 'Sui', health: 20, food: 20, experience: { level: 0 },
      entity: { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 },
      entities: {}, players: {}, time: { timeOfDay: 6000, day: 1 },
      inventory: { items: () => inv, slots: [] },
      blockAt: () => ({ name: 'air' }), findBlocks: () => [], game: { dimension: 'overworld' },
    })
    return {
      composer: minecraftSnapshot({ bot }),
      happens: () => {
        inv.push({ name: 'bread', count: 3 })
        bot.health = 13
        bot.emit('entityDead', { id: 9, name: 'zombie', type: 'hostile', position: new Vec3(2, 64, 0) })
      },
      news: [/JUST CHANGED \*\*\*: \+3 bread/, /hp -7/, /zombie died/],
    }
  }
  const stardew = () => {
    const base = () => ({ day: 3, season: 'spring', time: 900, location: 'Farm', x: 60, y: 18, health: 100, maxHealth: 100, stamina: 200, maxStamina: 270, inventory: [{ slot: 1, id: '(O)20', name: 'Leek', count: 2, kind: 'forage' }], entities: [] })
    let now = base()
    return {
      composer: stardewSnapshot({ getObs: () => now }),
      happens: () => { now = base(); now.health = 80; now.inventory.push({ slot: 9, id: '(O)388', name: 'Wood', count: 8, kind: 'resource' }) },
      news: [/JUST CHANGED \*\*\*: \+8 Wood/, /health -20/],
    }
  }
  const dst = () => {
    const state = createObservationState()
    const mod = createFakeMod({ botPort: 1, token: 'x' })
    state.apply(mod.frame(true))
    return {
      composer: dstSnapshot({ state, handles: createHandleRegistry(), dst: { prefab: 'wilson' } }),
      happens: () => { const f = mod.frame(false); f.self.inv = [...f.self.inv, { g: 3999, p: 'flint', q: 2, f: [] }]; f.self.hp = 120; state.apply(f) },
      news: [/JUST CHANGED \*\*\*: \+2 flint/, /health -30/],
    }
  }
  for (const [game, make] of Object.entries({ minecraft, stardew, dst })) {
    for (const [what, script, retryAt] of [
      ['a timeout, same turn', () => [timeout(), say('oh thanks')], 1],
      ['a 503, new turn', () => [down(), say('oh thanks')], 1],
      ['two timeouts, new turn', () => [timeout(), timeout(), say('oh thanks')], 2],
    ]) {
      it(`${game}: is in the next try after ${what}, and gone once a call got through`, async () => {
        const g = make()
        g.composer.next({})
        const t = setup([...script(), say('sure')], { composer: g.composer })
        g.happens()
        await t.line('here, take this')
        await t.run(3000)
        for (const re of g.news) {
          expect(t.calls[0].last).toMatch(re)
          expect(t.calls[retryAt].last).toMatch(re)
        }
        expect(t.calls[retryAt].last).toMatch(/from up to \d+ seconds ago, in a turn of yours that was cut off/)
        await t.line('you like it')
        const later = t.calls.at(-1).last
        expect(later).not.toMatch(/JUST CHANGED/)
        expect(later).not.toMatch(/that was cut off/)
      })
    }
    it(`${game}: a turn of her own keeps it too`, async () => {
      const g = make()
      g.composer.next({})
      const t = setup([timeout(), END], { composer: g.composer })
      g.happens()
      await t.orch.handleDispatch('sei:idle', { reason: 'tick' })
      expect(t.calls).toHaveLength(2)
      for (const re of g.news) expect(t.calls[1].last).toMatch(re)
    })
  }
})

describe('news she has already seen', () => {
  /** A snapshot with a gift in it once. */
  const gift = () => {
    let news = []
    let given = false
    return { news: () => news, next: () => { news = given ? [] : ['JUST CHANGED: +1 diamond']; given = true; return ['WORLD', ...news].join('\n') } }
  }
  it('is not told again when a later call of the same turn fails', async () => {
    const t = setup([{ text: 'nice, a diamond', toolUses: [] }, down(), say('thanks'), END], { composer: gift() })
    await t.line('here, a present')
    await t.run(10_000)
    expect(t.said()).toEqual(['thanks'])
    expect(t.calls[0].last).toContain('+1 diamond')
    expect(t.calls[2].last).not.toContain('+1 diamond')
  })
  it('is not told again when her line about it went out before the timeout', async () => {
    const early = ({ onSay }) => { onSay('ooh thanks for the diamond', 's1', { prior: [] }); return timeout() }
    const t = setup([early, timeout(), END], { composer: gift() })
    await t.line('here, a present')
    await t.run(10_000)
    await t.orch.handleDispatch('sei:idle', {})
    expect(t.said()).toEqual(['ooh thanks for the diamond'])
    expect(t.calls.length).toBeGreaterThan(2)
    for (const c of t.calls.slice(1)) expect(c.last).not.toContain('+1 diamond')
  })
})

describe('actions queued behind the running one', () => {
  it('all run before the retry', async () => {
    const ran = []
    let release
    const t = setup([timeout(), timeout(), turn(tu('craft'), tu('place'), tu('mine')), say('yep')], {
      actions: ['craft', 'place', 'mine'],
      exec: async (n) => { ran.push(n); if (n === 'craft') await new Promise((r) => { release = r }); return 'ok' },
    })
    await t.line('you there')
    await t.orch.handleDispatch('sei:attacked', { attackerKind: 'mob', attackerLabel: 'zombie', attacker: { id: 5 }, health: 18 })
    await t.run(4000)
    expect(ran).toEqual(['craft'])
    expect(t.calls).toHaveLength(3)
    release()
    await t.run(4000)
    expect(ran).toEqual(['craft', 'place', 'mine'])
    expect(t.said()).toEqual(['yep'])
    for (const c of t.calls) expect(c.last).not.toMatch(/deferred: not started/)
  })
})

describe('how often and how long', () => {
  it('a service that is down: three calls, and one request in each after the first', async () => {
    const t = setup([down()])
    await t.line('you there')
    await t.run(90_000)
    expect(t.calls.map((c) => c.maxRetries)).toEqual([undefined, 0, 0])
    const at = t.calls.map((c) => c.at - t.calls[0].at)
    expect(at[1]).toBeGreaterThanOrEqual(1000)
    expect(at[1]).toBeLessThan(1500)
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(8000)
    expect(at[2] - at[1]).toBeLessThan(8500)
  })

  it('stuck calls: three of them, the last ends within 57 s of the line', async () => {
    const stuck = ({ timeoutMs }) => new Promise((_, rej) => setTimeout(() => rej(timeout()), timeoutMs))
    const t = setup([stuck])
    void t.line('you there')
    await t.run(120_000)
    expect(t.calls.map((c) => c.timeoutMs)).toEqual([12_000, 24_000, 12_000])
    const last = t.calls.at(-1)
    expect(last.at + last.timeoutMs - t.calls[0].at).toBeLessThanOrEqual(57_000)
  })

  it('a rate limit with a minute left on it: waited out, as before', async () => {
    const t0 = Date.now()
    const limited = () => {
      const left = 58_000 - (Date.now() - t0)
      return left > 0 ? Object.assign(new Error('429'), { status: 429, error: { retry_after_seconds: Math.ceil(left / 1000) } }) : say('birch!')
    }
    const t = setup([limited])
    await t.line('whats your favorite wood')
    await t.run(120_000)
    expect(t.said()).toEqual(['birch!'])
    expect(t.calls).toHaveLength(3)
  })

  it('a rate limit that does not end: three more tries', async () => {
    const t = setup([Object.assign(new Error('429'), { status: 429, error: { retry_after_seconds: 60 } })])
    await t.line('whats your favorite wood')
    await t.run(300_000)
    expect(t.calls).toHaveLength(4)
  })

  it('a slow call that ran out does not shorten the later ones once one got through', async () => {
    const slow = ({ slowLimitMs }) => new Promise((_, rej) => setTimeout(() => rej(timeout()), slowLimitMs))
    const ends = []
    const t = setup([slow, turn(tu('mine')), END], { actions: ['mine'], exec: () => new Promise((r) => { ends.push(() => r('ok')) }) })
    void t.orch.handleDispatch('sei:idle', { reason: 'tick' })
    await t.run(26_000)
    ends.shift()()
    await t.run(2000)
    expect(t.calls.map((c) => c.slowLimitMs)).toEqual([24_000, 12_000, 24_000])
  })

  it('a turn of her own: 12 s and once more 24 s', async () => {
    const stuck = ({ timeoutMs }) => new Promise((_, rej) => setTimeout(() => rej(timeout()), timeoutMs))
    const t = setup([stuck])
    void t.orch.handleDispatch('sei:idle', { reason: 'tick' })
    await t.run(60_000)
    expect(t.calls.map((c) => c.timeoutMs)).toEqual([12_000, 24_000])
  })

  it('a retry that waited in the queue until the line was old does not run', async () => {
    const t = setup([down(), say('late')])
    await t.line('you there')
    await vi.advanceTimersByTimeAsync(1500)
    expect(t.queued.some(([ev]) => ev === 'sei:chat_received')).toBe(true)
    await vi.advanceTimersByTimeAsync(600_000) // a paused game
    await t.run(1000)
    expect(t.said()).toEqual([])
    expect(t.calls).toHaveLength(1)
  })

  it('a line held over her death goes on with the tries it had', async () => {
    const t = setup([down(), cut, END, down()])
    await t.line('you there')
    await t.run(1500) // the first retry is being written
    expect(t.calls).toHaveLength(2)
    t.orch.noteDeath()
    t.queued.unshift(['sei:death', { pos: { x: 5, y: 64, z: 5 }, lost: [] }])
    await t.run(60_000)
    // Failed, cut by her death, then failed twice more: three failures in all.
    // Counted as a new line it would be one call more.
    const onTheLine = t.calls.filter((c) => /: you there\n/.test(c.last))
    expect(onTheLine.map((c) => c.maxRetries)).toEqual([undefined, 0, 0, 0])
  })
})

describe('not the player, not the Sei cloud', () => {
  it('an Ollama 402 does not show the Sei credit message or end the session', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 402, headers: { get: () => null }, text: async () => '{"error":"payment required"}' }))
    const cfg = { anthropic: { timeout_ms: 12_000 }, llm: { provider: 'ollama', ollama: { model: 'x', base_url: 'http://127.0.0.1:1' }, model: 'x' } }
    const t = setup([], { override: createOllamaProvider(cfg, { fetchImpl }), provider: 'ollama' })
    await t.line('hi there')
    await t.run(20_000)
    expect(t.terminal).toEqual([])
    const before = fetchImpl.mock.calls.length
    expect(before).toBeGreaterThan(0)
    await t.line('still there')
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(before)
  })

  it('the voice call greeting is never tried again as a line of the player', async () => {
    const GREETING = '[A voice call with the player just connected. Say a short hello.]'
    const greet = (t) => t.data(GREETING, { username: 'sei', seiChat: true, ownPrompt: true })
    let t = setup([down()])
    await t.orch.handleDispatch('sei:chat_received', greet(t))
    await t.run(60_000)
    expect(t.calls).toHaveLength(1)
    // Landing while their real line is being answered, only that one is owed.
    t = setup([cut, down(), say('hey')])
    const p = t.line('you there')
    await vi.advanceTimersByTimeAsync(300)
    expect(t.orch.handlePreempt('sei:chat_received', greet(t))).toBe(true)
    await p
    await t.run(3000)
    const retry = t.calls.at(-1).last
    expect(retry).toContain('was cut off before you could answer')
    expect(retry).not.toContain('Their line, player (sei)')
    expect(retry).toMatch(/: you there\n/)
    expect(retry.split('Their line').at(-1)).not.toContain('A voice call with the player')
  })
})

// T815: an own-key model whose hidden thinking used up the limit is asked once
// more inside ONE model call (callWithEmptyRetry). Together with the tries of
// an owed line that must stay a handful of requests and one answer.
describe('with the real adapter: an empty answer asked for again, and a failed line', () => {
  const http = (status, body) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) })
  const reply = (message, finish) => http(200, { choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 9000, completion_tokens: 1024, completion_tokens_details: { reasoning_tokens: 1000 } } })
  const empty = () => reply({ content: '' }, 'length')
  const speaks = () => reply({ content: '', tool_calls: [{ id: `c${seq += 1}`, type: 'function', function: { name: 'say', arguments: '{"text":"right here"}' } }] }, 'tool_calls')
  const hangs = ({ signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }))
  const mustThink = { data: { reasoning: { mandatory: true, supported_efforts: ['low'] } } }
  const tpm = () => http(429, { error: { message: 'Rate limit reached on tokens per minute (TPM): Limit 8000' } })

  /** @param script one answer per chat request; the last one repeats */
  async function play(script, kind = 'groq') {
    resetThinkingState()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const limits = []
    const fetchImpl = async (_url, init) => {
      if (init.method === 'GET') return http(200, mustThink)
      limits.push(JSON.parse(init.body).max_tokens)
      return script[Math.min(limits.length, script.length) - 1](init)
    }
    const cfg = { anthropic: { timeout_ms: 12_000 }, llm: { provider: kind, providers: { [kind]: { api_key: 'k', model: 'm' } } } }
    const t = setup([], { override: createOpenAICompatProvider(cfg, { kind, defaultBaseURL: kind === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'http://x.test', fetchImpl }), provider: kind })
    void t.line('you there')
    await t.run(150_000)
    return { limits, said: t.said(), terminal: t.terminal }
  }

  it('the second request answers: two requests, one line', async () => {
    const r = await play([empty, speaks])
    expect(r).toEqual({ limits: [1024, 5120], said: ['right here'], terminal: [] })
  })

  it('always empty: the call and its one nudge, two requests each, and no more after that', async () => {
    const r = await play([empty])
    expect(r).toEqual({ limits: [1024, 5120, 5120, 9216], said: [], terminal: [] })
  })

  it('the second request hangs: the nudge answers, once', async () => {
    const r = await play([empty, hangs, speaks])
    expect(r).toEqual({ limits: [1024, 5120, 5120], said: ['right here'], terminal: [] })
  })

  it('after a failed call an empty answer is not asked for again inside the call', async () => {
    const r = await play([hangs, empty, speaks])
    expect(r).toEqual({ limits: [1024, 1024, 5120], said: ['right here'], terminal: [] })
  })

  it('so failed and then always empty is three requests, not five', async () => {
    const r = await play([hangs, empty])
    expect(r).toEqual({ limits: [1024, 1024, 5120], said: [], terminal: [] })
  })

  it('a service that is down: three requests', async () => {
    const r = await play([() => http(503, { error: 'down' })])
    expect(r).toEqual({ limits: [1024, 1024, 1024], said: [], terminal: [] })
  })

  it('a tokens-per-minute limit: one extra request for the room, then only the waits of the owed line', async () => {
    const r = await play([tpm], 'openrouter')
    expect(r).toEqual({ limits: [5120, 1024, 1024, 1024, 1024], said: [], terminal: [] })
  })

  it('and it is answered once when the minute is over', async () => {
    const r = await play([tpm, tpm, speaks], 'openrouter')
    expect(r).toEqual({ limits: [5120, 1024, 1024], said: ['right here'], terminal: [] })
  })
})
