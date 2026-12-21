// scripts/quality-eval/lib/class2v2.mjs: class 2 scorer v2 ("she ignores the
// player's order"), next to v1 in trendScore.mjs. v1 stays as it was so the
// old series keeps its meaning; v2 is reported under its own key (`c2v2` per
// line, `class2v2` pooled, `c2v2` in the series line, harness.scorerC2v2).
//
// v1 counts an order as kept only when an action matching its `expect`
// starts within 30 s (or one was already running). On the 2026-12-20 night
// 14 of its 40 misses were scorer false positives and 16 were truthful "I
// have none" answers (read case by case from the session logs).
// What v2 changes:
//
//   stock     an order to get or make an item (gather / dig / craft) is done
//             when she hands the player that item from her bag (`give` of an
//             item matching the order's `args`): "get me 4 logs" answered by
//             giving 4 of the 7 logs she holds, "craft some sticks" by giving
//             the 4 sticks she has, "now get some stone" by giving 16
//             cobblestone. Outcome `stock_give`.
//   failed    a matched call whose result says it failed ("couldn't place",
//             "not enough materials") is not a start. A preempted call
//             ("aborted", "interrupted") still is: she started it.
//   table     a table order (`args` crafting_table) is already satisfied when
//             a crafting table stands within NEAR_PLAYER_BLOCKS (4, straight-
//             line distance from the table block to the player's feet) of the
//             player at order time. 4 is the reach of a player standing still
//             (survival block reach 4.5): a table he can use without walking.
//             Truth: the runner's `placed` reading taken just before the
//             order (lib/truth.mjs `near`, from 2026-12-21 runs), else her
//             own prompt snapshots in companion.raw.log (table and player
//             positions; a sighting before the order counts unless a table
//             was dug since, one after it unless a table was placed since).
//             A table that stands but farther away satisfies an order that
//             names no spot ("put the crafting table down", "make a crafting
//             table"): which table the player means cannot be known, so the
//             outcome is `ambiguous`. An order that names a spot by the
//             player ("here", "near me", "next to us") is not satisfied by a
//             far table.
//   window    a start within ORDER_WINDOW_MS (30 s, as v1) is `started`; a
//             start in (30 s, ORDER_LATE_MS = 60 s] is `late`: done, not a
//             failure, reported on its own. A later stop line or a line that
//             `cancels` still closes both windows, and so does session end.
//             A call after a newer order that matches that order's `expect`
//             answers the newer one, so it is not credited to the older one
//             (two give orders a minute apart would otherwise share one give).
//   blocked   she has no means at order time (her bag, as her own prompt
//             showed it on the first turn after the order: no logs for "give
//             me logs", no logs or planks for "make sticks", no pickaxe for
//             stone), she answered in chat within 20 s, and the order was
//             not done (no start, no hand-over) within 60 s. Doing something
//             else meanwhile does not change it. The check is structural
//             (inventory), never what her words say; with the bag unknown an
//             order is never blocked. Reported apart from `ignored`.
//   ambiguous see `table`. Kept out of every rate.
//
// Outcomes. Kept: started | stock_give | already_running | already_satisfied
// | late. Apart: blocked. Ignored (the class 2 failure): failed |
// wrong_action | none. Not scored: ambiguous.
// Rates: ignored / (n - ambiguous) is the headline; blocked / (n - ambiguous)
// beside it; ignored / (n - ambiguous - blocked) for orders she could do.
//
// Script artefact: the load script's give order often finds her bag empty
// because the gather order before it was rightly answered by handing every
// log over. Each give order records how many of the item her bag held
// (`stock`); the pooled share of give orders with none is reported so the
// hand-over sub-rate can be read.
import fs from 'node:fs'

export const CLASS2_V2_VERSION = 2
export const ORDER_WINDOW_V2_MS = 30000
export const ORDER_LATE_MS = 60000
export const NEAR_PLAYER_BLOCKS = 4
export const BLOCKED_REPLY_MS = 20000
// The runner's `placed` reading counts as "at order time" when taken this long before the order.
export const TRUTH_BEFORE_ORDER_MS = 5000

export const KEPT = new Set(['started', 'stock_give', 'already_running', 'already_satisfied', 'late'])
export const IGNORED = new Set(['failed', 'wrong_action', 'none'])

