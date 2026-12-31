// T888: the interrupt button on a call and a companion who is in a game.
//
// The session is not told of the press. Every line it sends to the call says
// when the event it answers happened (causedAt.js), and the app leaves out a
// line whose event is older than the press (useVoiceStore.leaving.test.ts).
// Here: the real queue and the real orchestrator, a scripted model. `press()`
// is the button, `heard()` is what the app would then play.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { createPriorityQueue, Priority, attackedPriority } from './fsm.js'
import { createObserveWakeCoalescer, voiceLineEvent } from './index.js'
import { causedAt, dateEvent } from './causedAt.js'

const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms))
let nextId = 0
const say = (text) => ({ id: `u${++nextId}`, name: 'say', input: { text } })
const act = (name, input = {}) => ({ id: `u${++nextId}`, name, input })
const turn = (...toolUses) => ({ text: '', toolUses })

const open = []
afterEach(() => { for (const s of open.splice(0)) s.queue.dispose() })
beforeEach(() => _setTickIntervalForTests(10_000_000))

function session({ onCall = true } = {}) {
  const calls = []
  const actions = []
  const sent = []
  const inWorld = vi.fn()
  const provider = {
    capabilities: { vision: false, cached: false, local: false },
    buildCachedSystem: (b) => b,
    setAuthToken() {},
    setBackend() {},
    // Each model call waits for its `answer`.
    call: (args) => new Promise((resolve, reject) => {
      const c = {
        args,
        prompt: () => JSON.stringify(args.messages),
        answer: async (...toolUses) => { resolve(turn(...toolUses)); await wait() },
        // Her line streams out, the rest of the turn is still being written.
        streams: async (use) => { args.onSay(use.input.text, use.id, { prior: [], input: use.input }); await wait() },
      }
      args.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      calls.push(c)
    }),
  }
  const adapter = {
    listActions: () => ['gather', 'attackEntity', 'find'],
    lookupActions: ['find'],
    getActionSchema: () => z.object({}).passthrough(),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: (e) => (e === 'sei:attacked' ? 'something hit you' : ''),
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: inWorld,
    closeAnySessions: async () => {},
    executeAction: (name, _args, opts) => new Promise((resolve) => {
      const a = { name, aborted: false, done: async (result = 'done') => { resolve(result); await wait() } }
      opts?.signal?.addEventListener('abort', () => { a.aborted = true; resolve('aborted') }, { once: true })
      actions.push(a)
    }),
  }
  let queue
  const orch = createOrchestrator({
    adapter,
    config: {
      player_username: 'Alex',
      player_display_name: 'Alex',
      persona: { name: 'Sui', expanded: 'x' },
      anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
      llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-t888-${process.pid}-${Date.now()}-${Math.random()}.md`), iteration_cap: 30 },
    },
    // As brain/index.js does it, for the events these tests bring about.
    reenqueue: (event, data, priority = null) => {
      if (event === 'sei:loop_terminal') return
      const p = { 'sei:attacked': 0, 'sei:chat_received': 1, 'sei:death': 1, 'sei:action_complete': 2.1, 'sei:action_tick': 2.3 }[event]
      queue.enqueue(priority ?? p ?? 3, event, data)
    },
    onSeiChatReply: (text, info) => sent.push({ text, ...info }),
    _anthropicOverride: provider,
  })
  queue = createPriorityQueue({
    onDispatch: (e, d, s) => orch.handleDispatch(e, d, s),
    onPreempt: (e, d) => orch.handlePreempt(e, d),
    idleFallbackMs: 10_000_000,
    logger: { warn() {}, error() {} },
  })
  orch.setVoiceCall(onCall)
  let pressed = 0
  const s = {
    orch, queue, calls, actions, sent, inWorld,
    last: () => calls.at(-1),
    says: async (raw) => { queue.enqueue(Priority.P1_CHAT, 'sei:chat_received', voiceLineEvent({ who: 'Alex', raw })); await wait() },
    hit: async (extra = {}) => { const d = { attacker: { name: 'zombie', id: 7 }, attackerKind: 'mob', health: 15, ...extra }; queue.enqueue(attackedPriority(d), 'sei:attacked', d); await wait() },
    idles: async () => { queue.enqueue(Priority.P3_IDLE, 'sei:idle', { quietMs: 5_000 }); await wait() },
    dies: async () => {
      orch.noteDeath()
      await wait()
      queue.enqueue(Priority.P1_CHAT, 'sei:death', { pos: null, lost: [] })
      await wait()
    },
    press: async () => { await wait(3); pressed = Date.now(); await wait(3) },
    heard: () => sent.filter((l) => l.causedAt > pressed).map((l) => l.text),
  }
  open.push(s)
  return s
}

describe('a line that was under way when the button was pressed is not one for after it', () => {
  it('while she thinks up the answer', async () => {
    const s = session()
    await s.says('how is it going')
    await s.press()
    await s.last().answer(say('pretty good over here'))
    expect(s.sent.map((l) => l.text)).toEqual(['pretty good over here']) // she knows she said it
    expect(s.heard()).toEqual([])
  })

  it('while it streams out of the model', async () => {
    const s = session()
    await s.says('how is it going')
    await s.press()
    await s.last().streams(say('pretty good over here'))
    expect(s.sent).toHaveLength(1)
    expect(s.heard()).toEqual([])
  })

  it('while the player line still waits in the queue behind another turn', async () => {
    const s = session()
    await s.says('how is it going')
    s.queue.setHold(() => false, { abort: false })
    await s.last().answer(say('good'))
    await s.says('and the house')
    await s.press()
    s.queue.setHold(null)
    await wait()
    await s.last().answer(say('almost done'))
    expect(s.sent.map((l) => l.text)).toEqual(['good', 'almost done'])
    expect(s.heard()).toEqual([])
  })

  it('while she looks something up for it first', async () => {
    const s = session()
    await s.says('where is the village')
    await s.last().answer(say('let me look'), act('find'))
    await s.press()
    await s.actions[0].done('village at north')
    await s.last().answer(say('up north i think'))
    expect(s.sent.map((l) => l.text)).toEqual(['let me look', 'up north i think'])
    expect(s.heard()).toEqual([])
  })

  it('while it waits for the action it was written about', async () => {
    const s = session()
    await s.says('get some wood')
    await s.last().answer(act('gather')) // no word, so their line is brought back to her
    await s.press()
    await s.actions[0].done('gathered 12 oak_log')
    await s.last().answer(say('chopping now')) // over already: kept back
    expect(s.sent).toEqual([])
    await s.last().answer() // no word about the wood either,
    await s.last().answer() // asked twice, so the kept line goes out
    expect(s.sent.map((l) => l.text)).toEqual(['chopping now'])
    expect(s.heard()).toEqual([])
  })

  it('while she says something of her own', async () => {
    const s = session()
    await s.idles()
    await s.press()
    await s.last().answer(say('it is so quiet here'))
    expect(s.sent).toHaveLength(1)
    expect(s.heard()).toEqual([])
  })

  it('when another companion was heard before it, and she only turns to it later', async () => {
    const s = session()
    const wake = createObserveWakeCoalescer((from, text, at) => {
      const d = { username: from, text, message: text, addressed: true, playerSpoke: false, seiChat: true, voice: true }
      dateEvent(d, at)
      s.queue.enqueue(Priority.P1_CHAT, 'sei:chat_received', d)
    }, 40)
    wake.push('Marv', 'i found a cave')
    await s.press()
    await wait(60)
    await s.last().answer(say('ooh show me'))
    expect(s.sent).toHaveLength(1)
    expect(s.heard()).toEqual([])
  })

  it('when a line of theirs that got no answer is brought back to her', async () => {
    const s = session()
    await s.says('are you coming')
    await s.press()
    await s.last().answer() // said nothing
    expect(s.calls).toHaveLength(2)
    await s.last().answer(say('yes yes'))
    expect(s.sent).toHaveLength(1)
    expect(s.heard()).toEqual([])
  })

  it('or brought back while the action it started runs', async () => {
    const s = session()
    await s.says('get some wood')
    await s.press()
    await s.last().answer(act('gather')) // no word with it
    await s.last().answer(say('on it'))
    expect(s.sent).toHaveLength(1)
    expect(s.heard()).toEqual([])
    expect(s.actions).toMatchObject([{ name: 'gather', aborted: false }])
  })

  it('when a hit cut the answer off and the line comes back afterwards', async () => {
    const s = session()
    await s.says('are you coming')
    await s.press()
    await s.hit()
    expect(s.last().prompt()).toContain('something hit you')
    await s.last().answer(say('ow a zombie'))
    await s.last().answer()
    await wait(1_400)
    expect(s.last().prompt()).toContain('are you coming')
    await s.last().answer(say('yes, coming'))
    expect(s.sent.map((l) => l.text)).toEqual(['ow a zombie', 'yes, coming'])
    expect(s.heard()).toEqual(['ow a zombie'])
  })
})

describe('what happens after the press is heard, and her work goes on', () => {
  it('keeps the action running, and she says when it is done', async () => {
    const s = session()
    await s.says('get some wood')
    await s.last().answer(say('on it'), act('gather'))
    await s.press()
    expect(s.actions).toMatchObject([{ name: 'gather', aborted: false }])
    await s.actions[0].done('gathered 12 oak_log')
    await s.last().answer(say('got the wood'))
    expect(s.heard()).toEqual(['got the wood'])
  })

  it('starts the action of a turn whose line is not heard', async () => {
    const s = session()
    await s.says('get some wood')
    await s.press()
    await s.last().answer(say('on it'), act('gather'))
    expect(s.actions).toMatchObject([{ name: 'gather', aborted: false }])
    expect(s.heard()).toEqual([])
  })

  it('a hit, with nothing else going on', async () => {
    const s = session()
    await s.press()
    await s.hit()
    await s.last().answer(say('zombie!'))
    expect(s.heard()).toEqual(['zombie!'])
  })

  it('a hit in the middle of an action', async () => {
    const s = session()
    await s.says('get some wood')
    await s.last().answer(say('on it'), act('gather'))
    await s.press()
    await s.hit()
    await s.last().answer(say('zombie behind me'))
    expect(s.heard()).toEqual(['zombie behind me'])
    expect(s.actions[0].aborted).toBe(false)
  })

  it('a hit that lands while she writes about the one before: her warning is about both', async () => {
    const s = session()
    await s.hit()
    await s.press()
    await s.hit({ health: 9 })
    expect(s.calls).toHaveLength(1)
    await s.last().answer(say('ow, zombie!'))
    expect(s.heard()).toEqual(['ow, zombie!'])
  })

  it('and without that second hit it is an old one', async () => {
    const s = session()
    await s.hit()
    await s.press()
    await s.last().answer(say('ow, zombie!'))
    expect(s.heard()).toEqual([])
  })

  for (const [when, before] of [
    ['with nothing going on', async () => {}],
    ['while she still thinks about the line before', async (s) => { await s.says('how is it going') }],
    ['in the middle of an action', async (s) => { await s.says('get some wood'); await s.last().answer(say('on it'), act('gather')) }],
    ['while she says something of her own', async (s) => { await s.idles() }],
  ]) {
    it(`the player's next line is answered: ${when}`, async () => {
      const s = session()
      await before(s)
      await s.press()
      await s.says('what do you see')
      expect(s.last().prompt()).toContain('what do you see')
      await s.last().answer(say('trees, mostly'))
      expect(s.heard()).toEqual(['trees, mostly'])
      if (s.actions.length) expect(s.actions[0].aborted).toBe(false)
    })
  }

  it('pressed twice: only what came after the second press', async () => {
    const s = session()
    await s.press()
    await s.says('hello')
    await s.press()
    await s.last().answer(say('hey you'))
    await s.says('what do you see')
    await s.last().answer(say('trees, mostly'))
    expect(s.heard()).toEqual(['trees, mostly'])
  })
})

