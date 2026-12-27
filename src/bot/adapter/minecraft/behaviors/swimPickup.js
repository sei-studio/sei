// src/bot/adapter/minecraft/behaviors/swimPickup.js
//
// 261215 (quality pass 85): swim to a drop in deep water.
//
// Neutral QA 12-14: a drop below the surface of deep water was picked up 0 of
// 19 times, one on a lake's surface 2 of 4, and her own things after a death
// in a lake 0 of 4. pickup walked once with the pathfinder and gave up about
// 2.5 s later at the water's edge ("walked to 1, nothing reached your
// inventory"). mineflayer-pathfinder does not plan through water: it will not
// move down into it ("dont go underwater") or jump from it, so a walk to a
// cell under the surface ends at the edge, and a sunk item rises only about a
// block a second. A player swims out to it and dives.
//
// swimToDrop steers the body by hand the way air.js and swimOut.js do: a
// short search through the water for a way to the drop (none: the drop is
// walled off, so she does not try), then forward toward the next cell of that
// way and, near the drop, straight at it, sinking (jump released) or rising
// (jump held) to the drop's height. The drop's live position is followed, so
// one that floats up or drifts is tracked. It is bounded: a time budget from
// the length of the way, a give-up when she stops closing in, one break to
// swim up for air (air.js decides when), and a stop when she is getting hurt.
// It yields to the survival reflexes like the other hand-steered moves.

import { Vec3 } from 'vec3'
import { isWaterBlock, lowOnAir, surfaceForAir, setDiving } from './air.js'
import { takeSwim } from './swimOut.js'

const AIR_NAMES = new Set(['air', 'cave_air', 'void_air'])
const HURTS = /lava|fire|magma|cactus|berry_bush|powder_snow/

/** How far (each axis) the search for a way through the water looks. */
export const SWIM_RADIUS = 16
const SWIM_MAX_NODES = 9000
/** Time for the swim: a base plus this much per cell of the way, capped. */
const SWIM_BASE_MS = 5000
const SWIM_PER_CELL_MS = 700
export const SWIM_MAX_MS = 25000
/** No closing in by PROGRESS_M within PROGRESS_MS: she gives up. */
const PROGRESS_M = 0.5
export const PROGRESS_MS = 4000
/** Breaks to swim up for air before she gives up on it. */
const MAX_AIR_BREAKS = 1
/** Health lost during the swim that ends it. */
export const HURT_STOP = 4
/** How often the way is searched again (the drop moves). */
const REPLAN_MS = 750
/** Within this (flat) of the drop she steers straight at it. */
const DIRECT_M = 2.5
const POLL_MS = 50

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))

function at(bot, x, y, z) {
  try { return bot.blockAt(new Vec3(x, y, z)) } catch { return null }
}

/** Her body can be in this cell (water or open air, nothing that hurts). */
function passable(b) {
  if (!b || HURTS.test(b.name)) return false
  if (b.boundingBox != null) return b.boundingBox === 'empty'
  return isWaterBlock(b) || AIR_NAMES.has(b.name)
}

/** A feet cell she can swim through: room for the body, and water in it,
 * at her head, or right under it (floating at the top). */
function swimmable(bot, x, y, z) {
  const feet = at(bot, x, y, z)
  const head = at(bot, x, y + 1, z)
  if (!passable(feet) || !passable(head)) return false
  return isWaterBlock(feet) || isWaterBlock(head) || isWaterBlock(at(bot, x, y - 1, z))
}

/**
 * Is the drop at `pos` in water (its cell is water, or it floats at the top
 * of a water cell)? A drop on a dry bank next to the water is not.
 * @param {object} bot
 * @param {{x:number,y:number,z:number}} pos
 */
export function dropInWater(bot, pos) {
  if (typeof bot?.blockAt !== 'function' || !pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return false
  const x = Math.floor(pos.x), z = Math.floor(pos.z)
  return isWaterBlock(at(bot, x, Math.floor(pos.y), z)) || isWaterBlock(at(bot, x, Math.floor(pos.y - 0.3), z))
}

const cellOf = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })

/** Feet in this cell put the drop's cell inside her pickup box: the same
 * column or one beside it, the feet up to two below the drop. */
function nearDrop(c, d) {
  const dy = d.y - c.y
  return Math.abs(c.x - d.x) <= 1 && Math.abs(c.z - d.z) <= 1 && dy >= 0 && dy <= 2 &&
    (Math.abs(c.x - d.x) + Math.abs(c.z - d.z) <= 1)
}

