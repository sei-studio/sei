// 261011: the first-spawn greeting no longer assumes a shared past.
// Quality eval 2026-10-11: with empty memory she opened "yo alex, back in the
// world" (first_meeting) and "you actually made it back" (building), because
// the only FIRST CONTACT wording said to greet them "like you're glad to be
// back". Harness mirrors orchestrator.stopVsEndLoop.test.js.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { ACK_LINE } from './prompts.js'

function makeProvider(script) {
  let i = 0
  const calls = []
  return {
    calls,
    capabilities: { vision: false, cached: false, local: false },
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call(args) {
      calls.push(args)
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      if (typeof r === 'function') return r(args)
      return r
    },
  }
}

// gather runs until aborted (a long foreground job); follow never settles
// (background trail); unfollow and goTo settle at once.
function makeAdapter() {
  const executed = []
  const aborted = []
  const adapter = {
    listActions: () => ['gather', 'goTo', 'follow', 'unfollow'],
    getActionSchema: () => z.object({ name: z.string().optional(), player: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, args, opts) => {
      executed.push(name)
      if (name === 'gather') {
        return new Promise((resolve) => {
          const sig = opts?.signal
          if (sig) sig.addEventListener('abort', () => { aborted.push(name); resolve('aborted after 2/12 oak_log') }, { once: true })
        })
      }
      if (name === 'follow') return new Promise(() => {})
      return Promise.resolve(`${name} ok`)
    },
  }
  return { adapter, executed, aborted }
}

function makeConfig() {
  return {
    player_username: 'Steve',
    preferred_name: 'Steve',
    persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
    memory: {
      memory_md_path: path.join(os.tmpdir(), `sei-firstcontact-test-${process.pid}-${Date.now()}-${Math.random()}.md`),
      iteration_cap: 30,
    },
  }
}

const chat = (text) => ({ text, username: 'Steve', playerSpoke: true, ts: Date.now() })
const flush = () => new Promise((r) => setTimeout(r, 0))
const gatherTurn = { text: '', toolUses: [{ id: 'g1', name: 'gather', input: { name: 'oak_log' } }] }

function toolResultsOf(call) {
  const out = []
  for (const m of call?.messages ?? []) {
    if (!Array.isArray(m.content)) continue
    for (const b of m.content) if (b.type === 'tool_result') out.push(b)
  }
  return out
}


const firstTurnText = (provider) => JSON.stringify(provider.calls[0]?.messages ?? provider.calls[0])

describe('261011 FIRST CONTACT wording follows the memory', () => {
  it('with no memory the greeting is framed as a first meeting', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([{ text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    const t = firstTurnText(provider)
    expect(t).toContain('FIRST CONTACT')
    expect(t).toContain('first time you two have played together')
    expect(t).not.toContain('greet a friend coming back')
  })

  it('with a past memory entry the returning-friend wording is kept', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([{ text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const config = makeConfig()
    fs.writeFileSync(config.memory.memory_md_path, '# Memory\n\n- [2026-10-01 12:00] steve likes building castles\n')
    const orch = createOrchestrator({ adapter, config, reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    const t = firstTurnText(provider)
    expect(t).toContain('greet a friend coming back')
    expect(t).not.toContain('first time you two have played together')
  })
})

// 261012: her first-spawn hello and the player's own "hey" cross in flight;
// the reply to that first player line is told she already greeted them.
describe('261012 crossed greeting', () => {
  const NOTE = 'it already answers their hello'
  const sayTurn = (text) => ({ text: '', toolUses: [{ id: `s${text.length}`, name: 'say', input: { text } }, { id: 'el', name: 'end_loop', input: {} }] })
  // Live order (brain/index.js): the line is recorded, then dispatched.
  const say2 = async (orch, text) => {
    orch.recordIncomingChat('Steve', text)
    await orch.handleDispatch('sei:chat_received', chat(text))
  }
  const lastTurnText = (provider) => JSON.stringify(provider.calls.at(-1)?.messages ?? provider.calls.at(-1))

  it('the reply to the first player line after her greeting carries the note, once', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([sayTurn('heyyy steve'), sayTurn('lol yeah im here'), sayTurn('sure')])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    await say2(orch, 'hey sui')
    expect(lastTurnText(provider)).toContain(NOTE)
    // 261101 (pass 34): the crossed-hello turn keeps its own wording. Worded
    // like ACK_LINE ("it needs no answer: skip say()") she greeted again on 6
    // of 15 crossed hellos in the paired compare, against 0 of 14 with this.
    expect(lastTurnText(provider)).toContain('do not call say() this turn; that is the one exception to answering every line')
    expect(lastTurnText(provider)).not.toContain(ACK_LINE)
    // The mandatory-reply framing is swapped out for this one line.
    expect(lastTurnText(provider)).not.toContain('a direct message never gets silence')
    expect(lastTurnText(provider)).not.toContain('but say something')
    await say2(orch, 'wanna get wood')
    expect(lastTurnText(provider)).not.toContain(NOTE)
  })

  it('mid-action: the hello that crossed hers gets the same note', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([
      { text: '', toolUses: [{ id: 's1', name: 'say', input: { text: 'heyyy steve' } }, { id: 'g1', name: 'gather', input: { name: 'oak_log' } }] },
      { text: '', toolUses: [] },
    ])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    await flush()
    await say2(orch, 'hey sui')
    await flush()
    expect(provider.calls.length).toBeGreaterThanOrEqual(2)
    expect(lastTurnText(provider)).toContain("You're currently: gather")
    expect(lastTurnText(provider)).toContain(NOTE)
    // 261017 (pass 13): the own_repeats tail quotes her hello without the
    // reply ask ("find something new to say").
    expect(lastTurnText(provider)).toContain('They already heard it.')
    expect(lastTurnText(provider)).not.toContain('find something new to say')
  })

  it('no note when the player stayed silent and says hello long after her greeting', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([sayTurn('heyyy steve'), sayTurn('oh hey')])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 5 * 60_000)
      await say2(orch, 'hey sui')
    } finally {
      vi.useRealTimers()
    }
    expect(lastTurnText(provider)).not.toContain(NOTE)
    expect(lastTurnText(provider)).toContain('a direct message never gets silence')
    // 261101 (pass 34): the plain reply lets an acknowledgement go unanswered,
    // and only there: the event hint keeps dev's "but say something".
    expect(lastTurnText(provider)).toContain(ACK_LINE)
    expect(lastTurnText(provider)).toContain('but say something')
  })

  it('no note when she never said a greeting', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([{ text: '', toolUses: [] }, sayTurn('hey')])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    await say2(orch, 'hey sui')
    expect(lastTurnText(provider)).not.toContain(NOTE)
  })
})

// T857 (261230): a line sent after her hello had shown is an answer to it, not
// a line that crossed it. It took the crossed note all the same (21 of 21
// unanswered greetings in the 261230 replay), which asks for silence and
// switches the retry off.
describe('T857 a line that answers her hello', () => {
  const CROSSED = 'it already answers their hello'
  const ANSWERED = 'They saw your hello and wrote this back'
  const say = (text) => ({ id: `s${text.length}`, name: 'say', input: { text } })
  const sayTurn = (text) => ({ text: '', toolUses: [say(text), { id: 'el', name: 'end_loop', input: {} }] })
  const endTurn = { text: '', toolUses: [{ id: 'el', name: 'end_loop', input: {} }] }
  const textOf = (call) => JSON.stringify(call?.messages ?? call)

  /** Her hello, then the player's first line `ms` after it showed. */
  async function lineAfterHello(text, ms, script) {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider(script)
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
      await flush()
      vi.setSystemTime(Date.now() + ms)
      orch.recordIncomingChat('Steve', text)
      await orch.handleDispatch('sei:chat_received', chat(text))
      await flush()
    } finally {
      vi.useRealTimers()
    }
    return { provider, adapter }
  }
  const said = (adapter) => adapter.chat.mock.calls.map((c) => String(c[0]))

  it.each([['hey sui', 3_000], ["how's it going", 4_000], ["how's it going", 8_000]])('"%s" %i ms after it: owed, and told not to greet again', async (text, ms) => {
    const { provider } = await lineAfterHello(text, ms, [sayTurn('heyyy steve'), sayTurn('good, you?')])
    const t = textOf(provider.calls[1])
    expect(t).toContain(ANSWERED)
    expect(t).toContain('without greeting them or introducing yourself again')
    expect(t).toContain('Answer it with say().')
    expect(t).not.toContain(CROSSED)
    // Nothing on this turn lets her end it without a word.
    expect(t).not.toContain('then skip say()')
    expect(t).not.toContain('it needs no reply')
    expect(t).not.toContain('do not call say()')
  })

  it.each([
    ['only private text', { text: 'they want to know how i am', toolUses: [] }],
    ['only a goal', { text: '', toolUses: [{ id: 'sg', name: 'setGoal', input: { goal: 'get wood' } }] }],
  ])('%s in reply: asked again', async (_n, quiet) => {
    const { provider, adapter } = await lineAfterHello("how's it going", 4_000, [sayTurn('heyyy steve'), quiet, sayTurn('good, you?')])
    expect(provider.calls.length).toBe(3)
    expect(textOf({ messages: provider.calls[2].messages.slice(-1) })).toContain('did NOT call say()')
    expect(said(adapter)).toContain('good, you?')
  })

  it('mid-action too', async () => {
    const { provider } = await lineAfterHello("how's it going", 4_000, [
      { text: '', toolUses: [say('heyyy steve'), { id: 'g1', name: 'gather', input: { name: 'oak_log' } }] },
      sayTurn('good, you?'),
    ])
    const t = textOf(provider.calls[1])
    expect(t).toContain("You're currently: gather")
    expect(t).toContain(ANSWERED)
    expect(t).not.toContain(CROSSED)
  })

  // The opposite failure: a second hello on lines that did cross.
  it('sent before a reader could have seen it: still crossed, no word asked for', async () => {
    const { provider, adapter } = await lineAfterHello('hey sui', 1_200, [sayTurn('heyyy steve'), endTurn, sayTurn('hey again')])
    const t = textOf(provider.calls[1])
    expect(t).toContain(CROSSED)
    expect(t).not.toContain(ANSWERED)
    // Her hello is above their line in the conversation here.
    expect(t).not.toContain('it comes right after their line')
    expect(provider.calls.length).toBe(2)
    expect(said(adapter)).toEqual(['heyyy steve'])
  })

  it('only their first line gets it', async () => {
    _setTickIntervalForTests(10_000_000)
    const { provider } = await lineAfterHello('hey sui', 25_000, [sayTurn('heyyy steve'), sayTurn('hi')])
    expect(textOf(provider.calls[1])).not.toContain(ANSWERED)
    expect(textOf(provider.calls[1])).not.toContain(CROSSED)
  })
})

