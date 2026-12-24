// 261224 (T789): in Minecraft the say() line waited for the WHOLE model
// response (field: reply p50 2.48 s, of which the model call 2.41 s). Every
// game turn now streams on Anthropic (Sei cloud, own key) and the line goes
// out when its say() block closes, not at message_stop. These tests drive the
// REAL anthropicClient (SDK mocked as a timed SSE stream) inside the real
// orchestrator, and check:
//   - the line reaches adapter.chat at say-complete, TAIL_MS before
//     message_stop; the world action still starts only after the response;
//   - the next call's history (tool_use / tool_result blocks, their order and
//     content) is identical to the non-streaming path, and the line is sent
//     exactly once;
//   - the fallbacks (a search() line first, an action settled meanwhile) send
//     the line after the response, as before, and say why on reply_latency.
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { z } from 'zod'

const sdkState = { turns: [], marks: [], streamed: [] }

vi.mock('@anthropic-ai/sdk', () => ({
  default: class MockAnthropic {
    constructor() {
      this.messages = { create: (req, opts) => fakeCreate(req, opts) }
    }
  },
}))

vi.mock('./log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  logHaikuQuery: () => {},
  logHaikuResponse: () => {},
  logHaikuError: () => {},
}))

const { createAnthropicClient } = await import('./anthropicClient.js')
const { createOrchestrator, _setTickIntervalForTests } = await import('./orchestrator.js')
const { sessionActionStats } = await import('./actionStats.js')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mark = (what) => sdkState.marks.push({ what, at: Date.now() })
const at = (what) => sdkState.marks.find((m) => m.what === what)?.at

/**
 * One scripted turn: content blocks, with `gapAfter` ms of generation time
 * after each block's close (the time the model spends on what follows).
 */
function blocksToEvents(blocks) {
  const ev = [{ ev: { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } } }]
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      ev.push({ ev: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } } })
      ev.push({ ev: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } } })
    } else {
      ev.push({ ev: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } } })
      const json = JSON.stringify(b.input)
      ev.push({ ev: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(0, 5) } } })
      ev.push({ ev: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(5) } } })
    }
    ev.push({ ev: { type: 'content_block_stop', index }, gapAfter: b.gapAfter ?? 0, mark: b.type === 'tool_use' ? `stop:${b.id}` : null })
  })
  ev.push({ ev: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40 } } })
  ev.push({ ev: { type: 'message_stop' }, mark: 'message_stop' })
  return ev
}

const abortableGap = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve()
  const t = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
})

async function fakeCreate(req, opts) {
  const turn = sdkState.turns.shift() ?? { blocks: [] }
  const signal = opts?.signal
  if (req.stream) {
    sdkState.streamed.push(true)
    const events = blocksToEvents(turn.blocks)
    return {
      async *[Symbol.asyncIterator]() {
        // Like the real SDK (core/streaming.js), an abort after the first
        // bytes ENDS the event loop quietly; it does not throw.
        for (const e of events) {
          if (signal?.aborted) return
          if (e.mark === 'message_stop') mark('message_stop')
          yield e.ev
          if (e.mark && e.mark !== 'message_stop') mark(e.mark)
          if (e.gapAfter) await abortableGap(e.gapAfter, signal)
        }
      },
    }
  }
  // Non-streaming: the same generation time, then the whole message.
  sdkState.streamed.push(false)
  for (const b of turn.blocks) if (b.gapAfter) await sleep(b.gapAfter)
  mark('message_stop')
  return {
    content: turn.blocks.map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : { type: 'tool_use', id: b.id, name: b.name, input: b.input })),
    usage: { input_tokens: 100, output_tokens: 40 },
    stop_reason: 'tool_use',
  }
}

const SAY_GAP_MS = 60 // generation before the say block closes
const TAIL_MS = 600 // generation after it: the rest of the turn
// Timing slack: the full suite runs files in parallel on a loaded box.
const SLACK_MS = 150

