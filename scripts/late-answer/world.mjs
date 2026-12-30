// T820: a stubbed Minecraft session for the "she answers late, out of date or
// not at all" test (src/bot/brain/lateAnswer.test.js). No real model, no game.
//
// REAL in here: brain/index.js start() (the priority queue, the orchestrator,
// memory files in a temp folder) and brain/anthropicClient.js (the 12 s call
// budget, retries, early say). STUBBED: the Anthropic SDK (stubModel below),
// the game (an adapter whose actions are timers), web search and, on a call,
// the speech recognition and voice.
//
// The clock starts when the player's line is delivered and stops when the
// line reaches adapter.chat (or, on a call, when its audio starts). NOT when
// she decided on it: the wait in between is the part no other test saw.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'

// Real clocks, taken before any fake timer is installed.
const realSetImmediate = globalThis.setImmediate

/** Model time for everything before the line under test. */
export const SETUP_MODEL_MS = 1000
/** Generation left after the say() block closes, when the turn has more tools. */
const TAIL_MS = 150
/** On a call: end of speech to text, and text to first audio. */
const STT_MS = 400
const TTS_MS = 500
/** Speaking speed, for when a line is still playing as the next one comes. */
const SPEECH_CHARS_PER_S = 15
/** A line landing this soon after its action ended is not called out of date. */
export const STALE_GRACE_MS = 500
/** Limits from the audit (TEST-AUDIT.md section 6). */
export const LIMIT = { text: 10_000, voice: 6_000, stop: 3_000, silent: 20_000, brokenWithin: 15_000, longLeft: 10_000 }
/** Two different lines of hers this close together read as one burst. */
export const BURST_MS = 1000
/** In a calm chat a line that follows her decision this fast is not "typed". */
export const TYPED_MIN_MS = 300
/** A line that waits when things get busy has this long to come out. */
export const RELEASE_MS = 500
/** How long a run goes on after the last line of the player. */
const WATCH_MS = 45_000

// ── What the player says ──────────────────────────────────────────────────
// Each text is unique inside a run, so the model stub finds it in the prompt.
const PLAYER_TEXT = {
  question: 'how is it going over there',
  question2: 'did you see where the sheep went',
  question3: 'do you have a spare bed on you',
  question4: 'is that a village behind the hill',
  question5: 'what should we name this place',
  order: 'please come over here to me',
  orderGather: 'please go and get some wood',
  orderGive: 'please give me the iron you have',
  stop: 'stop',
  chatter: 'haha nice one',
}
const SETUP_TEXT = {
  gather: 'can you chop some wood for us',
  goTo: 'can you walk over to the river',
  follow: 'can you follow me for a bit',
  craft: 'can you make us a furnace',
  give: 'can you hand me the coal',
  fight: 'can you kill that zombie',
  build: 'can you build us a small hut',
  search: 'how do i make a golden apple',
}
/** The game action each kind of work calls (Minecraft adapter names). */
const TOOL = { gather: 'gather', goTo: 'goTo', follow: 'follow', craft: 'craft', give: 'give', fight: 'attackEntity', build: 'build' }

// ── What she says ─────────────────────────────────────────────────────────
// Lines of an ordinary length (the typing wait keys on it), one sentence each,
// with a number so no two are the same.
const RUNNING_LINE = {
  gather: (n) => `still chopping, ${n} logs in my bag and a few more to go`,
  goTo: (n) => `still on my way over, about ${n} blocks left to walk`,
  follow: (n) => `right behind you, about ${n} steps back or so`,
  craft: (n) => `still at the crafting table, ${n} pieces left to place`,
  give: (n) => `still walking your coal over, ${n} blocks left to go`,
  fight: (n) => `still swinging at it, it took ${n} hits off me already`,
  build: (n) => `still on the walls, ${n} blocks placed and more to go`,
}
// `fact` cells (cases.mjs, 17): a thing in the world that changes by itself.
// `sight` is one nobody warns her about, in a calm chat.
const FACT_LINE = {
  count: (n, v) => `still chopping, ${v} logs in my bag and ${n} trees around`,
  mob: (n) => `kind of busy with this zombie, ${n} swings in so far`,
  sight: (n) => `there is a cow right next to us, ${n} steps away`,
}
const START_LINE = {
  gather: (n) => `on it, heading for the trees now, back with ${n} logs`,
  goTo: (n) => `on my way now, about ${n} blocks to walk`,
  follow: (n) => `ok right behind you, ${n} steps back the whole time`,
  craft: (n) => `on it, making it now, ${n} cobble going in`,
  give: (n) => `sure, bringing it to you now, all ${n} of them`,
  fight: (n) => `on it, going for it now, ${n} hits should do`,
  build: (n) => `on it, starting on the walls now, ${n} blocks to place`,
}

// ── The run in progress ───────────────────────────────────────────────────
let run = null

/** Stands in for the web session (createWebSession): a search takes `lasts`. */
export const webStub = () => ({
  lastServerSearch: null, lastProvider: 'stub',
  beginTurn() {}, endTurn() {},
  async runTool(name, input, { signal } = {}) {
    run.onSearch?.()
    await wait(run.cell.lasts, signal)
    if (signal?.aborted) throw abortError()
    run.onSearchEnd?.()
    return { content: 'FINDINGS: eight gold ingots around an apple' }
  },
})

