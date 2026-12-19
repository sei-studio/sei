// T724 (261219): the brain tells the adapter whether an action answers the
// player. Stardew's errand hold (adapter/stardew/errand.js) keys on it: a
// follow on the player's turn holds her own trips home until they let her go.
// The queued tools of one response carry the flag of the turn that made them.

import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

function makeProvider(script) {
  let i = 0
  return {
    capabilities: { vision: false, cached: false, local: false },
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call() {
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      return r
    },
  }
}

function makeAdapter() {
  const seen = []
  const adapter = {
    listActions: () => ['water', 'follow', 'unfollow'],
    getActionSchema: () => z.object({ scope: z.string().optional(), player: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction: (name, args, opts) => {
      seen.push({ name, playerTurn: opts?.playerTurn })
      return Promise.resolve(`${name} ok`)
    },
  }
  return { adapter, seen }
}

function makeConfig() {
  return {
    player_username: 'Steve',
    preferred_name: 'Steve',
    persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
    memory: {
      memory_md_path: path.join(os.tmpdir(), `sei-t724-test-${process.pid}-${Date.now()}-${Math.random()}.md`),
      iteration_cap: 30,
    },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('T724 playerTurn exec flag', () => {
  it('a player line marks its tools, queued ones included; the continuation after them does not', async () => {
    _setTickIntervalForTests(10_000_000)
    const queue = []
    const provider = makeProvider([
      { text: '', toolUses: [{ id: 's1', name: 'say', input: { text: 'right behind you' } }, { id: 'f1', name: 'follow', input: { player: 'Steve' } }, { id: 'w1', name: 'water', input: {} }] },
      { text: '', toolUses: [{ id: 'w2', name: 'water', input: { scope: 'farm' } }] },
      { text: '', toolUses: [{ id: 'e1', name: 'end_loop', input: {} }] },
    ])
    const { adapter, seen } = makeAdapter()
    const orch = createOrchestrator({ adapter, config: makeConfig(), reenqueue: (event, data) => queue.push({ event, data }), _anthropicOverride: provider })

    await orch.handleDispatch('sei:chat_received', { text: 'follow me to the shop', username: 'Steve', playerSpoke: true, ts: Date.now() })
    for (let i = 0; i < 6 && queue.length; i++) {
      const { event, data } = queue.shift()
      await orch.handleDispatch(event, data)
      await flush()
    }
    expect(seen.slice(0, 2)).toEqual([{ name: 'follow', playerTurn: true }, { name: 'water', playerTurn: true }])
    expect(seen[2]).toEqual({ name: 'water', playerTurn: false })
  })
})