/**
 * The way through the water from her feet to a cell where the drop at `drop`
 * (a position) is in pickup reach: the feet cells to move through, the last
 * one next to the drop. [] when she is already there, null when there is no
 * way within reach (walled off, or too far).
 */
export function findSwimPath(bot, drop, { radius = SWIM_RADIUS, maxNodes = SWIM_MAX_NODES } = {}) {
  const p = bot?.entity?.position
  if (!p || !drop || typeof bot.blockAt !== 'function') return null
  const start = cellOf(p)
  start.y = Math.floor(p.y + 0.01)
  const goal = cellOf(drop)
  if (nearDrop(start, goal)) return []
  const key = (c) => `${c.x},${c.y},${c.z}`
  const prev = new Map([[key(start), null]])
  const queue = [start]
  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]]
  for (let qi = 0; qi < queue.length && qi < maxNodes; qi++) {
    const c = queue[qi]
    for (const [dx, dy, dz] of DIRS) {
      const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz }
      if (Math.abs(n.x - start.x) > radius || Math.abs(n.y - start.y) > radius || Math.abs(n.z - start.z) > radius) continue
      const k = key(n)
      if (prev.has(k)) continue
      if (!swimmable(bot, n.x, n.y, n.z)) continue
      prev.set(k, c)
      if (nearDrop(n, goal)) {
        const path = []
        for (let cur = n; cur && key(cur) !== key(start); cur = prev.get(key(cur))) path.unshift(cur)
        return path
      }
      queue.push(n)
    }
  }
  return null
}

/** The next cell to steer for: the one after the path cell she is in or nearest to. */
function nextWaypoint(path, p) {
  let j = -1
  let bestD = Infinity
  for (let i = 0; i < path.length; i++) {
    const c = path[i]
    const d = Math.hypot(c.x + 0.5 - p.x, c.y - p.y, c.z + 0.5 - p.z)
    if (d <= bestD + 1e-6) { bestD = d; j = i }
  }
  return path[Math.min(j + 1, path.length - 1)]
}

/**
 * Swim to a drop in water until it is collected (the entity goes away), or
 * give up with a reason.
 *
 * @param {object} bot
 * @param {{ position: any, isValid?: boolean, id?: number }} e  the item entity
 * Also used to swim down to a spot that is not an item (a block to dig under
 * water): pass `{ position }` and an `arrive` test.
 *
 * @param {{ signal?: AbortSignal, budgetMs?: number, sleep?: (ms:number)=>Promise<void>, surface?: typeof surfaceForAir, arrive?: () => boolean }} [opts]
 * @returns {Promise<{ status: 'gone'|'arrived'|'no_way'|'air'|'stuck'|'timeout'|'hurt'|'aborted', ms: number }>}
 *   'gone': the drop is no longer there (collected, usually: the caller checks the inventory).
 *   'arrived': `arrive()` came true.
 */
