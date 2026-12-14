// src/bot/adapter/minecraft/behaviors/unreachable.js
//
// 261015 quality pass 10: a short memory of block targets the body could not
// reach, so a retry picks a different block instead of the same one.
//
// Before this, nothing remembered a failed target across actions. `find`
// returns the nearest matching block, the walk to it fails, and the next
// `find` returns the very same block (cliff log: 3 finds, 3 identical answers,
// 3 "out of range"). The 261015 errands eval did the same with a log after she
// got stuck in a hole: every find said 186,71,6.
//
// Entries are per bot (stored on the bot object, so a fresh session or a
// reconnect starts clean) and expire after a few minutes, because the world
// changes: the player bridges a gap, she picks up blocks to pillar with.
// A noted block also covers its close neighbours, because the next-nearest
// match is usually the log above it on the same trunk or the next ore in the
// same buried vein, which fails the same way.

import { Vec3 } from 'vec3'
import { JUNK_SCAFFOLD } from './pathfind.js'

export const UNREACHABLE_TTL_MS = 3 * 60 * 1000
// Neighbourhood a note covers: the rest of the same trunk (the logs above a
// log she could not reach are higher still) and the ores touching it. Kept
// small, so one stone block she could not reach does not rule out a quarry.
const COVER_H = 1
const COVER_UP = 5
const COVER_DOWN = 1
const MAX_ENTRIES = 64

function store(bot) {
  if (!bot) return null
  if (!Array.isArray(bot._seiUnreachable)) bot._seiUnreachable = []
  // 261016 review: coordinates mean nothing after a death or a portal. A
  // respawn (death, or a dimension change: mineflayer emits 'respawn' for
  // both) clears the memory.
  if (!bot._seiUnreachableHooked && typeof bot.on === 'function') {
    bot._seiUnreachableHooked = true
    try { bot.on('respawn', () => clearUnreachable(bot)) } catch {}
    // 261214 (pass 84): blocks she breaks herself do not lapse a note
    // (worldPrint): a gather digging the rest of a vein is not the way
    // opening up.
    try { bot.on('diggingCompleted', (b) => noteOwnDig(bot, b?.position)) } catch {}
  }
  return bot._seiUnreachable
}

const dimensionOf = (bot) => bot?.game?.dimension ?? null

function prune(list, now) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].until <= now) list.splice(i, 1)
  }
}

/**
 * Remember that the block at `pos` could not be reached.
 * @param {object} bot
 * @param {{x:number,y:number,z:number}} pos
 * @param {string} [why] short reason, for the find note
 * @param {number} [now]
 */
export function noteUnreachable(bot, pos, why = '', now = Date.now(), detail = '') {
  const list = store(bot)
  if (!list || !pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return
  prune(list, now)
  const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z)
  const dim = dimensionOf(bot)
  const same = list.find((e) => e.x === x && e.y === y && e.z === z && e.dim === dim)
  if (same) {
    same.until = now + UNREACHABLE_TTL_MS
    same.why = why || same.why
    same.detail = detail || same.detail
    same.tries = (same.tries ?? 1) + 1
    same.last = now
    same.fromD = distFromHer(bot, same)
    // It failed again after open ground let it through: no second pass.
    if (same.openPass) same.openFailed = true
    Object.assign(same, situationOf(bot, same))
    same._chk = null
    return
  }
  const e = { x, y, z, dim, why, detail, tries: 1, first: now, last: now, until: now + UNREACHABLE_TTL_MS, fromD: distFromHer(bot, { x, y, z }) }
  Object.assign(e, situationOf(bot, e))
  list.push(e)
  if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES)
}

/** The note covering `pos` (a noted block or close to one: same trunk /
 * vein), or null. */
export function unreachableEntry(bot, pos, now = Date.now()) {
  const list = bot?._seiUnreachable
  if (!Array.isArray(list) || !list.length || !pos) return null
  prune(list, now)
  const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z)
  // Also by dimension, in case a respawn event was missed.
  const dim = dimensionOf(bot)
  // 261214 (quality pass 83): a note stops counting once she has come much
  // closer to the noted block than she was when it failed (see also
  // inDigReach, which blockPick applies).
  // 261214 (quality pass 84): and once the situation it failed in has
  // changed (lapsedWhy).
  return [...list].find((e) => e.dim === dim && Math.abs(e.x - x) <= COVER_H && Math.abs(e.z - z) <= COVER_H &&
    y - e.y <= COVER_UP && e.y - y <= COVER_DOWN && !cameCloser(bot, e) && !lapsed(bot, list, e)) ?? null
}

