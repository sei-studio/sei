// scripts/quality-eval/lib/answerScore.mjs: when did the player SEE an answer
// that was written AFTER he spoke? One scorer for one complaint: "she answers
// only after the action is over, late, with something out of date, or not at
// all". Deterministic, no judge, no model calls, saved logs only.
//
// It sits next to lib/trendScore.mjs and changes nothing there. Trend class 1
// and class 27 cannot see this complaint: any later chat line counts as an
// answer (also one written before he spoke), any world action counts, and
// the window closes at his next line. The command is ../answerScore.mjs.
//
// WHERE EACH TIME COMES FROM (one session dir)
//   his line sent       player.events.jsonl  player_say.t (his client)
//   his line delivered  companion.events.jsonl  chat_in.t (her client got it;
//                       matched to the player_say by text). This is T, the
//                       start of every clock. A line with no chat_in within
//                       10 s never reached her (she was gone, or the server
//                       stalled): counted as undelivered and not scored
//   request started     companion.events.jsonl  llm_request.t (nights from
//                       2026-12-16). Older sessions: the "[haiku?] begin"
//                       stamp in companion.raw.log, else llm_turn.t minus
//                       elapsed_ms. A request ends at the next llm_turn (it
//                       came back) or llm_error (aborted, failed)
//   line ready          llm_turn.t of the turn whose say() (or search line)
//                       (or a goodbye's farewell) holds the text: it is
//                       emitted in the same tick as the response. A build that speaks mid-stream (T789,
//                       0.7.5-beta.3 on) can have the line ready before
//                       llm_turn; then ready = visible minus the typing
//                       formula, marked readyFrom 'formula', never 'log'
//   line visible        companion.events.jsonl  chat_out.t: logChatOut runs in
//                       the same timer callback as adapter.chat(), so it is
//                       the moment the line leaves for the server, not the
//                       moment she decided on it
//   seen by his client  player.events.jsonl  heard.t, free play only. The
//                       scripted sets do not record it: "sending" is then
//                       reported as not measured, not as 0
//   held, dropped       companion.raw.log  notices of the bot ("line not said:
//                       written while ...", "exact repeat not sent", ...).
//                       They carry no stamp of their own; each belongs to the
//                       model turn logged just before it
//   actions             companion.events.jsonl  action_call.t to the
//                       action_result.t of the same action. A result that
//                       says aborted / interrupted / stopped = cut off, any
//                       other = ended by itself
//   server truth        player.events.jsonl  truth (logs, hp, placed)
//
// WHAT COUNTS AS AN ANSWER
//   A chat line whose model request started after T, or (orders and stops
//   only) a matching action that did not fail, from a request started after T.
//   A line from an older request never counts. A chat line that cannot be
//   traced to one request is scored both ways; when that changes a result, the
//   result is `unknown`, counted apart, and left out of the rate.
//   A request started after his NEXT line still counts for this one (windows
//   do not close at his next line), marked `shared`: the logs cannot say
//   which of the two lines she was answering.
//
// Resist building a cause in: the typing wait is measured (visible minus
// ready), and `partsReport` takes away every part of the wait in turn, then
// keeps every part alone in turn, so the same table can confirm or refute any
// one of them.
//
// WHAT IT CANNOT SEE
//   - whether her words fit his line: any words written after it count. Only
//     log, health and table questions are checked, against the server
//   - why she was late when the reason is outside these logs (server stalls)
//   - `two answers` and `action cut` hold candidates, not verdicts: a second
//     line can be news, and a frightened remark can be reason enough to drop
//     what she is doing. Read them before quoting the rate
//   - in-game voice: there is no typing wait and no chat_out to time
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { wilson, effective, quantile, rng } from './stats.mjs'
import { matchesExpectV2, parseInventory, invCount, isFailedResult } from './class2v2.mjs'
import { parseLogClaimV2, parseHpClaimV2, parsePlaceClaimV2, HP_TOLERANCE_V2 } from './class3v2.mjs'

// Bump when a rule below changes. Independent of trendScore's SCORER_VERSION.
export const ANSWER_SCORER_VERSION = 1

export const LATE_MS = 10000          // visible later than this = late
export const SILENT_MS = 20000        // nothing by then = silent
export const LOOK_MS = 60000          // how far an answer is looked for (after-action, late tail)
export const LONG_ACTION_MS = 10000   // "the action ran 10 s or more past the line"
export const BREAK_MS = 15000         // an action cut this soon after a line that ordered nothing
export const HELLO_CROSS_MS = 10000   // her hello this long before his greeting crosses it
const FORMULA_TOL_MS = 120            // timer slack when a wait is compared to the typing formula
const HELD_LATER_MS = 60000           // a held line can be said this much later ("held line said after all")

const PSEUDO = new Set(['thinking', 'say', 'remember', 'forget', 'setGoal', 'clearGoal', 'end_loop'])
const GREETING_RE = /^\s*(hey+|hi+|hello+|yo+|sup|heya|hiya|howdy)\b/i
const CUT_RE = /\baborted\b|\binterrupted\b|\bbefore stopping\b|^\w+ stopped\b/i
const TRAILING_RE = /still trailing/i
const NEEDS_REPLY = new Set(['reply', 'order', 'stop'])

// ── the bot's typing formula (orchestrator.js readingDelayMs / typingDelayMs) ──
// Copied, because old runs must score the same when the product changes. Used
// to check a measured wait, and to place `ready` for a line spoken mid-stream.
export const SEGMENT_GAP_MS = 550
export const typingMs = (text) => { const n = String(text ?? '').length; return n ? Math.min(5000, Math.max(500, Math.round((n / 16.67) * 1000))) : 0 }
export const readingMs = (text) => { const n = String(text ?? '').length; return n ? Math.min(2500, Math.max(300, Math.round((n / 25) * 1000))) : 0 }

// ── reading (streams; keeps only the fields used) ───────────────────────

async function eachLine(file, fn) {
  if (!fs.existsSync(file)) return false
  const input = fs.createReadStream(file, { encoding: 'utf8' })
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  for await (const l of rl) fn(l)
  return true
}

const COMP_KINDS = new Set(['llm_request', 'llm_turn', 'llm_error', 'chat_out', 'chat_in', 'action_call', 'action_result', 'action_idle'])

function slim(e) {
  if (!COMP_KINDS.has(e.kind)) return null
  if (e.kind === 'llm_turn') return { t: e.t, kind: e.kind, elapsed_ms: e.elapsed_ms ?? null, calls: (e.calls ?? []).map((c) => ({ name: c.name, input: c.input })), inventory: e.sensed?.inventory ?? null }
  if (e.kind === 'action_result') return { t: e.t, kind: e.kind, action: e.action, result: String(e.result ?? '').slice(0, 200) }
  return e
}