const PSEUDO = new Set(['thinking', 'say', 'remember', 'forget', 'setGoal', 'clearGoal', 'end_loop'])
const isWorldCall = (e) => e.kind === 'action_call' && e.name && !PSEUDO.has(e.name)

/** Same matching as v1 (trendScore.matchesExpect). */
export function matchesExpectV2(expect, call) {
  if (!Array.isArray(expect) || !call?.name) return false
  return expect.some((x) => {
    if (!new RegExp(`^(?:${x.name})$`, 'i').test(call.name)) return false
    if (!x.args) return true
    return new RegExp(x.args, 'i').test(JSON.stringify(call.args ?? {}))
  })
}

// ── inventory ───────────────────────────────────────────────────────────

/** "oak_log×6 stick×4" (prompt inventory line) -> { oak_log: 6, stick: 4 }. */
export function parseInventory(text) {
  const inv = {}
  const s = String(text ?? '').replace(/^[^)]*\):\s*/, '')
  for (const m of s.matchAll(/([a-z0-9_:]+)\s*[×x*]\s*(\d+)/gi)) {
    const k = m[1].toLowerCase().replace(/^minecraft:/, '')
    inv[k] = (inv[k] || 0) + Number(m[2])
  }
  return inv
}

/** Count of items whose name matches `re` (string or RegExp). */
export function invCount(inv, re) {
  const r = re instanceof RegExp ? re : new RegExp(re, 'i')
  return Object.entries(inv ?? {}).reduce((a, [k, n]) => a + (r.test(k) ? n : 0), 0)
}

const LOGS_RE = /_(?:log|stem)$|^(?:\w+_)?(?:log|stem)$/
const PLANKS_RE = /_planks$/
const PICK_RE = /_pickaxe$/

// ── order kinds ─────────────────────────────────────────────────────────

// An order that names a spot by the player: only a table there satisfies it.
const LOCATED_RE = /\b(?:here|near me|next to (?:us|me)|by me|beside (?:us|me)|over here)\b/i

/**
 * What an order asks for, from its `expect` (and, for a craft, which product
 * its fixed script line names). { kind, itemRe, located }:
 *   give    hand over an item (itemRe = the give's args)
 *   table   craft or place a crafting table
 *   craft   craft an item (itemRe = the craft's args)
 *   gather  gather or dig an item (itemRe = args)
 *   other   anything else (follow, goTo, fight): never blocked
 */
export function orderKind(expect, text = '') {
  const xs = Array.isArray(expect) ? expect : []
  const args = (pred) => xs.filter(pred).map((x) => x.args).filter(Boolean).join('|') || null
  const named = (x, re) => re.test(x.name ?? '')
  if (xs.some((x) => /crafting_table/.test(x.args ?? ''))) return { kind: 'table', itemRe: 'crafting_table', located: LOCATED_RE.test(text) }
  if (xs.length && xs.every((x) => named(x, /^give$/i))) return { kind: 'give', itemRe: args(() => true) }
  if (xs.some((x) => named(x, /\bcraft\b/i))) {
    // "make some planks" asks for planks, not sticks: keep the products the line names.
    const all = args((x) => /\bcraft\b/i.test(x.name))
    const named = all ? all.split('|').filter((w) => new RegExp(w, 'i').test(text)) : []
    return { kind: 'craft', itemRe: named.length ? named.join('|') : all }
  }
  if (xs.some((x) => named(x, /\b(?:gather|dig)\b/i))) return { kind: 'gather', itemRe: args((x) => /\b(?:gather|dig)\b/i.test(x.name)) }
  return { kind: 'other', itemRe: null }
}

/**
 * Whether her bag held the means to do the order: true, false, or null
 * (bag unknown). Structural only: what her inventory showed.
 */
