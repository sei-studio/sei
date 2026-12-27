// 261227: what a long loop sends. Every player line that landed mid-loop used
// to leave a whole copy of the conversation and of the answering instructions
// in the history for good. Pinned here: the turn being answered and the newest
// line's text are never shortened, an older line keeps who said what word for
// word, and nothing the player said goes missing.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import { createLoop } from './loop.js'
import { createConvoMemory } from './convoMemory.js'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { anthropicToOpenAIMessages, anthropicToOllamaMessages, anthropicToGeminiContents } from './llm/messageMappers.js'
import { anthropicToResponsesInput } from './llm/responsesWire.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const textOf = (turn) => turn.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
const LONG = ' ANSWER IT WITH say().'.repeat(10)
const line = (n, extra = {}) => ({ kind: 'line', conversation: true, text: `CONVO v${n}\n\nplayer (Alex) said: "line ${n}".${LONG}`, past: `player (Alex) said: "line ${n}"`, ...extra })

function started() {
  const loop = createLoop({ iterationCap: 30, speakReminder: 'REMINDER' })
  loop.appendUserTurn([
    { type: 'text', name: 'seed_player', text: 'PLAYER', cache_control: { type: 'ephemeral' } },
    { type: 'text', name: 'event', text: 'EVENT' },
    { type: 'text', name: 'snapshot', text: 'SNAP 0' },
  ], { seed: true })
  return loop
}
let id = 0
function answer(loop, result, opts) {
  const use = `u${++id}`
  loop.appendAssistant([{ type: 'tool_use', id: use, name: 'say', input: { text: 'ok' } }])
  loop.appendToolResults([{ type: 'tool_result', tool_use_id: use, content: result }], opts)
}

describe('loop.noteTurnText', () => {
  it('shortens an older line only once a newer one is in, and never the turn being answered', () => {
    const loop = started()
    const [a, b] = [line(1), line(2)]
    loop.noteTurnText(a)
    answer(loop, 'said', { snapshot: 'S1', eventText: a.text })
    expect(textOf(loop.buildAnthropicPayload()[2])).toContain(a.text)
    // An action result in between: the newest line's text stays whole.
    answer(loop, 'said', { snapshot: 'S2' })
    expect(textOf(loop.buildAnthropicPayload()[2])).toContain(a.text)
    loop.noteTurnText(b)
    // Registered but not in the history yet: nothing replaces the first.
    expect(textOf(loop.buildAnthropicPayload()[2])).toContain(a.text)
    answer(loop, 'said', { snapshot: 'S3', eventText: b.text })
    const payload = loop.buildAnthropicPayload()
    expect(textOf(payload[2])).toBe('player (Alex) said: "line 1"\nREMINDER')
    expect(textOf(payload.at(-1))).toBe(`${b.text}\nS3\nREMINDER`)
    // The canonical history is not touched.
    expect(textOf(loop._internal.messages[2])).toContain(a.text)
  })

  it('keeps the rest of the block the text sits in', () => {
    const loop = started()
    const a = line(1, { past: 'player (Alex) said: "$& $1"' })
    loop.noteTurnText(a)
    answer(loop, 'said', { snapshot: 'S1', eventText: `previous action completed: gather -> gathered 6/6 oak_log\n\n${a.text}` })
    const b = line(2)
    loop.noteTurnText(b)
    answer(loop, 'said', { snapshot: 'S2', eventText: b.text })
    expect(textOf(loop.buildAnthropicPayload()[2]))
      .toBe('previous action completed: gather -> gathered 6/6 oak_log\n\nplayer (Alex) said: "$& $1"\nREMINDER')
  })

  it('a newer line without the conversation does not replace one that carries it', () => {
    const loop = started()
    const a = line(1)
    const mate = line(2, { conversation: false })
    loop.noteTurnText(a)
    answer(loop, 'said', { snapshot: 'S1', eventText: a.text })
    loop.noteTurnText(mate)
    answer(loop, 'said', { snapshot: 'S2', eventText: mate.text })
    expect(textOf(loop.buildAnthropicPayload()[2])).toContain(a.text)
  })

  it('the same words twice: the newer one stays whole', () => {
    const loop = started()
    const a = line(1, { conversation: false })
    for (const snap of ['S1', 'S2']) { loop.noteTurnText(a); answer(loop, 'said', { snapshot: snap, eventText: a.text }) }
    answer(loop, 'done', { snapshot: 'S3' })
    const payload = loop.buildAnthropicPayload()
    expect(textOf(payload[2])).toBe(`${a.past}\nREMINDER`)
    expect(textOf(payload[4])).toContain(a.text)
  })

  it('a check-in never replaces a line; a line or a newer check-in replaces a check-in', () => {
    const loop = started()
    const a = line(1)
    const tick = (n) => ({ kind: 'checkin', text: `You're currently: gather (${n}s in).${LONG}`, past: `Check-in, ${n}s into gather.` })
    loop.noteTurnText(a)
    answer(loop, 'said', { snapshot: 'S1', eventText: a.text })
    for (const n of [30, 60]) { loop.noteTurnText(tick(n)); answer(loop, 'said', { snapshot: 'S', eventText: tick(n).text }) }
    const payload = loop.buildAnthropicPayload()
    expect(textOf(payload[2])).toContain(a.text)
    expect(textOf(payload[4])).toBe('Check-in, 30s into gather.\nREMINDER')
    expect(textOf(payload[6])).toContain(tick(60).text)
  })
})