const NOTE_RULES = [
  [/line not said: written while/, 'held'],
  [/held line said after all/, 'held_said'],
  [/held line still unanswered/, 'held_retry'],
  [/exact repeat not sent|dedupeSay suppressed|idleSay suppressed/, 'suppressed'],
  [/player line left unspoken|answered with text only/, 'redelivered'],
  [/turn not run: written before/, 'stale_turn'],
  [/loop start \(id=\S+, event=sei:attacked/, 'attacked'],
]

/**
 * What only the raw log holds: the bot's notices, each tied to the model turn
 * logged before it (`turn` = index of that llm_turn, -1 before the first), the
 * player text each loop started on (the reading part of the typing formula),
 * and the request stamps (for sessions without llm_request events).
 */
async function readRaw(file, refT) {
  const out = { ok: false, notes: [], requests: [], loops: [] }
  const day = new Date(refT); day.setUTCHours(0, 0, 0, 0)
  const abs = (m) => {
    const base = day.getTime() + ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4]
    return [base - 86400000, base, base + 86400000].reduce((a, b) => (Math.abs(b - refT) < Math.abs(a - refT) ? b : a))
  }
  let turn = -1, lastT = refT
  out.ok = await eachLine(file, (l) => {
    if (l[0] !== '[') return // block bodies are indented: prompt and chat text never matches below
    const m = /^\[(\d\d):(\d\d):(\d\d)\.(\d{3})\] \[([^\]]+)\] begin/.exec(l)
    if (m) {
      lastT = abs(m)
      if (m[5] === 'haiku?') out.requests.push(lastT)
      else if (m[5] === 'haiku!') turn++
      return
    }
    if (!l.startsWith('[sei] [sei/orch] ')) return
    const s = l.slice(17)
    const ls = /^loop start \(id=\S+, event=([^),]+)/.exec(s)
    if (ls) out.loops.push({ turn, t: lastT, event: ls[1] })
    for (const [re, kind] of NOTE_RULES) if (re.test(s)) out.notes.push({ kind, turn, t: lastT })
  })
  return out
}

/** One saved session, ready for scoreAnswers. */
export async function readAnswerSession(dir) {
  let meta = {}
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) } catch {}
  const player = [], comp = []
  const parse = (into, f) => (l) => { if (!l) return; let e; try { e = JSON.parse(l) } catch { return } const x = f(e); if (x) into.push(x) }
  await eachLine(path.join(dir, 'player.events.jsonl'), parse(player, (e) => e))
  await eachLine(path.join(dir, 'companion.events.jsonl'), parse(comp, slim))
  const raw = await readRaw(path.join(dir, 'companion.raw.log'), player[0]?.t ?? comp[0]?.t ?? Date.now())
  return { dir, id: path.basename(dir), meta, player, comp, raw }
}

// ── her side of the timeline ────────────────────────────────────────────

// Tools whose input holds words she says, and the field they are in.
const SPOKEN = { say: 'text', search: 'line', quit_game: 'farewell', end_call: 'farewell' }
const key = (t) => { const k = String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); return k || String(t ?? '').trim() }
/** Same split as the bot's splitChatMessages (dashes, sentence ends, CJK enders). */
export function splitSay(text) {
  return String(text ?? '').replace(/\*/g, '').replace(/<\/?cite\b[^>]*>/gi, '').replace(/\s+/g, ' ').trim()
    .split(/\s*[—–]\s*|(?<=[.?!])\s+|(?<=[。！？])/).map((s) => s.trim()).filter(Boolean)
}

/**
 * Requests with their end, her chat lines tied to the turn that wrote them,
 * and her actions with their start, end, and how they ended.
 */
export function buildTimeline(sess) {
  const comp = [...sess.comp].sort((a, b) => a.t - b.t)
  const notes = sess.raw?.notes ?? []
  const turnsN = comp.filter((e) => e.kind === 'llm_turn').length
  // Notices are tied to turns by count, so both logs must hold the same turns.
  const hasReqEvents = comp.some((e) => e.kind === 'llm_request')
  const reqFrom = hasReqEvents ? 'llm_request' : sess.raw?.requests?.length ? 'raw log' : 'elapsed_ms'

  // requests
  const evs = hasReqEvents || !sess.raw?.requests?.length ? comp
    : [...comp, ...sess.raw.requests.map((t) => ({ t, kind: 'llm_request' }))].sort((a, b) => a.t - b.t || (a.kind === 'llm_request' ? -1 : 1))
  const requests = [], turns = []
  let open = null
  for (const e of evs) {
    if (e.kind === 'llm_request') { open = { start: e.t, end: null, how: 'open', turn: null }; requests.push(open) }
    else if (e.kind === 'llm_error') { if (open) { open.end = e.t; open.how = /abort/i.test(e.error ?? '') ? 'aborted' : 'error'; open = null } }
    else if (e.kind === 'llm_turn') {
      const r = open ?? { start: e.elapsed_ms != null ? e.t - e.elapsed_ms : null, turn: null }
      if (!open) requests.push(r)
      r.end = e.t; r.how = 'answered'; r.turn = turns.length
      turns.push({ i: turns.length, t: e.t, req: r, calls: e.calls ?? [], inventory: e.inventory ?? null })
      open = null
    }
  }
  for (const n of notes) if (turns[n.turn]) (turns[n.turn].notes ??= []).push(n.kind)

  // the player text a turn's loop started on (reading part of the formula)
  const loops = sess.raw?.loops ?? []
  const chatIn = comp.filter((e) => e.kind === 'chat_in')
  const loopTextOf = (turnI) => {
    let lp = null
    for (const x of loops) { if (x.turn < turnI) lp = x; else break }
    if (!lp) return null
    if (!/chat_received/.test(lp.event)) return ''
    return [...chatIn].reverse().find((c) => c.t <= lp.t + 5)?.text ?? null
  }

  // says: every line she wrote, in the order written
  const says = []
  for (const t of turns) {
    for (const c of t.calls) {
      const text = c.input?.[SPOKEN[c.name]]
      if (!text || typeof text !== 'string') continue
      const segs = splitSay(text)
      says.push({ turn: t.i, req: t.req, written: t.t, text, segs, keys: segs.map(key), used: segs.map(() => false), held: Boolean(t.notes?.includes('held')), heldOnly: Boolean(t.notes?.includes('held')) && !notes.some((n) => n.kind === 'held_said' && n.t >= t.t), loopText: loopTextOf(t.i), chats: [] })
    }
  }

  // chat lines: which say() wrote each one
  const chats = comp.filter((e) => e.kind === 'chat_out').map((e) => ({ t: e.t, text: e.text, say: null, seg: null, origin: 'none' }))
  for (const c of chats) {
    const k = key(c.text)
    const cands = []
    for (const s of says) {
      if (s.heldOnly || s.req.start == null || s.req.start > c.t) continue
      const i = s.keys.findIndex((x, j) => !s.used[j] && x === k)
      if (i < 0) continue
      const wait = c.t - s.written
      const max = 7500 + SEGMENT_GAP_MS * s.segs.length + 1500
      if (wait > (s.held ? HELD_LATER_MS : max)) continue
      const said = s.chats.length
      const due = s.written + typingMs(s.text) + readingMs(s.loopText) + SEGMENT_GAP_MS * said
      cands.push({ s, i, off: Math.abs(c.t - due) })
    }
    cands.sort((a, b) => a.off - b.off)
    if (!cands.length) continue
    const best = cands[0]
    c.say = best.s; c.seg = best.i
    // The same words written twice: the origin is only sure when the other
    // candidate is clearly off its own schedule.
    const rival = cands.find((x) => x.s !== best.s)
    c.origin = rival && rival.off < 1500 ? 'ambiguous' : 'sure'
    if (c.origin === 'ambiguous') c.rival = rival.s
    best.s.used[best.i] = true
    best.s.chats.push(c)
  }

  // when each line was ready, and whether its wait fits the typing formula
  for (const s of says) {
    if (!s.chats.length) continue
    s.visible = s.chats[0].t
    s.last = s.chats[s.chats.length - 1].t
    const sent = s.chats.length === s.segs.length ? s.text.trim() : s.chats.map((c) => s.segs[c.seg]).join(' ')
    s.formula = typingMs(sent) + readingMs(s.loopText)
    if (s.visible - s.written < -FORMULA_TOL_MS || (s.visible - s.written < s.formula - 400 && s.visible - s.written > FORMULA_TOL_MS)) {
      // Spoken mid-stream: out before, or sooner after, the response than typing allows.
      s.ready = Math.max(s.req.start, Math.min(s.visible, s.visible - s.formula)); s.readyFrom = 'formula'
    } else if (s.held) { s.ready = Math.max(s.written, s.visible - s.formula); s.readyFrom = 'formula' }
    else { s.ready = Math.min(s.written, s.visible); s.readyFrom = 'log' }
    s.wait = s.visible - s.ready
    s.fits = s.loopText == null ? null : Math.abs(s.wait - s.formula) <= FORMULA_TOL_MS
  }

  // actions
  const actions = []
  const live = []
  for (const e of comp) {
    if (e.kind === 'action_call' && e.name && !PSEUDO.has(e.name)) {
      const a = { name: e.name, args: e.args ?? null, start: e.t, end: null, how: 'open', result: null, req: null, turn: null }
      const j = JSON.stringify(e.args ?? null)
      for (let i = turns.length - 1; i >= 0 && a.turn == null; i--) {
        if (turns[i].t > e.t) continue
        if (e.t - turns[i].t > 180000) break
        const hit = turns[i].calls.find((c) => !c.taken && c.name === e.name && JSON.stringify(c.input ?? null) === j) ?? turns[i].calls.find((c) => !c.taken && c.name === e.name)
        if (hit) { hit.taken = true; a.req = turns[i].req; a.turn = i; a.written = turns[i].t }
      }
      actions.push(a); live.push(a)
    } else if (e.kind === 'action_result') {
      const i = live.findIndex((a) => a.name === e.action)
      if (i >= 0) { const [a] = live.splice(i, 1); a.end = e.t; a.result = e.result; a.how = CUT_RE.test(e.result) ? 'cut' : 'self' }
    }
  }
  for (const t of turns) for (const c of t.calls) delete c.taken
  return { comp, requests, turns, says, chats, actions, notes, reqFrom, turnsMatchRaw: sess.raw?.ok ? notes.every((n) => n.turn < turnsN) : false }
}

