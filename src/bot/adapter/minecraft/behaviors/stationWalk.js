// src/bot/adapter/minecraft/behaviors/stationWalk.js
//
// 261214 (quality pass 84): the walk craft and openFurnace take to a
// crafting table or furnace, out of a hole first, the way goTo does
// (registry.js goToCoordsFromHere).
//
// Neutral QA 12-14: from the floor of a pit wider than 1x1 (2x1, 2x2, 3x3,
// 5-8 deep) the first craft failed 23 of 37 times. climbOut only counts a
// clean 1x1 shaft as a pit (pitInfo: any open side cell at her feet means
// "not a pit"), so the craft went straight to an 8 s walk, the pathfinder
// towered up at about a block per 5 s and timed out, and there was no
// escapeUp fallback as goTo has. openFurnace did not walk at all: "target out
// of reach (6.1m)" from the pit floor under the furnace.
//
// Order: climbOut (1x1 shaft), then escapeUp when she is still at least
// MIN_PIT_DEPTH below the station and it is out of reach from where she
// stands (escapeUp itself declines on open ground or a ramp out: found.open),
// then the walk, and escapeUp once more if the walk failed well below it.

import { goTo } from './pathfind.js'
import { Vec3 } from 'vec3'
import { climbOut, escapeUp, isPassable, MIN_PIT_DEPTH } from './climbOut.js'
import { DIG_REACH } from './dig.js'
import { isUnreachableResult } from './unreachable.js'

const LIQUIDS = new Set(['water', 'lava'])
const IN_PIT_RADIUS = 4
const IN_PIT_NODES = 49

/**
 * A spot on the floor of the hole she is in (same level, walkable without
 * digging) from which the station is in reach by `inReachFrom`, nearest by
 * steps first. Live 12-14 (c2x_d5w2_bare_retry): a table two blocks back
 * from the rim of a 2-wide 5-deep pit is in reach from the pit's far cell;
 * stepping there costs no blocks, pillaring out costs five.
 */
function inPitReachCell(bot, inReachFrom) {
  const p = bot.entity.position
  const sx = Math.floor(p.x), sy = Math.floor(p.y + 0.01), sz = Math.floor(p.z)
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z))
  const standable = (x, z) => {
    const below = at(x, sy - 1, z)
    return isPassable(at(x, sy, z)) && isPassable(at(x, sy + 1, z)) && below && !isPassable(below) && !LIQUIDS.has(below.name)
  }
  const seen = new Set([`${sx},${sz}`])
  const queue = [{ x: sx, z: sz, steps: 0 }]
  while (queue.length) {
    const c = queue.shift()
    if (c.steps > 0 && inReachFrom({ x: c.x + 0.5, y: sy, z: c.z + 0.5 }, PICK_SLACK_M)) return { x: c.x, y: sy, z: c.z }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = c.x + dx, nz = c.z + dz
      const k = `${nx},${nz}`
      if (seen.has(k) || seen.size >= IN_PIT_NODES) continue
      if (Math.abs(nx - sx) > IN_PIT_RADIUS || Math.abs(nz - sz) > IN_PIT_RADIUS) continue
      seen.add(k)
      if (standable(nx, nz)) queue.push({ x: nx, z: nz, steps: c.steps + 1 })
    }
  }
  return null
}

// A cell is picked with this much to spare: the walk stops short of its
// center (live: 181.3 for the cell at 181).
const PICK_SLACK_M = 0.1

/** Eyes (at a feet spot) to the block's center within dig reach, as craft measures it. */
export function eyesInReach(pos) {
  return (feet, slack = 0) => Math.hypot(pos.x + 0.5 - feet.x, pos.y + 0.5 - (feet.y + 1.62), pos.z + 0.5 - feet.z) <= DIG_REACH - slack
}

const IN_PIT_STEP_MS = 6000

function wellBelow(bot, y) {
  const feetY = bot?.entity?.position?.y
  return Number.isFinite(feetY) && Number.isFinite(y) && y >= Math.floor(feetY + 0.01) + MIN_PIT_DEPTH
}

/**
 * Walk to within `range` of the station block at `pos`, out of a hole first.
 * Returns the walk's result string ('reached', 'timeout ...', a climb's
 * "stuck in a hole ..." line) or 'aborted'.
 *
 * @param {object} bot
 * @param {{x:number,y:number,z:number}} pos
 * @param {{ signal?: AbortSignal, keepItems?: string[], timeoutMs: number, range?: number, reach?: number, inReachFrom?: (feet: {x:number,y:number,z:number}, slack?: number) => boolean, deps?: object }} opts
 *   inReachFrom: whether the station can be used from feet at that spot (default: eyes to its center within dig reach)
 */
export async function walkToStation(bot, pos, opts) {
  const { signal, keepItems = [], timeoutMs, range = 2, reach = 3.5, deps = {} } = opts
  const walkFn = deps.goTo ?? goTo
  const climbFn = deps.climbOut ?? climbOut
  const escapeFn = deps.escapeUp ?? escapeUp
  const climb = await climbFn(bot, pos, { signal, keepItems })
  if (climb?.status === 'aborted' || signal?.aborted) return 'aborted'
  if (climb?.status === 'failed') return climb.line
  let escaped = false
  const escape = async () => {
    escaped = true
    const esc = await escapeFn(bot, pos, { signal, keepItems, goTo: walkFn })
    if (esc?.status === 'aborted' || signal?.aborted) return 'aborted'
    if (esc?.status === 'failed') return esc.line
    return esc?.status ?? 'not_in_pit'
  }
  const inReachFrom = opts.inReachFrom ?? eyesInReach(pos)
  if (climb?.status !== 'climbed' && wellBelow(bot, pos.y) && !inReachFrom(bot.entity.position)) {
    // A step across the pit floor first, when that puts it in reach.
    const cell = inPitReachCell(bot, inReachFrom)
    if (cell) {
      const r = await walkFn(bot, cell.x, cell.y, cell.z, 0, IN_PIT_STEP_MS, signal, { canDig: false, canPlace: false })
      if (r === 'aborted' || signal?.aborted) return 'aborted'
      if (inReachFrom(bot.entity.position)) return 'reached'
    }
  }
  if (climb?.status !== 'climbed' && wellBelow(bot, pos.y) && !inReachFrom(bot.entity.position)) {
    const e = await escape()
    if (e === 'aborted') return 'aborted'
    if (e !== 'climbed' && e !== 'not_in_pit') return e
  }
  let walk = await walkFn(bot, pos.x, pos.y, pos.z, range, timeoutMs, signal, { reach })
  if (walk === 'aborted' || signal?.aborted) return 'aborted'
  if (!escaped && isUnreachableResult(walk) && wellBelow(bot, pos.y)) {
    const e = await escape()
    if (e === 'aborted') return 'aborted'
    if (e === 'climbed') {
      walk = await walkFn(bot, pos.x, pos.y, pos.z, range, timeoutMs, signal, { reach })
      if (walk === 'aborted' || signal?.aborted) return 'aborted'
    } else if (e !== 'not_in_pit') {
      return e
    }
  }
  return walk
}

export { wellBelow as stationWellBelow }