describe('every provider', () => {
  it('no other provider sends the marker or a block name', () => {
    const loop = started()
    const a = line(1)
    loop.noteTurnText(a)
    answer(loop, 'said', { snapshot: 'S1', eventText: a.text })
    const b = line(2)
    loop.noteTurnText(b)
    answer(loop, 'done', { snapshot: 'S2', eventText: b.text })
    const payload = loop.buildAnthropicPayload()
    for (const wire of [
      anthropicToOpenAIMessages(payload, 'SYS'), anthropicToOllamaMessages(payload, 'SYS'),
      anthropicToGeminiContents(payload), anthropicToResponsesInput(payload),
    ]) {
      const s = JSON.stringify(wire)
      expect(s).not.toContain('cache_control')
      expect(s).not.toContain('CONVO v1')
      expect(s).toContain('line 1')
      expect(s).toContain('CONVO v2')
      expect(s).toContain('S2')
    }
  })
})

describe('the transcript of a long loop', () => {
  it('reaches back to where the loop\'s first one began, past the usual window', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { recentChat } = createConvoMemory()
    const exchange = (n) => {
      recentChat.pushPlayer('Alex', `ask ${n}.`)
      vi.advanceTimersByTime(1000)
      for (const part of ['a', 'b', 'c']) recentChat.pushSelf('Sui', `reply ${n}${part}.`)
      vi.advanceTimersByTime(1000)
    }
    exchange(0)
    const since = recentChat.conversationStart()
    for (let n = 1; n <= 30; n++) exchange(n)
    // Without `since`: the newest turns, as before.
    expect(recentChat.formatConversationBlock()).not.toContain('ask 0.')
    const whole = recentChat.formatConversationBlock({ since })
    for (let n = 0; n <= 30; n++) for (const t of [`ask ${n}.`, `reply ${n}a.`, `reply ${n}c.`]) expect(whole).toContain(t)
    expect(whole.indexOf('ask 0.')).toBeLessThan(whole.indexOf('reply 0a.'))
    expect(whole.indexOf('reply 0c.')).toBeLessThan(whole.indexOf('ask 1.'))
    // A start inside the window changes nothing.
    expect(recentChat.formatConversationBlock({ since: Date.now() - 5000 })).toBe(recentChat.formatConversationBlock())
  })
})