/**
 * The mocked SDK client (see lateAnswer.test.js). It belongs to the run it was
 * made in, so a call that outlives its run cannot leak into the next one.
 */
export class StubAnthropic {
  constructor() {
    const mine = run
    this.messages = { create: async (req, opts) => { if (!mine || mine !== run) throw abortError(); return stubModel(mine, req, opts) } }
  }
}

const wait = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve()
  const t = setTimeout(done, ms)
  function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve() }
  signal?.addEventListener('abort', done, { once: true })
})
const abortError = () => Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })
const apiError = (status, { text = `${status} stubbed failure`, body } = {}) => Object.assign(new Error(text), { status, headers: { get: () => null }, ...(body ? { error: body } : {}) })

const WORLD_RE = /<<WORLD (.*?)>>/g

/** Everything the model is shown, as one string; or only the newest turn. */
function promptText(req, { lastOnly = false } = {}) {
  const out = []
  const turns = (req.messages ?? []).filter((m) => m.role === 'user')
  for (const m of lastOnly ? turns.slice(-1) : turns) {
    for (const b of Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]) {
      if (b?.type === 'text') out.push(b.text)
      else if (b?.type === 'tool_result') out.push(typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c.text ?? '').join(' '))
    }
  }
  return out.join('\n')
}

/** Her own say() calls in this prompt that the game says went out. */
function saidInPrompt(req) {
  const results = new Map()
  for (const m of req.messages ?? []) {
    if (m.role !== 'user' || !Array.isArray(m.content)) continue
    for (const b of m.content) if (b?.type === 'tool_result') results.set(b.tool_use_id, String(b.content ?? ''))
  }
  const out = []
  for (const m of req.messages ?? []) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (const b of m.content) {
      if (b?.type === 'tool_use' && b.name === 'say' && /^(said|sent)/.test(results.get(b.id) ?? '')) out.push(b.input?.text)
    }
  }
  return out
}

/** The separate chat messages a line of hers is split into. */
const partsOf = (text) => text.split(/(?<=[.?!])\s+/)
/** Is this player line in the text? ("stop" alone is all over the prompt.) */
const shows = (text, p) => (p.type === 'stop' ? /"stop"|: stop$/m.test(text) : text.includes(p.text))

/**
 * What set this turn off, and which player lines it was HANDED. A line that
 * is only in the "recent conversation" block was not handed over: nobody asks
 * her to answer it, she may just notice it.
 */
function readTurn(r, req) {
  const last = promptText(req, { lastOnly: true })
  const news = last.replace(/^\[[^\]\n]* ago\].*$/gm, '')
  const handed = r.playerLines.filter((p) => shows(news, p)).map((p) => p.id)
  const why = /did NOT call say\(\)/.test(news) ? 'nudge'
    : handed.length ? (/^previous action completed/m.test(news) ? 'action finished' : 'the line itself')
    : /Event: sei:idle/.test(last) ? 'idle turn'
      : /CHECK-IN/.test(news) ? 'check-in'
        : /zombie/i.test(last) ? 'hit'
          : /previous action completed/.test(news) ? 'action finished'
            : /LOOP END/.test(news) ? 'between tasks' : 'other'
  return { handed, why }
}

/**
 * The stand-in for a sensible model. It reads only the prompt: the game state
 * from the snapshot in it, and which player lines have no line of hers yet.
 * It answers those, once, from that state, and otherwise stays quiet. So a
 * late, out of date, missing or double answer is the bot's doing, not a bad
 * model's. Each line it writes is kept with the state it was written from.
 */
