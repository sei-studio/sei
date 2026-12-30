// 261230 (T857): a player line cut by a hit, and what the turns after her
// first line about the fight are told.
//
// From the neutral test of v0.7.5. "how much iron do you have on you?" was cut
// by a hit, the hit turn said only that a zombie was on her, and the retry
// took that line for the answer and ended without a word (3 of 27 cut lines).
// And she told the player about the same zombie twice: in the retry's answer,
// where nothing said they had heard it, and in a later hit turn, whose text
// ordered the line in full before it said to skip it.
//
// The stand-in model does what those recordings show, from the turn's text
// alone: it obeys the order in a hit turn, and on a retry it does what the
// note offers it first. So these tests prove what reaches the model, not what
// a real one makes of it.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { eventAddendum } from '../adapter/minecraft/prompts.js'
import { NUDGES, ATTACKED_ADDENDUM } from './promptLibrary.js'

const realSetImmediate = globalThis.setImmediate
let seq = 0
const tu = (name, input = {}) => ({ id: `${name}-${seq += 1}`, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })
const say = (text) => tu('say', { text })
const cut = (signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }))
const lastTurn = (messages) => {
  const m = messages.findLast((x) => x.role === 'user')
  return typeof m.content === 'string' ? m.content : m.content.map((b) => b.text ?? JSON.stringify(b)).join('\n')
}
const kindOf = (last) => (/was cut off before you could answer/.test(last) ? 'retry' : /hit you/.test(last) ? 'hit' : 'line')
const quoteIn = (last) => /you have said this to the player: (.*?)\. If that/.exec(last)?.[1] ?? ''
const noteIn = (last) => /They said this about [^\n]*/.exec(last)?.[0] ?? ''

/** Says a new line about the zombie, answers with the iron count the snapshot shows now. */
function recordedModel({ hitSays = (n) => `zombie on me, take ${n}` } = {}) {
  let n = 0
  return (last) => {
    const iron = /iron_ingot x(\d+)/.exec(last)?.[1]
    const kind = kindOf(last)
    // Told to warn them, or left to judge by her own lines, which she reads.
    if (kind === 'hit') return /TELL THE PLAYER/.test(last) || (/If that does not tell them you are in a fight, tell them now/.test(last) && !/zombie/.test(quoteIn(last))) ? turn(say(hitSays(n += 1)), tu('attackEntity')) : turn(tu('attackEntity'))
    if (kind === 'retry') {
      const note = noteIn(last)
      const end = note.indexOf('call end_loop')
      const answer = note.indexOf('one short say()')
      if (end >= 0 && (answer < 0 || end < answer)) return turn(tu('end_loop'))
    }
    return turn(say(`i have ${iron} iron`))
  }
}

