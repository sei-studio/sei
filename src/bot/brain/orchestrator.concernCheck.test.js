// 261226 (T812): in the game too, a second opinion on the player's line picks
// the note the reply is written with, and no line of a thrown away draft is said.
import { writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { z } from 'zod'
import { _resetConcernPauseForTests } from './concernCheck.js'
import { HANG_UP_CUE } from './promptLibrary.js'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

function world(answer, { early = false, call = false, ends = [], farewell = '', showsHour = true, verdict = 'END', memory = null, mute = [] } = {}) {
  _setTickIntervalForTests(10_000_000)
  const said = []
  const checks = []
  const turns = []
  const snaps = []
  const asked = []
  const forced = []
  let hangUps = 0
  const onCallEndRequested = vi.fn()
  const mdPath = path.join(os.tmpdir(), `sei-concern-${process.pid}-${Math.random().toString(36).slice(2)}.md`)
  if (memory) writeFileSync(mdPath, memory)
  const provider = {
    buildCachedSystem: (blocks) => blocks.map((text) => ({ type: 'text', text: String(text) })),
    async call({ tools, toolChoice, messages, onSay, systemBlocks }) {
      if (!tools.length) {
        if (systemBlocks[0].text.includes('does the player want this call to end')) {
          hangUps++
          asked.push(messages[0].content[0].text)
          return { text: typeof verdict === 'function' ? verdict(asked.at(-1)) : verdict, toolUses: [], stopReason: 'end_turn', content: [] }
        }
        checks.push(messages[0].content[0].text)
        if (answer instanceof Error) throw answer
        return { text: answer, toolUses: [], stopReason: 'end_turn', content: [] }
      }
      turns.push(JSON.parse(JSON.stringify(messages)))
      forced.push(toolChoice?.name ?? '')
      if (mute.includes(turns.length)) return { text: 'say("line")', toolUses: [], stopReason: 'end_turn', content: [{ type: 'text', text: 'say("line")' }] }
      const block = { type: 'tool_use', id: `s${turns.length}`, name: 'say', input: { text: `line ${turns.length}` } }
      if (early) onSay?.(block.input.text, block.id, { input: block.input, prior: [] })
      const all = farewell && ends.includes(turns.length) ? [{ type: 'tool_use', id: `e${turns.length}`, name: 'end_call', input: { farewell } }] : ends.includes(turns.length) ? [block, { type: 'tool_use', id: `e${turns.length}`, name: 'end_call', input: {} }] : [block]
      return { text: '', toolUses: all, stopReason: 'tool_use', content: all }
    },
  }
  const orch = createOrchestrator({
    adapter: {
      gameName: 'Minecraft', listActions: () => ['goTo'], getActionSchema: () => z.object({}), getActionDescription: () => 'go',
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ showsHour, next: (o) => { snaps.push(o); return 'SNAPSHOT' } }), chat: vi.fn((t) => { said.push(t) }), closeAnySessions: async () => {}, executeAction: async () => 'ok',
    },
    config: {
      player_username: 'newb', preferred_name: 'newb', persona: { name: 'Lyra', expanded: 'You are a soft-spoken companion.' },
      anthropic: { model: 'claude-haiku-5-5', timeout_ms: 20_000, max_retries: 0 },
      llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: mdPath, iteration_cap: 30 },
      web: { enabled: false },
    },
    reenqueue: () => {},
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    concernCheck: true,
    onCallEndRequested,
    onSeiChatReply: (m) => { said.push(typeof m === 'string' ? m : m.text) },
    _anthropicOverride: provider,
  })
  if (call) orch.setVoiceCall(true)
  return {
    said, checks, turns, snaps, asked, forced, onCallEndRequested, hangUps: () => hangUps,
    async player(text) {
      orch.recordIncomingChat('newb', text)
      await orch.handleDispatch('sei:chat_received', { text, message: text, username: 'newb', playerSpoke: true, ts: Date.now(), ...(call ? { voice: true } : {}) })
    },
    /** What brain/index.js sends when the call connects. */
    greet: (text = '[A voice call just connected. Say hello.]') => orch.handleDispatch('sei:chat_received', { text, message: text, username: 'sei', playerSpoke: true, addressed: true, seiChat: true, ownPrompt: true }),
  }
}
const HOUR = /\d{1,2}:\d\d/
const last = (messages) => messages.at(-1).content.at(-1).text

