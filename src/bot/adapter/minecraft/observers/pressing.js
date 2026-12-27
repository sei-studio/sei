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

/** Half of her hearts. */
export const OWN_LOW_HP = 10

const near = (a, b) => {
  const d = a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : NaN
  return Number.isFinite(d) && d <= AGGRO_RADIUS
}

/**
 * @param {any} bot  mineflayer bot
 * @param {{ followLabel?: () => string|null }} [opts]  test seam
 * @returns {string|null} why, or null
 */
export function pressing(bot, { followLabel = getFollowTargetLabel } = {}) {
  if (Number.isFinite(bot?.health) && bot.health <= OWN_LOW_HP) return 'low health'
  // Following: the player is on the move, and so is she.
  if (followLabel()) return 'following'
  const owner = ownerEntityOf(bot)
  const hp = owner ? ownerHealth(bot.registry, owner) : null
  if (hp != null && hp <= OWNER_LOW_HP) return 'player low health'
  for (const e of Object.values(bot?.entities ?? {})) {
    if (!e || !HOSTILE_MOBS.has(e.name) || isDeadEntity(bot, e)) continue
    if (near(e.position, bot.entity?.position) || near(e.position, owner?.position)) return 'threat'
  }
  return null
}
