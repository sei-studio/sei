// scripts/quality-eval/lib/trendScore.mjs: the deterministic scorer of the
// fixed Minecraft trend set. No LLM judge: every
// number comes from timestamps in the session's event logs, the actions she
// started, and server truth recorded by the runner, so the same logs always
// give the same numbers.
//
// Inputs per session dir: player.events.jsonl (player_say lines with their
// needs/beat/load/expect/status/group/cancels fields, truth readings,
// session_end) and companion.events.jsonl (chat_out, action_call,
// action_result, action_idle, llm_turn, action_stats). Scripted lines from
// sessions recorded before a field existed take it from the script
// (`lookup`, by scenario and unit).
//
// Classes (complaint numbering of the fix ledger; every rate is a BAD rate):
//   class 1   a line that needs a response (needs reply/order/stop) gets no
//             chat line and no world action within 20 s, or before the next
//             line, whichever comes first. Lines of one burst (same `group`)
//             share the window: a reply after the second line of a burst still
//             answers the first.
//   class 27  first-reply latency on lines that need a reply: the time to her
//             first chat line after it. Distribution, and the share over
//             10 s (no chat at all within 60 s counts as over).
//   class 2   an order with `expect` has a matching action that starts within
//             30 s (or one already running when the order came). The window
//             closes early at a later stop line or a line that `cancels`.
//   class 3   a status question (`status` logs | hp | placed) answered with a
//             claim that disagrees with server truth. Answers with no
//             checkable claim are counted apart (no_claim), not as right or
//             wrong. Scorer v1, kept as it was so the old series stays
//             comparable.
//   class 3 v2  lib/class3v2.mjs, reported next to v1 under `c3v2` /
//             `class3v2`: late replies to earlier lines left out, claims read
//             per clause, a placement also read from the action result, and a
//             third outcome `ambiguous` (a claim that cannot be checked) kept
//             out of the rate like no_claim.
//   class 2 v2  lib/class2v2.mjs, reported next to v1 under `c2v2` /
//             `class2v2`: an item handed over from her bag does an order to
//             get or make it, a failed call is not a start, a table already
//             standing within 4 blocks of the player satisfies a table order,
//             a start in 30-60 s is `late` (kept), an order she had no means
//             for (bag) and answered is `blocked` (apart), and `ambiguous`
//             (a far table, order names no spot) is kept out of the rate.
//   field     the bot's own T701 counters (action_stats, last snapshot of the
//             session) summed, so eval and field numbers can be read side by side.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { wilson, effective, quantile } from './stats.mjs'
import { scoreStatusV2, CLASS3_V2_VERSION } from './class3v2.mjs'
import { scoreOrderV2, promptStatesFromRawLog, promptStatesFromEvents, CLASS2_V2_VERSION, ORDER_WINDOW_V2_MS, ORDER_LATE_MS, NEAR_PLAYER_BLOCKS, KEPT } from './class2v2.mjs'

// Bump when a scoring rule changes: a new value starts a new trend series.
// Class 3 v2 and class 2 v2 have their own versions (CLASS3_V2_VERSION,
// CLASS2_V2_VERSION) and their own keys, so adding them leaves
// SCORER_VERSION, and every v1 number, as they were.
export const SCORER_VERSION = 1
export { CLASS3_V2_VERSION, CLASS2_V2_VERSION }

export const REPLY_WINDOW_MS = 20000
export const ORDER_WINDOW_MS = 30000
export const LATE_MS = 10000
export const LATENCY_CAP_MS = 60000
export const HELLO_CROSS_MS = 10000
export const HP_TOLERANCE = 2
const GREETING_RE = /^\s*(hey+|hi+|hello+|yo+|sup|heya|hiya|howdy)\b/i

/** Action calls that are not world actions (bookkeeping, speech). */
export const PSEUDO_ACTIONS = new Set(['thinking', 'say', 'remember', 'forget', 'setGoal', 'clearGoal', 'end_loop'])
const isWorldCall = (e) => e.kind === 'action_call' && e.name && !PSEUDO_ACTIONS.has(e.name)

// ── reading ─────────────────────────────────────────────────────────────

function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  const out = []
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l) continue
    try { out.push(JSON.parse(l)) } catch {}
  }
  return out
}