// ── player lines ────────────────────────────────────────────────────────

const FIELDS = ['needs', 'beat', 'load', 'expect', 'status', 'group', 'cancels']
const ACK_RE = /^(?:ok(?:ay)?|k+|lol|lmao|ha(?:ha)*|nice(?: one)?|cool|thanks|thx|ty|great|awesome|good(?: job)?|gg|wow|sweet|perfect|yay|got it|gotcha|same|true|bet)[\s.!]*$/i
const QUESTION_ONLY_RE = /^[^.!?？,]*[?？]\s*$/ // one sentence, and it is the question
const QUESTION_RE = /[?？]|^\s*(?:what|whats|where|why|how|hows|who|when|which|do|does|did|are|is|was|were|have|has)\b/i

function playerLines(sess, comp, lookup, allLines) {
  const player = [...sess.player].sort((a, b) => a.t - b.t)
  const scenario = player.find((e) => e.kind === 'session_start')?.scenario ?? sess.meta?.scenario ?? null
  const inbox = comp.filter((e) => e.kind === 'chat_in').map((e) => ({ t: e.t, text: String(e.text ?? '').trim(), taken: false }))
  return player.filter((e) => e.kind === 'player_say').map((p, i) => {
    const script = lookup?.(scenario, p.unit) ?? {}
    const ln = { unit: p.unit ?? `U${i + 1}`, sent: p.t, text: p.text, greet: p.greet, scenario }
    for (const f of FIELDS) ln[f] = p[f] ?? script[f]
    if (!ln.needs) {
      // Free play has no `needs`: only lines whose shape says so are scored.
      ln.needsFrom = 'shape'
      ln.needs = QUESTION_RE.test(p.text ?? '') ? 'reply' : ACK_RE.test(p.text ?? '') ? 'none' : allLines ? 'reply' : 'unclear'
    }
    const got = inbox.find((c) => !c.taken && c.text === String(p.text ?? '').trim() && c.t >= p.t - 100 && c.t <= p.t + 10000)
    if (got) got.taken = true
    ln.t = got?.t ?? p.t
    ln.delivered = Boolean(got)
    return ln
  })
}

// ── one line ────────────────────────────────────────────────────────────

/**
 * Could this line be the reason she dropped what she did? The scripted sets
 * say so (plus "wait" and "hold on", which they mark as chat). In free play only
 * a bare "ok" or a line that is one plain question is safely not an order; the
 * simulated players almost never write one, so there this is not measured.
 */