// ── 261214 (quality pass 84): notes lapse when the situation changed ──────
// Neutral QA 12-14: a target that became reachable was refused 14 of 14
// times for the rest of the 3 minutes: the cage around it removed (dig, goTo
// and gather refused at 8, 4.6, 3.5 and 2.5 m), 24 cobblestone given to
// pillar with, a ramp built up to a high log. A note now stops counting when
//  - the blocks between where she stood when it failed and the target
//    changed (worldPrint: solid blocks only, so flowing water or a plant
//    does not count; a box of at most PRINT_MAX_CELLS),
//  - she now carries PLACEABLE_GAIN more scaffold blocks (JUNK_SCAFFOLD)
//    than when it failed, or
//  - she stands on open ground within OPEN_WALK_M of it, level with it,
//    with a clear walk there, from somewhere else than where it failed
//    (once per note: if it fails again from there, it holds).
// A target that is still unreachable fails again on the next try and is
// noted afresh, so each change buys one more try, not a loop.
const PRINT_MAX_CELLS = 6000
const PLACEABLE_GAIN = 4
const OPEN_WALK_M = 8
const OPEN_MOVED_M = 2
// A check reads up to PRINT_MAX_CELLS blocks, and find scores dozens of
// candidates against the same notes in one go: the answer is kept for the
// rest of that synchronous run (the world only changes between events).
let runTick = 0
let tickQueued = false
function currentTick() {
  if (!tickQueued) {
    tickQueued = true
    setImmediate(() => { tickQueued = false; runTick++ })
  }
  return runTick
}

function scaffoldCount(bot) {
  let n = 0
  try {
    for (const it of bot?.inventory?.items?.() ?? []) if (JUNK_SCAFFOLD.includes(it?.name)) n += it.count ?? 0
  } catch { return null }
  return n
}

/** What the note keeps about the situation it was made in. */
function situationOf(bot, e) {
  const me = bot?.entity?.position
  const from = me && [me.x, me.y, me.z].every(Number.isFinite) ? { x: me.x, y: me.y, z: me.z } : null
  const box = from ? printBox(from, e) : null
  const at = Date.now()
  return { from, box, printAt: at, print: box ? worldPrint(bot, box, at) : null, blocks: scaffoldCount(bot), openPass: false }
}

