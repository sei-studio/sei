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
import { climbOut, escapeUp, MIN_PIT_DEPTH } from './climbOut.js'
import { digReachDistance, DIG_REACH } from './dig.js'
import { isUnreachableResult } from './unreachable.js'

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
 * @param {{ signal?: AbortSignal, keepItems?: string[], timeoutMs: number, range?: number, reach?: number, deps?: object }} opts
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
  if (climb?.status !== 'climbed' && wellBelow(bot, pos.y) && digReachDistance(bot, pos) > DIG_REACH) {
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
