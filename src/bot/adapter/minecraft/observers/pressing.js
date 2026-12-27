// src/bot/adapter/minecraft/observers/pressing.js
//
// 261227: is this a pressing moment although no action of hers runs? The
// brain asks before it lets a line of hers wait to be "typed"
// (brain/typingPolicy.js), and again while one waits. In the evals her lines
// about threats and health were the ones most often no longer true when they
// were shown (T827). Reads state only, never what anyone said.

import { HOSTILE_MOBS } from '../behaviors/hostiles.js'
import { getFollowTargetLabel } from '../behaviors/follow.js'
import { AGGRO_RADIUS } from './aggro.js'
import { isDeadEntity } from './entities.js'
import { ownerEntityOf } from './targeting.js'
import { OWNER_LOW_HP, ownerHealth } from './snapshot.js'

/** Under half of her hearts. Not at half: on Easy hunger stops at exactly 10. */
export const OWN_LOW_HP = 10
/**
 * A mob further up or down than this does not count: in a cave under the base,
 * or on a cliff above. 6 is about two storeys, so a mob on the roof, in the
 * stairwell or on the slope still does. In 85 December snapshots with a
 * hostile within 16 blocks, 82 had one within 4 up or down, the other three
 * were 7 to 9 away. No line of sight: a mob behind a wall on the same level
 * counts.
 */
export const THREAT_MAX_DY = 6

const near = (a, b) => {
  if (!a || !b) return false
  return Math.abs(a.y - b.y) <= THREAT_MAX_DY && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= AGGRO_RADIUS
}

/**
 * @param {any} bot  mineflayer bot
 * @param {{ followLabel?: () => string|null }} [opts]  test seam
 * @returns {string|null} why (BUSY_REASONS in brain/typingPolicy.js), or null
 */
export function pressing(bot, { followLabel = getFollowTargetLabel } = {}) {
  if (Number.isFinite(bot?.health) && bot.health < OWN_LOW_HP) return 'low_health'
  // A follow is also a running action, so the brain mostly knows by itself.
  // This covers a follow that was interrupted while she still trails them.
  if (followLabel()) return 'following'
  const owner = ownerEntityOf(bot)
  const hp = owner ? ownerHealth(bot.registry, owner) : null
  if (hp != null && hp <= OWNER_LOW_HP) return 'player_low_health'
  for (const e of Object.values(bot?.entities ?? {})) {
    if (!e || !HOSTILE_MOBS.has(e.name) || isDeadEntity(bot, e)) continue
    if (near(e.position, bot.entity?.position) || near(e.position, owner?.position)) return 'threat'
  }
  return null
}