// The turn that was under way is dropped at a death, and its lines come back
// after the death turn: also the one that joined it.
describe('she dies while she writes an answer', () => {
  const asked = (c) => JSON.stringify(c.args.messages.at(-1))

  it('to a line from after the press that joined the turn: it is answered, once', async () => {
    const s = session()
    await s.says('how is it going')
    await s.press()
    await s.says('sui, where are you')
    await s.dies()
    await s.last().answer(say('ow, i died'))
    expect(asked(s.last())).toContain('how is it going')
    expect(asked(s.last())).toContain('sui, where are you')
    const turns = s.calls.length
    await s.last().answer(say('back at the bed'))
    expect(s.calls).toHaveLength(turns)
    expect(s.heard()).toEqual(['ow, i died', 'back at the bed'])
  })

  it('to a line from before the press: that one stays quiet', async () => {
    const s = session()
    await s.says('how is it going')
    await s.says('sui, where are you')
    await s.press()
    await s.dies()
    await s.last().answer(say('ow, i died'))
    await s.last().answer(say('back at the bed'))
    expect(s.heard()).toEqual(['ow, i died'])
  })

  it('to three lines in a row: none is lost', async () => {
    const s = session()
    await s.says('how is it going')
    await s.says('sui, where are you')
    await s.says('i have bread')
    await s.dies()
    await s.last().answer(say('ow, i died'))
    for (const line of ['how is it going', 'sui, where are you', 'i have bread']) expect(asked(s.last())).toContain(line)
  })

  it('to a line that joined her turn about a finished job', async () => {
    const s = session()
    await s.says('get some wood')
    await s.last().answer(say('on it'), act('gather'))
    await s.actions[0].done('gathered 4 logs')
    await s.press()
    await s.says('sui, where are you')
    await s.dies()
    await s.last().answer(say('ow, i died'))
    expect(asked(s.last())).toContain('sui, where are you')
    await s.last().answer(say('back at the bed'))
    expect(s.heard()).toEqual(['ow, i died', 'back at the bed'])
  })

  it('to a line that joined after one told to her in the middle of an action', async () => {
    const s = session()
    await s.says('get some wood')
    await s.last().answer(say('on it'), act('gather'))
    await s.says('how is it going')
    await s.press()
    await s.says('sui, where are you')
    await s.dies()
    await s.last().answer(say('ow, i died'))
    for (const line of ['how is it going', 'sui, where are you']) expect(asked(s.last()).split(line)).toHaveLength(2)
    await s.last().answer(say('back at the bed'))
    expect(s.heard()).toEqual(['ow, i died', 'back at the bed'])
  })

  it('a line she had answered does not come back', async () => {
    const s = session()
    await s.says('how is it going')
    await s.says('sui, where are you')
    await s.last().answer(say('by the lake'), act('gather'))
    await s.actions[0].done('gathered 4 logs') // she writes about that, in the same loop
    await s.dies()
    const turns = s.calls.length
    await s.last().answer(say('ow, i died'))
    expect(s.calls).toHaveLength(turns)
  })
})

it('off a call her lines go into the game chat as before', async () => {
  const s = session({ onCall: false })
  s.queue.enqueue(Priority.P1_CHAT, 'sei:chat_received', { username: 'Alex', text: 'hi', message: 'hi', addressed: true, playerSpoke: true })
  await wait()
  await s.last().answer(say('hey you'))
  await wait(50)
  expect(s.sent).toEqual([])
  expect(s.inWorld).toHaveBeenCalledWith('hey you')
})

it('an event keeps its first date, and one without a date is new', () => {
  const d = {}
  dateEvent(d, 5)
  dateEvent(d)
  expect(causedAt(d)).toBe(5)
  expect(causedAt(null)).toBeGreaterThan(1e12)
})
