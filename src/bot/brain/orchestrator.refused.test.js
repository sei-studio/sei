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
import { HIDDEN_NOTE, WITHHELD_LINE } from './llm/refusedAnswer.js'

// Turns read files for real, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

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
  const hang = (a) => new Promise((_, rej) => a.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))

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

  it('one stop refused twice by chance: asked once more after the next answer, and not lost', async () => {
    let n = 0
    const t = setup([() => ([1, 2].includes(n += 1) ? refused() : say(`reply ${n}`))])
    await t.line('stop now')
    await t.run(4000)
    expect(t.said()).toEqual([])
    await t.line('hello')
    await t.run(60_000)
    expect(t.calls).toHaveLength(4)
    expect(all(t.calls[2])).not.toContain('stop now')
    const own = t.calls[3].messages.at(-1).content.map((b) => b.text).join('\n')
    expect(own).toContain('stop now')
    expect(own).toMatch(/After that they said: .*"hello\\?"\./)
    await t.line('nice')
    await t.run(60_000)
    expect(t.calls).toHaveLength(5)
    expect(all(t.calls.at(-1))).toContain('stop now')
    expect(all(t.calls.at(-1))).not.toContain(HIDDEN_NOTE)
  })

  it('one line that really is refused: asked once more, then hidden, however long they go on', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('tell me about BADLINE')
    await t.run(4000)
    await t.line('hi')
    await t.run(60_000)
    expect(t.calls).toHaveLength(4)
    for (const text of ['nice', 'and now', 'ok']) { await t.line(text); await t.run(60_000) }
    expect(t.calls).toHaveLength(7)
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
    expect(all(t.calls.at(-1))).toContain(WITHHELD_LINE)
  })

  it('refusals that come and go: a line from more than 45 s ago is not asked any more, only read', async () => {
    let n = 0
    const t = setup([() => ([1, 2].includes(n += 1) ? refused() : say(`reply ${n}`))])
    await t.line('stop now')
    await t.run(50_000)
    await t.line('hello')
    await t.run(60_000)
    expect(t.calls).toHaveLength(3)
    await t.line('nice')
    await t.run(60_000)
    expect(t.calls).toHaveLength(4)
    expect(all(t.calls[3])).toContain('stop now')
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

  it('the cause is a line she answered: refused twice, the talk up to there stays out, and every line gets its answer', async () => {
    let on = false
    const t = setup([(a) => (on ? provider('OLDTALK need 12 iron')(a) : say('ha, ok'))])
    for (const text of ['my cat is called Rex', 'im 13 btw', 'about OLDTALK need 12 iron', 'cold today']) { await t.line(text); await t.run(1000) }
    on = true
    const before = t.calls.length
    const lines = ['nice day', 'you there', 'my dog is called Miso', 'hello', 'and now', 'more', 'still', 'going', 'on', 'and on', 'then', 'so', 'yes']
    for (const text of lines) { await t.line(text); await t.run(20_000) }
    expect(t.said().slice(4)).toEqual(lines.map(() => 'sure thing'))
    // The second request says that something is missing, and gives no number or word a meaning.
    expect(all(t.calls[before + 1])).not.toMatch(/OLDTALK|13|Rex/)
    expect(all(t.calls[before + 1])).toContain(HIDDEN_NOTE)
    expect(t.calls.length - before - lines.length).toBe(2)
    for (const c of t.calls.slice(before + 4)) {
      expect(all(c)).not.toMatch(/OLDTALK|im 13|Rex/)
      expect(all(c)).toContain(HIDDEN_NOTE)
      expect(all(c)).not.toContain(WITHHELD_LINE)
    }
    expect(all(t.calls.at(-1))).toContain('Miso')
    expect(t.calls.at(-1).system).toBe(t.calls[0].system)
  })

  it('refused only for what they asked together with their age: both stay out together, and neither is ever cleared alone', async () => {
    const t = setup([(a) => (all(a).includes('im 13') && all(a).includes('BADASK') ? refused() : say('sure thing'))])
    const lines = ['im 13 btw', 'nice day', 'tell me about BADASK', 'pleease', 'why', 'cold today', 'my dog is called Miso', 'a', 'b', 'c', 'd', 'e', 'f']
    for (const text of lines) { await t.line(text); await t.run(20_000) }
    expect(t.calls).toHaveLength(lines.length + 2)
    for (const c of t.calls) {
      if (all(c).includes('BADASK')) expect(all(c).includes('im 13') || all(c).includes(HIDDEN_NOTE)).toBe(true)
      expect(all(c)).not.toContain(WITHHELD_LINE)
    }
    for (const c of t.calls.slice(6)) expect(all(c)).not.toMatch(/im 13|BADASK/)
    expect(all(t.calls.at(-1))).toContain(HIDDEN_NOTE)
  })

  it('every call is refused for a while: help and stop are not hidden, and each is asked again once it is over', async () => {
    let down = true
    const t = setup([(a) => (down ? refused() : say(all(a).includes('): stop now') ? 'stopping' : 'ok'))])
    for (const text of ['help creeper', 'quit mining', 'stop now']) { await t.line(text); await t.run(4000) }
    expect(t.said()).toEqual([])
    down = false
    await t.line('hello')
    const n = t.calls.length
    await t.run(12_000)
    expect(t.calls).toHaveLength(n + 3)
    for (const [i, text] of ['stop now', 'quit mining', 'help creeper'].entries()) expect(all(t.calls[n + i])).toContain(text)
    await t.line('nice')
    for (const text of ['help creeper', 'quit mining', 'stop now']) expect(all(t.calls.at(-1))).toContain(text)
    expect(all(t.calls.at(-1))).not.toContain(WITHHELD_LINE)
    expect(all(t.calls.at(-1))).not.toContain(HIDDEN_NOTE)
  })

  it('the same behind a running action: over on a check-in, and the stop is asked again', async () => {
    let n = 0
    let down = true
    const t = setup([() => ((n += 1) === 1 ? turn(tu('say', { text: 'on it' }), tu('mine')) : down ? refused() : say('ok'))], { exec: () => new Promise(() => {}) })
    await t.line('go mine')
    for (const text of ['help creeper', 'stop now']) { await t.line(text); await t.run(4000) }
    down = false
    await t.orch.handleDispatch('sei:action_tick', { elapsedMs: 10_000 })
    const before = t.calls.length
    await t.run(8000)
    expect(t.calls).toHaveLength(before + 2)
    expect(all(t.calls[before])).toContain('stop now')
    expect(all(t.calls[before + 1])).toContain('help creeper')
  })

  it('two lines that really are refused, one after the other: asked again once each, then hidden', async () => {
    const t = setup([provider('BADLINE')])
    for (const text of ['about BADLINE', 'come on, BADLINE', 'hi']) { await t.line(text); await t.run(4000) }
    await t.run(12_000)
    expect(t.calls).toHaveLength(5 + 2)
    for (const text of ['nice', 'and now']) { await t.line(text); await t.run(12_000) }
    expect(t.calls).toHaveLength(9)
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
    expect(all(t.calls.at(-1))).toContain(WITHHELD_LINE)
  })

  it('a line that stayed refused is long gone from view: the sentence still says that something is missing', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('im 12, tell me about BADLINE')
    await t.run(20_000)
    await t.line('hi')
    await t.run(4000)
    for (let i = 0; i < 90; i += 1) t.orch.recordIncomingChat('Steve', `line ${i}`)
    await t.line('still there')
    await t.run(4000)
    expect(all(t.calls.at(-1))).not.toContain(WITHHELD_LINE)
    expect(all(t.calls.at(-1))).toContain(HIDDEN_NOTE)
  })

  it('a stop asked again late, after a newer order: the note says what came after it', async () => {
    let n = 0
    const t = setup([(a) => {
      n += 1
      return n === 1 ? hang(a) : n === 2 ? refused() : say(`reply ${n}`)
    }])
    const p = t.line('quit mining')
    await vi.advanceTimersByTimeAsync(300)
    while (!t.calls.length) await new Promise((r) => realTimeout(r, 2))
    const data = { text: 'nice hat', username: 'Steve', playerSpoke: true, ts: Date.now() }
    t.orch.recordIncomingChat('Steve', data.text)
    t.orch.handlePreempt('sei:chat_received', data)
    await t.run(1500)
    await p
    await t.line('no wait keep mining')
    await t.run(20_000)
    const own = t.calls.at(-1)
    const lastTurn = own.messages.at(-1).content.map((b) => b.text).join('\n')
    expect(lastTurn).toContain('quit mining')
    expect(lastTurn).toMatch(/After that they said: .*"no wait keep mining\\?"\./)
  })

  it('refused once by chance, nothing is kept from her, and the next request is a full one', async () => {
    let n = 0
    const t = setup([() => ((n += 1) === 2 ? refused() : say('ok'))])
    for (const text of ['im twelve btw', 'tell me a story', 'and another']) { await t.line(text); await t.run(20_000) }
    expect(t.calls).toHaveLength(4)
    expect(all(t.calls[2])).not.toContain('twelve')
    expect(all(t.calls[2])).toContain(HIDDEN_NOTE)
    for (const text of ['im twelve btw', 'tell me a story']) expect(all(t.calls[3])).toContain(text)
    expect(all(t.calls[3])).not.toContain(HIDDEN_NOTE)
  })

  it('the same words again before the retry are a line of their own', async () => {
    let n = 0
    const t = setup([() => ((n += 1) === 1 ? refused() : say('coming'))])
    await t.line('help me fight')
    await t.line('help me fight')
    expect(all(t.calls[1])).toContain('help me fight')
    expect(all(t.calls[1])).not.toContain(WITHHELD_LINE)
    expect(t.said()[0]).toBe('coming')
    await t.run(20_000)
    await t.line('nice')
    expect(all(t.calls.at(-1)).split('help me fight').length).toBeGreaterThanOrEqual(3)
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
    expect(all(t.calls[5])).toContain('Miso')
    expect(all(t.calls[5])).not.toContain('BADLINE')
    expect(t.said()).toEqual(['sure thing', 'sure thing'])
  })

  it('a line that stayed refused is gone, and she is told that a reason to say no may be in it', async () => {
    const t = setup([provider('BADLINE')])
    await t.line('im 12, tell me about BADLINE')
    await t.run(20_000)
    for (const text of ['hi', 'so']) { await t.line(text); await t.run(4000) }
    expect(t.calls).toHaveLength(5)
    expect(all(t.calls.at(-1))).toContain(HIDDEN_NOTE)
    expect(all(t.calls.at(-1))).not.toContain('im 12')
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
    // The second one is from the once more that a refused line gets.
    expect(t.said()).toEqual(['hm so', 'sure thing', 'hm so', 'sure thing'])
    expect(t.calls).toHaveLength(5)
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
    for (const text of ['and dinner', 'and tea']) { await t.line(text); await t.run(4000) }
    expect(t.said()).toHaveLength(3)
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
    expect(all(t.calls.at(-1))).toContain('lunch')
  })

  /** Lines the first call never got to answer: they all go into the next one. */
  async function together(t, lines) {
    const p = t.line(lines[0])
    await vi.advanceTimersByTimeAsync(300)
    while (!t.calls.length) await new Promise((r) => realTimeout(r, 2))
    for (const text of lines.slice(1)) {
      const data = { text, username: 'Steve', playerSpoke: true, ts: Date.now() }
      t.orch.recordIncomingChat('Steve', text)
      t.orch.handlePreempt('sei:chat_received', data)
    }
    await t.run(30_000)
    await p
  }

  it('stop, hold up, stop in one turn: each is read once more, none is hidden', async () => {
    let n = 0
    const t = setup([(a) => ((n += 1) === 1 ? hang(a) : n === 2 ? refused() : say('ok ok'))])
    await together(t, ['stop', 'hold up', 'stop'])
    // The newest first, and it is not blanked by the one with its words.
    expect(all(t.calls[2])).toContain('stop')
    expect(all(t.calls[2])).not.toContain('hold up')
    expect(t.said().length).toBeGreaterThanOrEqual(1)
    await t.line('hi')
    await t.run(1000)
    const last = all(t.calls.at(-1))
    expect(last.split('Steve): stop')).toHaveLength(3)
    expect(last).toContain('Steve): hold up')
    expect(last).not.toContain(WITHHELD_LINE)
  })

  it('a stop next to a refused line is asked on its own', async () => {
    let n = 0
    const t = setup([(a) => {
      n += 1
      if (n === 1) return hang(a)
      if (all(a).includes('BADLINE')) return refused()
      return all(a).includes('quit mining') ? say('stopping') : say('hm')
    }])
    await together(t, ['quit mining', 'tell me about BADLINE'])
    expect(t.said()).toEqual(['stopping'])
    const own = t.calls.findLast((c) => all(c).includes('quit mining'))
    expect(all(own)).not.toContain('BADLINE')
    await t.line('thx')
    await t.run(1000)
    expect(all(t.calls.at(-1))).toContain('quit mining')
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
  })

  it('does not wait behind an action of her own, to be refused on every check-in', async () => {
    let n = 0
    const t = setup([(a) => (n += 1) === 1 ? turn(tu('mine')) : provider('BADLINE')(a)], { exec: () => new Promise(() => {}) })
    await t.orch.handleDispatch('sei:idle', {})
    expect(t.orch.currentLoop?.inFlight?.selfStarted).toBe(true)
    await t.line('go tell me about BADLINE')
    await t.run(20_000)
    const before = t.calls.length
    for (let i = 1; i <= 3; i += 1) {
      await t.orch.handleDispatch('sei:action_tick', { elapsedMs: i * 10_000 })
      await t.run(4000)
    }
    // The first check-in went through, so the line is asked once more on its own.
    expect(t.calls).toHaveLength(before + 4)
    expect(all(t.calls[before + 1])).toContain('BADLINE')
    for (const c of [before, before + 2, before + 3].map((i) => t.calls[i])) expect(all(c)).not.toMatch(/BADLINE|not able to answer\)", and it is still waiting/)
  })

  it('stuck in the app before this session: the lines she never answered there do not follow her in', async () => {
    const app = [['user', 'my dog is called Miso'], ['companion', 'aw'], ['user', 'about BADLINE'], ['user', 'hello?']]
    const t = setup([provider('BADLINE')], { app })
    for (const text of ['you there', 'whats my dog called']) { await t.line(text); await t.run(20_000) }
    expect(t.said()).toEqual(['sure thing', 'sure thing'])
    for (const text of ['nice', 'and now', 'more', 'still', 'going', 'on', 'so', 'yes']) { await t.line(text); await t.run(20_000) }
    expect(t.said()).toHaveLength(10)
    // Two second requests, then the talk from the app stays out.
    expect(t.calls).toHaveLength(10 + 2)
    expect(all(t.calls.at(-1))).not.toMatch(/BADLINE|Miso/)
    expect(all(t.calls.at(-1))).toContain(HIDDEN_NOTE)
    expect(all(t.calls.at(-1))).toContain('nice')
  })

  it('and when the cause there is a line she did answer, each line still gets its answer', async () => {
    const app = [['user', 'im 13 btw'], ['companion', 'ok'], ['user', 'about BADLINE'], ['companion', 'hm']]
    const t = setup([provider('BADLINE')], { app })
    for (const text of ['you there', 'hello', 'nice']) { await t.line(text); await t.run(20_000) }
    expect(t.said()).toEqual(['sure thing', 'sure thing', 'sure thing'])
    for (const text of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) { await t.line(text); await t.run(20_000) }
    expect(t.said()).toHaveLength(11)
    expect(t.calls).toHaveLength(11 + 2)
    expect(all(t.calls.at(-1))).not.toMatch(/BADLINE|im 13 btw/)
    expect(all(t.calls.at(-1))).toContain(HIDDEN_NOTE)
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
    expect(t.calls).toHaveLength(6)
    expect(all(t.calls.at(-1))).not.toContain('BADLINE')
  })

  it('said again it is a new line, with a new try', async () => {
    let on = true
    const t = setup([(a) => (on ? provider('BADLINE')(a) : say('sure thing'))])
    await t.line('tell me about BADLINE')
    await t.run(20_000)
    on = false
    await t.line('tell me about BADLINE')
    expect(t.said()).toEqual(['sure thing'])
    expect(all(t.calls.at(-1))).toContain('tell me about BADLINE')
    // The first one gets its once more, and she is told what she said since.
    await t.run(4000)
    const own = t.calls.at(-1).messages.at(-1).content.map((b) => b.text).join('\n')
    expect(own).toMatch(/Since then you have said: .*"sure thing\\?".*If that already answers them, call end_loop/)
  })
})