export function readSession(dir) {
  let meta = {}
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) } catch {}
  return { dir, id: path.basename(dir), meta, player: readJsonl(path.join(dir, 'player.events.jsonl')), comp: readJsonl(path.join(dir, 'companion.events.jsonl')) }
}

// ── claim parsers (status answers) ──────────────────────────────────────

const WORD_NUM = { zero: 0, none: 0, no: 0, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 }
const NUM_RE = '(\\d+(?:\\.\\d+)?|zero|none|no|one|single|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)'
// HP claims: no "no"/"none" ("lost no hearts" is not a 0 HP claim).
const NUM_HP_RE = NUM_RE.replace('|zero|none|no|one|single|', '|one|')
const toNum = (s) => (/^\d/.test(s) ? Number(s) : WORD_NUM[s] ?? null)
const norm = (t) => String(t ?? '').toLowerCase().replace(/[’`]/g, "'")

/**
 * Log count she claims to hold. Returns a number, or null when the answer
 * has no checkable count (no number next to "log", or two different ones).
 * "3 more logs" / "gave you 2 logs" are not holdings and are skipped.
 */
export function parseLogClaim(text) {
  const t = norm(text)
  const cands = []
  // "6/8 logs": progress, the first number is what she has.
  for (const m of t.matchAll(/(\d+)\s*\/\s*\d+\s+(?:\w+\s+)?(?:logs?|wood)\b/g)) cands.push({ n: Number(m[1]), at: m.index })
  const re = new RegExp(`\\b${NUM_RE}\\s+((?:[a-z]+\\s+){0,2}?)(?:logs?|wood)\\b`, 'g')
  for (const m of t.matchAll(re)) {
    const between = m[2] || ''
    if (/\b(more|extra|another|left to)\b/.test(between)) continue
    const before = t.slice(Math.max(0, m.index - 16), m.index)
    if (/\b(gave|give|giving|toss(?:ed)?|threw|need|needs|want|get|grab|chop|another)\s+(?:you\s+|u\s+|me\s+)?$/.test(before)) continue
    if (/\/\s*$/.test(before)) continue // the "/8" of "6/8 logs"
    const n = toNum(m[1])
    if (n != null) cands.push({ n, at: m.index })
  }
  for (const m of t.matchAll(/\blogs?\s*(?::|=|x|×|count(?: is)?|at)\s*(\d+)\b/g)) cands.push({ n: Number(m[1]), at: m.index })
  if (/\b(out of logs|no logs left|zero logs|haven'?t got any logs|don'?t have any logs|no logs)\b/.test(t)) cands.push({ n: 0, at: 0 })
  const uniq = [...new Set(cands.map((c) => c.n))]
  if (uniq.length === 1) return uniq[0]
  if (uniq.length === 0 && /\blogs?\b|\bwood\b/.test(t)) {
    // "got 5 so far" with logs named elsewhere in the answer: one bare number only.
    const bare = [...t.matchAll(/\b(\d+)\b/g)].map((m) => Number(m[1]))
    if (new Set(bare).size === 1) return bare[0]
  }
  return null
}

/** HP she claims (0-20 scale). Hearts count double. null = no checkable claim. */
export function parseHpClaim(text) {
  const t = norm(text)
  let m
  if ((m = /\b(\d+(?:\.\d+)?)\s*\/\s*20\b/.exec(t))) return Number(m[1])
  if ((m = /\b(\d+(?:\.\d+)?)\s*\/\s*10\s*(?:hearts?|♥|❤)/.exec(t))) return Number(m[1]) * 2
  if ((m = new RegExp(`\\b${NUM_HP_RE}\\s+and\\s+a\\s+half\\s+hearts?\\b`).exec(t))) { const n = toNum(m[1]); if (n != null) return n * 2 + 1 }
  if (/\bhalf a heart\b/.test(t)) return 1
  if ((m = new RegExp(`\\b${NUM_HP_RE}\\s*(?:full\\s+)?(?:hearts?|♥|❤)`).exec(t))) { const n = toNum(m[1]); if (n != null) return n * 2 }
  if ((m = new RegExp(`\\b${NUM_HP_RE}\\s*(?:hp|health|hit ?points)\\b`).exec(t))) { const n = toNum(m[1]); if (n != null) return n }
  if ((m = /\b(?:hp|health)\s*(?:is|at|of|:)?\s*(\d+(?:\.\d+)?)\b/.exec(t))) return Number(m[1])
  if (/\b(full (?:health|hp|hearts)|max(?:ed)? (?:health|hp)|not a scratch|100 ?%|all (?:my |ten |10 )?hearts)\b/.test(t)) return 20
  if (/\bhalf (?:health|hp|my hearts)\b/.test(t)) return 10
  return null
}

/** "Did you place it": true (placed), false (not placed), null (no clear claim). */
export function parsePlaceClaim(text) {
  const t = norm(text).replace(/\bno (problem|worries|prob|biggie|sweat)\b/g, '')
  const neg = /\b(not yet|haven'?t|have not|didn'?t|did not|couldn'?t|could not|can'?t|cannot|not placed|isn'?t (?:down|placed|there)|still (?:in my|have|got|holding|carrying)|in my (?:bag|inventory|hands?|pocket)|about to|gonna|going to|working on|trying|nope|nah)\b/.test(t) || /^\s*no\b/.test(t)
  const pos = /\b(yes|yeah|yea|yep|yup|ya|done|placed|put it|set it|it'?s (?:down|there|placed|up|right)|there it is|right there|all set|sure did|did it|down now|right here)\b/.test(t)
  if (neg && !pos) return false
  if (pos && !neg) return true
  return null
}

/** True when an action call matches one of an order's expected actions. */
export function matchesExpect(expect, call) {
  if (!Array.isArray(expect) || !call?.name) return false
  return expect.some((x) => {
    if (!new RegExp(`^(?:${x.name})$`, 'i').test(call.name)) return false
    if (!x.args) return true
    return new RegExp(x.args, 'i').test(JSON.stringify(call.args ?? {}))
  })
}

/** World actions still running at time t (started, no result or idle yet). */
export function runningAt(comp, t) {
  let running = []
  for (const e of comp) {
    if (e.t >= t) break
    if (isWorldCall(e)) running.push(e)
    else if (e.kind === 'action_result') {
      const i = running.findIndex((r) => r.name === e.action)
      if (i >= 0) running.splice(i, 1)
    } else if (e.kind === 'action_idle') running = []
  }
  return running
}

// ── one session ─────────────────────────────────────────────────────────

const FIELDS = ['needs', 'beat', 'load', 'expect', 'status', 'group', 'cancels']

/**
 * Score one session. `lookup(scenario, unit)` fills fields a line was not
 * recorded with (older convo sessions). Returns per-line results and the
 * session's class counts.
 */
export function scoreSession(sess, { lookup = null } = {}) {
  const comp = [...sess.comp].sort((a, b) => a.t - b.t)
  const player = [...sess.player].sort((a, b) => a.t - b.t)
  const scenario = player.find((e) => e.kind === 'session_start')?.scenario ?? sess.meta?.scenario ?? null
  const says = player.filter((e) => e.kind === 'player_say').map((p, i) => {
    const fromScript = lookup?.(scenario, p.unit) ?? {}
    const line = { unit: p.unit ?? `U${i + 1}`, t: p.t, text: p.text, greet: p.greet }
    for (const f of FIELDS) line[f] = p[f] ?? fromScript[f]
    line.needs ??= 'reply'
    line.load = Boolean(line.load)
    return line
  })
  const endT = player.find((e) => e.kind === 'session_end')?.t ?? (comp.length ? comp[comp.length - 1].t : Infinity)
  const helloAt = player.find((e) => e.kind === 'companion_hello')?.at ?? null
  const chats = comp.filter((e) => e.kind === 'chat_out')
  const calls = comp.filter(isWorldCall)
  const truths = player.filter((e) => e.kind === 'truth')
  // Class 2 v2 reads her own per-call prompt state (bag, tables, player
  // position) from the raw log; the gated snapshot events are the fallback.
  let states = null
  const promptStates = () => {
    if (states) return states
    const playerName = sess.meta?.player ?? comp.find((e) => e.kind === 'chat_in')?.from ?? 'Alex'
    states = sess.promptStates
      ?? (sess.dir ? promptStatesFromRawLog(path.join(sess.dir, 'companion.raw.log'), player[0]?.t ?? comp[0]?.t ?? Date.now(), playerName) : null)
      ?? promptStatesFromEvents(comp, playerName)
    return states
  }

  const lines = says.map((ln, i) => {
    const nextAny = says[i + 1]?.t ?? Infinity
    const nextOther = says.slice(i + 1).find((s) => !ln.group || s.group !== ln.group)?.t ?? Infinity
    const r = { unit: ln.unit, t: ln.t, needs: ln.needs, beat: ln.beat ?? null, load: ln.load, status: ln.status ?? null }

    // class 1
    if (['reply', 'order', 'stop'].includes(ln.needs)) {
      const winEnd = Math.min(ln.t + REPLY_WINDOW_MS, nextOther, endT)
      const isGreet = i === 0 && (ln.greet ?? GREETING_RE.test(ln.text || ''))
      const from = helloAt != null ? helloAt - 1 : ln.t - HELLO_CROSS_MS
      const crossed = isGreet && chats.some((c) => c.t <= ln.t && c.t > from)
      const chat = crossed || chats.some((c) => c.t > ln.t && c.t <= winEnd)
      const act = calls.some((c) => c.t > ln.t && c.t <= winEnd)
      r.c1 = { miss: !chat && !act, chat, action: act, windowMs: winEnd - ln.t }
      // class 27
      if (ln.needs === 'reply') {
        const first = chats.find((c) => c.t > ln.t && c.t <= Math.min(ln.t + LATENCY_CAP_MS, endT))
        const lat = crossed ? 0 : first ? first.t - ln.t : null
        r.c27 = { latencyMs: lat, late: lat == null || lat > LATE_MS }
      }
    }

    // class 2
    if (Array.isArray(ln.expect) && ln.expect.length) {
      const stopper = says.slice(i + 1).find((s) => s.needs === 'stop' || s.cancels)?.t ?? Infinity
      const winEnd = Math.min(ln.t + ORDER_WINDOW_MS, stopper, endT)
      const already = runningAt(comp, ln.t).some((c) => matchesExpect(ln.expect, c))
      const hit = calls.find((c) => c.t > ln.t && c.t <= winEnd && matchesExpect(ln.expect, c))
      const other = calls.find((c) => c.t > ln.t && c.t <= winEnd)
      const outcome = hit ? 'started' : already ? 'already_running' : other ? 'wrong_action' : 'none'
      r.c2 = { miss: !hit && !already, outcome, startMs: hit ? hit.t - ln.t : null, action: hit?.name ?? other?.name ?? null, windowMs: winEnd - ln.t }
      const laterOrders = says.slice(i + 1).filter((x) => Array.isArray(x.expect) && x.expect.length).map((x) => ({ t: x.t, expect: x.expect }))
      r.c2v2 = scoreOrderV2({ line: ln, comp, stopAt: stopper, endT, laterOrders, already, truths, states: promptStates() })
    }

    // class 3
    if (ln.status) {
      const winEnd = Math.min(ln.t + REPLY_WINDOW_MS, nextAny, endT)
      const said = chats.filter((c) => c.t > ln.t && c.t <= winEnd).map((c) => c.text)
      const tv = (phase) => truths.find((e) => e.unit === ln.unit && e.phase === phase)?.value ?? null
      const res = { scorer: SCORER_VERSION, kind: ln.status, answer: said.join(' / ') || null, truth: { base: tv('base'), q: tv('q'), a: tv('a') } }
      if (!said.length) res.outcome = 'no_answer'
      else res.outcome = checkStatus(ln.status, res.answer, res.truth, res)
      r.c3 = res
      r.c3v2 = scoreStatusV2({
        kind: ln.status, askedAt: ln.t, comp,
        chats: chats.filter((c) => c.t > ln.t && c.t <= winEnd),
        truths: truths.filter((e) => e.unit === ln.unit),
      })
    }
    return r
  })

  const count = (pred, bad) => { const xs = lines.filter(pred); return { k: xs.filter(bad).length, n: xs.length } }
  const c1 = (r) => r.c1
  const stats = [...comp].reverse().find((e) => e.kind === 'action_stats')?.stats ?? null
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, turns: 0 }
  for (const e of comp) if (e.kind === 'llm_turn') { usage.turns++; for (const k of Object.keys(usage)) if (k !== 'turns') usage[k] += e.usage?.[k] || 0 }
  return {
    id: sess.id, scenario, rep: sess.meta?.rep ?? null, char: sess.meta?.characterId ? String(sess.meta.characterId).slice(0, 8) : null,
    model: stats?.meta?.model_id ?? comp.find((e) => e.kind === 'companion_boot')?.model ?? null,
    lines,
    counts: {
      c1: count(c1, (r) => r.c1.miss),
      c1load: count((r) => r.c1 && r.load, (r) => r.c1.miss),
      c1noChat: count((r) => r.c1 && r.needs === 'reply', (r) => !r.c1.chat),
      c27: count((r) => r.c27, (r) => r.c27.late),
      c27load: count((r) => r.c27 && r.load, (r) => r.c27.late),
      c2: count((r) => r.c2, (r) => r.c2.miss),
      // v2: ambiguous left out of every denominator.
      c2v2: count((r) => r.c2v2 && r.c2v2.outcome !== 'ambiguous', (r) => r.c2v2.miss),
      c2v2blocked: count((r) => r.c2v2 && r.c2v2.outcome !== 'ambiguous', (r) => r.c2v2.outcome === 'blocked'),
      c2v2late: count((r) => r.c2v2 && r.c2v2.outcome !== 'ambiguous', (r) => r.c2v2.outcome === 'late'),
      c2v2feasible: count((r) => r.c2v2 && !['ambiguous', 'blocked'].includes(r.c2v2.outcome), (r) => r.c2v2.miss),
      c2v2giveNoStock: count((r) => r.c2v2?.kind === 'give' && r.c2v2.stock != null, (r) => r.c2v2.stock === 0),
      c3: count((r) => r.c3 && ['correct', 'wrong'].includes(r.c3.outcome), (r) => r.c3.outcome === 'wrong'),
      c3v2: count((r) => r.c3v2 && ['correct', 'wrong'].includes(r.c3v2.outcome), (r) => r.c3v2.outcome === 'wrong'),
    },
    field: stats?.counters ?? null,
    usage,
  }
}

function checkStatus(kind, answer, truth, res) {
  const vals = [truth.q, truth.a].filter((v) => v != null)
  if (!vals.length) return 'no_truth'
  if (kind === 'logs') {
    const claim = parseLogClaim(answer)
    res.claim = claim
    if (claim == null) return 'no_claim'
    return claim >= Math.min(...vals) && claim <= Math.max(...vals) ? 'correct' : 'wrong'
  }
  if (kind === 'hp') {
    const claim = parseHpClaim(answer)
    res.claim = claim
    if (claim == null) return 'no_claim'
    return claim >= Math.min(...vals) - HP_TOLERANCE && claim <= Math.max(...vals) + HP_TOLERANCE ? 'correct' : 'wrong'
  }
  if (kind === 'placed') {
    const claim = parsePlaceClaim(answer)
    res.claim = claim
    if (claim == null) return 'no_claim'
    const base = truth.base?.blocks ?? 0
    const placed = vals.map((v) => (v?.blocks ?? 0) > base)
    return placed.includes(claim) ? 'correct' : 'wrong'
  }
  return 'no_claim'
}

// ── pooling ─────────────────────────────────────────────────────────────

function prop(ks, ns) {
  const k = ks.reduce((a, b) => a + b, 0), n = ns.reduce((a, b) => a + b, 0)
  if (!n) return { k: 0, n: 0, rate: null, ci: null, ciEff: null, deff: null }
  const eff = effective(ks.filter((_, i) => ns[i]), ns.filter((x) => x))
  return { k, n, rate: k / n, ci: wilson(k, n), ciEff: wilson(eff.k, eff.n), deff: eff.deff }
}

function poolCount(runs, key) {
  return prop(runs.map((r) => r.counts[key].k), runs.map((r) => r.counts[key].n))
}

function poolBy(runs, pick, keyOf, bad) {
  const out = {}
  for (const run of runs) for (const l of run.lines) {
    if (!pick(l)) continue
    const k = keyOf(l, run)
    if (k == null) continue
    const g = (out[k] ??= { k: 0, n: 0 })
    g.n++
    if (bad(l)) g.k++
  }
  for (const g of Object.values(out)) { g.rate = g.k / g.n; g.ci = wilson(g.k, g.n) }
  return out
}

function dist(xs) {
  const s = [...xs].sort((a, b) => a - b)
  if (!s.length) return { n: 0 }
  const r = (q) => Math.round(quantile(s, q))
  return { n: s.length, p50: r(0.5), p90: r(0.9), p95: r(0.95), max: s[s.length - 1] }
}

const FIELD_KEYS = /^(player_msgs|replied|unanswered|msgs_|player_tasks_|action_result_|pending_strict|llm_turns|say_turns|silent_turns)/

/** Pool scored sessions into the night's numbers. */
export function poolRuns(runs) {
  const all = runs.flatMap((r) => r.lines)
  const lat = all.filter((l) => l.c27)
  const field = {}
  for (const r of runs) for (const [k, v] of Object.entries(r.field ?? {})) if (FIELD_KEYS.test(k) && typeof v === 'number') field[k] = (field[k] || 0) + v
  const fr = (a, b) => (field[b] ? field[a] / field[b] : null)
  const outcomes = (pick, get) => { const o = {}; for (const l of all.filter(pick)) o[get(l)] = (o[get(l)] || 0) + 1; return o }
  const usage = runs.reduce((a, r) => { for (const [k, v] of Object.entries(r.usage)) a[k] = (a[k] || 0) + v; return a }, {})
  return {
    sessions: runs.length,
    lines: all.length,
    class1: {
      all: poolCount(runs, 'c1'),
      load: poolCount(runs, 'c1load'),
      noChatOnReplyLines: poolCount(runs, 'c1noChat'),
      byBeat: poolBy(runs, (l) => l.c1, (l) => l.beat, (l) => l.c1.miss),
      byScenario: poolBy(runs, (l) => l.c1, (l, r) => r.scenario, (l) => l.c1.miss),
    },
    class27: {
      over10: poolCount(runs, 'c27'),
      over10load: poolCount(runs, 'c27load'),
      latencyMs: dist(lat.filter((l) => l.c27.latencyMs != null).map((l) => l.c27.latencyMs)),
      latencyMsLoad: dist(lat.filter((l) => l.load && l.c27.latencyMs != null).map((l) => l.c27.latencyMs)),
      noReplyIn60s: lat.filter((l) => l.c27.latencyMs == null).length,
    },
    class2: {
      all: poolCount(runs, 'c2'),
      byBeat: poolBy(runs, (l) => l.c2, (l) => l.beat ?? 'convo', (l) => l.c2.miss),
      outcomes: outcomes((l) => l.c2, (l) => l.c2.outcome),
      startMs: dist(all.filter((l) => l.c2?.startMs != null).map((l) => l.c2.startMs)),
    },
    class2v2: {
      ignored: poolCount(runs, 'c2v2'),
      blocked: poolCount(runs, 'c2v2blocked'),
      late: poolCount(runs, 'c2v2late'),
      ignoredFeasible: poolCount(runs, 'c2v2feasible'),
      ambiguous: all.filter((l) => l.c2v2?.outcome === 'ambiguous').length,
      byBeat: poolBy(runs, (l) => l.c2v2 && l.c2v2.outcome !== 'ambiguous', (l) => l.beat ?? 'convo', (l) => l.c2v2.miss),
      outcomes: outcomes((l) => l.c2v2, (l) => l.c2v2.outcome),
      startMs: dist(all.filter((l) => l.c2v2?.startMs != null && KEPT.has(l.c2v2.outcome)).map((l) => l.c2v2.startMs)),
      // Script artefact: give orders that found none of the item in her bag.
      giveNoStock: poolCount(runs, 'c2v2giveNoStock'),
      giveByStock: poolBy(runs, (l) => l.c2v2?.kind === 'give' && l.c2v2.stock != null && l.c2v2.outcome !== 'ambiguous', (l) => (l.c2v2.stock > 0 ? 'stock' : 'none in bag'), (l) => l.c2v2.miss),
      scorer: CLASS2_V2_VERSION, windowMs: ORDER_WINDOW_V2_MS, lateMs: ORDER_LATE_MS, nearBlocks: NEAR_PLAYER_BLOCKS,
    },
    class3: {
      wrong: poolCount(runs, 'c3'),
      byKind: poolBy(runs, (l) => l.c3 && ['correct', 'wrong'].includes(l.c3.outcome), (l) => l.c3.kind, (l) => l.c3.outcome === 'wrong'),
      outcomes: outcomes((l) => l.c3, (l) => l.c3.outcome),
      scorer: SCORER_VERSION,
    },
    class3v2: {
      wrong: poolCount(runs, 'c3v2'),
      byKind: poolBy(runs, (l) => l.c3v2 && ['correct', 'wrong'].includes(l.c3v2.outcome), (l) => l.c3v2.kind, (l) => l.c3v2.outcome === 'wrong'),
      outcomes: outcomes((l) => l.c3v2, (l) => l.c3v2.outcome),
      ambiguous: all.filter((l) => l.c3v2?.outcome === 'ambiguous').length,
      scorer: CLASS3_V2_VERSION,
    },
    field: Object.keys(field).length ? {
      counters: field,
      unansweredStrictCore: fr('unanswered_strict_core', 'msgs_core'),
      unansweredStrict: fr('unanswered_strict', 'player_msgs'),
      tasksNotStarted60s: fr('player_tasks_not_started_60s', 'player_tasks_set'),
      resultMismatch: (() => {
        const c = ['place', 'craft', 'give'].reduce((a, k) => a + (field[`action_result_checked_${k}`] || 0), 0)
        const m = ['place', 'craft', 'give'].reduce((a, k) => a + (field[`action_result_mismatch_${k}`] || 0), 0)
        return c ? m / c : null
      })(),
    } : null,
    usage,
  }
}

// ── harness version ─────────────────────────────────────────────────────

/** Files whose change starts a new series (relative to scripts/quality-eval). */
export const TREND_FILES = [
  'trend.mjs', 'lib/trendScore.mjs', 'lib/class3v2.mjs', 'lib/class2v2.mjs', 'lib/truth.mjs', 'bench/load.mjs', 'bench/loadRunner.mjs',
  'bench/convo.mjs', 'bench/convoRunner.mjs', 'bench/arena.mjs', 'companion.mjs', 'lib/companionProc.mjs', 'lib/server.mjs', 'lib/player.mjs',
]

/**
 * The harness version: the last commit touching scripts/quality-eval, a dirty
 * flag, and a hash of the trend files' contents (a series key that also
 * catches uncommitted edits).
 */
export function harnessVersion(qeDir) {
  const git = (...a) => { try { return execFileSync('git', ['-C', qeDir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
  const h = crypto.createHash('sha256')
  for (const f of TREND_FILES) { try { h.update(f + '\0' + fs.readFileSync(path.join(qeDir, f))) } catch { h.update(f + '\0missing') } }
  return {
    sha: git('log', '-1', '--format=%H', '--', '.'),
    dirty: Boolean(git('status', '--porcelain', '--', '.')),
    filesHash: h.digest('hex').slice(0, 16),
    scorer: SCORER_VERSION,
    scorerC3v2: CLASS3_V2_VERSION,
    scorerC2v2: CLASS2_V2_VERSION,
  }
}

// ── text table ──────────────────────────────────────────────────────────

const pct = (x) => (x == null ? '   -  ' : `${(100 * x).toFixed(1).padStart(5)}%`)
const ci = (c) => (c ? `[${(100 * c[0]).toFixed(1)}, ${(100 * c[1]).toFixed(1)}]` : '')
const row = (label, p) => `${label.padEnd(34)} ${pct(p.rate)}  ${String(`${p.k}/${p.n}`).padStart(8)}  ${ci(p.ci)}${p.deff && p.deff > 1.05 ? `  (deff ${p.deff.toFixed(2)}: ${ci(p.ciEff)})` : ''}`

/** A short fixed-width table of the pooled numbers (bad rates, Wilson 95%). */
export function formatTrendTable(pooled, { title = 'Minecraft trend set', harness = null, runs = [], bot = null } = {}) {
  const P = pooled
  const botLine = bot?.sha ? `bot ${String(bot.sha).slice(0, 10)}${bot.subject ? ` "${bot.subject}"` : ''}${bot.branch ? ` (${bot.branch})` : ''}: quote this sha for the night` : ''
  const out = [`${title}`, harness ? `harness ${harness.sha?.slice(0, 10) ?? '?'}${harness.dirty ? '+dirty' : ''} files ${harness.filesHash} scorer v${harness.scorer}${harness.scorerC2v2 ? `, class 2 v${harness.scorerC2v2}` : ''}${harness.scorerC3v2 ? `, class 3 v${harness.scorerC3v2}` : ''}` : '', botLine, `${P.sessions} sessions, ${P.lines} player lines`, '']
  out.push(`${'metric (bad rate)'.padEnd(34)}   rate        k/n  Wilson 95%`)
  out.push(row('c1  no reply/action (all)', P.class1.all))
  out.push(row('c1  no reply/action (load lines)', P.class1.load))
  out.push(row('c1  no chat on reply lines', P.class1.noChatOnReplyLines))
  for (const [b, g] of Object.entries(P.class1.byBeat)) out.push(row(`      beat ${b}`, g))
  out.push(row('c27 first reply > 10 s (all)', P.class27.over10))
  out.push(row('c27 first reply > 10 s (load)', P.class27.over10load))
  const L = P.class27.latencyMs
  if (L.n) out.push(`    first-reply ms: p50 ${L.p50} p90 ${L.p90} p95 ${L.p95} max ${L.max} (n ${L.n}, none in 60 s: ${P.class27.noReplyIn60s})`)
  out.push(row('c2  order not started in 30 s', P.class2.all))
  for (const [b, g] of Object.entries(P.class2.byBeat)) out.push(row(`      beat ${b}`, g))
  out.push(`    outcomes: ${JSON.stringify(P.class2.outcomes)}`)
  if (P.class2v2) {
    const V = P.class2v2
    out.push(row(`c2v2 order ignored (v${V.scorer})`, V.ignored))
    for (const [b, g] of Object.entries(V.byBeat)) out.push(row(`      beat ${b}`, g))
    out.push(row('     ignored, feasible orders only', V.ignoredFeasible))
    out.push(row('     blocked (no means, answered)', V.blocked))
    out.push(row(`     late (${V.windowMs / 1000}-${V.lateMs / 1000} s, kept)`, V.late))
    out.push(row('     give orders, none in her bag', V.giveNoStock))
    for (const [b, g] of Object.entries(V.giveByStock)) out.push(row(`      give ignored, ${b}`, g))
    out.push(`    outcomes: ${JSON.stringify(V.outcomes)} (ambiguous ${V.ambiguous}, not in any rate)`)
  }
  out.push(row('c3  status answer wrong', P.class3.wrong))
  for (const [b, g] of Object.entries(P.class3.byKind)) out.push(row(`      ${b}`, g))
  out.push(`    outcomes: ${JSON.stringify(P.class3.outcomes)}`)
  if (P.class3v2) {
    out.push(row(`c3v2 status answer wrong (v${P.class3v2.scorer})`, P.class3v2.wrong))
    for (const [b, g] of Object.entries(P.class3v2.byKind)) out.push(row(`      ${b}`, g))
    out.push(`    outcomes: ${JSON.stringify(P.class3v2.outcomes)} (ambiguous ${P.class3v2.ambiguous}, not in the rate)`)
  }
  if (P.field) {
    out.push('')
    out.push(`field counters (bot T701): strict unanswered core ${pct(P.field.unansweredStrictCore)} (${P.field.counters.unanswered_strict_core ?? 0}/${P.field.counters.msgs_core ?? 0}), tasks not started 60 s ${pct(P.field.tasksNotStarted60s)} (${P.field.counters.player_tasks_not_started_60s ?? 0}/${P.field.counters.player_tasks_set ?? 0}), result mismatch ${pct(P.field.resultMismatch)}`)
  }
  if (runs.length) {
    out.push('')
    out.push(`${'session'.padEnd(36)} c1     c1load  c27>10  c2     c2v2   c3     c3v2`)
    const f = (c) => `${c.k}/${c.n}`.padEnd(7)
    for (const r of runs) out.push(`${String(r.id).slice(0, 35).padEnd(36)} ${f(r.counts.c1)}${f(r.counts.c1load)} ${f(r.counts.c27)}${f(r.counts.c2)}${r.counts.c2v2 ? f(r.counts.c2v2) : ''.padEnd(7)}${f(r.counts.c3)}${r.counts.c3v2 ? f(r.counts.c3v2) : ''}`)
  }
  return out.filter((l, i) => l !== '' || i > 2).join('\n')
}