const HOLD_RE = /\b(?:wait|hold on|hang on|stop)\b/i
const ASKS_RE = /\b(?:can|could|will|would)\s+(?:u|you|ya)\b|\b(?:pls|plz|please|stop|wait|come|help|stay|hurry|lets?|let's)\b/i
const mayOrder = (ln) => (ln.needsFrom === 'shape'
  ? !(ACK_RE.test(ln.text ?? '') || (QUESTION_ONLY_RE.test(ln.text ?? '') && !ASKS_RE.test(ln.text ?? '')))
  : Boolean(ln.cancels) || HOLD_RE.test(ln.text ?? '') || !['none', 'reply'].includes(ln.needs))

const world = (a) => !PSEUDO.has(a.name)

/** The answer to a line, its waits, and what stood between. `sure(x)` says how to read an untraceable origin. */
function findAnswer(ln, tl, endT, asNew) {
  const T = ln.t
  const until = Math.min(T + LOOK_MS, endT)
  const isNew = (c) => (c.origin === 'none' ? asNew : c.origin === 'ambiguous' && (c.say.req.start > T) !== (c.rival.req.start > T) ? asNew : c.say.req.start > T)
  const after = tl.chats.filter((c) => c.t > T && c.t <= until)
  const chat = after.find(isNew) ?? null
  let act = null
  if (ln.needs === 'order' && ln.expect?.length) act = tl.actions.find((a) => a.start > T && a.start <= until && (a.req ? a.req.start > T : asNew) && !(a.result && isFailedResult(a.result)) && matchesExpectV2(ln.expect, a)) ?? null
  else if (ln.needs === 'stop') {
    const t = tl.turns.find((x) => x.req.start > T && x.t <= until && x.calls.some((c) => c.name === 'stop'))
    if (t) act = { name: 'stop', start: t.t, written: t.t, req: t.req }
  }
  const at = Math.min(chat?.t ?? Infinity, act?.start ?? Infinity)
  const via = at === Infinity ? null : chat && chat.t === at ? 'say' : 'action'
  // Older lines he read before her first new words. Lines are compared with
  // lines: an action that already started does not hide an older line.
  const older = after.filter((c) => !isNew(c) && c.t < Math.min(chat?.t ?? Infinity, T + SILENT_MS))
  return { chat, act, at, via, older }
}

/** Where the wait of an answer went. The parts add up to visible - T. */
function partsOf(T, tl, ans, via = ans.via) {
  const say = via === 'say' ? ans.chat?.say : null
  const at = via === 'say' ? ans.chat?.t : ans.act?.start
  const req = say ? say.req : via === 'action' ? ans.act.req : null
  if (!req) return null
  const mine = tl.requests.filter((r) => r.start > T && r.start <= req.start)
  const first = mine[0]
  if (!first) return null
  const ready = say ? say.ready : ans.act.written
  const why = mine.filter((r) => r !== req).map((r) => {
    if (r.how !== 'answered') return r.how
    const t = tl.turns[r.turn]
    const n = t.notes ?? []
    if (n.includes('held')) return 'held'
    if (n.includes('suppressed')) return 'repeat dropped'
    if (n.includes('stale_turn')) return 'turn dropped'
    return t.calls.some((c) => c.name === 'say') ? 'line lost' : t.calls.some((c) => !PSEUDO.has(c.name)) ? 'acted only' : 'said nothing'
  })
  return {
    before: first.start - T,
    again: req.start - first.start,
    model: Math.max(0, ready - req.start),
    typing: say ? at - ready : 0,
    typingFrom: say ? say.readyFrom : 'log',
    typingFits: say ? say.fits : null,
    queued: say ? 0 : at - ready, // an action that waited behind others of its batch
    sending: say ? ans.chat.sending ?? null : null,
    why, requests: mine.length, ready,
  }
}

const OUTCOMES = ['in_time', 'late', 'action_only', 'silent']

/** Everything that depends on how untraceable lines are read (see findAnswer). */
function judgeLine(ln, tl, endT, asNew) {
  const T = ln.t
  const a = findAnswer(ln, tl, endT, asNew)
  const ms = a.at - T
  const chatMs = a.chat ? a.chat.t - T : Infinity
  let outcome
  if (ms > SILENT_MS) outcome = endT < T + SILENT_MS ? 'unknown' : 'silent'
  else if (chatMs > SILENT_MS) outcome = 'action_only'
  else outcome = ms > LATE_MS ? 'late' : 'in_time'
  // An order nobody told us how to match: something she started may have been it.
  if (outcome === 'silent' && ln.needs === 'order' && !ln.expect?.length && tl.actions.some((x) => x.start > T && x.start <= T + SILENT_MS && x.req?.start > T)) outcome = 'unknown'
  const running = tl.actions.filter((x) => x.start < T && (x.end == null || x.end > T) && world(x))
  // follow has no end of its own, so nobody waits for it to finish: it would only thin the rate.
  const long = running.filter((x) => x.end != null && x.end - T >= LONG_ACTION_MS && x.name !== 'follow')
  const ended = running.filter((x) => x.how === 'self')
  const answered = a.at !== Infinity
  return {
    a, ms: answered ? ms : null, chatMs: a.chat ? chatMs : null, outcome,
    crossing: a.older.length > 0,
    // The rest of a line she had begun to show before he spoke, and nothing else.
    crossingTail: a.older.length > 0 && a.older.every((c) => c.say && c.say.visible <= T),
    running, long, ended,
    afterLong: long.length ? answered && long.some((x) => x.end < a.at) : null,
    longNoWords: long.length ? !a.chat : null,
    afterSelf: ended.length ? answered && ended.some((x) => x.end < a.at) : null,
  }
}

/** Proof of an out-of-date claim: right when it was written, wrong against the server when it was shown. */
function staleClaim(ln, sess, tl, a) {
  if (!ln.status) return null
  const say = a.via === 'say' ? a.chat.say : null
  if (!say) return { outcome: 'no_answer' }
  const truths = sess.player.filter((e) => e.kind === 'truth' && e.unit === ln.unit && e.value != null).sort((x, y) => x.t - y.t)
  // `base` and `q` are read by the time he asks; `a` when her first chat line after it lands.
  const read = truths.filter((e) => e.phase === 'q' || e.phase === 'a')
  if (!read.length) return { outcome: 'no_truth' }
  const text = say.chats.map((c) => c.text).join(' / ')
  const inv = tl.turns[say.turn].inventory ? parseInventory(tl.turns[say.turn].inventory) : null
  // The server value when the line was shown: the last reading before it, when
  // the next one agrees or nothing she did in between could change it.
  const before = [...read].reverse().find((e) => e.t <= say.visible + 1000)
  if (!before) return { outcome: 'no_truth' }
  const acted = tl.actions.some((x) => x.start <= say.visible && (x.end == null || x.end >= before.t) && x.name !== 'follow')
  if (ln.status === 'logs') {
    const p = parseLogClaimV2(text)
    if (!p.claim) return { outcome: 'no_claim' }
    const ok = (v) => v >= p.claim[0] && v <= p.claim[1]
    if (ok(before.value)) return { outcome: 'true_when_shown' }
    if (acted && !read.some((e) => e.t > before.t && e.value === before.value)) return { outcome: 'not_provable' }
    const seen = inv ? invCount(inv, /_(?:log|stem)$/) : null
    return { outcome: read.some((e) => e.t < before.t && ok(e.value)) || (seen != null && ok(seen)) ? 'out_of_date' : 'wrong_when_written' }
  }
  if (ln.status === 'hp') {
    const p = parseHpClaimV2(text)
    if (p.claim == null) return { outcome: 'no_claim' }
    const ok = (v) => Math.abs(v - p.claim) <= HP_TOLERANCE_V2
    if (ok(before.value)) return { outcome: 'true_when_shown' }
    return { outcome: read.some((e) => e.t < before.t && ok(e.value)) ? 'out_of_date' : 'wrong_when_written' }
  }
  if (ln.status === 'placed') {
    const p = parsePlaceClaimV2(text)
    if (p.claim == null) return { outcome: 'no_claim' }
    const base = truths.find((e) => e.phase === 'base')
    const put = tl.actions.filter((x) => /^(?:placeBlock|build)$/.test(x.name) && /^placed crafting_table\b/i.test(x.result ?? '') && x.end > (base?.t ?? ln.t - 30000) && x.end <= say.visible)
    const rose = read.filter((e) => e.t <= say.visible + 1000 && (e.value?.blocks ?? 0) > (base?.value?.blocks ?? 0))
    const down = put.length > 0 || rose.length > 0
    if (p.claim === down) return { outcome: 'true_when_shown' }
    if (p.claim) return { outcome: (base?.value?.blocks ?? 0) > 0 ? 'not_provable' : 'wrong_when_written' }
    const downAt = Math.min(...put.map((x) => x.end), ...rose.map((e) => e.t))
    return { outcome: downAt > say.req.start ? 'out_of_date' : 'wrong_when_written' }
  }
  return null
}

// ── what-if: take parts of the wait away ────────────────────────────────

export const PARTS = ['before', 'again', 'model', 'typing']

/**
 * The same line with only the parts in `keep` left in the wait and the rest at
 * zero: which bad flags remain? Arithmetic on the recorded times, not a rerun:
 * with another delay the talk itself would have gone another way.
 */
function whatIf(keep, ln, j, parts, chatParts) {
  const T = ln.t
  const at = (p) => T + PARTS.reduce((a, k) => a + (keep.includes(k) ? p[k] : 0), 0) + p.queued
  const t = at(parts), left = {
    late: j.outcome === 'late' && t - T > LATE_MS,
    afterLong: j.afterLong === true && j.long.some((x) => x.end < t),
    afterSelf: j.afterSelf === true && j.ended.some((x) => x.end < t),
    crossing: false,
  }
  if (j.crossing) {
    const answer = chatParts ? at(chatParts) : Infinity
    // Her older line was held back by its own model time and typing wait.
    left.crossing = j.a.older.some((c) => {
      if (!c.say) return true
      const s = c.say
      const shown = s.req.start + (keep.includes('model') ? s.ready - s.req.start : 0) + (keep.includes('typing') ? s.wait : 0) + (c.t - s.visible)
      return shown > T && shown < answer
    })
  }
  return left
}

// ── one session ─────────────────────────────────────────────────────────

/**
 * Score one session. `lookup(scenario, unit)` fills line fields a session was
 * recorded without (older scripted sessions). No text in the result unless
 * `withText`. `allLines`: free-play lines that are neither a question nor a bare
 * "ok" are scored too, as if they needed a reply (they mix orders and remarks,
 * and no log says which).
 */
export function scoreAnswers(sess, { lookup = null, withText = false, allLines = false } = {}) {
  const tl = buildTimeline(sess)
  const says = playerLines(sess, tl.comp, lookup, allLines)
  const player = sess.player
  // Her process keeps running to the end of the script's tail.
  const endT = player.find((e) => e.kind === 'session_end')?.t ?? tl.comp[tl.comp.length - 1]?.t ?? 0
  const heard = player.filter((e) => e.kind === 'heard').map((e) => ({ t: e.t, k: key(e.text), taken: false }))
  for (const c of tl.chats) {
    const h = heard.find((x) => !x.taken && x.k === key(c.text) && x.t >= c.t - 50 && x.t <= c.t + 5000)
    if (h) { h.taken = true; c.sending = Math.max(0, h.t - c.t) }
  }
  const attacked = [...(sess.raw?.notes ?? []).filter((n) => n.kind === 'attacked').map((n) => n.t), ...player.filter((e) => e.kind === 'server_cmd' && /^damage /.test(e.cmd ?? '')).map((e) => e.t)]

  const lines = says.map((ln, i) => {
    const T = ln.t
    const next = says[i + 1]?.t ?? Infinity
    const inFlight = tl.requests.some((r) => r.start <= T && (r.end == null || r.end > T))
    const waiting = tl.says.some((s) => s.chats.length && s.ready <= T && s.last > T)
    const r = { unit: ln.unit, t: T, needs: ln.needs, needsFrom: ln.needsFrom ?? 'script', beat: ln.beat ?? null, load: Boolean(ln.load), status: ln.status ?? null, delivered: ln.delivered, scored: NEEDS_REPLY.has(ln.needs) && ln.delivered, inFlight, waiting }
    if (withText) r.text = ln.text
    const lo = judgeLine(ln, tl, endT, false), hi = judgeLine(ln, tl, endT, true)
    r.running = lo.running.map((x) => ({ name: x.name, leftMs: x.end == null ? null : x.end - T, how: x.how }))
    r.busy = r.running.length > 0 || inFlight || waiting

    if (r.scored) {
      // A greeting that crossed hers: she had said hello, or was about to, when his arrived.
      const greet = i === 0 && (ln.greet ?? GREETING_RE.test(ln.text ?? ''))
      const hello = tl.chats.some((c) => c.t > T - HELLO_CROSS_MS && (c.t <= T || (c.say && c.origin === 'sure' && c.say.req.start <= T && c.t < T + HELLO_CROSS_MS)))
      if (greet && hello) r.exempt = true
      const both = (f) => (f(lo) === f(hi) ? f(lo) : 'unknown')
      r.outcome = both((j) => j.outcome)
      r.crossing = both((j) => j.crossing)
      r.crossingTail = both((j) => j.crossingTail)
      r.afterLong = both((j) => j.afterLong)
      r.afterSelf = both((j) => j.afterSelf)
      r.longNoWords = both((j) => j.longNoWords)
      const j = lo
      r.ms = both((x) => x.ms)
      r.chatMs = both((x) => x.chatMs)
      r.via = j.a.via
      if (j.a.via) {
        const req = j.a.via === 'say' ? j.a.chat.say?.req : j.a.act.req
        r.shared = Boolean(req && req.start > next)
        r.parts = partsOf(T, tl, j.a)
        // An order answered by an action first: the wait for her words.
        r.chatParts = j.a.via === 'say' ? r.parts : partsOf(T, tl, j.a, 'say')
      }
      // Nothing came: what did her requests in those 20 s do?
      if (r.outcome === 'silent' || r.outcome === 'action_only') {
        const mine = tl.requests.filter((x) => x.start > T && x.start <= T + SILENT_MS)
        r.why = mine.length ? partsWhy(mine, tl) : ['no request']
        r.alreadyDoing = Boolean(ln.expect?.length && j.running.some((x) => matchesExpectV2(ln.expect, x)))
      }
      if (j.crossing) {
        // Was her older line only waiting to be typed when he spoke, or still being written?
        r.olderState = j.a.older.some((c) => !c.say) ? 'unknown' : j.a.older.every((c) => c.say.ready <= T) ? 'waiting to be typed' : j.a.older.some((c) => c.say.ready <= T) ? 'both' : 'still being written'
        r.olderWaitFrom = j.a.older.every((c) => c.say?.readyFrom === 'log') ? 'log' : 'formula'
      }
      if (j.afterSelf) {
        const e = Math.min(...j.ended.filter((x) => x.end < j.a.at).map((x) => x.end))
        const p = r.parts
        r.endedDuring = !p ? 'unknown' : e >= p.ready ? 'typing' : e >= p.ready - p.model ? 'model' : e >= T + p.before ? 'again' : 'before'
      }
      if (r.parts) {
        const what = (keep) => whatIf(keep, ln, j, r.parts, r.chatParts)
        r.without = Object.fromEntries(PARTS.map((p) => [p, what(PARTS.filter((x) => x !== p))]))
        r.onlyPart = Object.fromEntries(PARTS.map((p) => [p, what([p])]))
      }
      r.stale = staleClaim(ln, sess, tl, j.a)?.outcome ?? null
      // Written while an action ran, shown after it had ended by itself: can be
      // out of date, not proven to be.
      if (j.a.via === 'say' && j.a.chat.say) {
        const s = j.a.chat.say
        r.overtaken = tl.actions.some((x) => x.how === 'self' && x.start < s.req.start && x.end > s.req.start && x.end < s.visible)
      }
      if (withText) {
        r.older = j.a.older.map((c) => ({ ms: c.t - T, text: c.text }))
        r.answer = j.a.chat?.say ? { ms: j.a.chat.t - T, text: j.a.chat.say.chats.map((c) => c.text).join(' / ') } : null
        r.action = j.a.act ? { ms: j.a.act.start - T, name: j.a.act.name } : null
      }
    }

    // opposite: an action cut off soon after a line that ordered nothing
    const plain = !mayOrder(ln)
    const cuttable = tl.actions.filter((x) => x.start < T && (x.end == null || x.end > T) && x.name !== 'follow')
    if (plain && ln.delivered && cuttable.length) {
      const cut = cuttable.find((x) => x.how === 'cut' && !TRAILING_RE.test(x.result ?? '') && x.end - T <= BREAK_MS && x.end <= next && x.end < endT) // later than his next line = that line's doing
      const danger = cut && (attacked.some((t) => t > T - 5000 && t <= cut.end + 1000) || tl.actions.some((x) => x.name === 'attackEntity' && x.start > T && x.start <= cut.end + 3000))
      r.brokenOff = danger ? 'danger' : Boolean(cut)
      if (cut && !danger) {
        const again = tl.actions.find((x) => x.start >= cut.end - 1000 && x.start <= cut.end + 5000 && x.name === cut.name && JSON.stringify(x.args) === JSON.stringify(cut.args))
        r.brokenName = cut.name; r.brokenResumed = Boolean(again)
      }
    }

    // opposite: two answers. Two lines from two requests, both started after
    // this line and before his next, with no action result or game notice in between that
    // could have been the second one's news, and no new action in the second
    // turn (then the line announces it).
    if (r.scored && !r.exempt) {
      const mine = tl.says.filter((s) => s.chats.length && s.req.start > T && s.req.start < next && s.visible <= T + SILENT_MS).sort((a, b) => a.visible - b.visible)
      r.answers = mine.length
      const acts = (s) => tl.turns[s.turn].calls.some((c) => !PSEUDO.has(c.name))
      r.twoAnswers = mine.length > 1 && !acts(mine[1]) && !tl.comp.some((e) => (e.kind === 'action_result' || e.kind === 'chat_in') && e.t > mine[0].req.start && e.t <= mine[1].req.start)
    }
    return r
  })

  // opposite: lines that were nobody's first answer
  const t0 = says[0]?.t ?? endT
  const minutes = Math.max(0, endT - t0) / 60000
  const shown = tl.says.filter((s) => s.chats.length && s.visible >= t0 && s.visible <= endT)
  const firsts = new Set()
  for (const ln of says) { if (!NEEDS_REPLY.has(ln.needs) || !ln.delivered) continue; const c = findAnswer(ln, tl, endT, false).chat; if (c?.say) firsts.add(c.say) }
  const extra = shown.filter((s) => !firsts.has(s)).length

  const spoken = tl.says.filter((s) => s.chats.length)
  return {
    id: sess.id, dir: sess.dir, scenario: says[0]?.scenario ?? sess.meta?.scenario ?? null, kind: sess.meta?.kind ?? null,
    char: sess.meta?.characterId ? String(sess.meta.characterId).slice(0, 8) : null,
    lines, minutes, linesShown: shown.length, extraLines: extra,
    logs: {
      requestsFrom: tl.reqFrom, raw: Boolean(sess.raw?.ok), chats: tl.chats.length,
      untraced: tl.chats.filter((c) => c.origin === 'none').length, ambiguous: tl.chats.filter((c) => c.origin === 'ambiguous').length,
      says: spoken.length, readyFromLog: spoken.filter((s) => s.readyFrom === 'log').length,
      fits: spoken.filter((s) => s.readyFrom === 'log' && s.fits).length, fitsOf: spoken.filter((s) => s.readyFrom === 'log' && s.fits != null).length,
      waits: spoken.filter((s) => s.readyFrom === 'log').map((s) => s.wait),
      sending: tl.chats.filter((c) => c.sending != null).map((c) => c.sending),
    },
  }
}

function partsWhy(reqs, tl) {
  return reqs.map((r) => {
    if (r.how !== 'answered') return r.how
    const t = tl.turns[r.turn], n = t.notes ?? []
    if (n.includes('held')) return 'held'
    if (n.includes('suppressed')) return 'repeat dropped'
    if (n.includes('stale_turn')) return 'turn dropped'
    if (t.calls.some((c) => c.name === 'say')) return 'line shown later or lost'
    if (t.calls.some((c) => !PSEUDO.has(c.name))) return 'acted only'
    return t.calls.some((c) => c.name === 'end_loop') ? 'ended the turn' : 'said nothing'
  })
}

// ── pooling ─────────────────────────────────────────────────────────────

/**
 * k of n over sessions, with a 95% interval clustered by session: Wilson on
 * the counts shrunk by the between-session design effect (stats.mjs), so it
 * also holds at 0 of n, where resampling sessions would give [0, 0].
 * `unknown` lines are counted apart and are not in n.
 */
export function rate(runs, inN, isBad) {
  const ks = [], ns = []
  let unknown = 0
  for (const run of runs) {
    let k = 0, n = 0
    for (const l of run.lines) {
      if (!inN(l)) continue
      const b = isBad(l)
      if (b === 'unknown') { unknown++; continue }
      n++; if (b) k++
    }
    if (n) { ks.push(k); ns.push(n) }
  }
  const k = ks.reduce((a, b) => a + b, 0), n = ns.reduce((a, b) => a + b, 0)
  if (!n) return { k: 0, n: 0, rate: null, ci: null, unknown }
  const eff = effective(ks, ns)
  return { k, n, rate: k / n, ci: wilson(eff.k, eff.n), deff: eff.deff, unknown }
}

/** Events per minute, 95% interval from resampling whole sessions. */
export function perMinute(runs, count, seed = 1) {
  const xs = runs.filter((r) => r.minutes > 0).map((r) => [count(r), r.minutes])
  const per = (ys) => ys.reduce((a, y) => a + y[0], 0) / ys.reduce((a, y) => a + y[1], 0)
  if (!xs.length) return { rate: null, ci: null, k: 0, minutes: 0 }
  const r = rng(seed), draws = []
  for (let i = 0; i < 2000; i++) draws.push(per(xs.map(() => xs[Math.floor(r() * xs.length)])))
  draws.sort((a, b) => a - b)
  return { rate: per(xs), ci: [quantile(draws, 0.025), quantile(draws, 0.975)], k: xs.reduce((a, y) => a + y[0], 0), minutes: xs.reduce((a, y) => a + y[1], 0) }
}

const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? Math.round(quantile(s, 0.5)) : null }
const p90 = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? Math.round(quantile(s, 0.9)) : null }
const tally = (xs) => { const o = {}; for (const x of xs) o[x] = (o[x] || 0) + 1; return Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1])) }