export async function swimToDrop(bot, e, opts = {}) {
  const { signal, sleep = sleepMs, surface = surfaceForAir, arrive } = opts
  const t0 = Date.now()
  const out = (status) => ({ status, ms: Date.now() - t0 })
  const alive = () => e?.isValid !== false && (!bot.entities || e.id == null || bot.entities[e.id] === e)
  if (!bot?.entity?.position || !e?.position) return out('no_way')
  if (!alive()) return out('gone')
  if (arrive?.()) return out('arrived')
  let path = findSwimPath(bot, e.position)
  if (path == null) return out('no_way')
  const budget = Math.min(SWIM_MAX_MS, opts.budgetMs ?? (SWIM_BASE_MS + SWIM_PER_CELL_MS * path.length))
  let deadline = Date.now() + budget
  let plannedAt = Date.now()
  let misses = 0
  const hp0 = Number.isFinite(bot.health) ? bot.health : null
  const body = () => bot.entity.position.offset ? bot.entity.position.offset(0, 0.9, 0) : bot.entity.position
  let bestD = body().distanceTo ? body().distanceTo(e.position) : Infinity
  let bestAt = Date.now()
  let airBreaks = 0
  let driving = false
  let diving = false
  const dive = (on) => { if (on !== diving) { diving = on; setDiving(bot, on) } }
  const yielded = () => bot._seiReflexActive || bot._seiSurvivalActive || bot._seiCriticalRetreat
  const release = () => {
    if (yielded() || bot._seiDrowning) return
    try { bot.setControlState?.('forward', false) } catch {}
    try { bot.setControlState?.('jump', false) } catch {}
  }
  try { bot.pathfinder?.setGoal?.(null) } catch {}
  bot._seiGazeHold = (bot._seiGazeHold ?? 0) + 1
  const swim = takeSwim(bot)
  try {
    while (true) {
      if (!swim.mine()) { driving = false; return out('aborted') }
      if (signal?.aborted) return out('aborted')
      if (!alive()) return out('gone')
      if (arrive?.()) return out('arrived')
      if (Date.now() >= deadline) return out('timeout')
      if (hp0 != null && Number.isFinite(bot.health) && bot.health <= hp0 - HURT_STOP) return out('hurt')
      if (lowOnAir(bot)) {
        dive(false)
        if (driving) { release(); driving = false }
        if (airBreaks >= MAX_AIR_BREAKS) return out('air')
        airBreaks++
        const t = Date.now()
        const s = await surface(bot, signal)
        if (s === 'aborted' || signal?.aborted) return out('aborted')
        if (s === 'timeout') return out('air')
        // The time spent getting air does not count against the swim.
        deadline += Date.now() - t
        bestAt = Date.now()
        bestD = Infinity
        path = null
      }
      if (yielded()) {
        // A creeper flee, a survival takeover or a critical retreat has the body.
        dive(false)
        if (driving) driving = false
        await sleep(POLL_MS)
        bestAt = Date.now()
        continue
      }
      const p = bot.entity.position
      const d = body().distanceTo(e.position)
      if (d < bestD - PROGRESS_M) { bestD = d; bestAt = Date.now() }
      if (Date.now() - bestAt > PROGRESS_MS) return out('stuck')
      if (path == null || Date.now() - plannedAt > REPLAN_MS) {
        const again = findSwimPath(bot, e.position)
        plannedAt = Date.now()
        if (again == null) {
          // One miss can be the drop crossing a cell edge; two in a row and
          // the way is gone (it drifted behind a wall or out of reach).
          if (++misses >= 2) return out('no_way')
        } else { misses = 0; path = again }
      }
      const flat = Math.hypot(e.position.x - p.x, e.position.z - p.z)
      let tx, tz, ty
      if (!path?.length || flat <= DIRECT_M) {
        // Straight at it, the drop at chest height. When it lies lower than
        // her feet (in the hole a dig left), aim for the middle of its cell:
        // her body only drops into a 1-wide hole from near its center.
        tx = e.position.x; tz = e.position.z; ty = e.position.y - 0.9
        if (e.position.y < p.y - 0.3) { tx = Math.floor(e.position.x) + 0.5; tz = Math.floor(e.position.z) + 0.5 }
      } else {
        const wp = nextWaypoint(path, p)
        tx = wp.x + 0.5; tz = wp.z + 0.5; ty = wp.y
      }
      const dx = tx - p.x, dz = tz - p.z
      if (Math.hypot(dx, dz) > 0.1) { try { bot.look?.(Math.atan2(-dx, -dz), 0, true) } catch {} }
      const wet = bot.entity.isInWater === true
      try { bot.setControlState?.('forward', Math.hypot(dx, dz) > (e.position.y < p.y - 0.3 ? 0.12 : 0.25)) } catch {}
      // In water jump is swim up: held while below where she is going,
      // released to sink. On the bank it hops a step.
      const up = wet ? p.y < ty - 0.1 : bot.entity.isCollidedHorizontally === true
      try { bot.setControlState?.('jump', up) } catch {}
      // Well above where she is going: dive (sinking alone is ~0.5 b/s).
      dive(wet && p.y > ty + 0.4)
      driving = true
      await sleep(POLL_MS)
    }
  } finally {
    dive(false)
    if (driving) release()
    swim.done()
    bot._seiGazeHold = Math.max(0, (bot._seiGazeHold ?? 1) - 1)
  }
}

/** Words for why a swim to a drop ended without it, for the pickup result. */
export function swimFailText(status) {
  switch (status) {
    case 'no_way': return 'there is no way through the water to it from here'
    case 'air': return 'you ran low on air going down for it and came up'
    case 'hurt': return 'you were getting hurt in the water, so you stopped'
    case 'stuck': return 'you stopped getting closer to it (it may be drifting away or something is in the way)'
    case 'timeout': return 'you could not get to it in time'
    default: return null
  }
}
