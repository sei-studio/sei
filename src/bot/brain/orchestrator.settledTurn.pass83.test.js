// 261214 (quality pass 83): a turn written while an action ran, whose action
// finished during the model call, does not speak. 12-13 compare
// gather_craft-01-B: the turn was built with "craft running", the craft
// finished a second later, and "Almost got it" went out with the furnace
// already made (judge: wrong_or_hallucinated). When that turn only talks, its
// line is not said; the completion turn the loop owes (pass 9,
// qualityPass9.test.js) comes right after and answers from the result.
//
// Harness mirrors orchestrator.conversation.test.js (mid-action line).
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

function makeProvider(script) {
  let i = 0
  const calls = []
  return {
    calls,
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call(args) {
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      const out = typeof r === 'function' ? await r(args) : r
      calls.push({ ...args, messages: JSON.parse(JSON.stringify(args.messages ?? [])) })
      return out
    },
  }
}

function makeAdapter(executeAction) {
  return {
    gameName: 'Minecraft',
    listActions: () => ['craft', 'goTo', 'follow', 'unfollow'],
    getActionSchema: () => z.object({ item: z.string().optional(), count: z.number().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn(),
    closeAnySessions: async () => {},
    executeAction,
  }
}

function makeConfig() {
  return {
    player_username: 'newb',
    preferred_name: 'newb',
    persona: { name: 'Lyra', expanded: 'You are a soft-spoken companion.' },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
    memory: {
      memory_md_path: path.join(os.tmpdir(), `sei-orch-settled-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.md`),
      iteration_cap: 30,
    },
    web: { enabled: false },
  }
}

const chat = (text) => ({ text, message: text, username: 'newb', playerSpoke: true, ts: Date.now() })
const say = (id, text) => ({ id, name: 'say', input: { text } })
const craft = (id) => ({ id, name: 'craft', input: { item: 'furnace', count: 1 } })
const textOf = (call) => (call?.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]))
  .filter((b) => b?.type === 'text').map((b) => b.text).join('\n')
const resultsOf = (call) => (call?.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b?.type === 'tool_result')

function setup(midTurn, after) {
  _setTickIntervalForTests(10_000_000)
  let release = null
  const adapter = makeAdapter(() => new Promise((r) => { release = r }))
  const script = [
    { text: '', toolUses: [say('s0', 'on it, furnace coming'), craft('c1')] },
    midTurn((v) => release(v)),
    ...after,
  ]
  const provider = makeProvider(script)
  const queue = []
  const orch = createOrchestrator({
    adapter, config: makeConfig(), reenqueue: (event, data) => queue.push({ event, data }),
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    _anthropicOverride: provider,
  })
  const drain = async () => {
    for (let guard = 0; queue.length && guard < 20; guard++) {
      const next = queue.shift()
      if (['sei:action_complete', 'sei:chat_received', 'sei:action_tick'].includes(next.event)) await orch.handleDispatch(next.event, next.data)
    }
  }
  return { orch, provider, adapter, drain }
}

describe('a line written while an action ran that finished meanwhile is not said (pass 83)', () => {
  it('drops the line, and the completion turn right after answers', async () => {
    // The mid-action call: the craft finishes while it is being written.
    const midTurn = (finish) => async () => {
      finish('crafted 1 furnace, used up 8 cobblestone')
      await new Promise((r) => setTimeout(r, 10))
      return { text: '', toolUses: [say('s1', 'almost got it')] }
    }
    const { orch, provider, adapter, drain } = setup(midTurn, [
      { text: '', toolUses: [say('s2', 'furnace is done')] },
      { text: '', toolUses: [] },
    ])
    orch.recordIncomingChat('newb', 'make a furnace')
    await orch.handleDispatch('sei:chat_received', chat('make a furnace'))
    orch.recordIncomingChat('newb', 'how is it going?')
    await orch.handleDispatch('sei:chat_received', chat('how is it going?'))
    await drain()

    const said = adapter.chat.mock.calls.map((c) => c[0])
    expect(said).not.toContain('almost got it')
    expect(said).toContain('furnace is done')
    // No extra model call: the third is the completion turn pass 9 owes.
    const third = provider.calls[2]
    expect(textOf(third)).toContain('previous action completed: craft -> crafted 1 furnace')
    const r = resultsOf(third).find((x) => x.tool_use_id === 's1')?.content
    expect(r).toMatch(/^not said: your action finished while you wrote this line/)
    expect(r).not.toMatch(/—/)
    // The player's line comes back with it, marked as not answered yet.
    expect(textOf(third)).toContain('While it ran, the player said "how is it going?". Your line back was not said')
    expect(textOf(third)).not.toContain('did NOT call say()')
    expect(provider.calls.length).toBe(3)
  })

  it('still says the line when the player asked to stop (no turn comes after)', async () => {
    const midTurn = (finish) => async () => {
      finish('crafted 1 furnace, used up 8 cobblestone')
      await new Promise((r) => setTimeout(r, 10))
      return { text: '', toolUses: [say('s1', 'ok, stopping')] }
    }
    const { orch, adapter, drain } = setup(midTurn, [{ text: '', toolUses: [] }])
    orch.recordIncomingChat('newb', 'make a furnace')
    await orch.handleDispatch('sei:chat_received', chat('make a furnace'))
    orch.recordIncomingChat('newb', 'actually stop')
    await orch.handleDispatch('sei:chat_received', chat('actually stop'))
    await drain()
    expect(adapter.chat.mock.calls.map((c) => c[0])).toContain('ok, stopping')
  })

  it('says the line of a turn that also starts something new', async () => {
    const midTurn = (finish) => async () => {
      finish('crafted 1 furnace, used up 8 cobblestone')
      await new Promise((r) => setTimeout(r, 10))
      return { text: '', toolUses: [say('s1', 'heading over now'), { id: 'g1', name: 'goTo', input: {} }] }
    }
    const { orch, adapter } = setup(midTurn, [{ text: '', toolUses: [] }])
    orch.recordIncomingChat('newb', 'make a furnace')
    await orch.handleDispatch('sei:chat_received', chat('make a furnace'))
    orch.recordIncomingChat('newb', 'come here after')
    await orch.handleDispatch('sei:chat_received', chat('come here after'))
    expect(adapter.chat.mock.calls.map((c) => c[0])).toContain('heading over now')
  })

  it('a line written while the action is still running is said as before', async () => {
    let finishLater = null
    const midTurn = (finish) => async () => {
      finishLater = finish
      return { text: '', toolUses: [say('s1', 'almost got it')] }
    }
    const { orch, adapter } = setup(midTurn, [{ text: '', toolUses: [] }])
    orch.recordIncomingChat('newb', 'make a furnace')
    await orch.handleDispatch('sei:chat_received', chat('make a furnace'))
    orch.recordIncomingChat('newb', 'how is it going?')
    await orch.handleDispatch('sei:chat_received', chat('how is it going?'))
    expect(adapter.chat.mock.calls.map((c) => c[0])).toContain('almost got it')
    finishLater?.('crafted 1 furnace')
  })
})
