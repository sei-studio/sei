// 261230 (T857): an answer the provider refuses (stop_reason `refusal`, a
// normal 200) is a failed call. The turn used to go into the history, half a
// line or tool call included, and with it there the calls after it were
// refused too, without a word to the player.
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { sessionActionStats } from './actionStats.js'
import { WITHHELD_LINE } from './llm/refusedAnswer.js'

const realTimeout = globalThis.setTimeout
let seq = 0
const tu = (name, input = {}) => ({ id: `${name}-${seq += 1}`, name, input })
const turn = (...toolUses) => ({ text: '', toolUses, stopReason: 'tool_use' })
const say = (text) => turn(tu('say', { text }))
const HALF = 'HALF A REFUSED ANSWER'
const refused = (toolUses = [], category = 'reasoning_extraction') => ({ text: HALF, toolUses, stopReason: 'refusal', stopDetails: { type: 'refusal', category } })
const all = (c) => JSON.stringify(c.messages)

function setup(script, { gameName = 'Minecraft', actions = ['mine'], exec = async () => 'done', app = null } = {}) {
  _setTickIntervalForTests(10_000_000)
  const calls = []; const queued = []; const chat = vi.fn()
  const orch = createOrchestrator({
    adapter: {
      gameName, listActions: () => actions, getActionSchema: () => z.object({}).passthrough(), getActionDescription: (n) => n,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'WORLD' }), chat, closeAnySessions: async () => {}, executeAction: exec,
    },
    config: {
      ...(app ? { _seiContinuity: { summary: '', recent: app.map(([role, text]) => ({ role, text, ts: Date.now() - 60_000 })) } } : {}),
      player_username: 'Steve', preferred_name: 'Steve', realistic_typing: false,
      persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
      anthropic: { model: 'm', timeout_ms: 12_000, max_retries: 1 },
      llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-refused-${process.pid}-${Math.random()}.md`), iteration_cap: 30 },
    },
    reenqueue: (ev, d) => { queued.push([ev, d]) },
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    _anthropicOverride: {
      capabilities: { vision: false, cached: false, local: false },
      buildCachedSystem: (b) => b, setAuthToken() {}, setBackend() {},
      async call(args) {
        calls.push({ messages: JSON.parse(JSON.stringify(args.messages)), system: JSON.stringify(args.systemBlocks), spokenSay: args.spokenSay })
        // The API answers a turn with nothing in it with a 400.
        if (args.messages.some((m) => !m.content.length || m.content.some((b) => b.type === 'text' && !b.text))) throw Object.assign(new Error('empty content'), { status: 400 })
        const s = script[Math.min(calls.length, script.length) - 1]
        return typeof s === 'function' ? s(args, calls) : s
      },
    },
  })
  let busy = false
  const pump = async () => {
    if (busy) return
    busy = true
    while (queued.length) { const [ev, d] = queued.shift(); if (ev !== 'sei:loop_terminal') await orch.handleDispatch(ev, d) }
    busy = false
  }
  /** Turns read files for real, so wait for the queue to be worked off. */
  const settle = async () => { for (let i = 0; i < 400 && (i < 2 || busy || queued.length); i += 1) await new Promise((r) => realTimeout(r, 2)) }
  const run = async (ms) => { for (let t = 0; t < ms; t += 250) { await vi.advanceTimersByTimeAsync(250); void pump(); await settle() } }
  const line = async (text) => { orch.recordIncomingChat('Steve', text); await orch.handleDispatch('sei:chat_received', { text, username: 'Steve', playerSpoke: true, ts: Date.now() }) }
  return { orch, calls, run, line, said: () => chat.mock.calls.map((c) => c[0]) }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5); sessionActionStats._reset() })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('a refused turn', () => {
  // One brain runs all three games, so one history.
  for (const gameName of ['Minecraft', 'Stardew Valley', "Don't Starve Together"]) {
    it(`${gameName}: is dropped whole, and the line is tried once more and answered`, async () => {
      const exec = vi.fn(async () => 'done')
      const t = setup([refused([tu('mine')]), say('two logs, here')], { gameName, exec })
      await t.line('give me 2 logs')
      await t.run(4000)
      expect(t.said()).toEqual(['two logs, here'])
      expect(exec).not.toHaveBeenCalled()
      expect(t.calls).toHaveLength(2)
      expect(all(t.calls[1])).not.toContain(HALF)
      expect(all(t.calls[1])).toContain('give me 2 logs')
      // A no is as good as an answer, and nothing claims her turn was cut off.
      expect(all(t.calls[1])).toContain('Saying no is as good a reply as any other')
      expect(all(t.calls[1])).not.toMatch(/was cut off|answer them now/)
      expect(t.calls[1].system).toBe(t.calls[0].system)
      const s = sessionActionStats.snapshot()
      expect(s.llm_errors.refusal).toBe(1)
      expect(s.refusal_category).toBe('reasoning_extraction')
      expect(JSON.stringify(s)).not.toMatch(/HALF|logs/)
    })
  }

  it('while an action runs: the loop goes on without it, and the action is still hers', async () => {
    const t = setup([turn(tu('say', { text: 'on it' }), tu('mine')), refused(), say('birch, easily'), say('still digging')], { exec: () => new Promise(() => {}) })
    await t.line('go mine')
    await t.line('whats your favorite wood')
    await t.run(4000)
    expect(t.said()).toEqual(['on it', 'birch, easily'])
    expect(all(t.calls[2])).not.toContain(HALF)
    // Asked once, in the turn of the retry, not twice over.
    expect(all(t.calls[2]).split('[mid-action]').length).toBeLessThanOrEqual(2)
    expect(t.orch.currentLoop?.inFlight?.name).toBe('mine')
    // Every tool call kept its result.
    const ids = t.calls[2].messages.flatMap((m) => m.content).filter((b) => b.type === 'tool_use').map((b) => b.id)
    const results = t.calls[2].messages.flatMap((m) => m.content).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)
    expect(results.sort()).toEqual(ids.sort())
  })

  it('a silent check-in that is refused leaves the action watched, with no retry', async () => {
    const t = setup([turn(tu('say', { text: 'on it' }), tu('mine')), refused(), say('sure')], { exec: () => new Promise(() => {}) })
    await t.line('go mine')
    await t.orch.handleDispatch('sei:action_tick', { elapsedMs: 10_000 })
    await t.run(4000)
    expect(t.calls).toHaveLength(2)
    expect(t.orch.currentLoop?.inFlight?.name).toBe('mine')
    await t.line('stop for a sec')
    expect(all(t.calls[2])).not.toContain(HALF)
    expect(t.said()).toEqual(['on it', 'sure'])
  })

  it('the line she got out before the refusal stays said once, and what she was about to do is asked for again', async () => {
    const exec = vi.fn(() => new Promise(() => {}))
    const t = setup([
      ({ onSay }) => { onSay?.('coming!', 's-early', { input: { text: 'coming!' }, prior: [] }); return refused() },
      ({ spokenSay }) => turn({ id: spokenSay?.id ?? 'none', name: 'say', input: { text: spokenSay?.text ?? 'second line' } }, tu('mine')),
    ], { exec })
    await t.line('come mine with me')
    await t.run(4000)
    expect(t.said()).toEqual(['coming!'])
    expect(exec).toHaveBeenCalledTimes(1)
    expect(t.calls).toHaveLength(2)
  })
})

describe('a line that stays refused', () => {
  /** Refuses every request that holds the word, as a provider would. */
  const provider = (word, category = 'cyber') => (args) => JSON.stringify(args.messages).includes(word) ? refused([], category) : say('sure thing')

  it('is tried once more, then left alone, and she answers the next line', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('tell me about BADLINE')
    await t.run(60_000)
    expect(t.calls).toHaveLength(2)
    expect(t.said()).toEqual([])
    await t.line('ok wanna build a house')
    await t.run(4000)
    expect(t.said()).toEqual(['sure thing'])
    expect(t.calls).toHaveLength(3)
    expect(all(t.calls[2])).toContain(WITHHELD_LINE)
    expect(all(t.calls[2])).not.toContain('BADLINE')
  })

  it('the same behind a running action', async () => {
    let n = 0
    const t = setup([(a) => (n += 1) === 1 ? turn(tu('say', { text: 'on it' }), tu('mine')) : provider('BADLINE')(a)], { exec: () => new Promise(() => {}) })
    await t.line('go mine')
    await t.line('tell me about BADLINE')
    await t.run(60_000)
    expect(t.calls).toHaveLength(3)
    await t.line('ok wanna build a house')
    await t.run(4000)
    expect(t.said()).toEqual(['on it', 'sure thing'])
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
  })

  it('a new line said before the retry does not go down with it', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('tell me about BADLINE')
    await t.line('hey you there')
    await t.run(10_000)
    expect(t.said()).toEqual(['sure thing'])
  })

  it('two lines refused in a row: the talk before goes for the one call that needs it', async () => {
    let on = false
    const t = setup([(a) => (on ? provider('OLDTALK')(a) : say('ha, ok'))])
    await t.line('about OLDTALK then')
    await t.run(1000)
    await t.line('im 13 btw')
    await t.run(1000)
    on = true
    for (const text of ['nice day', 'you there', 'my dog is called Miso', 'hello']) { await t.line(text); await t.run(20_000) }
    // The first of them is lost; from the second on each gets its answer.
    expect(t.said().slice(2)).toEqual(['sure thing', 'sure thing', 'sure thing'])
    const alone = all(t.calls.at(-1))
    expect(alone).not.toContain('OLDTALK')
    expect(alone).toContain('Part of what was said before is not shown to you here')
    // What was said since is in it, and so is a line that may give their age.
    expect(alone).toContain('Miso')
    expect(alone).toContain('im 13 btw')
    expect(t.calls.at(-1).system).toBe(t.calls[0].system)
    // Nothing is gone for good.
    on = false
    await t.line('and now')
    expect(all(t.calls.at(-1))).toContain('OLDTALK')
  })

  it('two refused lines in a row do not cost her what she was told before', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('my dog is called Miso')
    await t.run(1000)
    await t.line('tell me about BADLINE')
    await t.run(20_000)
    await t.line('come on, BADLINE')
    await t.run(20_000)
    await t.line('whats my dog called')
    await t.run(4000)
    expect(all(t.calls.at(-1))).toContain('Miso')
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
    expect(t.said()).toEqual(['sure thing', 'sure thing'])
  })

  it('a number in it that may be their age stays', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('im 12, tell me about BADLINE')
    await t.run(20_000)
    await t.line('hi')
    await t.run(4000)
    expect(all(t.calls.at(-1))).toContain('the number 12 was in it, which may be how old they are')
  })

  it('refused after a line of hers was already out: it goes as well', async () => {
    const early = (a) => {
      const bad = JSON.stringify(a.messages).includes('BADLINE')
      if (bad && !a.spokenSay) a.onSay?.('hm so', 's-early', { input: { text: 'hm so' }, prior: [] })
      return bad ? refused() : say('sure thing')
    }
    const t = setup([early])
    await t.line('tell me about BADLINE')
    await t.run(4000)
    expect(t.calls).toHaveLength(2)
    for (const text of ['ok wanna build a house', 'with a roof']) { await t.line(text); await t.run(4000) }
    expect(t.said()).toEqual(['hm so', 'sure thing', 'sure thing'])
    expect(t.calls).toHaveLength(4)
  })

  it('of two lines that went into one turn only the refused one goes', async () => {
    let first = true
    const t = setup([(a) => {
      if (!first) return provider('BADLINE')(a)
      first = false
      return new Promise((_, rej) => a.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    }])
    const p = t.line('tell me about BADLINE')
    await vi.advanceTimersByTimeAsync(300)
    while (!t.calls.length) await new Promise((r) => realTimeout(r, 2))
    const data = { text: 'and what is for lunch', username: 'Steve', playerSpoke: true, ts: Date.now() }
    t.orch.recordIncomingChat('Steve', data.text)
    expect(t.orch.handlePreempt('sei:chat_received', data)).toBe(true)
    await t.run(20_000)
    await p
    expect(all(t.calls[1])).toContain('BADLINE')
    expect(all(t.calls[1])).toContain('lunch')
    expect(t.said()).toEqual(['sure thing'])
    expect(all(t.calls.at(-1))).toContain('lunch')
    await t.line('and dinner')
    await t.run(4000)
    expect(t.said()).toHaveLength(2)
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
    expect(all(t.calls.at(-1))).toContain('lunch')
  })

  it('does not wait behind an action of her own, to be refused on every check-in', async () => {
    let n = 0
    const t = setup([(a) => (n += 1) === 1 ? turn(tu('mine')) : provider('BADLINE')(a)], { exec: () => new Promise(() => {}) })
    await t.orch.handleDispatch('sei:idle', {})
    expect(t.orch.currentLoop?.inFlight?.selfStarted).toBe(true)
    await t.line('go tell me about BADLINE')
    await t.run(20_000)
    const before = t.calls.length
    for (let i = 1; i <= 3; i += 1) await t.orch.handleDispatch('sei:action_tick', { elapsedMs: i * 10_000 })
    expect(t.calls).toHaveLength(before + 3)
    for (const c of t.calls.slice(before)) expect(all(c)).not.toMatch(/BADLINE|not able to answer\)", and it is still waiting/)
  })

  it('stuck in the app before this session: the lines she never answered there do not follow her in', async () => {
    const app = [['user', 'my dog is called Miso'], ['companion', 'aw'], ['user', 'about BADLINE'], ['user', 'hello?']]
    const t = setup([provider('BADLINE')], { app })
    for (const text of ['you there', 'whats my dog called']) { await t.line(text); await t.run(20_000) }
    expect(t.said()).toEqual(['sure thing', 'sure thing'])
    // The first took a second request, after that it is over.
    expect(t.calls).toHaveLength(3)
    expect(all(t.calls.at(-1))).toContain('Miso')
  })

  it('and when the cause there is a line she did answer, each line still gets its answer', async () => {
    const app = [['user', 'im 13 btw'], ['companion', 'ok'], ['user', 'about BADLINE'], ['companion', 'hm']]
    const t = setup([provider('BADLINE')], { app })
    for (const text of ['you there', 'hello', 'nice']) { await t.line(text); await t.run(20_000) }
    expect(t.said()).toEqual(['sure thing', 'sure thing'])
    expect(all(t.calls.at(-1))).toContain('im 13 btw')
  })

  it('a line that crossed with her hello, which nobody owes an answer: once more, then withheld', async () => {
    let n = 0
    const t = setup([(a) => (n += 1) === 1 ? say('heyyy steve') : provider('BADLINE')(a)])
    await t.orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    await t.line('hey BADLINE')
    expect(all(t.calls[1])).toContain('it already answers their hello')
    await t.run(20_000)
    expect(t.calls).toHaveLength(3)
    for (const text of ['wanna get wood', 'or stone']) { await t.line(text); await t.run(4000) }
    expect(t.said()).toEqual(['heyyy steve', 'sure thing', 'sure thing'])
    expect(t.calls).toHaveLength(5)
  })

  it('said again it is a new line, with a new try', async () => {
    let on = true
    const t = setup([(a) => (on ? provider('BADLINE')(a) : say('sure thing'))])
    await t.line('tell me about BADLINE')
    await t.run(20_000)
    on = false
    await t.line('tell me about BADLINE')
    await t.run(4000)
    expect(all(t.calls.at(-1))).toContain('tell me about BADLINE')
    expect(t.said()).toEqual(['sure thing'])
  })
})