function decide(r, req, turn) {
  const text = promptText(req)
  const states = [...text.matchAll(WORLD_RE)]
  const state = states.length ? JSON.parse(states[states.length - 1][1]) : { running: null, following: null, ended: [] }
  const answered = new Set()
  const reported = new Set()
  const said = new Set(saidInPrompt(req))
  for (const l of r.lines) {
    if (!said.has(l.text) && !partsOf(l.text).every((x) => text.includes(x))) continue
    for (const id of l.answers) answered.add(id)
    if (l.claim?.is === 'done') reported.add(l.claim.tag)
  }
  const open = r.playerLines.filter((p) => p.needsReply && !answered.has(p.id) && shows(text, p))
  const line = (textOut, claim, answers = open.map((p) => p.id)) => {
    const l = { text: textOut, claim, answers, requestedAt: Date.now(), readyAt: null, sentAt: null, place: null, why: turn.why, handed: turn.handed }
    r.lines.push(l)
    return l
  }
  const n = () => { r.count += 1; return r.count + 2 }
  const does = r.cell.model_does
  const asked = turn.handed.length ? r.playerLines.filter((p) => turn.handed.includes(p.id) && p.id !== 'setup').pop() : null
  if (does && asked) return behave(r, req, { does, asked, turn, last: promptText(req, { lastOnly: true }), answered: answered.has(asked.id), line, n })
  const now = state.running ?? state.following
  const lastEnded = state.ended[state.ended.length - 1] ?? null

  if (r.cell.hitTalk && turn.why === 'hit') return { line: line(`ow, that zombie got me, ${n()} hearts left`, null, []), tools: [] }
  if (/FINDINGS/.test(promptText(req, { lastOnly: true })) && !r.told) {
    r.told = true
    return { line: line(`ok it takes ${n()} gold ingots around an apple`, null, []), tools: [] }
  }
  const search = open.find((p) => p.search)
  if (search) return { line: line(`hm let me look that up, give me ${n()} seconds`, null, [search.id]), tools: [{ name: 'search', input: { query: 'golden apple recipe' } }] }

  const stop = open.find((p) => p.type === 'stop')
  if (stop) {
    return { line: line(`ok i am leaving it there, that makes ${n()} stops`, null), tools: [state.running || !state.following ? { name: 'stop', input: {} } : { name: 'unfollow', input: { tag: 'unfollow' } }] }
  }
  // An order she carried out without a word is still open, but not to do again.
  const has = (p) => [now, ...state.ended].some((a) => a?.tag === `${p.id}:${p.work}` && a.how !== 'aborted')
  const order = open.filter((p) => p.work && !has(p)).pop()
  if (order) {
    const tag = `${order.id}:${order.work}`
    return { line: line(START_LINE[order.work](n()), { is: 'running', tag }), tools: [{ name: TOOL[order.work], input: { tag } }] }
  }
  if (open.length) {
    const { fact, parts, shortAfter } = r.cell
    if (fact && state.fact) return { line: line(FACT_LINE[fact](n(), state.fact), { is: 'fact', value: state.fact }), tools: [] }
    if (shortAfter && r.lines.some((l) => l.answers.includes('probe0'))) return { line: line(`yep ${n()}`, null), tools: [] }
    if (parts) return { line: line(`oh i was just wondering about that one! nothing much going on over here! ${n()} things on my mind`, null), tools: [] }
    const l = now
      ? line(RUNNING_LINE[now.kind](n()), { is: 'running', tag: now.tag })
      : lastEnded?.how === 'done'
        ? line(`all finished with that, ${n()} things done by the end`, { is: 'done', tag: lastEnded.tag })
        : line(`just standing here near you, ${n()} things on my mind`, null)
    return { line: l, tools: [] }
  }
  if (/FIRST CONTACT/.test(text) && !r.greeted) {
    r.greeted = true
    return { line: line(`hey there, good to see you, day ${n()} of us`, null, []), tools: [] }
  }
  if (!now && lastEnded?.how === 'done' && !reported.has(lastEnded.tag)) {
    return { line: line(`ok that one is done now, ${n()} jobs so far`, { is: 'done', tag: lastEnded.tag }, []), tools: [] }
  }
  return { line: null, tools: [{ name: 'end_loop', input: {} }] }
}

/**
 * Models that are less sensible than decide(), on a turn that hands them the
 * player's line (every other turn is decide()'s). In a hit turn decide() also
 * answers a line it can still see, so its retry meets a line that has an
 * answer already.
 *   follows     does what the turn says to the letter: answers again when it
 *               is told to answer, and ends the way a note allows it to
 *   ignores     answers and acts on every line it is handed, note or no note
 *   acts        acts and says nothing; says something only when nudged
 *   talks+acts  answers and always acts too, and leaves an answered line alone
 * None of them does an order again while the conversation it is shown has its
 * own call for it: only a line that is handed over as if it were new is.
 */
function behave(r, req, { does, asked, turn, last, answered, line, n }) {
  const tag = `${asked.id}:${asked.work}`
  const act = asked.work ? { name: TOOL[asked.work], input: { tag } } : { name: 'goTo', input: { tag: 'own:goTo' } }
  const speak = () => line(asked.work ? START_LINE[asked.work](n()) : `well that is ${n()} times you asked me now`, null, [asked.id])
  const did = !!asked.work && (req.messages ?? []).some((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b?.type === 'tool_use' && b.input?.tag === tag))
  const endLoop = { line: null, tools: [{ name: 'end_loop', input: {} }] }
  if (does === 'acts') return turn.why === 'nudge' ? { line: speak(), tools: [] } : did ? endLoop : { line: null, tools: [act] }
  if (does === 'ignores') return { line: speak(), tools: turn.why === 'nudge' || did ? [] : [act] }
  if (does === 'talks+acts') return answered ? endLoop : { line: speak(), tools: turn.why === 'nudge' || did ? [] : [act] }
  const mayEnd = /(?:If that already answers them,|Only if you already gave them that reply in what is quoted here,) (call end_loop|end the turn without say\(\))/.exec(last)
  if (answered && mayEnd) return mayEnd[1] === 'call end_loop' ? endLoop : { line: null, tools: [] }
  const ranIt = /you have run: ([^.]*)\./.exec(last)?.[1].includes(TOOL[asked.work] ?? '-')
  return { line: speak(), tools: asked.work && turn.why !== 'nudge' && !ranIt && !did ? [act] : [] }
}