function world({ streaming = true, extraActions = [], web = null, timeoutMs = 20_000, wrapCall = null } = {}) {
  _setTickIntervalForTests(10_000_000)
  const pending = []
  const said = []
  const actions = []
  const adapter = {
    gameName: 'Minecraft',
    listActions: () => ['craft', 'goTo', 'gather', ...extraActions],
    getActionSchema: () => z.object({ item: z.string().optional(), count: z.number().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
    chat: vi.fn((t) => { said.push(t); mark(`chat:${t}`) }),
    closeAnySessions: async () => {},
    executeAction: (name) => {
      mark(`action:${name}`)
      actions.push(name)
      return new Promise((resolve, reject) => { pending.push({ name, resolve, reject }) })
    },
  }
  const config = {
    player_username: 'newb', preferred_name: 'newb',
    persona: { name: 'Lyra', expanded: 'You are a soft-spoken companion.' },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: timeoutMs, max_retries: 0 },
    llm: { provider: 'anthropic', rate_limit_per_min: 60, debounce_ms: 0, max_hops: 5 },
    memory: { memory_md_path: path.join(os.tmpdir(), `sei-earlysay-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.md`), iteration_cap: 30 },
    web: { enabled: false },
  }
  const client = createAnthropicClient(config)
  const calls = []
  const provider = {
    ...client,
    async call(args) {
      calls.push({ messages: JSON.parse(JSON.stringify(args.messages ?? [])) })
      if (wrapCall) return wrapCall(args)
      // streaming=false stands in for a provider without onSay support.
      return client.call(streaming ? args : { ...args, onSay: undefined })
    },
  }
  const queue = []
  const orch = createOrchestrator({
    adapter, config, reenqueue: (event, data) => queue.push({ event, data }),
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} },
    playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    _anthropicOverride: provider,
    ...(web ? { _webSessionOverride: web } : {}),
  })
  const w = { adapter, said, actions, pending, queue, calls, orch }
  w.player = async (text) => {
    sessionActionStats.notePlayerChat({ origin: 'game' })
    orch.recordIncomingChat('newb', text)
    await orch.handleDispatch('sei:chat_received', { text, message: text, username: 'newb', playerSpoke: true, ts: Date.now() })
  }
  w.drain = async () => {
    for (let g = 0; queue.length && g < 30; g++) {
      const next = queue.shift()
      if (['sei:action_complete', 'sei:chat_received', 'sei:action_tick'].includes(next.event)) {
        try { await orch.handleDispatch(next.event, next.data) } catch {}
      }
    }
  }
  w.finish = (v = 'arrived') => pending.shift()?.resolve(v)
  return w
}

/** tool_use / tool_result blocks of a call's history, in order (the part the turn's bookkeeping owns). */
const toolHistory = (call) => (call?.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : []))
  .filter((b) => b?.type === 'tool_use' || b?.type === 'tool_result')
  .map((b) => (b.type === 'tool_use'
    ? { type: b.type, id: b.id, name: b.name, input: b.input }
    : { type: b.type, tool_use_id: b.tool_use_id, content: b.content, is_error: b.is_error }))

const say = (id, text, gapAfter) => ({ type: 'tool_use', id, name: 'say', input: { text }, gapAfter })
const goTo = (id, gapAfter = 0) => ({ type: 'tool_use', id, name: 'goTo', input: {}, gapAfter })

let samples = []
beforeEach(() => {
  sdkState.turns = []
  sdkState.marks = []
  sdkState.streamed = []
  sessionActionStats._reset()
  samples = []
  sessionActionStats.setLatencySink((s) => samples.push(s))
})

/** A plain "come here" turn: scratchpad, say(), then goTo() after TAIL_MS. */
function comeHereTurn() {
  return [
    { blocks: [{ type: 'text', text: 'they want me over there', gapAfter: SAY_GAP_MS }, say('s1', 'coming!', TAIL_MS), goTo('g1')] },
    { blocks: [] },
  ]
}

async function runComeHere(streaming) {
  const w = world({ streaming })
  sdkState.turns = comeHereTurn()
  const t0 = Date.now()
  await w.player('come here')
  w.finish('arrived at newb')
  await sleep(20)
  await w.drain()
  return { w, t0 }
}