function setup(model, { sameFight } = {}) {
  _setTickIntervalForTests(10_000_000)
  const world = { iron: 16 }
  const calls = []
  const queued = []
  const ran = []
  const chat = vi.fn()
  let hold = false
  const orch = createOrchestrator({
    adapter: {
      listActions: () => ['attackEntity', 'give'], getActionSchema: () => z.object({}).passthrough(), getActionDescription: (n) => n,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules',
      eventAddendum: (ev, d) => (ev === 'sei:attacked' ? eventAddendum(ev, d) : ''),
      createSnapshotComposer: () => ({ next: () => `inventory: iron_ingot x${world.iron}` }),
      chat, closeAnySessions: async () => {}, executeAction: async (n) => { ran.push(n); return 'ok' },
      ...(sameFight ? { sameFight } : {}),
    },
    config: {
      player_username: 'Steve', preferred_name: 'Steve', realistic_typing: false,
      persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
      anthropic: { model: 'm', timeout_ms: 12_000, max_retries: 1 },
      llm: { provider: 'openai', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-hit-told-${process.pid}-${Math.random()}.md`), iteration_cap: 30 },
    },
    reenqueue: (ev, d) => { queued.push([ev, d]) },
    _anthropicOverride: {
      capabilities: { vision: false, cached: false, local: false },
      buildCachedSystem: (b) => b, setAuthToken() {}, setBackend() {},
      async call({ messages, signal }) {
        const last = lastTurn(messages)
        calls.push({ at: Date.now(), kind: /tool_result/.test(last) ? 'after' : kindOf(last), last })
        if (hold) return cut(signal)
        return calls.at(-1).kind === 'after' ? turn(tu('end_loop')) : model(last)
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
  const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => realSetImmediate(r)) }
  const run = async (ms) => { for (let t = 0; t < ms; t += 250) { await vi.advanceTimersByTimeAsync(250); void pump(); await settle() } }
  const mob = (more = {}) => ({ attackerKind: 'hostile_mob', attackerLabel: 'zombie', attacker: { id: 5 }, health: 18, ...more })
  const hit = (more) => orch.handleDispatch('sei:attacked', mob(more))
  const line = (text) => { orch.recordIncomingChat('Steve', text); return orch.handleDispatch('sei:chat_received', { text, username: 'Steve', playerSpoke: true, ts: Date.now() }) }
  /** The call on their line is running when the zombie hits; then the hit turn runs. */
  const lineCutByHit = async (text) => {
    hold = true
    const p = line(text)
    await vi.advanceTimersByTimeAsync(600)
    orch.handlePreempt('sei:attacked', mob())
    await p
    hold = false
    await hit()
  }
  return { calls, ran, world, run, line, hit, lineCutByHit, of: (kind) => calls.filter((c) => c.kind === kind), said: () => chat.mock.calls.map((c) => c[0]) }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('a line cut by a hit', () => {
  it('is answered after the hit turn talked only about the zombie, with the count as it is then', async () => {
    const t = setup(recordedModel())
    const p = t.lineCutByHit('how much iron do you have on you?')
    // The fight cost her some: the answer must not be the one she was writing.
    await p
    t.world.iron = 11
    await t.run(5000)
    expect(t.said()).toEqual(['zombie on me, take 1', 'i have 11 iron'])
  })

  it('the hit turn still comes first and at once', async () => {
    const t = setup(recordedModel())
    await t.lineCutByHit('how much iron do you have on you?')
    expect(t.calls.map((c) => c.kind).slice(0, 2)).toEqual(['line', 'hit'])
    expect(t.calls[1].at - t.calls[0].at).toBe(600)
    expect(t.calls[1].last).toContain('TELL THE PLAYER')
    expect(t.ran).toEqual(['attackEntity'])
    expect(t.said()).toEqual(['zombie on me, take 1'])
  })

  it('is not answered twice: the retry is shown a hit line that had the answer, and may end', async () => {
    const answers = (last) => {
      if (kindOf(last) === 'hit') return turn(say('zombie on me, and i have 16 iron'), tu('attackEntity'))
      // Reads its own quoted line and takes the way out, wherever it stands.
      return /16 iron/.test(noteIn(last)) && /call end_loop/.test(noteIn(last)) ? turn(tu('end_loop')) : turn(say('i have 16 iron'))
    }
    const t = setup(answers)
    await t.lineCutByHit('how much iron do you have on you?')
    await t.run(20_000)
    expect(t.said()).toEqual(['zombie on me, and i have 16 iron'])
    for (const c of t.calls) expect(c.last).not.toContain('did NOT call say()')
  })

  it('is not brought up again once a newer line called it off and was answered', async () => {
    const t = setup((last) => (kindOf(last) === 'hit' ? turn(say('zombie on me')) : turn(say('ok, keeping it'))))
    await t.lineCutByHit('give me 5 iron')
    await t.line('never mind the iron')
    await t.run(60_000)
    expect(t.of('retry')).toHaveLength(0)
    expect(t.ran).toEqual([])
    expect(t.said()).toEqual(['zombie on me', 'ok, keeping it'])
  })
})

describe('the player has heard about this fight', () => {
  // The answers of the two characters who said it again on the retry.
  const repeatsUnlessTold = (last) => {
    if (kindOf(last) === 'hit') return turn(say('zombie on me'), tu('attackEntity'))
    return turn(say(/"zombie on me"\. If that told them about the fight, they do not need to hear/.test(noteIn(last)) ? 'no, 9 logs to go' : "no, zombie's on me, 9 logs to go"))
  }

  it('the retry says so, and she answers without telling it again', async () => {
    const t = setup(repeatsUnlessTold)
    await t.lineCutByHit('are you done yet?')
    await t.run(5000)
    expect(t.said()).toEqual(['zombie on me', 'no, 9 logs to go'])
  })

  it('the next hit in the same fight does not order the line again, and she still fights at once', async () => {
    const t = setup(recordedModel())
    await t.hit()
    await t.run(1000)
    await t.hit()
    await t.run(1000)
    await t.hit({ health: 12 })
    expect(t.of('hit')).toHaveLength(3)
    expect(t.said()).toEqual(['zombie on me, take 1'])
    expect(t.ran).toEqual(['attackEntity', 'attackEntity', 'attackEntity'])
    // What to do about it, and when to speak after all, are still there.
    const later = t.of('hit')[1].last
    expect(later).toContain('zombie hit you')
    expect(later).toContain('you do NOT have to take this fight')
    expect(later).toMatch(/like your health getting low, more of them arriving/)
    expect(later).toContain('In the last 1s you have said this to the player: "zombie on me, take 1".')
    // Said once, not once at the start and once more at the end.
    expect(later.match(/you have said this to the player/g)).toHaveLength(1)
  })

  it('a hit turn that only answered a question did not tell them: the next hit still has her say it', async () => {
    let hits = 0
    const model = recordedModel()
    const t = setup((last) => (kindOf(last) === 'hit' && (hits += 1) === 1 ? turn(say('14 iron, why'), tu('attackEntity')) : model(last)))
    await t.hit()
    await t.run(1000)
    await t.hit()
    expect(t.of('hit')[1].last).toContain('"14 iron, why"')
    expect(t.of('hit')[1].last).not.toMatch(/You told the player about this fight|already told the player/)
    expect(t.said()).toEqual(['14 iron, why', 'zombie on me, take 1'])
    // Both lines are there for the third, so the warning is not repeated.
    await t.run(1000)
    await t.hit()
    expect(t.of('hit')[2].last).toContain('"14 iron, why" and "zombie on me, take 1"')
    expect(t.said()).toHaveLength(2)
  })

  it('nor does the retry claim it', async () => {
    const t = setup((last) => (kindOf(last) === 'hit' ? turn(say('hm?'), tu('attackEntity')) : turn(say('16'))))
    await t.lineCutByHit('how much iron do you have on you?')
    await t.run(5000)
    expect(noteIn(t.of('retry')[0].last)).toContain('"hm?"')
    expect(noteIn(t.of('retry')[0].last)).not.toMatch(/they know about the fight/)
  })

  it('a different fight, low health and a fight long ago still get the full order', async () => {
    const t = setup(recordedModel(), { sameFight: (prev, d) => prev === d?.attacker?.id })
    await t.hit()
    await t.run(1000)
    await t.hit({ attacker: { id: 6 } })
    await t.run(1000)
    await t.hit({ attacker: { id: 6 }, lowHp: 4 })
    await t.run(40_000)
    await t.hit({ attacker: { id: 6 } })
    expect(t.said()).toHaveLength(4)
  })

  it('a retry after a failed call, with no fight, reads as before', () => {
    const said = ['nice day']
    const plain = NUDGES.owedLine({ agoSec: 4, said })
    expect(plain).toContain('If that already answers them, call end_loop and leave it at that. If it does not, answer them now with one short say().')
    expect(NUDGES.owedLine({ agoSec: 4, said, fight: true })).not.toBe(plain)
    expect(NUDGES.owedLine({ agoSec: 4, said: [], fight: true })).toBe(NUDGES.owedLine({ agoSec: 4 }))
  })

  it('every kind of mob hit keeps its own advice', () => {
    const TOLD = { sec: 3, lines: ['14 iron'] }
    for (const o of [{}, { unarmed: true }, { busyAction: 'gather oak_log' }]) {
      const full = ATTACKED_ADDENDUM('zombie', 'hostile_mob', false, o.unarmed, o.busyAction)
      const told = ATTACKED_ADDENDUM('zombie', 'hostile_mob', false, o.unarmed, o.busyAction, null, null, TOLD)
      expect(told).not.toContain('TELL THE PLAYER')
      expect(told).toContain('In the last 3s you have said this to the player: "14 iron".')
      expect(told.slice(told.indexOf(' Then:'))).toBe(full.slice(full.indexOf(' Then:')))
    }
    // Low health and a player's hit are news every time.
    expect(ATTACKED_ADDENDUM('zombie', 'hostile_mob', false, false, null, 4, null, TOLD)).toBe(ATTACKED_ADDENDUM('zombie', 'hostile_mob', false, false, null, 4))
    expect(ATTACKED_ADDENDUM('zombie', 'hostile_mob', false, true, null, 4, null, TOLD)).toBe(ATTACKED_ADDENDUM('zombie', 'hostile_mob', false, true, null, 4))
    expect(ATTACKED_ADDENDUM('Alex', 'player', false, false, null, null, null, TOLD)).toBe(ATTACKED_ADDENDUM('Alex', 'player'))
  })
})