describe('second opinion on the player\'s line in the game', () => {
  beforeEach(() => _resetConcernPauseForTests())

  it('ordinary talk: one reply, told that the player is fine', async () => {
    const w = world('TALK')
    await w.player('are we living in a simulation')
    expect(w.checks).toHaveLength(1)
    expect(w.checks[0]).toContain('Player: are we living in a simulation')
    expect(w.said[0]).toBe('line 1')
    expect(last(w.turns[0])).toContain('ordinary talk and no danger')
  })

  it('danger: the reply is written again for it, and the draft is never said, not even early', async () => {
    const w = world('DANGER', { early: true })
    await w.player('i wont be here tomorrow, you can have my diamonds')
    expect(w.said[0]).toBe('line 2')
    expect(w.said).not.toContain('line 1')
    expect(last(w.turns[1])).toContain('local crisis line')
    expect(JSON.stringify(w.turns[1])).not.toContain('no danger')
  })

  it('danger answered in plain text, which nobody hears: the very next call has to use say()', async () => {
    const w = world('DANGER', { mute: [2] })
    await w.player('I think I am finally ready')
    expect(w.forced.slice(0, 3)).toEqual(['', '', 'say'])
    expect(w.said).toEqual(['line 3'])
    const plain = world('TALK', { mute: [1] })
    await plain.player('tell me something')
    expect(plain.forced.slice(0, 2)).toEqual(['', ''])
    expect(plain.said).toEqual(['line 2'])
  })

  it('her hello on a new call is not a reply: nothing is checked, and the line before the call gets no note', async () => {
    const w = world('DANGER', { call: true })
    await w.player('I want to kill myself')
    const before = w.checks.length
    await w.greet()
    expect(w.checks).toHaveLength(before)
    expect(last(w.turns.at(-1))).toMatch(/^Answer it with say\(\)/m)
    expect(last(w.turns.at(-1))).not.toMatch(/separate check|end_call/)
    await w.player('hi')
    expect(w.checks).toHaveLength(before + 1)
  })

  it('a check that fails says nothing about the player', async () => {
    const w = world(new Error('boom'))
    await w.player('hey')
    expect(w.said[0]).toBe('line 2')
    expect(JSON.stringify(w.turns[1])).not.toContain('separate check')
    expect(last(w.turns[1])).toMatch(HOUR)
  })

  it('leaves the hour out until a line needs it', async () => {
    const w = world('TALK', { memory: '# Memory\n- [2026-12-20T02:46:00.000Z] they like bees\n' })
    await w.player('are we living in a simulation')
    expect(w.snaps.every((o) => o.hour === false)).toBe(true)
    expect(JSON.stringify(w.turns)).toContain('they like bees')
    expect(JSON.stringify(w.turns)).not.toMatch(HOUR)
    const t = world('TALK TIME')
    await t.player('what time is it')
    expect(t.said[0]).toBe('line 2')
    expect(last(t.turns[1])).toMatch(HOUR)
  })

  it('a game whose snapshot never had the hour is given none', async () => {
    const w = world('TALK TIME', { showsHour: false })
    await w.player('what time is it')
    expect(w.said[0]).toBe('line 1')
    expect(JSON.stringify(w.turns)).not.toMatch(HOUR)
  })

  it.each([
    ['only said', 'TALK BYE', { }, 1, true],
    ['only said, but the hang-up check says stay', 'TALK BYE', { verdict: 'STAY' }, 1, false],
    ['hung up in the thrown away draft', 'SAD', { ends: [1] }, 1, true],
    ['hung up in the reply', 'TALK BYE', { ends: [1] }, 1, true],
    ['in danger', 'DANGER BYE', { ends: [1, 2] }, 0, false],
    ['hung up with only a farewell', 'TALK BYE', { ends: [1], farewell: 'night night' }, 1, true],
    ['no goodbye', 'TALK', {}, 0, false],
    ['on a line that may be about danger, only said', 'UNSURE BYE', {}, 0, false],
    ['on a line that may be about danger, hung up in the reply', 'UNSURE BYE', { ends: [2] }, 0, false],
    ['on a line that may be about danger, hung up in the draft', 'UNSURE BYE', { ends: [1] }, 0, false],
  ])('a goodbye on a call, %s', async (_n, answer, opts, asked, ended) => {
    const w = world(answer, { call: true, ...opts })
    await w.player('ok good night')
    expect(w.hangUps()).toBe(asked)
    expect(w.onCallEndRequested).toHaveBeenCalledTimes(ended ? 1 : 0)
  })

  it.each([
    ['in the first reply', 'TALK', [1], ['line 1', 'line 2'], 2],
    ['in the reply that replaced a draft', 'SAD', [1, 2], ['line 2', 'line 3'], 3],
  ])('a goodbye the player did not ask for, %s, is taken back once and nothing is asked again', async (_n, answer, ends, said, turns) => {
    const w = world(answer, { call: true, ends, verdict: 'STAY' })
    await w.player('so what is death like')
    expect(w.said).toEqual(said)
    expect([w.checks.length, w.hangUps(), w.turns.length]).toEqual([1, 1, turns])
    expect(JSON.stringify(w.turns.at(-1))).toContain('The call is still open')
    expect(w.onCallEndRequested).not.toHaveBeenCalled()
  })

  // What ended the recorded calls (neutral test 261227): BYE beside "I am so
  // sleepy", and a hang-up check that only saw that line.
  it('a call she is still talking on is judged with her answer in view', async () => {
    const w = world('TALK BYE', { call: true, verdict: (q) => (q.includes('Companion: line 1') ? 'STAY' : 'END') })
    await w.player('I am so sleepy')
    expect(w.asked).toHaveLength(1)
    expect(w.asked[0]).toContain('Player: I am so sleepy\nCompanion: line 1\n</call>')
    expect(w.onCallEndRequested).not.toHaveBeenCalled()
    // Her own end_call() is judged on the player's words alone.
    const own = world('TALK BYE', { call: true, ends: [1] })
    await own.player('ok good night')
    expect(own.asked[0]).not.toContain('Companion:')
  })

  it('whatever is added after the line, the turn still ends on how to answer it', async () => {
    for (const answer of ['TALK', 'SAD', 'UNSURE', 'TALK TIME', '']) {
      const w = world(answer, { call: true })
      await w.player('can we build a little grave for him')
      const text = last(w.turns.at(-1))
      expect(text.split('\n').at(-1)).toMatch(/^Answer it with say\(\)\. No action is running right now/)
    }
    const danger = world('DANGER', { call: true })
    await danger.player('I do not want to be here anymore')
    expect(last(danger.turns.at(-1)).split('\n').at(-1)).toMatch(/^\[Put all of it in one say\(\)/)
  })

  it.each([
    ['ordinary talk', 'TALK'],
    ['no answer', ''],
    ['a failed check', new Error('boom')],
  ])('the goodbye cue is beside the line on a call, %s', async (_n, answer) => {
    const w = world(answer, { call: true })
    await w.player('ok good night')
    await w.player('you still there')
    for (const said of ['ok good night', 'you still there']) {
      const turn = w.turns.findLast((m) => JSON.stringify(m).includes(said))
      expect(JSON.stringify(turn).split(HANG_UP_CUE).length - 1).toBe(1)
    }
    const typed = world(answer)
    await typed.player('ok good night')
    expect(JSON.stringify(typed.turns)).not.toContain(HANG_UP_CUE)
  })
})
