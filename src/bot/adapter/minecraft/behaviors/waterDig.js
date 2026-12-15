// src/bot/adapter/minecraft/behaviors/waterDig.js
//
// 261215 (quality pass 85): digging a block under water.
//
// Neutral QA 12-14 (dev 8da22920): iron ore under 2-3 blocks of water was
// never dug (0/3). She floated at the top, in reach of the ore, and swung from
// there: a body in water digs 5x slower and one that is also off the ground
// 5x slower again (25x: iron with a stone pickaxe 28s instead of 1.1s).
// landBeforeDig skips water, because "landing" there was taken to mean
// nothing, and the air stop (dig.js) cut the swing at 12 of 20 air and came
// back with "stopped for air" every time.
//
// What a player does: sink onto the bottom next to the block (5x, not 25x),
// take a full breath first when the dig is long, and dig it on one breath
// without coming up at half air when the surface is right above. Two parts:
//
//  - settleForWaterDig: release jump and sink onto the bed, drifting toward
//    the block's column when sinking straight down would leave it out of
//    reach. Bounded (a few seconds), and only when the block is below her
//    head, so a block up the side of a pool is never sunk away from.
//  - waterDigPlan / airCommit: how much air the swing needs (mineflayer's dig
//    time, one air unit per 0.75s) against what she has above the level she
//    must leave at. With open water straight up (no ceiling: findBreathPath
//    goes up, not sideways) that level is a few units plus one per cell to
//    the surface, not 12, and the survival reflex (survival.js) and the dig's
//    own air stop both honour it while the swing runs (bot._seiAirCommit).
//    Under a ceiling nothing changes. When one breath is not enough even when
//    full, the dig is refused with the reason, before a useless swing.

import { Vec3 } from 'vec3'
import { airLevel, headUnderwater, isWaterBlock, findBreathPath, breathPathSideways, setDiving, airToLeave, AIR_LOW } from './air.js'

/** One air unit (of 20) lasts this long under water. */
export const AIR_UNIT_MS = 750
/** Air kept back when the way up is open: this plus one unit per cell. */
export const COMMIT_MARGIN = 3
/** Never commit below this much air. */
export const COMMIT_MIN = 5
/** A way up longer than this (cells) is not "right above": no commit. */
export const COMMIT_MAX_PATH = 8
/** Units of slack on top of the dig's own time. */
const SLACK_UNITS = 1
/** Longest the sink onto the bed may take. */
export const SETTLE_MS = 3000
const POLL_MS = 50

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))

function at(bot, x, y, z) {
  try { return bot.blockAt(new Vec3(x, y, z)) } catch { return null }
}

function solid(b) {
  if (!b) return false
  if (b.boundingBox != null) return b.boundingBox === 'block'
  return !isWaterBlock(b) && !/^(air|cave_air|void_air)$/.test(b.name)
}

/** Eyes to block center from feet at (x, y, z). */
function reachFrom(x, y, z, pos, eye = 1.62) {
  return Math.hypot(pos.x + 0.5 - x, pos.y + 0.5 - (y + eye), pos.z + 0.5 - z)
}

