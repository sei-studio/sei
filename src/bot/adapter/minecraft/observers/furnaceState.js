// 261213 (quality pass 82): is a furnace burning, read from the block itself.
//
// A furnace, blast furnace or smoker shows `lit` in its block state, so the
// snapshot can tell without opening it whether anything is cooking. Before
// this, a furnace in view was only a name and a position. In the pass81
// compare (combat_night-01 B) she crafted and placed a furnace, put nothing
// in it, and told the player "stay close while the furnace cooks"; the
// "next:" line talked about smelting iron and nothing said the furnace was
// cold and empty.

import { Vec3 } from 'vec3'

export const COOKERS = new Set(['furnace', 'blast_furnace', 'smoker'])

/**
 * true / false from the block's `lit` state at `pos`, or null when the block
 * there is not a furnace-like block or its state cannot be read.
 * @param {import('mineflayer').Bot} bot
 * @param {{x:number,y:number,z:number}|number[]} pos
 */
export function cookerLit(bot, pos) {
  const p = Array.isArray(pos) ? { x: pos[0], y: pos[1], z: pos[2] } : pos
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return null
  let block = null
  try { block = bot?.blockAt?.(new Vec3(p.x, p.y, p.z)) } catch { return null }
  if (!block || !COOKERS.has(block.name)) return null
  let props = null
  try { props = typeof block.getProperties === 'function' ? block.getProperties() : null } catch { props = null }
  const lit = props?.lit
  if (lit === true || lit === 'true') return true
  if (lit === false || lit === 'false') return false
  return null
}

/**
 * The tail for a furnace-like block in the snapshot's nearby list, or ''.
 * Says only what the block state shows: lit means fuel is burning in it, not
 * lit means nothing is cooking in it right now.
 */
export function cookerTag(bot, name, pos) {
  if (!COOKERS.has(name)) return ''
  const lit = cookerLit(bot, pos)
  if (lit === true) return ', lit: fuel is burning in it'
  if (lit === false) return ', not lit: nothing is cooking in it'
  return ''
}
