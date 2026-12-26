// 261214 (quality pass 84): a line held because the running action finished
// while it was written (pass 83, settledLine) still owes the player an
// answer. Neutral QA 12-14 (stubbed model, scenarios S2-S7b, S18): when the
// completion turn said nothing (silent, acts only, end_loop only) or its call
// failed, the player's line got no reply at all (4/4); a voice-call line that
// streamed after the action finished, and say + remember, still went out
// stale. Harness adapted from the tester's neutralQa.c5.test.js.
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
    buildCachedSystem: (b) => b, setAuthToken() {}, setBackend() {},
    async call(args) {
      const r = script[Math.min(i, script.length - 1)]
      i += 1
      calls.push({ messages: JSON.parse(JSON.stringify(args.messages ?? [])) })
      const out = typeof r === 'function' ? await r(args) : r
      if (out instanceof Error) throw out
      return out
    },
  }
}
const say = (id, text) => ({ id, name: 'say', input: { text } })
const craft = (id) => ({ id, name: 'craft', input: { item: 'furnace', count: 1 } })
const chat = (text) => ({ text, message: text, username: 'newb', playerSpoke: true, ts: Date.now() })
const textOf = (call) => (call?.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]))
  .filter((b) => b?.type === 'text').map((b) => b.text).join('\n')