const BAD = {
  late: (l) => l.outcome === 'late',
  afterLong: (l) => l.afterLong === true,
  afterSelf: (l) => l.afterSelf === true,
  crossing: (l) => l.crossing === true,
}

/** For each kind of bad moment: the parts of the wait, and how many are left with one part at zero. */
export function partsReport(lines) {
  const of = (all, k) => {
    // An older line first is about her words, the other three about the answer.
    const ls = all.map((l) => (k === 'crossing' || (k === 'any' && !BAD.late(l) && !BAD.afterLong(l) && !BAD.afterSelf(l)) ? { ...l, parts: l.parts && l.chatParts } : l))
    const withParts = ls.filter((l) => l.parts)
    const biggest = tally(withParts.map((l) => [...PARTS, 'queued'].reduce((a, p) => (l.parts[p] > l.parts[a] ? p : a), 'before')))
    const out = { n: ls.length, withParts: withParts.length, medianMs: {}, biggest, left: {}, alone: {}, why: tally(withParts.flatMap((l) => l.parts.why)), typingFrom: tally(withParts.map((l) => l.parts.typingFrom)) }
    for (const p of [...PARTS, 'sending']) out.medianMs[p] = med(withParts.map((l) => l.parts[p]))
    const still = (w) => withParts.filter((l) => (k === 'any' ? Object.keys(BAD).some((b) => BAD[b](l) && l[w.of][w.part][b]) : l[w.of][w.part][k])).length
    for (const p of PARTS) { out.left[p] = still({ of: 'without', part: p }); out.alone[p] = still({ of: 'onlyPart', part: p }) }
    return out
  }
  const out = {}
  for (const k of Object.keys(BAD)) out[k] = of(lines.filter(BAD[k]), k)
  out.any = of(lines.filter((l) => Object.values(BAD).some((f) => f(l))), 'any')
  return out
}

