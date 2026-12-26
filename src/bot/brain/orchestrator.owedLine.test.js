// 261227 (T820): owed player lines on a provider that does not stream
// (OpenAI-compatible, Gemini, Ollama), where nothing shows whether a call is
// slow or stuck. The streaming path is in lateAnswer.test.js.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'
import { sessionActionStats } from './actionStats.js'

const timeout = () => Object.assign(new Error('call exceeded budget'), { name: 'AbortError', isTimeout: true })
const say = (text) => ({ text: '', toolUses: [{ id: `s${text}`, name: 'say', input: { text } }] })

/** @param script one answer or error per call; the last one repeats */
function setup(script, { capabilities = {} } = {}) {
  _setTickIntervalForTests(10_000_000)
  const calls = []
  const chat = vi.fn()
  let world = 0
  const orch = createOrchestrator({
    adapter: {
      listActions: () => [], getActionSchema: () => z.object({}), getActionDescription: (n) => n,
      capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
      createSnapshotComposer: () => ({ next: () => `WORLD ${(world += 1)}` }),
      chat, closeAnySessions: async () => {}, executeAction: async () => 'done',
    },
    config: {
      player_username: 'Steve', preferred_name: 'Steve', realistic_typing: false,
      persona: { name: 'Sei', expanded: 'You are a sharp little companion.' },
      anthropic: { model: 'm', timeout_ms: 12_000, max_retries: 1 },
      llm: { provider: 'openai', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
      memory: { memory_md_path: path.join(os.tmpdir(), `sei-owed-test-${process.pid}-${Math.random()}.md`), iteration_cap: 30 },
    },
    reenqueue: (ev, d) => { queued.push([ev, d]) },
    onTerminalError: () => sessionActionStats.abandonPending(), // as bot/index.js does
    _anthropicOverride: {
      capabilities: { vision: false, cached: false, local: false, ...capabilities },
      buildCachedSystem: (b) => b, setAuthToken() {}, setBackend() {},
      async call(args) {
        calls.push({ timeoutMs: args.timeoutMs, text: JSON.stringify(args.messages) })
        const r = script[Math.min(calls.length, script.length) - 1]
        if (r instanceof Error) throw r
        return r
      },
    },
  })
  const queued = []
  /** Let the waits run and hand over whatever they queue. */
  const run = async (ms) => {
    for (let t = 0; t < ms; t += 500) {
      await vi.advanceTimersByTimeAsync(500)
      while (queued.length) { const [ev, d] = queued.shift(); if (ev === 'sei:chat_received') await orch.handleDispatch(ev, d) }
    }
  }
  const line = (text) => orch.handleDispatch('sei:chat_received', { text, username: 'Steve', playerSpoke: true, ts: Date.now() })
  const said = () => chat.mock.calls.map((c) => c[0])
  return { orch, calls, said, run, line }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('owed player line, provider without streaming', () => {
  it('gives every try after a timed-out one twice the time, with the game as it is then', async () => {
    const t = setup([timeout(), timeout(), say('still here')])
    await t.line('are you ok over there')
    expect(t.calls.map((c) => c.timeoutMs)).toEqual([12_000, 24_000])
    await t.run(3000)
    expect(t.calls.map((c) => c.timeoutMs)).toEqual([12_000, 24_000, 24_000])
    const seen = t.calls.map((c) => Math.max(...[...c.text.matchAll(/WORLD (\d+)/g)].map((m) => Number(m[1]))))
    expect(seen[1]).toBeGreaterThan(seen[0])
    expect(seen[2]).toBeGreaterThan(seen[1])
    expect(t.calls[1].text).not.toContain(`WORLD ${seen[0]}"`)
    expect(t.calls[2].text).toContain('your turn on it was cut off before you could answer')
    expect(t.said()).toEqual(['still here'])
  })

  it('a provider that streams keeps its limit', async () => {
    const t = setup([timeout(), timeout(), say('still here')], { capabilities: { streams: true } })
    await t.line('are you ok over there')
    await t.run(3000)
    expect(t.calls.map((c) => c.timeoutMs)).toEqual([12_000, 12_000, 12_000])
  })

  it('a bad key is asked once', async () => {
    const t = setup([Object.assign(new Error('openai API 401: Incorrect API key'), { status: 401 })])
    await t.line('are you ok over there')
    await t.run(60_000)
    expect(t.calls).toHaveLength(1)
    expect(t.said()).toEqual([])
  })

  it('reply_latency says how many tries and why it was given up', async () => {
    const out = []
    sessionActionStats.setLatencySink((s) => out.push([s.outcome, s.attempts, s.owed_end]))
    try {
      // Answered on the third call.
      let t = setup([timeout(), timeout(), say('still here')])
      sessionActionStats.notePlayerChat()
      await t.line('are you ok over there')
      await t.run(3000)
      // Out of credit: the samples go out from inside the terminal callback.
      t = setup([Object.assign(new Error('402'), { status: 402 })])
      sessionActionStats.notePlayerChat()
      await t.line('are you ok over there')
      // The session ends while a new try is due.
      t = setup([timeout()])
      sessionActionStats.notePlayerChat()
      await t.line('are you ok over there')
      t.orch.abortActive()
      sessionActionStats.abandonPending()
      expect(out).toEqual([['replied', 3, undefined], ['aborted', 1, 'terminal'], ['aborted', 2, 'stopped']])
    } finally {
      sessionActionStats.setLatencySink(null)
    }
  })

  it('a line she chose not to answer is not brought up again', async () => {
    const t = setup([{ text: 'nothing to add', toolUses: [{ id: 'e', name: 'end_loop', input: {} }] }])
    await t.line('ok nice')
    await t.run(60_000)
    expect(t.calls).toHaveLength(1)
  })
})