/** What a turn without words does instead of answering. */
const QUIET_TOOLS = {
  nothing: [],
  end_loop: [{ name: 'end_loop', input: {} }],
  'new action': [{ name: 'goTo', input: { tag: 'own:goTo' } }],
  'same action': [{ name: 'gather', input: { tag: 'own:gather' } }],
  'action and end_loop': [{ name: 'goTo', input: { tag: 'own:goTo' } }, { name: 'end_loop', input: {} }],
  remember: [{ name: 'remember', input: { text: 'they asked me how the job is going' } }],
}

/** Which calls fail, how long each takes to fail, and with what. */
const FAULTS = {
  error: { calls: 1, ms: 800, status: 529 },
  timeout: { calls: 1, ms: 600_000 },
  timeoutTwice: { calls: 2, ms: 600_000 },
  // The client tries a 503 three times by itself before it gives up.
  503: { calls: 3, ms: 300, status: 503 },
  429: { calls: 1, ms: 300, status: 429 },
  // 261227: failures that go on. The client's own tries count. `lasts`: down
  // for this long after the line, however often it is asked.
  '503 for 10s': { calls: Infinity, lasts: 10_000, ms: 300, status: 503 },
  // The limit on calls per minute has 58 s left, and the server says so.
  '429 for 58s': { calls: Infinity, lasts: 58_000, ms: 300, status: 429, tellsRest: true },
  'timeout x3': { calls: 3, ms: 600_000 },
  '503 for good': { calls: Infinity, ms: 300, status: 503 },
  'bad key': { calls: Infinity, ms: 300, status: 401, text: '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' },
  'no credit': { calls: Infinity, ms: 300, status: 402, body: { error: 'payment_required' } },
  'quota used up': { calls: Infinity, ms: 300, status: 429, body: { error: 'rate_limited', kind: 'daily_dollar', retry_after_seconds: 40_000 } },
}

async function stubModel(r, req, opts) {
  const signal = opts?.signal
  const startedAt = Date.now()
  const tested = startedAt >= r.slowFrom
  const ms = tested ? r.cell.model : SETUP_MODEL_MS
  const read = readTurn(r, req)
  const call = { at: startedAt, why: read.why, handed: read.handed, end: null, said: null }
  r.calls.push(call)
  r.note(`  call (${read.why})`)

  // The first call or calls after the line fail.
  const fault = FAULTS[r.cell.fault]
  // `later`: the call after the first one that got through, so the one that
  // should add the words to a silent action.
  const got = r.calls.some((c) => c.end != null && r.probes.some((p) => c.handed.includes(p.id)))
  const due = r.probes.length > 0 && (!r.cell.later || got)
  if (r.cell.hit && r.cell.later && got && !r.hitDone) { r.hitDone = true; setTimeout(() => { r.note('HIT'); r.hit() }, ms / 2) }
  if (fault && due && (r.failed ?? 0) < fault.calls && startedAt - r.probes[0].at < (fault.lasts ?? Infinity)) {
    r.failed = (r.failed ?? 0) + 1
    await wait(fault.ms, signal)
    r.note(`  call failed (${r.cell.fault})`)
    throw signal?.aborted || !fault.status ? abortError() : apiError(fault.status, fault.tellsRest ? { body: { error: 'rate_limited', retry_after_seconds: Math.ceil((r.probes[0].at + fault.lasts - Date.now()) / 1000) } } : fault)
  }

  // `completion`: how the turn AFTER a line that was written but not sent
  // behaves, once (12-14 neutral test, S2/S3/S4/S6). Default: it answers.
  // `quiet`: the model says nothing in the first calls that show the line.
  let turn = null
  if (r.cell.quiet && r.probes.length && (r.quirkCalls ?? 0) < r.cell.quiet.calls && shows(promptText(req), r.probes[0])) {
    r.quirkCalls = (r.quirkCalls ?? 0) + 1
    turn = { line: null, tools: QUIET_TOOLS[r.cell.quiet.does] }
  }
  const probe = r.probes[0]
  const wroteUnsent = r.lines.some((l) => probe && l.answers.includes(probe.id) && l.readyAt != null && l.sentAt == null)
  if (r.cell.completion && wroteUnsent && (r.quirkCalls ?? 0) < (r.cell.completion === 'fails' ? 3 : 1)) {
    r.quirkCalls = (r.quirkCalls ?? 0) + 1
    if (r.cell.completion === 'fails') { await wait(300, signal); throw signal?.aborted ? abortError() : apiError(500) }
    turn = {
      silent: { line: null, tools: [] },
      acts: { line: null, tools: [{ name: 'goTo', input: { tag: 'own:goTo' } }] },
      endLoop: { line: null, tools: [{ name: 'end_loop', input: {} }] },
    }[r.cell.completion]
  }
  turn ??= decide(r, req, read)
  const blocks = [{ type: 'text', text: 'private thinking' }]
  if (turn.line) blocks.push({ type: 'tool_use', id: `tu_${r.seq += 1}`, name: 'say', input: { text: turn.line.text } })
  for (const t of turn.tools) blocks.push({ type: 'tool_use', id: `tu_${r.seq += 1}`, name: t.name, input: t.input })
  const tail = turn.line && turn.tools.length ? TAIL_MS : 0
  const usage = { input_tokens: 100, output_tokens: 40 }

  if (!req.stream) {
    await wait(ms + tail, signal)
    if (signal?.aborted) throw abortError()
    if (turn.line) turn.line.readyAt = Date.now()
    call.end = Date.now(); call.said = turn.line
    return { content: blocks, usage, stop_reason: 'tool_use' }
  }
  // Streaming: first byte at 60% of the model time, the say() block closes at
  // the model time. Like the real SDK, an abort before the first byte rejects
  // and one after it ends the stream quietly.
  const firstByte = Math.round(ms * 0.6)
  await wait(firstByte, signal)
  if (signal?.aborted) throw abortError()
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'message_start', message: { usage } }
      await wait(ms - firstByte, signal)
      for (const [index, b] of blocks.entries()) {
        if (signal?.aborted) return
        const isSay = b.name === 'say'
        if (isSay) turn.line.readyAt = Date.now()
        yield { type: 'content_block_start', index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { ...b, input: {} } }
        yield { type: 'content_block_delta', index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }
        yield { type: 'content_block_stop', index }
        if (isSay && tail) await wait(tail, signal)
      }
      if (signal?.aborted) return
      call.end = Date.now(); call.said = turn.line
      yield { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage }
      yield { type: 'message_stop' }
    },
  }
}