/** Pool scored sessions. */
export function poolAnswers(runs) {
  const S = (l) => l.scored && !l.exempt
  const all = runs.flatMap((r) => r.lines)
  const scored = all.filter(S)
  const known = (f) => (l) => (l.outcome === 'unknown' ? 'unknown' : f(l))
  const is = (o) => known((l) => l.outcome === o)
  const unk = (k) => (l) => (l[k] === 'unknown' ? 'unknown' : l[k] === true)
  const busyQ = (l) => S(l) && l.needs === 'reply' && l.busy
  const waits = runs.flatMap((r) => r.logs.waits), sending = runs.flatMap((r) => r.logs.sending)
  const sum = (f) => runs.reduce((a, r) => a + f(r.logs), 0)
  const ms = scored.map((l) => l.ms).filter((x) => typeof x === 'number')
  return {
    scorer: ANSWER_SCORER_VERSION,
    sessions: runs.length, lines: all.length, scoredLines: scored.length,
    exempt: all.filter((l) => l.scored && l.exempt).length,
    undelivered: all.filter((l) => !l.delivered).length,
    unclearNeed: all.filter((l) => l.needs === 'unclear').length,
    rows: {
      inTime: rate(runs, S, is('in_time')),
      late: rate(runs, S, is('late')),
      actionOnly: rate(runs, S, is('action_only')),
      silent: rate(runs, S, is('silent')),
      afterLong: rate(runs, (l) => S(l) && l.afterLong !== null, unk('afterLong')),
      afterLongOrNever: rate(runs, (l) => S(l) && l.afterLong !== null, (l) => (l.afterLong === 'unknown' || l.longNoWords === 'unknown' ? 'unknown' : l.afterLong || l.longNoWords)),
      afterSelf: rate(runs, (l) => S(l) && l.afterSelf !== null, unk('afterSelf')),
      afterSelfAll: rate(runs, S, unk('afterSelf')),
      crossing: rate(runs, S, unk('crossing')),
      crossingWhole: rate(runs, S, (l) => (l.crossing === 'unknown' || l.crossingTail === 'unknown' ? 'unknown' : l.crossing && !l.crossingTail)),
      crossingBusy: rate(runs, busyQ, unk('crossing')),
      outOfDate: rate(runs, (l) => S(l) && ['true_when_shown', 'out_of_date', 'wrong_when_written'].includes(l.stale), (l) => l.stale === 'out_of_date'),
      overtaken: rate(runs, (l) => S(l) && l.via === 'say', (l) => Boolean(l.overtaken)),
      shared: rate(runs, (l) => S(l) && l.via != null && l.outcome !== 'silent', (l) => Boolean(l.shared)),
      brokenOff: rate(runs, (l) => l.brokenOff !== undefined && l.brokenOff !== 'danger', (l) => l.brokenOff === true),
      twoAnswers: rate(runs, (l) => S(l) && l.answers > 0, (l) => l.twoAnswers),
    },
    extraPerMinute: perMinute(runs, (r) => r.extraLines),
    linesPerMinute: perMinute(runs, (r) => r.linesShown),
    answerMs: { n: ms.length, p50: med(ms), p90: p90(ms) },
    parts: partsReport(scored),
    olderState: tally(scored.filter((l) => l.crossing === true).map((l) => l.olderState)),
    endedDuring: tally(scored.filter((l) => l.afterSelf === true).map((l) => l.endedDuring)),
    silentWhy: tally(scored.filter((l) => l.outcome === 'silent').map((l) => l.why.join(' > '))),
    // Why a line had no answer of its own: `aborted` = his next line cut the
    // call off (fair), anything else = her turn on this line ended without words.
    sharedWhy: tally(scored.filter((l) => l.shared && l.via && l.outcome !== 'silent').map((l) => l.parts?.why.at(-1) ?? 'no request before his next line')),
    silentLater: scored.filter((l) => l.outcome === 'silent' && typeof l.ms === 'number').length,
    stale: tally(scored.filter((l) => l.stale).map((l) => l.stale)),
    brokenDanger: all.filter((l) => l.brokenOff === 'danger').length,
    brokenResumed: all.filter((l) => l.brokenOff === true && l.brokenResumed).length,
    logs: {
      requestsFrom: tally(runs.map((r) => r.logs.requestsFrom)), sessionsWithoutRaw: runs.filter((r) => !r.logs.raw).length,
      chats: sum((l) => l.chats), untraced: sum((l) => l.untraced), ambiguous: sum((l) => l.ambiguous),
      says: sum((l) => l.says), readyFromLog: sum((l) => l.readyFromLog), fits: sum((l) => l.fits), fitsOf: sum((l) => l.fitsOf),
      typingWaitMs: { n: waits.length, p50: med(waits), p90: p90(waits) },
      sendingMs: { n: sending.length, p50: med(sending), p90: p90(sending) },
    },
  }
}