describe('early say in game turns (T789)', () => {
  it('the line goes out at say-complete, TAIL_MS before message_stop; the action still waits for the response', async () => {
    const { w, t0 } = await runComeHere(true)
    expect(sdkState.streamed[0]).toBe(true)
    const chatAt = at('chat:coming!')
    const stopAt = at('message_stop')
    const sayStop = at('stop:s1')
    expect(chatAt).toBeDefined()
    expect(stopAt - chatAt).toBeGreaterThanOrEqual(TAIL_MS - SLACK_MS)
    expect(chatAt - sayStop).toBeLessThan(SLACK_MS)
    expect(at('action:goTo')).toBeGreaterThanOrEqual(stopAt)
    expect(w.said).toEqual(['coming!'])
    expect(w.actions).toEqual(['goTo'])
    // reply_latency: the reply went out mid-stream, at say_ready_ms.
    const s = samples.find((x) => x.outcome === 'replied')
    expect(s.via).toBe('say')
    expect(s.say_emit).toBe('stream')
    expect(s.say_ready_ms).toBeDefined()
    expect(s.llm_response_ms).toBeUndefined()
    expect(Math.abs(s.ms - s.say_ready_ms)).toBeLessThan(SLACK_MS)
    expect(s.ms).toBeLessThan(stopAt - t0 - TAIL_MS + SLACK_MS)
    // eslint-disable-next-line no-console
    console.log(`[T789] streaming: line at +${chatAt - t0} ms, message_stop at +${stopAt - t0} ms, reply_latency ms=${s.ms} say_ready_ms=${s.say_ready_ms} llm_model_ms=${s.llm_model_ms}`)
  })

  it('baseline (no streaming): the line waits for message_stop', async () => {
    const { w, t0 } = await runComeHere(false)
    expect(sdkState.streamed[0]).toBe(false)
    const chatAt = at('chat:coming!')
    const stopAt = at('message_stop')
    expect(chatAt).toBeGreaterThanOrEqual(stopAt)
    expect(w.said).toEqual(['coming!'])
    const s = samples.find((x) => x.outcome === 'replied')
    expect(s.say_emit).toBe('response')
    expect(s.say_ready_ms).toBeUndefined()
    // eslint-disable-next-line no-console
    console.log(`[T789] baseline:  line at +${chatAt - t0} ms, message_stop at +${stopAt - t0} ms, reply_latency ms=${s.ms} llm_model_ms=${s.llm_model_ms}`)
  })

  it('the rest of the turn is unchanged: same tool_use / tool_result history as the non-streaming path', async () => {
    const a = await runComeHere(true)
    const streamedHistory = toolHistory(a.w.calls[1])
    sdkState.marks = []
    const b = await runComeHere(false)
    const plainHistory = toolHistory(b.w.calls[1])
    expect(a.w.calls.length).toBe(b.w.calls.length)
    expect(streamedHistory.length).toBeGreaterThan(0)
    expect(streamedHistory).toEqual(plainHistory)
    expect(streamedHistory.find((x) => x.tool_use_id === 's1')?.content).toBe('said')
  })

  it('one say per turn: a second say() in the same response is ignored, not sent early or late', async () => {
    const w = world()
    sdkState.turns = [
      { blocks: [say('s1', 'coming!', 50), say('s2', 'be right there', TAIL_MS), goTo('g1')] },
      { blocks: [] },
    ]
    await w.player('come here')
    w.finish(); await sleep(20); await w.drain()
    expect(w.said).toEqual(['coming!'])
    const hist = toolHistory(w.calls[1])
    expect(hist.find((x) => x.tool_use_id === 's2')?.content).toMatch(/only one say\(\) per turn/)
  })

  it('fallback: an empty first say() is declined at stream time; the post-response path sends the next one (no_text)', async () => {
    const w = world()
    sdkState.turns = [
      { blocks: [{ type: 'tool_use', id: 'q1', name: 'say', input: { text: '' }, gapAfter: 10 }, say('s1', 'coming!', TAIL_MS), goTo('g1')] },
      { blocks: [] },
    ]
    await w.player('come here')
    w.finish(); await sleep(20); await w.drain()
    // The first say() was empty (not a usable line): declined at stream
    // time, and the post-response path sends the second one, as before.
    expect(w.said).toEqual(['coming!'])
    expect(at('chat:coming!')).toBeGreaterThanOrEqual(at('message_stop'))
    const s = samples.find((x) => x.outcome === 'replied')
    expect(s.say_emit).toBe('response')
    expect(s.say_early_skip).toBe('no_text')
  })

  it('fallback: a search() line before the say keeps the post-response path (line_before)', async () => {
    const web = { beginTurn() {}, runTool: async () => ({ content: 'A. some result', is_error: false }), lastServerSearch: null, lastProvider: null }
    const w = world({ web })
    sdkState.turns = [
      { blocks: [{ type: 'tool_use', id: 'q1', name: 'search', input: { query: 'how to tame a fox', line: 'let me look that up' }, gapAfter: 20 }, say('s1', 'found it', TAIL_MS)] },
      { blocks: [] },
    ]
    await w.player('how do i tame a fox')
    await w.drain()
    // Exactly as before: the search line is the turn's one line, the say()
    // after it is ignored, and nothing went out before message_stop.
    expect(w.said).toEqual(['let me look that up'])
    expect(at('chat:let me look that up')).toBeGreaterThanOrEqual(at('message_stop'))
    const hist = toolHistory(w.calls[1])
    expect(hist.find((x) => x.tool_use_id === 's1')?.content).toMatch(/only one say\(\) per turn/)
    const s = samples.find((x) => x.outcome === 'replied')
    expect(s.say_emit).toBe('response')
    expect(s.say_early_skip).toBe('line_before')
  })

  it('fallback: the action the turn was written about settled meanwhile (settled), and a talk-only line is held as before', async () => {
    const w = world()
    sdkState.turns = [
      { blocks: [say('s0', 'on it', 0), { type: 'tool_use', id: 'c1', name: 'craft', input: { item: 'furnace', count: 1 } }] },
      // Mid-action reply: the craft finishes while this one is written.
      { blocks: [{ type: 'text', text: 'checking', gapAfter: 80 }, say('s1', 'almost got it', TAIL_MS)], onStart: () => w.finish('crafted 1 furnace') },
      { blocks: [say('s2', 'furnace is done', 0)] },
      { blocks: [] },
    ]
    const origShift = sdkState.turns
    // Run the turn's onStart hook as its request goes out.
    const realShift = origShift.shift.bind(origShift)
    origShift.shift = () => { const t = realShift(); t?.onStart?.(); return t }
    await w.player('make a furnace')
    await w.player('how is it going?')
    await w.drain(); await sleep(30); await w.drain()
    expect(w.said).toContain('on it')
    expect(w.said).not.toContain('almost got it')
    expect(w.said).toContain('furnace is done')
  })
})