// ── The game ──────────────────────────────────────────────────────────────
function makeGame(r) {
  const kindOf = Object.fromEntries(Object.entries(TOOL).map(([k, v]) => [v, k]))
  const game = { running: null, following: null, actions: [] }
  const brief = (a) => (a ? { tag: a.tag, kind: a.kind } : null)
  const end = (a, how) => {
    if (a.endedAt != null) return
    a.endedAt = Date.now()
    a.how = how
    if (game.running === a) game.running = null
    if (game.following === a) game.following = null
    r.onActionEnd?.(a)
  }
  game.stateText = () => `<<WORLD ${JSON.stringify({
    ...(r.cell.fact ? { fact: r.fact } : {}),
    running: brief(game.running), following: brief(game.following),
    ended: game.actions.filter((a) => a.endedAt != null).slice(-3).map((a) => ({ ...brief(a), how: a.how })),
  })}>>`
  game.execute = (name, args, ctx) => {
    if (name === 'unfollow') { if (game.following) end(game.following, 'stopped'); return Promise.resolve('unfollowed (no longer following anyone)') }
    const a = { tag: args.tag, kind: kindOf[name], startedAt: Date.now(), endedAt: null, how: null }
    game.actions.push(a)
    // Like registry.js: other work ends a follow, a walk does not.
    if (game.following && name !== 'goTo') end(game.following, 'stopped')
    r.onActionStart?.(a)
    if (name === 'follow') { game.following = a; return Promise.resolve('now following newb') }
    game.running = a
    return new Promise((resolve, reject) => {
      const dur = a.tag.startsWith('setup:') ? r.cell.lasts ?? 3000 : name === 'give' ? 500 : 20_000
      const t = setTimeout(() => { end(a, 'done'); resolve(`finished ${name}`) }, dur)
      ctx?.signal?.addEventListener('abort', () => { clearTimeout(t); end(a, 'aborted'); reject(abortError()) }, { once: true })
    })
  }
  return game
}