const OWN_DIG_MAX = 512
function noteOwnDig(bot, pos) {
  if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return
  if (!(bot._seiOwnDigs instanceof Map)) bot._seiOwnDigs = new Map()
  const m = bot._seiOwnDigs
  const k = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`
  m.delete(k)
  m.set(k, Date.now())
  if (m.size > OWN_DIG_MAX) m.delete(m.keys().next().value)
}

function printBox(from, e) {
  const fx = Math.floor(from.x), fy = Math.floor(from.y), fz = Math.floor(from.z)
  const box = {
    x0: Math.min(fx, e.x) - 1, x1: Math.max(fx, e.x) + 1,
    y0: Math.min(fy, e.y) - 1, y1: Math.max(fy + 1, e.y) + 1,
    z0: Math.min(fz, e.z) - 1, z1: Math.max(fz, e.z) + 1,
  }
  const cells = (box.x1 - box.x0 + 1) * (box.y1 - box.y0 + 1) * (box.z1 - box.z0 + 1)
  return cells <= PRINT_MAX_CELLS ? box : null
}

/**
 * A hash of which cells in the box are solid (null when it cannot be read).
 * Solid or not only: water flowing or a block turning into another does not
 * change a way. A cell she dug herself after `since` counts as still solid.
 */
function worldPrint(bot, box, since) {
  if (typeof bot?.blockAt !== 'function') return null
  const own = bot._seiOwnDigs instanceof Map && bot._seiOwnDigs.size ? bot._seiOwnDigs : null
  // The state id and the registry's block table when the world offers them
  // (no Block object per cell), else blockAt.
  const byState = typeof bot.world?.getBlockStateId === 'function' ? bot.registry?.blocksByStateId : null
  let h = 0x811c9dc5
  const v = new Vec3(0, 0, 0)
  try {
    for (let x = box.x0; x <= box.x1; x++) for (let y = box.y0; y <= box.y1; y++) for (let z = box.z0; z <= box.z1; z++) {
      v.x = x; v.y = y; v.z = z
      const b = byState ? byState[bot.world.getBlockStateId(v)] : bot.blockAt(v)
      let key = !b ? 2 : (b.boundingBox === 'block' ? 1 : 0)
      if (key === 0 && own) {
        const t = own.get(`${x},${y},${z}`)
        if (t != null && t >= since) key = 1
      }
      h ^= key; h = Math.imul(h, 0x01000193)
    }
  } catch { return null }
  return h >>> 0
}

const solidAt = (bot, x, y, z) => {
  const b = bot.blockAt(new Vec3(x, y, z))
  return !!b && b.boundingBox === 'block'
}
const clearAt = (bot, x, y, z) => {
  const b = bot.blockAt(new Vec3(x, y, z))
  return !!b && b.boundingBox === 'empty' && b.name !== 'water' && b.name !== 'lava' && b.name !== 'fire'
}

/**
 * She stands on open ground level with the noted block, within OPEN_WALK_M,
 * and every cell on the straight line there has a floor and room to walk.
 */
function openWalkTo(bot, e) {
  const me = bot?.entity?.position
  if (!me || ![me.x, me.y, me.z].every(Number.isFinite) || typeof bot.blockAt !== 'function') return false
  if (bot.entity.onGround === false) return false
  const feet = Math.floor(me.y + 0.01)
  if (e.y < feet - 1 || e.y > feet + 1) return false
  const tx = e.x + 0.5, tz = e.z + 0.5
  const dist = Math.hypot(tx - me.x, tz - me.z)
  if (dist > OPEN_WALK_M) return false
  try {
    const steps = Math.ceil(dist / 0.4)
    for (let i = 0; i <= steps; i++) {
      const px = me.x + ((tx - me.x) * i) / Math.max(1, steps)
      const pz = me.z + ((tz - me.z) * i) / Math.max(1, steps)
      const cx = Math.floor(px), cz = Math.floor(pz)
      if (cx === e.x && cz === e.z) break
      if (!solidAt(bot, cx, feet - 1, cz) || !clearAt(bot, cx, feet, cz) || !clearAt(bot, cx, feet + 1, cz)) return false
    }
  } catch { return false }
  return true
}

/** Why the note `e` no longer counts, or null. */
export function lapsedWhy(bot, e) {
  if (e.print != null && e.box) {
    const now = worldPrint(bot, e.box, e.printAt)
    if (now != null && now !== e.print) return 'blocks changed'
  }
  if (Number.isFinite(e.blocks)) {
    const n = scaffoldCount(bot)
    if (n != null && n >= e.blocks + PLACEABLE_GAIN) return 'more blocks'
  }
  if (!e.openFailed && e.from) {
    const me = bot?.entity?.position
    const moved = me ? Math.hypot(me.x - e.from.x, me.z - e.from.z) : 0
    if (moved >= OPEN_MOVED_M && openWalkTo(bot, e)) return 'open ground'
  }
  return null
}

// A lapsed note is dropped (blocks or inventory changed: the next failure
// notes it afresh) or let through once (open ground: openPass).
function lapsed(bot, list, e) {
  const tick = currentTick()
  if (e._chk && e._chk.tick === tick) return e._chk.val
  const why = lapsedWhy(bot, e)
  let val = false
  if (why === 'open ground') {
    e.openPass = true
    val = true
  } else if (why) {
    const i = list.indexOf(e)
    if (i >= 0) list.splice(i, 1)
    val = true
  }
  e._chk = { tick, val }
  return val
}

// Eyes to block center within this: in dig reach without a step (dig.js
// DIG_REACH). And how much closer she must be than at the failure for a note
// to stop counting.
const IN_REACH_M = 4.5
const CLOSER_M = 6
const EYE_H = 1.62

/**
 * 261214 (quality pass 83): she can dig the block at `pos` from where she
 * stands, so no note about reaching it matters. 12-13 compare
 * gather_craft-02-B: the logs of a tree noted during the first gather were
 * refused later ("every oak_log nearby (4) is one you could not reach in the
 * last few minutes") with her standing at that tree; a dig by coordinates then
 * broke one at once.
 */
export function inDigReach(bot, pos) {
  if (!pos) return false
  const d = distFromHer(bot, { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) })
  return d != null && d <= IN_REACH_M
}

/** Her eyes to the center of the block at `p`, or null. */
function distFromHer(bot, p) {
  const me = bot?.entity?.position
  if (!me || ![me.x, me.y, me.z].every(Number.isFinite)) return null
  return Math.hypot(me.x - (p.x + 0.5), me.y + EYE_H - (p.y + 0.5), me.z - (p.z + 0.5))
}

function cameCloser(bot, e) {
  if (!Number.isFinite(e.fromD)) return false
  const d = distFromHer(bot, e)
  return d != null && d <= e.fromD - CLOSER_M
}

/** True when `pos` is a noted block or close to one (same trunk / vein). */
export function isUnreachable(bot, pos, now = Date.now()) {
  return unreachableEntry(bot, pos, now) != null
}

/**
 * 261123 (pass 62): the nearest noted block within `radius` (each axis) of
 * `pos`, with its distance, or null. A block a few steps from one she could
 * not reach (the next ore of a buried vein under a river) usually fails the
 * same way, even outside the cover above.
 */
export function nearestUnreachable(bot, pos, radius = 3, now = Date.now()) {
  const list = bot?._seiUnreachable
  if (!Array.isArray(list) || !list.length || !pos) return null
  prune(list, now)
  const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z)
  const dim = dimensionOf(bot)
  let best = null
  for (const e of [...list]) {
    if (e.dim !== dim) continue
    if (Math.abs(e.x - x) > radius || Math.abs(e.y - y) > radius || Math.abs(e.z - z) > radius) continue
    // 261214 (pass 84): a lapsed note says nothing about its neighbours.
    if (lapsed(bot, list, e)) continue
    const d = Math.hypot(e.x - x, e.y - y, e.z - z)
    if (!best || d < best.d) best = { entry: e, d }
  }
  return best
}

/**
 * 261123 (pass 62): what a failed walk said about the way there, in a few
 * words, for the next try's refusal ("the path kept failing at 159,63,-10").
 */
export function unreachableDetail(result) {
  const s = String(result ?? '')
  const stuck = s.match(/^stuck at (-?\d+,-?\d+,-?\d+)/)
  if (stuck) return `the path kept failing at ${stuck[1]}`
  if (s.startsWith('cant_reach')) return 'there was no path there'
  if (s.startsWith('timeout')) return 'the walk ran out of time close to it'
  if (s.startsWith('out of range')) return 'it stayed out of reach'
  return ''
}

/** "40s" / "2 min" since a note was made. */
export function agoWords(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 90 ? `${s}s` : `${Math.round(s / 60)} min`
}

export function clearUnreachable(bot) {
  if (bot) bot._seiUnreachable = []
}

/**
 * A goTo/dig result that says the target itself could not be reached (as
 * opposed to an abort, or the bot being stuck in a hole, which says nothing
 * about the target).
 */
export function isUnreachableResult(result) {
  const s = String(result ?? '')
  if (!s || s === 'reached' || s.startsWith('aborted')) return false
  if (s.startsWith('stuck in a hole') || s.startsWith('could not climb out')) return false
  return s.startsWith('cant_reach') || s.startsWith('timeout') || s.startsWith('stuck at') || s.startsWith('out of range')
}

const OPEN_NAMES = new Set(['air', 'cave_air', 'void_air', 'water', 'lava'])
/** Nothing there to walk to or dig (air, a liquid, a plant). */
function isOpen(blk) {
  return OPEN_NAMES.has(blk.name) || blk.boundingBox === 'empty'
}
const cell = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

/**
 * 261123 (quality pass 62): a walk or dig aimed at a block she failed to
 * reach in the last few minutes is not tried again. In the 2026-11-23
 * scorecard (gather_craft-02) she walked at the same buried iron under a
 * river five times (cant_reach, then "stuck at" the shore three times, then
 * a dig whose walk stuck too); every walk ended at the water's edge, the
 * last ones in the river, where she stayed stuck for the rest of the
 * session. The refusal says when and how it failed and what works instead.
 * Null when the target is not a noted block (or is gone now).
 */
export function knownUnreachableLine(bot, pos, verb = 'walking there') {
  try {
    if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return null
    const e = unreachableEntry(bot, pos)
    if (!e) return null
    // A block she once stood beside and could not dig (a log high up a
    // trunk) may still be walked to; a failed walk there is what counts.
    if (verb === 'walking there' && e.why === 'out of reach' && (e.tries ?? 1) < 2) return null
    const blk = bot.blockAt?.(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)))
    if (!blk || isOpen(blk)) return null
    const ago = agoWords(Date.now() - (e.last ?? e.first ?? Date.now()))
    const times = (e.tries ?? 1) > 1 ? `, ${e.tries} tries` : ''
    const exact = e.x === Math.floor(pos.x) && e.y === Math.floor(pos.y) && e.z === Math.floor(pos.z)
    const what = exact ? `the ${blk.name} at ${cell(pos)}` : `${cell(e)}, right by this ${blk.name}`
    return `not ${verb}: you already failed to reach ${what} ${ago} ago (${e.detail || 'no way there'}${times}). ` +
      `The same way fails the same way. Pick a different ${blk.name} (find skips this one) or leave it for now`
  } catch { return null }
}