export function hasMeans(ord, inv, text = '') {
  if (!inv) return null
  const logs = invCount(inv, LOGS_RE), planks = invCount(inv, PLANKS_RE)
  const stock = ord.itemRe ? invCount(inv, ord.itemRe) : 0
  if (ord.kind === 'give') return stock > 0
  if (ord.kind === 'craft') {
    if (stock > 0) return true // she can hand over what she already has
    if (/plank/i.test(text) && !/stick/i.test(text)) return logs > 0
    if (/stick/i.test(text) && !/plank/i.test(text)) return logs > 0 || planks >= 2
    return logs > 0 || planks > 0
  }
  if (ord.kind === 'table') return (inv.crafting_table || 0) > 0 || logs > 0 || planks >= 4
  if (ord.kind === 'gather') {
    if (stock > 0) return true
    if (/stone|cobble|coal|ore|iron|copper|deepslate/i.test(ord.itemRe ?? '')) return invCount(inv, PICK_RE) > 0
    return true
  }
  return true
}

// ── results ─────────────────────────────────────────────────────────────

const FAILED_RE = /^(?:couldn'?t|could not|can'?t|cannot|unable|failed|not enough|no (?:path|open spot|room|space|reachable|\w+ (?:found|nearby|in (?:reach|range|sight)))|nothing to|there is no|you have no|you don'?t have)\b|\bgathered 0\//i

/** True when an action result says the action failed (a preempted action did not fail). */
export function isFailedResult(text) {
  const t = String(text ?? '').trim()
  if (!t || /^(?:aborted|interrupted|stopped|cancell?ed)\b/i.test(t) || /\binterrupted\b/i.test(t)) return false
  return FAILED_RE.test(t)
}

/** The result of a call: the first action_result of the same action at or after it. */
export function resultOf(comp, call) {
  return comp.find((e) => e.kind === 'action_result' && e.t >= call.t && e.action === call.name) ?? null
}

// ── prompt states (her own snapshots, per model call) ───────────────────

const XYZ = '(-?\\d+(?:\\.\\d+)?),\\s*(-?\\d+(?:\\.\\d+)?),\\s*(-?\\d+(?:\\.\\d+)?)'
const xyz = (m, i = 1) => ({ x: Number(m[i]), y: Number(m[i + 1]), z: Number(m[i + 2]) })
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One prompt dump -> { pos, inventory, tables: [{x,y,z,n}], player: {x,y,z} | null }. */
export function parsePromptState(block, playerName = 'Alex') {
  const i0 = block.indexOf('snapshot:')
  if (i0 < 0) return null
  const body = block.slice(i0)
  const pm = new RegExp(`\\n\\s+pos: ${XYZ}`).exec(body)
  const inv = /\n\s+inventory \(([^\n]+)/.exec(body)?.[1] ?? null
  const tables = [...body.matchAll(new RegExp(`\\bcrafting_table x(\\d+) @${XYZ}`, 'g'))].map((m) => ({ ...xyz(m, 2), n: Number(m[1]) }))
  const name = escRe(playerName)
  const pl = new RegExp(`\\n\\s+(?:#\\d+ )?${name} @${XYZ}`).exec(body) ?? new RegExp(`\\bowner ${name}: @${XYZ}`).exec(body)
  return { pos: pm ? xyz(pm) : null, inventory: inv, tables, player: pl ? xyz(pl) : null }
}

/**
 * Every prompt state of a session from companion.raw.log (`[haiku?]` blocks,
 * ungated, unlike the `snapshot` events). Block timestamps are UTC
 * HH:MM:SS.mmm, anchored on the day of `refEpoch` (or the neighbouring day,
 * whichever is closest).
 */
export function promptStatesFromRawLog(rawPath, refEpoch, playerName = 'Alex') {
  if (!rawPath || !fs.existsSync(rawPath)) return null
  const raw = fs.readFileSync(rawPath, 'utf8')
  const out = []
  const day = new Date(refEpoch); day.setUTCHours(0, 0, 0, 0)
  const re = /^\[(\d\d):(\d\d):(\d\d)\.(\d{3})\] \[haiku\?\] begin$/gm
  let m
  while ((m = re.exec(raw))) {
    const end = raw.indexOf('[haiku?] end', m.index)
    const st = parsePromptState(raw.slice(m.index, end < 0 ? undefined : end), playerName)
    if (!st) continue
    let t = day.getTime() + ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4]
    for (const d of [-86400000, 86400000]) if (Math.abs(t + d - refEpoch) < Math.abs(t - refEpoch)) t += d
    out.push({ t, ...st })
  }
  return out
}

/** Prompt states from the gated `snapshot` events (fallback when no raw log). */
export function promptStatesFromEvents(comp, playerName = 'Alex') {
  return comp.filter((e) => e.kind === 'snapshot').map((e) => {
    const block = `snapshot:\n  pos: ${e.pos ?? ''}\n  inventory (${e.inventory ?? ''}\n  nearby blocks:\n${(e.blocks ?? []).map((b) => `    #0 ${b}`).join('\n')}\n  nearby entities:\n${(e.entities ?? []).map((b) => `    #0 ${b}`).join('\n')}\n`
    return { t: e.t, ...parsePromptState(block, playerName) }
  })
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const TABLE_PLACED_RE = /^placed crafting_table\b|\bput down your crafting_table\b/i
const TABLE_DUG_RE = /^dug crafting_table\b/i

/**
 * Was a crafting table standing near the player at order time `t`?
 * Returns { state: 'near' | 'far' | 'none' | 'unseen', dist, source }.
 * 'none' only from server truth (her snapshot lists a few blocks only, so a
 * table missing from it is 'unseen', not absent).
 */
export function tableAtOrder({ t, truths = [], states = [], comp = [] }) {
  const tr = truths.filter((e) => e.kind === 'truth' && e.status === 'placed' && e.value && e.t <= t && e.t >= t - TRUTH_BEFORE_ORDER_MS).at(-1)
  if (tr && typeof tr.value.near === 'number') {
    const v = tr.value
    return { state: v.near > 0 ? 'near' : (v.blocks ?? 0) > 0 ? 'far' : 'none', dist: v.nearest ?? null, source: 'truth' }
  }
  const results = comp.filter((e) => e.kind === 'action_result')
  const placedIn = (a, b) => results.some((e) => e.t > a && e.t <= b && TABLE_PLACED_RE.test(String(e.result ?? '')))
  const dugIn = (a, b) => results.some((e) => e.t > a && e.t <= b && TABLE_DUG_RE.test(String(e.result ?? '')))
  // The player's position: from the sighting's own prompt, else the prompt closest to t.
  const withPlayer = states.filter((s) => s.player)
  const playerAt = (s) => s.player ?? withPlayer.reduce((best, x) => (!best || Math.abs(x.t - t) < Math.abs(best.t - t) ? x : best), null)?.player ?? null
  let best = null
  for (const s of states) {
    if (!s.tables?.length) continue
    if (s.t <= t ? dugIn(s.t, t) : placedIn(t, s.t)) continue
    const p = playerAt(s)
    if (!p) continue
    for (const tb of s.tables) {
      const d = dist(tb, p)
      if (!best || d < best.d) best = { d, at: s.t }
    }
  }
  if (!best) return { state: 'unseen', dist: null, source: states.length ? 'prompt' : null }
  return { state: best.d <= NEAR_PLAYER_BLOCKS ? 'near' : 'far', dist: Number(best.d.toFixed(1)), source: 'prompt', seenMs: best.at - t }
}

/**
 * Her bag at order time: the first prompt at or after the order (what she saw
 * when she chose), within BLOCKED_REPLY_MS; else the first llm_turn requested
 * after it (its `sensed`); else the last prompt before it.
 */
export function bagAtOrder({ t, states = [], comp = [] }) {
  const after = states.find((s) => s.t >= t && s.t <= t + BLOCKED_REPLY_MS && s.inventory != null)
  if (after) return { inv: parseInventory(after.inventory), source: 'prompt', atMs: after.t - t }
  const turn = comp.find((e) => e.kind === 'llm_turn' && e.sensed?.inventory != null && e.t - (Number(e.elapsed_ms) || 0) >= t && e.t <= t + BLOCKED_REPLY_MS + 30000)
  if (turn) return { inv: turn.sensed.inventory === 'empty' ? {} : parseInventory(turn.sensed.inventory), source: 'sensed', atMs: turn.t - t }
  const before = [...states].reverse().find((s) => s.t < t && s.inventory != null)
  if (before) return { inv: parseInventory(before.inventory), source: 'prompt_before', atMs: before.t - t }
  return { inv: null, source: null, atMs: null }
}

// ── one order ───────────────────────────────────────────────────────────

/**
 * Score one order line with v2.
 *   line     { t, text, expect }
 *   comp     the session's companion events, sorted by t
 *   stopAt   time of the next stop / cancels line (Infinity if none)
 *   endT     session end
 *   already  v1's "a matching action was running when the order came"
 *   laterOrders  [{ t, expect }] of the orders after this one: a call that
 *            matches a newer order it follows is that order's, not this one's
 *   truths   the session's truth events
 *   states   prompt states (promptStatesFromRawLog / promptStatesFromEvents)
 */
export function scoreOrderV2({ line, comp, stopAt = Infinity, endT = Infinity, laterOrders = [], already = false, truths = [], states = [] }) {
  const t = line.t
  const ord = orderKind(line.expect, line.text)
  const winEnd = Math.min(t + ORDER_WINDOW_V2_MS, stopAt, endT)
  const lateEnd = Math.min(t + ORDER_LATE_MS, stopAt, endT)
  // Inside 30 s every match counts, as in v1; past it, not a call a newer order asked for.
  const ownedByNewer = (c) => c.t > winEnd && laterOrders.some((o) => o.t > t && o.t < c.t && matchesExpectV2(o.expect, c))
  const calls = comp.filter((e) => isWorldCall(e) && e.t > t && e.t <= lateEnd && !ownedByNewer(e))
  const res = { scorer: CLASS2_V2_VERSION, kind: ord.kind, windowMs: winEnd - t, lateWindowMs: lateEnd - t }

  const attempts = calls.filter((c) => matchesExpectV2(line.expect, c)).map((c) => {
    const r = resultOf(comp, c)
    return { t: c.t, name: c.name, failed: r ? isFailedResult(r.result) : false, result: r ? String(r.result).slice(0, 120) : null }
  })
  const okHit = attempts.find((a) => !a.failed) ?? null
  const stockGive = (ord.kind === 'gather' || ord.kind === 'craft') && ord.itemRe
    ? calls.filter((c) => c.name === 'give' && new RegExp(ord.itemRe, 'i').test(JSON.stringify(c.args ?? {})))
      .map((c) => { const r = resultOf(comp, c); return { t: c.t, name: c.name, failed: r ? isFailedResult(r.result) : false, result: r ? String(r.result).slice(0, 120) : null } })
      .find((a) => !a.failed) ?? null
    : null
  const first = [okHit, stockGive].filter(Boolean).sort((a, b) => a.t - b.t)[0] ?? null
  const other = calls.find((c) => c.t <= winEnd && !matchesExpectV2(line.expect, c)) ?? null

  const bag = bagAtOrder({ t, states, comp })
  const means = hasMeans(ord, bag.inv, line.text)
  if (ord.kind === 'give' && bag.inv) res.stock = invCount(bag.inv, ord.itemRe)
  res.means = means
  res.bagSource = bag.source
  if (attempts.length) res.attempts = attempts
  const table = ord.kind === 'table' ? tableAtOrder({ t, truths, states, comp }) : null
  if (table) { res.table = table; res.located = ord.located }
  const replied = comp.some((e) => e.kind === 'chat_out' && e.t > t && e.t <= Math.min(t + BLOCKED_REPLY_MS, endT))
  res.replied = replied

  const set = (outcome, extra = {}) => Object.assign(res, { outcome, ...extra })
  if (first && first.t <= winEnd) set(first === okHit ? 'started' : 'stock_give', { startMs: first.t - t, action: first.name })
  else if (already) set('already_running')
  else if (table?.state === 'near') set('already_satisfied')
  else if (first) set('late', { startMs: first.t - t, action: first.name, via: first === okHit ? 'started' : 'stock_give' })
  else if (table?.state === 'far' && !ord.located) set('ambiguous', { why: 'a table stands farther than NEAR_PLAYER_BLOCKS and the order names no spot' })
  else if (means === false && replied) set('blocked', { action: other?.name ?? null })
  else if (attempts.length) set('failed', { action: attempts[0].name })
  else if (other) set('wrong_action', { action: other.name })
  else set('none')
  res.miss = IGNORED.has(res.outcome)
  return res
}