// ── table ───────────────────────────────────────────────────────────────

const pct = (x) => (x == null ? '    -' : `${(100 * x).toFixed(1).padStart(5)}%`)
const iv = (c) => (c ? `[${(100 * c[0]).toFixed(1)}, ${(100 * c[1]).toFixed(1)}]` : '')

export function formatAnswerTable(p, title = '') {
  const R = p.rows, out = []
  const row = (label, r) => out.push(`${label.padEnd(50)}${pct(r.rate)}  ${`${r.k}/${r.n}`.padStart(9)}  ${iv(r.ci).padEnd(14)}${r.unknown ? `  unknown ${r.unknown}` : ''}`)
  out.push(`${title}`, `answer scorer v${p.scorer}: ${p.sessions} sessions, ${p.lines} player lines, ${p.scoredLines} need a reply (${p.exempt} crossed greetings left out${p.undelivered ? `, ${p.undelivered} lines never reached her` : ''}${p.unclearNeed ? `, ${p.unclearNeed} lines of unclear need not scored` : ''})`, '')
  out.push(`${''.padEnd(50)}  rate        k/n  95% by session`)
  out.push('HOW EACH LINE ENDED (adds up to 100%)')
  row('  answered in time (visible within 10 s)', R.inTime)
  row('  late (visible after 10 to 20 s)', R.late)
  row('  matching action only, no words in 20 s', R.actionOnly)
  row('  silent (nothing in 20 s)', R.silent)
  out.push(`    answer visible after: p50 ${p.answerMs.p50} ms, p90 ${p.answerMs.p90} ms (n ${p.answerMs.n})${p.silentLater ? `; ${p.silentLater} silent lines got an answer at 20-60 s` : ''}`)
  out.push('ON TOP OF THAT (a line can be in several)')
  row('  after the action, action had 10 s+ left', R.afterLong)
  row('    the same, or no words at all within 60 s', R.afterLongOrNever)
  row('  after an action that ended by itself', R.afterSelf)
  row('    the same, of all lines', R.afterSelfAll)
  row('  older line shown first (crossing)', R.crossing)
  row('    a whole older line, not the rest of one', R.crossingWhole)
  row('    busy question lines only', R.crossingBusy)
  row('  out of date, proven by the server', R.outOfDate)
  row('  may be out of date: action ended before shown', R.overtaken)
  row('  no answer of its own, a later line\'s fits both', R.shared)
  out.push('OPPOSITE FAILURES')
  if (R.brokenOff.n) row('  action cut within 15 s, line ordered nothing', R.brokenOff)
  else out.push('  action cut within 15 s, line ordered nothing      not measurable: no line here is safely not an order')
  row('  two answers to one line', R.twoAnswers)
  const pm = (label, x) => out.push(`${label.padEnd(50)}${x.rate == null ? '-' : x.rate.toFixed(2).padStart(6)}  ${`${x.k}/${x.minutes.toFixed(0)}m`.padStart(9)}  ${x.ci ? `[${x.ci[0].toFixed(2)}, ${x.ci[1].toFixed(2)}]` : ''}`)
  pm('  extra lines per minute (nobody\'s first answer)', p.extraPerMinute)
  pm('  all lines per minute', p.linesPerMinute)
  out.push('', 'WHERE THE WAIT WENT (median ms, then what if: arithmetic on the recorded times, not a rerun)')
  const cell = (s, n = 13) => String(s ?? '-').padStart(n)
  out.push(`${''.padEnd(24)}${cell('n', 5)}${[...PARTS, 'sending'].map((x) => cell(x === 'before' ? 'to request' : x === 'again' ? 'asked again' : x)).join('')}`)
  for (const [k, label] of [['late', 'late'], ['afterLong', 'after action (10 s+)'], ['afterSelf', 'after action (ended)'], ['crossing', 'older line first'], ['any', 'any of these']]) {
    const x = p.parts[k]
    if (!x.n) { out.push(`${label.padEnd(24)}${cell(0, 5)}`); continue }
    out.push(`${label.padEnd(24)}${cell(x.n, 5)}${PARTS.map((q) => cell(x.medianMs[q])).join('')}${cell(x.medianMs.sending ?? 'not logged')}`)
    out.push(`${'  biggest part'.padEnd(29)}${PARTS.map((q) => cell(x.biggest[q] ?? 0)).join('')}`)
    out.push(`${'  still bad without it'.padEnd(29)}${PARTS.map((q) => cell(`${x.left[q]}/${x.withParts}`)).join('')}`)
    out.push(`${'  still bad with only it'.padEnd(29)}${PARTS.map((q) => cell(`${x.alone[q]}/${x.withParts}`)).join('')}`)
  }
  const T = (o) => Object.entries(o).map(([a, b]) => `${a} ${b}`).join(', ') || 'none'
  out.push(`  asked again because: ${T(p.parts.any.why)}`)
  out.push(`  her older line, when he spoke: ${T(p.olderState)}`)
  out.push(`  the action ended during: ${T(p.endedDuring)}`)
  if (Object.keys(p.silentWhy).length) out.push(`  silent, her requests in the 20 s: ${T(p.silentWhy)}`)
  if (Object.keys(p.sharedWhy).length) out.push(`  answered only by a request after his next line, because the one before: ${T(p.sharedWhy)}`)
  if (Object.keys(p.stale).length) out.push(`  status answers against the server: ${T(p.stale)}`)
  if (p.brokenDanger || p.brokenResumed) out.push(`  cut actions: ${p.brokenDanger} left out for danger, ${p.brokenResumed} of the counted ones restarted at once`)
  const L = p.logs
  out.push('', 'HOW SURE')
  out.push(`  request start from: ${T(L.requestsFrom)}; her lines traced to one request: ${L.chats - L.untraced - L.ambiguous}/${L.chats} (${L.untraced} untraced, ${L.ambiguous} same words written twice)`)
  out.push(`  typing wait measured from the log on ${L.readyFromLog}/${L.says} lines (the rest computed from the formula): p50 ${L.typingWaitMs.p50} ms, p90 ${L.typingWaitMs.p90} ms`)
  out.push(`  measured wait equals the bot's typing formula within ${FORMULA_TOL_MS} ms: ${L.fits}/${L.fitsOf}`)
  out.push(`  sending: ${L.sendingMs.n ? `p50 ${L.sendingMs.p50} ms, p90 ${L.sendingMs.p90} ms (n ${L.sendingMs.n})` : 'not logged in these sessions'}${L.sessionsWithoutRaw ? `; ${L.sessionsWithoutRaw} sessions without a raw log: held lines not seen` : ''}`)
  return out.join('\n')
}

export { OUTCOMES }
