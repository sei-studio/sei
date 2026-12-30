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
import { WITHHELD_LINE } from './convoMemory.js'

const realTimeout = globalThis.setTimeout
let seq = 0
const tu = (name, input = {}) => ({ id: `${name}-${seq += 1}`, name, input })
const turn = (...toolUses) => ({ text: '', toolUses, stopReason: 'tool_use' })
const say = (text) => turn(tu('say', { text }))
const HALF = 'HALF A REFUSED ANSWER'
const refused = (toolUses = [], category = 'reasoning_extraction') => ({ text: HALF, toolUses, stopReason: 'refusal', stopDetails: { type: 'refusal', category } })
const all = (c) => JSON.stringify(c.messages)

function setup(script, { gameName = 'Minecraft', actions = ['mine'], exec = async () => 'done' } = {}) {
  _setTickIntervalForTests(10_000_000)
  const calls = []; const queued = []; const chat = vi.fn()
  const orch = createOrchestrator({
    adapter: {
      gameName, listActions: () => actions, getActionSchema: () => z.object({}).passthrough(), getActionDescription: (n) => n,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'WORLD' }), chat, closeAnySessions: async () => {}, executeAction: exec,
    },
    config: {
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
        calls.push({ messages: JSON.parse(JSON.stringify(args.messages)), spokenSay: args.spokenSay })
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
      expect(all(t.calls[1])).toContain('say so in your own words')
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

  it('two lines refused in a row: the cause sits further back, so the talk before goes', async () => {
    let on = false
    const t = setup([(a) => (on ? provider('OLDTALK')(a) : say('ha, ok'))])
    await t.line('about OLDTALK then')
    await t.run(1000)
    on = true
    await t.line('nice day')
    await t.run(20_000)
    await t.line('you there')
    await t.run(20_000)
    await t.line('hello')
    await t.run(20_000)
    expect(t.said()).toEqual(['ha, ok', 'sure thing'])
    expect(all(t.calls.at(-1))).not.toContain('OLDTALK')
  })
})