/** Is she in water and off the ground (floating or sinking)? */
export function floatingInWater(bot) {
  const e = bot?.entity
  if (!e?.position || e.onGround !== false) return false
  if (e.isInWater === true) return true
  const p = e.position
  return isWaterBlock(at(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || headUnderwater(bot)
}

/** The feet y she lands at sinking straight down from (x, y, z), or null. */
export function bedBelow(bot, x, y, z, maxDown = 16) {
  for (let yy = Math.floor(y); yy >= Math.floor(y) - maxDown; yy--) {
    if (solid(at(bot, Math.floor(x), yy - 1, Math.floor(z)))) return yy
  }
  return null
}

/**
 * Sink onto the bottom before a dig under water: jump released, and steering
 * toward the block's column when the spot straight below would leave it out
 * of reach. Only when she floats in water with the block below her head.
 * @param {object} bot
 * @param {{x:number,y:number,z:number}} pos  the block
 * @param {AbortSignal} [signal]
 * @param {{ maxMs?: number, reach?: number, sleep?: (ms:number)=>Promise<void> }} [opts]
 * @returns {Promise<'skip'|'landed'|'timeout'|'aborted'|'yield'>}
 */
export async function settleForWaterDig(bot, pos, signal, opts = {}) {
  const { maxMs = SETTLE_MS, reach = 4.5, sleep = sleepMs } = opts
  if (!floatingInWater(bot) || !pos) return 'skip'
  const p0 = bot.entity.position
  // A block level with her head or above stays where it is: sinking would
  // only take her away from it.
  if (pos.y + 0.5 >= p0.y + 1.62) return 'skip'
  const yielded = () => bot._seiReflexActive || bot._seiSurvivalActive || bot._seiCriticalRetreat || bot._seiDrowning
  if (yielded()) return 'yield'
  const straight = bedBelow(bot, p0.x, p0.y, p0.z)
  const steer = straight == null || reachFrom(p0.x, straight, p0.z, pos) > reach
  const tx = pos.x + 0.5, tz = pos.z + 0.5
  const t0 = Date.now()
  let drove = false
  // Dive (sneak in water), or the sink alone takes seconds a block.
  setDiving(bot, true)
  try {
    while (Date.now() - t0 < maxMs) {
      if (signal?.aborted) return 'aborted'
      if (yielded()) return 'yield'
      if (bot.entity.onGround !== false) return 'landed'
      const p = bot.entity.position
      try { bot.setControlState?.('jump', false) } catch {}
      if (steer) {
        const dx = tx - p.x, dz = tz - p.z
        const flat = Math.hypot(dx, dz)
        // Close enough once the landing spot below has it in reach.
        const bed = bedBelow(bot, p.x, p.y, p.z)
        const near = flat < 0.9 || (bed != null && reachFrom(p.x, bed, p.z, pos) <= reach - 0.5)
        if (!near) { try { bot.look?.(Math.atan2(-dx, -dz), 0, true) } catch {} }
        try { bot.setControlState?.('forward', !near) } catch {}
      }
      drove = true
      await sleep(POLL_MS)
    }
    return bot.entity.onGround !== false ? 'landed' : 'timeout'
  } finally {
    setDiving(bot, false)
    if (drove && !yielded()) {
      try { bot.setControlState?.('forward', false) } catch {}
      try { bot.setControlState?.('jump', false) } catch {}
    }
  }
}

/**
 * The air level she may dig down to with her head under water: COMMIT_MARGIN
 * plus one per cell of an open way straight up, or null (keep the usual
 * level) under a ceiling, with no way up in reach, or with the way up long.
 */
export function commitFloor(bot) {
  if (!headUnderwater(bot)) return null
  const path = findBreathPath(bot)
  if (!Array.isArray(path) || path.length > COMMIT_MAX_PATH) return null
  if (breathPathSideways(path, bot.entity.position)) return null
  const floor = Math.max(COMMIT_MIN, COMMIT_MARGIN + path.length)
  return floor < AIR_LOW ? floor : null
}

/**
 * Can a swing of `estMs` under water finish on the air she has?
 * @returns {{ under: boolean, ok: boolean, needUnits?: number, haveUnits?: number, fullOk?: boolean, floor?: number, commit?: number|null }}
 *   commit: the lower level to hold the reflex to for the swing, or null (keep the usual one).
 *   under false: her head is out (or the game has not said her air): no limit.
 */
export function waterDigPlan(bot, estMs) {
  const air = airLevel(bot)
  if (!headUnderwater(bot) || air == null || !Number.isFinite(estMs)) return { under: false, ok: true }
  // Committed (open water straight up), or the level the air stop uses
  // anyway (higher under a ceiling: airToLeave).
  const commit = commitFloor(bot)
  const floor = commit ?? airToLeave(bot)
  const needUnits = Math.ceil(estMs / AIR_UNIT_MS) + SLACK_UNITS
  const haveUnits = air - floor
  // From a full breath, sinking back down costs about a unit per two blocks.
  const fullOk = needUnits <= 20 - floor - 2
  return { under: true, ok: needUnits <= haveUnits, needUnits, haveUnits, fullOk, floor, commit }
}

/** Let the survival reflex and the dig's air stop wait down to `floor` for
 * the next `ms`. Returns the release function. */
export function airCommit(bot, floor, ms) {
  const c = { floor, until: Date.now() + ms }
  bot._seiAirCommit = c
  return () => { if (bot._seiAirCommit === c) bot._seiAirCommit = null }
}

/** Text for a dig refused because one breath cannot cover it. */
export function waterDigTooLongText(blockName, x, y, z, estMs, plan) {
  const holdS = Math.max(1, Math.round((20 - (plan?.floor ?? AIR_LOW)) * AIR_UNIT_MS / 1000))
  return `did not dig ${blockName} @${x},${y},${z}: under water it takes about ${Math.round(estMs / 1000)}s to break with what you hold, ` +
    `and you can only stay down about ${holdS}s on one breath. Use a better tool, dig it from dry ground, or fill the water in first`
}