// 261017 (pass 13): the first-spawn tick is a P3 idle that waits behind any
// running loop. When the player's hello got there first, the reply greeted
// them (GREETING_HINT), and the tick must not greet them again.
describe('261017 no second greeting turn', () => {
  const sayTurn = (text) => ({ text: '', toolUses: [{ id: `s${text.length}`, name: 'say', input: { text } }, { id: 'el', name: 'end_loop', input: {} }] })

  it('the first-spawn tick after she already greeted is a plain idle tick', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([sayTurn('oh hey steve'), { text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    orch.recordIncomingChat('Steve', 'hey sui')
    await orch.handleDispatch('sei:chat_received', chat('hey sui'))
    expect(JSON.stringify(provider.calls[0])).toContain('You have not greeted the player yet')
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    expect(provider.calls.length).toBe(2)
    expect(JSON.stringify(provider.calls[1])).not.toContain('FIRST CONTACT')
  })

  // Review (pass 13): main marks the home-screen plan used at session
  // start, so when FIRST CONTACT is skipped the plan rides the greeting hint
  // on the reply turn instead, or it never comes up.
  it('the reply that greets carries the open plan from the home screen', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([sayTurn('oh hey steve, cabin roof today?'), { text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const config = makeConfig()
    config._seiNextStepPlan = 'finish the cabin roof'
    const orch = createOrchestrator({ adapter, config, reenqueue: () => {}, _anthropicOverride: provider })
    orch.recordIncomingChat('Steve', 'hey sui')
    await orch.handleDispatch('sei:chat_received', chat('hey sui'))
    const first = JSON.stringify(provider.calls[0])
    expect(first).toContain('You have not greeted the player yet')
    expect(first).toContain('saved this to pick up next time: \\"finish the cabin roof\\"')
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    expect(JSON.stringify(provider.calls[1])).not.toContain('finish the cabin roof')
  })

  it('no plan cue on the hint when none is open', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([sayTurn('oh hey steve')])
    const { adapter } = makeAdapter()
    const config = makeConfig()
    config._seiNextStepPlan = null
    const orch = createOrchestrator({ adapter, config, reenqueue: () => {}, _anthropicOverride: provider })
    orch.recordIncomingChat('Steve', 'hey sui')
    await orch.handleDispatch('sei:chat_received', chat('hey sui'))
    const first = JSON.stringify(provider.calls[0])
    expect(first).toContain('You have not greeted the player yet')
    expect(first).not.toContain('pick up next time')
  })

  it('without an earlier line the first-spawn tick still greets', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([{ text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'just_connected_first_spawn', quietMs: 0 })
    expect(JSON.stringify(provider.calls[0])).toContain('FIRST CONTACT')
  })
})

// 261130 (T595): beta.8, a keepAlive kick-rejoin ("rejoining in 5000ms") and
// a world-closed-then-reopened rejoin both opened with "ebi! you're back".
describe('261130 rejoin is not a new arrival', () => {
  const sayTurn = (text) => ({ text: '', toolUses: [{ id: `s${text.length}`, name: 'say', input: { text } }, { id: 'el', name: 'end_loop', input: {} }] })

  it('the spawn tick of a connection-drop rejoin carries the rejoin note, not FIRST CONTACT', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([{ text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const config = makeConfig()
    config._seiSpawnedOnce = true
    const orch = createOrchestrator({ adapter, config, reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'rejoined', rejoin: 'connection_drop', quietMs: 0 })
    const t = firstTurnText(provider)
    expect(t).toContain('REJOIN: your connection dropped')
    expect(t).not.toContain('FIRST CONTACT')
    expect(t).not.toContain('You have not greeted the player yet')
  })

  it('a world-reopened rejoin gets its own note', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([{ text: '', toolUses: [] }])
    const { adapter } = makeAdapter()
    const config = makeConfig()
    config._seiRejoin = 'world_reopened'
    const orch = createOrchestrator({ adapter, config, reenqueue: () => {}, _anthropicOverride: provider })
    await orch.handleDispatch('sei:idle', { reason: 'rejoined', rejoin: 'world_reopened', quietMs: 0 })
    const t = firstTurnText(provider)
    expect(t).toContain('just opened it again')
    expect(t).not.toContain('FIRST CONTACT')
  })

  it('a player line right after a rejoin is not asked to greet', async () => {
    _setTickIntervalForTests(10_000_000)
    const provider = makeProvider([sayTurn('yeah one sec')])
    const { adapter } = makeAdapter()
    const config = makeConfig()
    config._seiSpawnedOnce = true
    const orch = createOrchestrator({ adapter, config, reenqueue: () => {}, _anthropicOverride: provider })
    orch.recordIncomingChat('Steve', 'you there?')
    await orch.handleDispatch('sei:chat_received', chat('you there?'))
    expect(JSON.stringify(provider.calls[0])).not.toContain('You have not greeted the player yet')
  })
})