function makeAdapter(r) {
  const actions = [...Object.values(TOOL), 'unfollow']
  let handlers = null
  return {
    handlers: () => handlers,
    gameName: 'Minecraft',
    listActions: () => actions,
    getActionSchema: () => z.object({ tag: z.string() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps', worldPrimer: () => 'world', actionRules: () => 'rules', eventAddendum: () => '',
    createSnapshotComposer: () => ({ next: () => r.game.stateText() }),
    chat: (t) => r.sent(t),
    closeAnySessions: async () => {},
    executeAction: (name, args, ctx) => r.game.execute(name, args, ctx),
    attach: (h) => { handlers = h },
    // As in observers/pressing.js.
    pressing: () => (r.game.following ? 'following' : null),
    supportsAutoEat: false, supportsFollow: false,
    botUsername: 'Lyra',
    getKnownPlayers: () => ({}),
  }
}

// ── The clock ─────────────────────────────────────────────────────────────
// Between two fake timers, let every promise and every real file read or
// write finish, so the memory files cost no virtual time and runs repeat
// exactly.
async function quiesce() {
  for (let calm = 0; calm < 3;) {
    await new Promise((res) => realSetImmediate(res))
    // FSReqPromise, FSReqCallback, CloseReq: file work still under way.
    calm = process.getActiveResourcesInfo().some((x) => /^FSReq|CloseReq$/.test(x)) ? 0 : calm + 1
  }
}
async function runUntil(vi, done, hardStopAt) {
  for (let guard = 0; guard < 20_000; guard += 1) {
    await quiesce()
    if (done() || Date.now() >= hardStopAt || vi.getTimerCount() === 0) return
    await vi.advanceTimersToNextTimerAsync()
  }
  throw new Error('late-answer stub: the run did not end')
}

/**
 * Play one cell and measure it.
 * @param cell see cases.mjs
 * @returns {{ codes: string[], probes: object[], unknownLines: string[], calls: number, trace: string[] }}
 */
export async function playCell({ vi, start, config, cell, typing }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sei-late-answer-'))
  const voice = cell.voice === true
  const T0 = Date.UTC(2026, 0, 1)
  // The waits between tries are spread at random; here always the middle.
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date', 'performance'] })
  const r = { cell, typing, lines: [], playerLines: [], probes: [], calls: [], seq: 0, count: 0, greeted: false, slowFrom: Infinity, trace: [], unknownLines: [], fact: null, factChangedAt: null, sentLog: [] }
  r.note = (s) => note(s)
  const t = () => ((Date.now() - T0) / 1000).toFixed(2)
  const note = (s) => r.trace.push(`${t()} ${s}`)
  r.game = makeGame(r)
  const adapter = makeAdapter(r)

  // Voice: when the line now playing ends, so a later one waits for it and
  // the player can cut it off.
  let playing = { until: 0, text: '' }
  const landed = (l, at, place) => { l.sentAt = at; l.place = place; note(`HER ${place} ${((at - Date.now()) / 1000).toFixed(1) > 0 ? '(audio soon) ' : ''}${l.text}`) }
  const find = (text) => r.lines.find((l) => l.sentAt == null && l.text === text)
  // In the game a line of several sentences comes as several messages.
  r.sent = (text) => {
    const open = (l) => partsOf(l.text).findIndex((x, i) => x === text && !r.sentLog.some((m) => m.line === l && m.part === i))
    const l = r.lines.find((x) => open(x) >= 0)
    if (l) {
      const part = open(l)
      r.sentLog.push({ line: l, part, at: Date.now() })
      if (l.sentAt == null) landed(l, Date.now(), 'game')
      else note(`HER ... ${text}`)
    } else { r.unknownLines.push(text); note(`HER? ${text}`) }
  }
  const voiceReply = (msg) => {
    const text = typeof msg === 'string' ? msg : (msg?.text ?? '')
    const l = find(text)
    if (!l) { r.unknownLines.push(text); return }
    if (!voice) return landed(l, Date.now(), 'app')
    const from = Math.round(Math.max(Date.now() + TTS_MS, playing.until))
    playing = { until: from + (text.length / SPEECH_CHARS_PER_S) * 1000, text }
    landed(l, from, 'call')
  }

  run = r
  const brain = await start({
    config: config({ dir, typing, rpm: cell.callLimit, web: cell.action === 'search' }), adapter,
    logger: { info() {}, warn(m) { note(`warn ${String(m).slice(0, 160)}`) }, error(m) { note(`error ${String(m).slice(0, 160)}`) }, debug() {} },
    onSeiChatReply: voiceReply,
  })
  const h = adapter.handlers()

  /** The player says something. The clock for it starts here. */
  const say = (type, id, text, work = null) => {
    const p = { id, type, text, work, needsReply: type !== 'chatter', search: id === 'setup' && cell.action === 'search', at: Date.now() }
    r.playerLines.push(p)
    note(`PLAYER ${text}`)
    if (cell.app && id !== 'setup') {
      brain.deliverSeiChat({ from: 'newb', text })
      return p
    }
    if (!voice) {
      h.onChat({ username: 'newb', text, addressed: true, playerSpoke: true, addressedKind: 'direct', otherHumans: false })
      return p
    }
    const cut = playing.until > Date.now() ? { interrupted: true, cutLine: playing.text } : {}
    if (cut.interrupted) playing = { until: Date.now(), text: '' }
    setTimeout(() => brain.deliverSeiChat({ from: 'newb', text, voice: true, ...cut }), STT_MS)
    return p
  }
  const sayProbes = () => {
    cell.says.forEach((type, i) => setTimeout(() => {
      const work = type === 'order' ? (cell.action === 'goTo' ? 'gather' : 'goTo') : type === 'orderGive' ? 'give' : null
      const text = work === 'gather' ? PLAYER_TEXT.orderGather : type === 'question' && i > 0 ? PLAYER_TEXT[`question${i + 1}`] : PLAYER_TEXT[type]
      r.probes.push(say(type, `probe${i}`, text, work))
    }, i * cell.gap))
    // A zombie gets her while the answer is half written.
    if (cell.hit && !cell.later) at(cell.model / 2, () => { note('HIT'); hit() })
    // Or while the next try at a failed line is waiting.
    // The fact changes by itself (`change`: ms after the player's line).
    if (cell.fact) at(cell.change, () => { r.fact = cell.fact === 'count' ? r.fact + 1 : null; r.factChangedAt = Date.now(); note(`FACT ${cell.fact} is now ${r.fact}`) })
    if (cell.hitAt) at(cell.hitAt, () => { note('HIT'); hit() })
    if (cell.endAt) at(cell.endAt, () => { note('SESSION ENDS'); r.endedAt = Date.now(); void brain.stop().catch(() => {}) })
  }
  const at = (ms, fn) => setTimeout(fn, ms)
  // The model time under test applies from the player's line on. For a line
  // that lands during a call, that call has it too.
  const probeIn = (ms) => {
    // The mob is there, and has hit her, from 2 s before the line.
    if (cell.fact) at(Math.max(0, ms - 2000), () => { r.fact = 3; if (cell.fact === 'mob') { note('HIT'); hit() } })
    r.slowFrom = Date.now() + ms - (cell.when === 'inflight' ? 1000 : 0); at(ms, sayProbes)
  }

  let hits = null
  const hit = () => h.onAttacked({ attackerKind: 'mob', attackerLabel: 'zombie', attacker: { id: 7 }, health: 18 })
  r.hit = hit
  r.onActionStart = (a) => {
    note(`start ${a.kind} (${a.tag})`)
    if (!a.tag.startsWith('setup:')) return
    if (cell.when === 'first') probeIn(500)
    else if (cell.when === 'mid') probeIn(8000)
    else if (cell.when === 'last') probeIn(cell.lasts - 800)
    // The silent check-in at 30 s is the call in flight.
    else if (cell.when === 'inflight') probeIn(30_000 + 400)
    if (a.kind === 'fight') hits = setInterval(hit, 4000)
  }
  r.onSearch = () => { note('search starts'); probeIn(1000) }
  r.onSearchEnd = () => note('search ends')
  r.onActionEnd = (a) => {
    note(`end ${a.kind} (${a.how})`)
    if (a.kind === 'fight') clearInterval(hits)
    if (a.tag.startsWith('setup:') && cell.when === 'after' && a.how === 'done') probeIn(300)
    if (a.tag.startsWith('setup:') && cell.when === 'idle') probeIn(8000)
    // Long enough after it that nothing she did is recent any more.
    if (a.tag.startsWith('setup:') && cell.when === 'calm') probeIn(27_000)
  }

  try {
    h.onSpawn()
    if (voice) brain.setVoiceCall(true)
    if (cell.when === 'firstTurn') probeIn(900)
    // "Idle" is 8 s after a small job, so the line under test is not her first
    // one after the greeting (that one has rules of its own).
    else { const a = cell.action ?? 'craft'; at(12_000, () => say('order', 'setup', SETUP_TEXT[a], a === 'search' ? null : a)) }
    const over = () => r.probes.length === cell.says.length && Date.now() - r.probes[r.probes.length - 1].at >= (cell.watch ?? WATCH_MS)
    await runUntil(vi, over, T0 + 180_000)
    if (r.probes.length !== cell.says.length) throw new Error(`late-answer stub: the line under test was never said\n${r.trace.join('\n')}`)
    return measure(r, voice)
  } finally {
    clearInterval(hits)
    await brain.stop().catch(() => {})
    await quiesce()
    run = null
    vi.clearAllTimers()
    vi.useRealTimers()
    random.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// ── The checks ────────────────────────────────────────────────────────────
/**
 * Codes (one cell can have several):
 *   late      the answer came after the limit (text 10 s, voice 6 s)
 *   late20    the same, and over 20 s: field data counts it as no answer
 *   lateStop  "stop" took more than 3 s to stop her
 *   after     the action ran 10 s or more past the line, and the answer came
 *             only once it was over
 *   stale     her ANSWER describes an action as going on that had ended
 *   staleAck  the same for another line of hers ("on it, ..." after the end)
 *   silent    no answer at all (watched for 45 s)
 *   byChance  the only answer came from a silent check-in or an idle turn that
 *             nobody told about the line; without it there would be none
 *   wrongPlace  typed in the Sei app, answered in game chat (or the reverse)
 *   double    one player line answered twice
 *   broken    a line that was no order or stop broke the action off
 *   repeated  what one line asked for was started twice (and not because a
 *             hit had broken it off)
 *   swapped   an older line of hers, or part of one, was shown after a newer one
 *   held      a line was waiting when a hit came, and still waited after it
 *   notTyped  a calm chat, realistic typing on, and her line came at once
 * With `noAnswer` (silence is right), only these:
 *   spoke     she answered it all the same
 *   hammered  the model was shown the line more often than allowed
 *   afterEnd  a call or a line of hers after the session ended
 */
function measure(r, voice) {
  const codes = new Set()
  const { noAnswer } = r.cell
  if (r.endedAt && (r.calls.some((c) => c.at > r.endedAt) || r.lines.some((l) => l.sentAt > r.endedAt))) codes.add('afterEnd')
  if (noAnswer && r.calls.filter((c) => r.probes.some((p) => c.handed.includes(p.id))).length > noAnswer.calls) codes.add('hammered')
  const sent = r.lines.filter((l) => l.sentAt != null)
  const actionOf = (tag) => r.game.actions.find((a) => a.tag === tag)
  const isStale = (l) => {
    if (l.claim?.is === 'fact') return r.factChangedAt != null && l.requestedAt < r.factChangedAt && l.sentAt - r.factChangedAt > STALE_GRACE_MS
    if (l.claim?.is !== 'running') return false
    const a = actionOf(l.claim.tag)
    return !!a && a.endedAt != null && l.sentAt - a.endedAt > STALE_GRACE_MS
  }
  const main = r.game.actions.find((a) => a.tag.startsWith('setup:')) ?? null
  const probes = r.probes.map((p) => {
    const answers = sent.filter((l) => l.answers.includes(p.id)).sort((a, b) => a.sentAt - b.sentAt)
    const line = answers[0] ?? null
    const chance = !!line && !line.handed.includes(p.id) && ['check-in', 'idle turn'].includes(line.why)
    const place = r.cell.app ? 'app' : voice ? 'call' : 'game'
    if (line && line.place !== place) codes.add('wrongPlace')
    if (answers.length > 1) codes.add('double')
    if (answers.some(isStale)) codes.add('stale')
    if (!p.needsReply && main?.how === 'aborted' && main.endedAt >= p.at && main.endedAt - p.at <= LIMIT.brokenWithin) codes.add('broken')
    if (p.type === 'question' && !r.endedAt && !r.cell.quiet && r.probes.every((q) => q.type === 'question') && !r.cell.hit && ['aborted', 'stopped'].includes(main?.how) && main.endedAt >= p.at && main.endedAt - p.at <= LIMIT.brokenWithin) codes.add('broken')
    const runs = r.game.actions.filter((a) => a.tag.startsWith(`${p.id}:`))
    if (runs.slice(0, -1).some((a) => a.how !== 'aborted')) codes.add('repeated')
    const did = p.work ? r.game.actions.find((a) => a.tag.startsWith(`${p.id}:`))?.startedAt
      : p.type === 'stop' && main && main.how !== 'done' && main.endedAt >= p.at ? main.endedAt : null
    const answeredAt = Math.min((chance ? null : line?.sentAt) ?? Infinity, did ?? Infinity)
    const ms = answeredAt - p.at
    if (noAnswer) { if (line) codes.add('spoke') } else if (p.needsReply) {
      if (chance && !Number.isFinite(ms)) codes.add('byChance')
      else if (!Number.isFinite(ms)) codes.add('silent')
      else if (ms > LIMIT.silent) codes.add('late20')
      else if (ms > (voice ? LIMIT.voice : LIMIT.text)) codes.add('late')
      if (p.type === 'stop' && main && (main.endedAt ?? Infinity) - p.at > LIMIT.stop) codes.add('lateStop')
      if (main?.how === 'done' && main.endedAt - p.at >= LIMIT.longLeft && answeredAt > main.endedAt && Number.isFinite(answeredAt)) codes.add('after')
    }
    // The first call that got through with this line in it, and the next one.
    const done = r.calls.filter((c) => c.end != null && c.handed.includes(p.id))
    const first = done[0] ?? null
    const next = first ? r.calls.find((c) => c.at >= first.end && c !== first) : null
    const noWords = p.needsReply && !!first && !first.said
    return {
      type: p.type,
      noWords,
      nextWhy: noWords && next ? next.why : null,
      nextMs: noWords && next ? next.at - first.end : null,
      why: line ? line.why : null,
      chance,
      readyMs: line ? line.readyAt - p.at : null,
      lineMs: line ? line.sentAt - p.at : null,
      didMs: did != null ? did - p.at : null,
      endMs: main?.endedAt != null ? main.endedAt - p.at : null,
      end: main?.how ?? null,
      // A line she wrote before the player spoke, landing ahead of the answer.
      staleFor: line && isStale(line) ? line.sentAt - (r.factChangedAt ?? actionOf(line.claim.tag).endedAt) : null,
      crossed: sent.some((l) => l.requestedAt < p.at && l.sentAt > p.at && l.sentAt < (line?.sentAt ?? Infinity)),
    }
  })
  if (sent.some((l) => isStale(l) && !r.probes.some((p) => l.answers.includes(p.id)))) codes.add('staleAck')
  // The order she decided on them, against the order they were shown.
  const place = (m) => [m.line.readyAt, m.part]
  const log = r.sentLog.filter((m) => m.line.readyAt != null)
  if (log.some((m, i) => i > 0 && ((a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]))(place(log[i - 1]), place(m)))) codes.add('swapped')
  const hitAt = r.cell.hitAt != null && r.cell.when === 'calm' ? r.probes[0].at + r.cell.hitAt : null
  if (hitAt && log.some((m) => m.part === 0 && m.line.readyAt < hitAt && m.at > hitAt + RELEASE_MS)) codes.add('held')
  if (r.cell.when === 'calm' && r.typing && !r.cell.fact && !hitAt && r.probes.length === 1 && log.some((m) => m.part === 0 && m.line.answers.includes('probe0') && m.at - m.line.readyAt < TYPED_MIN_MS)) codes.add('notTyped')
  const bursts = log.filter((m, i) => i > 0 && m.line !== log[i - 1].line && m.at - log[i - 1].at < BURST_MS).length
  // The scenes with a less sensible model are about these only: how long an
  // answer takes is measured with the sensible one, and breaking the action
  // off is such a model's own choice.
  if (r.cell.model_does) for (const c of codes) if (!['silent', 'byChance', 'double', 'repeated'].includes(c)) codes.delete(c)
  return { codes: [...codes].sort(), probes, unknownLines: r.unknownLines, calls: r.calls.length, ownCalls: r.calls.filter((c) => ['idle turn', 'check-in'].includes(c.why)).length, lines: sent.length, bursts, waits: log.filter((m) => m.part === 0).map((m) => m.at - m.line.readyAt), trace: r.trace }
}
