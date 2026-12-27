// The comparison switches (T848). Off, a request is what it was; on, nothing
// the model is told is missing from it, only where or how often it is told.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import { createAnthropicClient } from './anthropicClient.js'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { SEED_HEADERS, MEMORY_GOAL_CUE, MEMORY_GOAL_TAIL, STANDING_RULES, CONVERSATION_LABEL, NUDGES, withoutStandingRules } from './promptLibrary.js'
import { __setPromptVariant } from './promptVariant.js'

afterEach(() => { __setPromptVariant(); vi.useRealTimers() })

const TOOLS = [
  { name: 'say', description: 'Speak ONE short line.', input_schema: { type: 'object', properties: {} } },
  { name: 'dig', description: 'Dig blocks.', input_schema: { type: 'object', properties: {} } },
  { type: 'web_search_20250305', name: 'web_search' },
]
const client = () => createAnthropicClient({ anthropic: { api_key: 'sk-test', model: 'claude-haiku-5-5' } })
const MARK = { cache_control: { type: 'ephemeral' } }

describe('toolListOnce', () => {
  it('off: the system prompt ends on its own copy of the list', () => {
    expect(client().buildCachedSystem(['A', 'B'], TOOLS)).toEqual([
      { type: 'text', text: 'A' },
      { type: 'text', text: 'B' },
      { type: 'text', text: 'Available actions:\n- say: Speak ONE short line.\n- dig: Dig blocks.', ...MARK },
    ])
  })

  it('on: only the copy is gone and the last block keeps the marker', () => {
    __setPromptVariant({ toolListOnce: true })
    expect(client().buildCachedSystem(['A', 'B'], TOOLS)).toEqual([{ type: 'text', text: 'A' }, { type: 'text', text: 'B', ...MARK }])
    // Nothing to leave out: the line that says so stays.
    expect(client().buildCachedSystem(['A'], []).at(-1)).toEqual({ type: 'text', text: 'No actions available.', ...MARK })
  })
})

/** One loop: an order, a line while its action runs, the action's result. */
async function session() {
  _setTickIntervalForTests(10_000_000)
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] })
  const calls = []
  const say = (n, extra = []) => ({ text: '', toolUses: [{ id: `s${n}`, name: 'say', input: { text: `answer ${n}` } }, ...extra] })
  const script = [say(1, [{ id: 'g1', name: 'gather', input: { kind: 'oak_log' } }]), say(2), { text: 'nothing left', toolUses: [] }]
  let finish
  const orch = createOrchestrator({
    adapter: {
      gameName: 'Minecraft', listActions: () => ['gather'],
      getActionSchema: () => z.object({ kind: z.string().optional() }), getActionDescription: (n) => `do ${n}`,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }), chat: vi.fn(), closeAnySessions: async () => {},
      executeAction: () => new Promise((resolve) => { finish = resolve }),
    },
    config: {
      player_username: 'Alex', preferred_name: 'Alex', persona: { name: 'Sui', expanded: 'You are Sui.' },
      anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
      llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-variant-${process.pid}.md`), heartbeat_md_path: path.join(os.tmpdir(), `sei-variant-hb-${process.pid}.md`), iteration_cap: 30 },
      web: { enabled: false },
    },
    reenqueue: () => {},
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    _anthropicOverride: {
      buildCachedSystem: (blocks) => blocks, setAuthToken() {}, setBackend() {},
      async call(args) { calls.push(JSON.parse(JSON.stringify(args.messages))); return script[Math.min(calls.length - 1, script.length - 1)] },
    },
  })
  for (const text of ['get me 10 logs, then come back to me', 'do you like cats']) {
    orch.recordIncomingChat('Alex', text)
    await orch.handleDispatch('sei:chat_received', { text, message: text, username: 'Alex', playerSpoke: true, ts: Date.now() })
  }
  finish?.('gathered 10/10 oak_log')
  orch.dispose?.()
  return calls
}
const texts = (messages) => messages.flatMap((m) => m.content.filter((b) => b.type === 'text').map((b) => b.text))
const count = (s, t) => s.split(t).length - 1

describe('rulesOnce', () => {
  it('the standing rules hold every sentence of the two texts they replace', () => {
    for (const t of [SEED_HEADERS.conversation, MEMORY_GOAL_CUE]) {
      for (const x of t.split(/(?<=[.!?]) /)) expect(`${STANDING_RULES}\n${CONVERSATION_LABEL}`).toContain(x)
    }
  })

  it('a turn keeps the last check, and keeps the cue where it has no last check', () => {
    const mid = NUDGES.actionTurn({ action: 'gather', stopTool: 'stop', playerLine: 'hi', who: 'Alex' })
    expect(withoutStandingRules(mid)).toBe(mid.replace(` ${MEMORY_GOAL_CUE}`, ''))
    expect(withoutStandingRules(mid)).toContain(MEMORY_GOAL_TAIL)
    expect(withoutStandingRules(NUDGES.playerInterruptHintGroupVoice)).toContain(MEMORY_GOAL_CUE)
  })

  it('on: the rules are sent once, in the stored part, and nothing else changes', async () => {
    const off = await session()
    __setPromptVariant({ rulesOnce: true })
    const on = await session()
    expect(off.length).toBeGreaterThanOrEqual(2)
    expect(on).toHaveLength(off.length)
    on.forEach((messages, i) => {
      const [a, b] = [texts(off[i]), texts(messages)]
      const at = b.indexOf(STANDING_RULES)
      expect(at).toBeGreaterThan(0)
      // Without that block, each text is the old one minus the two texts.
      const tails = a.join('\n')
      expect(b.filter((_, n) => n !== at)).toEqual(a.map((t) => withoutStandingRules(t, tails)))
      const s = b.join('\n')
      expect(count(s, MEMORY_GOAL_CUE)).toBe(1)
      expect(count(s, 'Lines marked "you:"')).toBe(1)
      expect(count(s, MEMORY_GOAL_TAIL)).toBe(count(a.join('\n'), MEMORY_GOAL_TAIL))
    })
    // The opener: above the memory and the goals, with the marker of the
    // block before it, so a changed goal does not store it again.
    const opener = on[0][0].content
    const at = opener.findIndex((b) => b.text === STANDING_RULES)
    expect(opener[at].cache_control).toEqual({ type: 'ephemeral' })
    expect(opener.findIndex((b) => b.text.startsWith('# HEARTBEAT'))).toBeGreaterThan(at)
    expect(opener.some((b) => b.text.startsWith(`${CONVERSATION_LABEL}\n`))).toBe(true)
    expect(opener.filter((b) => b.cache_control)).toHaveLength(off[0][0].content.filter((b) => b.cache_control).length)
  })

  it('off again: the same request as before', async () => {
    const before = await session()
    __setPromptVariant({ rulesOnce: true, toolListOnce: true })
    await session()
    __setPromptVariant()
    expect(await session()).toEqual(before)
    expect(JSON.stringify(before)).not.toContain('HOW TO READ THE CONVERSATION')
  })
})