// 261224 (T789 review): the SDK ends a stream quietly on abort, so call()
// resolved with the partial turn (just the say). A budget timeout after the
// early line then left "coming!" said and the goTo after it dropped, with no
// retry; a player preempt skipped the interrupt fold. The fake above now ends
// quietly on abort, like the SDK.
describe('early say, then the call is cut off (T789 review)', () => {
  it('a timeout after the early line retries the turn: the line is said once and the action still runs', async () => {
    const w = world({ timeoutMs: 400 })
    sdkState.turns = [
      { blocks: [say('s1', 'coming!', 900), goTo('g1')] },
      // The retry writes a different line; the one already said is kept.
      { blocks: [say('s9', 'coming again', 0), goTo('g2')] },
      { blocks: [] }, { blocks: [] },
    ]
    await w.player('come here')
    await sleep(30); w.finish('arrived at newb'); await sleep(20); await w.drain()
    expect(w.said).toEqual(['coming!'])
    expect(w.actions).toEqual(['goTo'])
    // The retried turn carries the line the player heard, paired with its result.
    const hist = toolHistory(w.calls.at(-1))
    expect(hist.filter((x) => x.type === 'tool_use').map((x) => [x.id, x.name, x.input?.text])).toEqual([['s1', 'say', 'coming!'], ['g2', 'goTo', undefined]])
    expect(hist.filter((x) => x.type === 'tool_result').map((x) => x.tool_use_id)).toEqual(['s1', 'g2'])
    // No assistant message from the cut-off attempt reached the history.
    for (const c of w.calls) {
      for (const m of c.messages) if (m.role === 'assistant') expect(Array.isArray(m.content) ? m.content.length : 1).toBeGreaterThan(0)
    }
  })

  it('a player line after the early line preempts the call and is folded into the next one', async () => {
    const w = world()
    sdkState.turns = [
      { blocks: [say('s1', 'coming!', TAIL_MS), goTo('g1')] },
      { blocks: [say('s2', 'ok, staying', 0)] },
      { blocks: [] }, { blocks: [] },
    ]
    const p = w.player('come here')
    await sleep(SAY_GAP_MS + 150)
    expect(w.said).toEqual(['coming!'])
    w.orch.recordIncomingChat('newb', 'actually wait')
    const claimed = w.orch.handlePreempt('sei:chat_received', { text: 'actually wait', message: 'actually wait', username: 'newb', playerSpoke: true })
    expect(claimed).toBe(true)
    await p
    await w.drain()
    expect(w.said).toEqual(['coming!', 'ok, staying'])
    expect(w.actions).toEqual([])
    expect(w.calls).toHaveLength(2)
    expect(JSON.stringify(w.calls[1].messages)).toContain('actually wait')
    // The cut-off attempt left no partial or empty assistant turn behind.
    expect(w.calls[1].messages.filter((m) => m.role === 'assistant')).toEqual([])
  })

  it('a line offered after the call was aborted is declined and never sent', async () => {
    let took = null
    const w = world({
      wrapCall: async (args) => {
        w.orch.recordIncomingChat('newb', 'wait')
        w.orch.handlePreempt('sei:chat_received', { text: 'wait', message: 'wait', username: 'newb', playerSpoke: true })
        expect(args.signal.aborted).toBe(true)
        took = args.onSay('coming!', 's1', { input: { text: 'coming!' }, prior: [] })
        const e = new Error('aborted'); e.name = 'AbortError'; throw e
      },
    })
    await w.player('come here')
    expect(took).toBe(false)
    expect(w.said).not.toContain('coming!')
  })

  it('the resumed half of a pause_turn is not offered an early say', async () => {
    const offered = []
    let n = 0
    const w = world({
      wrapCall: async (args) => {
        offered.push(typeof args.onSay)
        n += 1
        if (n === 1) return { text: '', toolUses: [], content: [{ type: 'text', text: 'looking' }], usage: {}, stopReason: 'pause_turn' }
        return { text: '', toolUses: [], content: [], usage: {}, stopReason: 'end_turn' }
      },
    })
    await w.player('who won the cup?')
    expect(offered.slice(0, 2)).toEqual(['function', 'undefined'])
  })
})