describe('player lines while her action runs', () => {
  it('every line stays, the conversation and the instructions are there once', async () => {
    _setTickIntervalForTests(10_000_000)
    const calls = []
    const say = (n, extra = []) => ({ text: '', toolUses: [{ id: `s${n}`, name: 'say', input: { text: `answer ${n}` } }, ...extra] })
    const script = [
      say(1, [{ id: 'm1', name: 'setGoal', input: { text: 'Bring Alex 10 oak logs.', for_player: true } }, { id: 'g1', name: 'gather', input: { kind: 'oak_log' } }]),
      say(2), say(3), { text: 'still going', toolUses: [] }, say(4), say(5),
    ]
    const provider = {
      buildCachedSystem: (blocks) => blocks, setAuthToken() {}, setBackend() {},
      async call(args) { calls.push(JSON.parse(JSON.stringify(args.messages))); return script[Math.min(calls.length - 1, script.length - 1)] },
    }
    let finish
    const adapter = {
      gameName: 'Minecraft', listActions: () => ['gather'],
      getActionSchema: () => z.object({ kind: z.string().optional() }), getActionDescription: (n) => `do ${n}`,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }), chat: vi.fn(), closeAnySessions: async () => {},
      executeAction: () => new Promise((resolve) => { finish = resolve }),
    }
    const queue = []
    const orch = createOrchestrator({
      adapter,
      config: {
        player_username: 'Alex', preferred_name: 'Alex', persona: { name: 'Sui', expanded: 'You are Sui.' },
        anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
        llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
        memory: {
          memory_md_path: path.join(os.tmpdir(), `sei-history-${process.pid}-${Date.now()}.md`),
          heartbeat_md_path: path.join(os.tmpdir(), `sei-history-hb-${process.pid}-${Date.now()}.md`), iteration_cap: 30,
        },
        web: { enabled: false },
      },
      reenqueue: (event, data) => queue.push({ event, data }),
      sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
      playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
      _anthropicOverride: provider,
    })
    const chat = async (text) => {
      orch.recordIncomingChat('Alex', text)
      await orch.handleDispatch('sei:chat_received', { text, message: text, username: 'Alex', playerSpoke: true, ts: Date.now() })
    }
    const count = (s, t) => s.split(t).length - 1
    const CONVO = 'Your recent conversation with the player'
    const GUIDE = 'Last check before you end the turn, about THEIR line'
    await chat('get me 10 logs, then come back to me')
    await chat('do you like cats')
    await chat('and dogs')
    await orch.handleDispatch('sei:action_tick', { name: 'gather', startedAt: Date.now() - 30_000, elapsedMs: 30_000 })
    await chat('what about frogs')
    expect(calls).toHaveLength(5)
    const last = calls.at(-1)
    const all = last.map(textOf)
    const s = all.join('\n====\n')
    expect(count(s, CONVO)).toBe(1)
    expect(count(s, GUIDE)).toBe(1)
    expect(all.at(-1)).toContain(CONVO)
    expect(all.at(-1)).toContain(GUIDE)
    expect(all.at(-1)).toContain('Bring Alex 10 oak logs.')
    // The order that opened the loop and every later line, word for word, in
    // their own turns.
    expect(all[0]).toContain('Their line, player (Alex): get me 10 logs, then come back to me')
    expect(all.slice(1, -1).join('\n')).toContain('player (Alex) said: "do you like cats"')
    expect(all.slice(1, -1).join('\n')).toContain('player (Alex) said: "and dogs"')
    expect(all.slice(1, -1).join('\n')).toContain('Check-in, 30s into gather')
    // One turn earlier (the check-in) the newest line still had everything.
    expect(count(calls[3].map(textOf).join('\n'), CONVO)).toBe(1)
    expect(count(calls[3].map(textOf).join('\n'), GUIDE)).toBe(1)
    finish?.('gathered 10/10 oak_log')
    orch.dispose?.()
  })
})
