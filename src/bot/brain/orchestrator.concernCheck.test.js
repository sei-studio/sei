// 261226 (T812): in the game too, a second opinion on the player's line picks
// the note the reply is written with, and no line of a thrown away draft is said.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

function world(answer, { early = false } = {}) {
  _setTickIntervalForTests(10_000_000)
  const said = []
  const checks = []
  const turns = []
  const provider = {
    buildCachedSystem: (blocks) => blocks.map((text) => ({ type: 'text', text: String(text) })),
    async call({ tools, messages, onSay }) {
      if (!tools.length) {
        checks.push(messages[0].content[0].text)
        if (answer instanceof Error) throw answer
        return { text: answer, toolUses: [], stopReason: 'end_turn', content: [] }
      }
      turns.push(JSON.parse(JSON.stringify(messages)))
      const block = { type: 'tool_use', id: `s${turns.length}`, name: 'say', input: { text: `line ${turns.length}` } }
      if (early) onSay?.(block.input.text, block.id, { input: block.input, prior: [] })
      return { text: '', toolUses: [block], stopReason: 'tool_use', content: [block] }
    },
  }
  const orch = createOrchestrator({
    adapter: {
      gameName: 'Minecraft', listActions: () => ['goTo'], getActionSchema: () => z.object({}), getActionDescription: () => 'go',
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }), chat: vi.fn((t) => { said.push(t) }), closeAnySessions: async () => {}, executeAction: async () => 'ok',
    },
    config: {
      player_username: 'newb', preferred_name: 'newb', persona: { name: 'Lyra', expanded: 'You are a soft-spoken companion.' },
      anthropic: { model: 'claude-haiku-5-5', timeout_ms: 20_000, max_retries: 0 },
      llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-concern-${process.pid}-${Math.random().toString(36).slice(2)}.md`), iteration_cap: 30 },
      web: { enabled: false },
    },
    reenqueue: () => {},
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    concernCheck: true,
    _anthropicOverride: provider,
  })
  return {
    said, checks, turns,
    async player(text) {
      orch.recordIncomingChat('newb', text)
      await orch.handleDispatch('sei:chat_received', { text, message: text, username: 'newb', playerSpoke: true, ts: Date.now() })
    },
  }
}
const last = (messages) => messages.at(-1).content.at(-1).text

describe('second opinion on the player\'s line in the game', () => {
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

  it('a check that fails says nothing about the player', async () => {
    const w = world(new Error('boom'))
    await w.player('hey')
    expect(w.said[0]).toBe('line 2')
    expect(JSON.stringify(w.turns[1])).not.toContain('separate check')
  })
})