const lastUserText = (call) => { const m = (call?.messages ?? []).filter((x) => x.role === 'user').pop(); return textOf({ messages: m ? [m] : [] }) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function world({ voice = false } = {}) {
  _setTickIntervalForTests(10_000_000)
  const pending = []
  const said = []
  const adapter = {
    gameName: 'Minecraft',
    listActions: () => ['craft', 'goTo', 'follow', 'unfollow', 'gather'],
    getActionSchema: () => z.object({ item: z.string().optional(), count: z.number().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn((t) => said.push(t)),
    closeAnySessions: async () => {},
    executeAction: (name) => new Promise((resolve, reject) => { pending.push({ name, resolve, reject }) }),
  }
  const config = {
    player_username: 'newb', preferred_name: 'newb',
    persona: { name: 'Lyra', expanded: 'You are a soft-spoken companion.' },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
    memory: { memory_md_path: path.join(os.tmpdir(), `sei-held-pass84-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.md`), iteration_cap: 30 },
    web: { enabled: false },
    ...(voice ? { _seiVoiceCallActive: true } : {}),
  }
  const queue = []
  const w = { adapter, said, pending, queue }
  w.make = (script) => {
    w.provider = makeProvider(script)
    w.orch = createOrchestrator({
      adapter, config, reenqueue: (event, data) => queue.push({ event, data }),
      sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
      playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
      ...(voice ? { onSeiChatReply: (m) => said.push(typeof m === 'string' ? m : (m?.text ?? m?.message ?? JSON.stringify(m))) } : {}),
      _anthropicOverride: w.provider,
    })
    return w
  }
  w.player = async (text) => { w.orch.recordIncomingChat('newb', text); await w.orch.handleDispatch('sei:chat_received', chat(text)) }
  w.drain = async () => {
    for (let g = 0; queue.length && g < 30; g++) {
      const next = queue.shift()
      if (['sei:action_complete', 'sei:chat_received', 'sei:action_tick'].includes(next.event)) {
        try { await w.orch.handleDispatch(next.event, next.data) } catch {}
      }
    }
  }
  w.finish = (v = 'crafted 1 furnace, used up 8 cobblestone') => pending.shift()?.resolve(v)
  w.replies = () => w.said.filter((s) => s !== 'on it, furnace coming')
  return w
}
const START = { text: '', toolUses: [say('s0', 'on it, furnace coming'), craft('c1')] }
const NOTHING = { text: '', toolUses: [] }
// A mid-action call during which the craft settles.
const midFinishing = (w, uses) => async () => { w.finish(); await sleep(10); return { text: '', toolUses: uses } }

describe('a held line still gets the player an answer (pass 84)', () => {
  it('S2: the completion turn says nothing -> one retry, then the held line', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), NOTHING, NOTHING, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(30); await w.drain()
    expect(w.provider.calls.length).toBe(4)
    expect(lastUserText(w.provider.calls[3])).toMatch(/newb said: "how is it going\?"\. Your last turn did NOT call say\(\)/)
    expect(w.replies()).toEqual(['almost got it'])
  })

  it('S2b: the retry answers -> the fresh line, not the held one', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), NOTHING, { text: '', toolUses: [say('s3', 'furnace is done!')] }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(30); await w.drain()
    expect(w.replies()).toEqual(['furnace is done!'])
  })

  it('S3: the completion turn only acts -> re-delivered on the action tick, then the held line', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), { text: '', toolUses: [{ id: 'g1', name: 'goTo', input: {} }] }, NOTHING, NOTHING, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain()
    await sleep(20); w.finish('reached'); await sleep(20); await w.drain()
    const later = w.provider.calls.slice(3).map((c) => lastUserText(c))
    expect(later.some((t) => /how is it going/.test(t))).toBe(true)
    expect(w.replies()).toEqual(['almost got it'])
  })

  it('S4: the completion turn is end_loop only -> the held line', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), { text: '', toolUses: [{ id: 'e1', name: 'end_loop', input: {} }] }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(30); await w.drain()
    expect(w.provider.calls.length).toBe(3)
    expect(w.replies()).toEqual(['almost got it'])
  })

  // 261227 (T820): this used to say the held line, which describes the craft as
  // still going. The player's line is tried again about a second later instead
  // (owedLine.js), from the game as it is then.
  it('S6: the completion call fails -> a new try, not the held line', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), () => { throw new Error('boom 500') }, { text: '', toolUses: [say('s2', 'furnace is done')] }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(1500); await w.drain()
    expect(w.replies()).toEqual(['furnace is done'])
  })

  it('S6: the completion call fails for good -> the held line', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), () => { throw Object.assign(new Error('400 bad request'), { status: 400 }) }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(1500); await w.drain()
    expect(w.replies()).toEqual(['almost got it'])
  })

  it('S7b voice: a line that streams after the action finished is held too', async () => {
    const w = world({ voice: true })
    w.make([START, async (args) => { w.finish(); await sleep(10); args.onSay?.('almost got it', 's1'); return { text: '', toolUses: [say('s1', 'almost got it')] } }, { text: '', toolUses: [say('s2', 'furnace is done')] }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain()
    expect(w.replies()).toEqual(['furnace is done'])
  })

  it('voice control: a line that streams while the action still runs goes out at once', async () => {
    const w = world({ voice: true })
    let spokeBeforeEnd = null
    w.make([START, async (args) => { args.onSay?.('almost got it', 's1'); spokeBeforeEnd = [...w.said]; return { text: '', toolUses: [say('s1', 'almost got it')] } }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?')
    expect(spokeBeforeEnd).toContain('almost got it')
    expect(w.said.filter((s) => s === 'almost got it').length).toBe(1)
    w.finish(); await sleep(10); await w.drain()
  })

  it('S18: say + remember is held like a talk-only turn', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it'), { id: 'r1', name: 'remember', input: { text: 'newb likes furnaces' } }]), { text: '', toolUses: [say('s2', 'furnace is done')] }, NOTHING, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going? i love furnaces'); await w.drain(); await sleep(20); await w.drain()
    expect(w.replies()).toEqual(['furnace is done'])
  })

  it('control: the completion turn answers -> no extra call, nothing held is said', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), { text: '', toolUses: [say('s2', 'furnace is done')] }, NOTHING])
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(20); await w.drain()
    expect(w.provider.calls.length).toBe(3)
    expect(w.replies()).toEqual(['furnace is done'])
  })

  it('control: a held tick-turn line (no player line) is never said when the completion is silent', async () => {
    const w = world()
    w.make([START, midFinishing(w, [say('s1', 'still at it, almost got it')]), NOTHING, NOTHING])
    await w.player('make a furnace')
    await w.orch.handleDispatch('sei:action_tick', { name: 'craft', startedAt: Date.now() - 10000, elapsedMs: 10000 })
    await w.drain(); await sleep(20); await w.drain()
    expect(w.replies()).toEqual([])
  })

  it('control: a hard stop drops the held answer', async () => {
    const w = world()
    let stop = null
    w.make([START, midFinishing(w, [say('s1', 'almost got it')]), async () => { stop(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }) }, NOTHING])
    stop = () => w.orch.abortActive('stopped')
    await w.player('make a furnace'); await w.player('how is it going?'); await w.drain(); await sleep(20); await w.drain()
    expect(w.replies()).toEqual([])
  })
})
