// src/bot/adapter/minecraft/behaviors/pickup.js — `pickup` action.
//
// 261011: there was no way to pick up dropped items on purpose. In the
// combat_night quality run she died, her stone sword and food lay a few
// blocks away, and she spent five goTo calls standing on the spot she was
// already on ("goTo -> reached") without collecting anything, then fought
// the rest of the night bare-handed. pickup walks onto each dropped item near
// her, closest first, so mineflayer's auto-collect takes it, and reports what
// actually reached the inventory.

import { Vec3 } from 'vec3'
import { goTo as realGoTo, dropWalkOpts } from './pathfind.js'
import { droppedItemName } from '../observers/entities.js'
import { givenDropFor } from '../observers/givenDrops.js'
import { lostWeaponDrop } from './weaponSelect.js'
import { swimToDrop as realSwimToDrop, dropInWater, swimFailText } from './swimPickup.js'
import { inDeepWater, swimToShore as realSwimToShore } from './swimOut.js'
import { junkBlocks, pillarTo as realPillarTo, isPassable } from './climbOut.js'

const MAX_ITEMS = 10
const WALK_MS = 4000
// 261031 (pass 33 review): she walks about 4 blocks a second (no sprint), so
// a 4s walk ended short of drops 16 to 32 blocks away ("could not pick up").
const WALK_MS_PER_BLOCK = 280
const SETTLE_MS = 300
const ABOVE_LIMIT = 3
// 261215 (quality pass 85): a drop higher than ABOVE_LIMIT is still gone
// after when she has the blocks to pillar up beside it, up to this high.
export const BUILD_UP_MAX = 8
const CLIMB_WALK_MS = 6000
const CLIMB_SETTLE_MS = 700
// After swimming for a drop, the swim back to the shore.
const SHORE_BACK_MS = 12000

function isItemEntity(e) {
  return !!e && (e.name === 'item' || e.name === 'item_stack' || e.displayName === 'Item')
}

/** Item name -> count over the whole inventory; null when the bot has no inventory API. */
export function inventoryCounts(bot) {
  if (typeof bot?.inventory?.items !== 'function') return null
  const out = new Map()
  let items = []
  try { items = bot?.inventory?.items?.() ?? [] } catch { items = [] }
  for (const it of items) {
    if (!it?.name) continue
    out.set(it.name, (out.get(it.name) ?? 0) + (it.count ?? 1))
  }
  return out
}

/** "N name" for every item that went up between two inventoryCounts maps. */
export function gained(before, after) {
  const parts = []
  if (!before || !after) return parts
  for (const [name, n] of after) {
    const d = n - (before.get(name) ?? 0)
    if (d > 0) parts.push(`${d} ${name}`)
  }
  return parts
}

// 261130 (quality pass 70): the last step onto a drop the walk stopped one
// cell short of. A drop no farther than this (feet to item, flat) and about
// level with her feet gets a short walk straight at it.
export const STEP_MAX_M = 2.2
const STEP_MAX_MS = 900
// She walks about 4.3 blocks a second.
const STEP_MS_PER_M = 260

/**
 * Walk straight at a drop lying next to her until it is collected (the
 * entity goes away) or a short time runs out. True when it was collected.
 *
 * 261130 (quality pass 70): a walk "near" a drop ends anywhere within its
 * goal cell, which can leave her body 1.3 blocks off and outside the pickup
 * box (which reaches 1 block past the body sideways). On the errands coal
 * cube the drop of a bottom block lies in a 1-high cell under the ore above,
 * where no walk can stand, so dig said "the coal it dropped is still on the
 * ground at 198,71,10" (11-29 compare errands-04-B) and a pickup then dug the
 * ore above to stand in that cell. Walking at it moves her up to the face of
 * that cell, which is close enough.
 *
 * @param {object} bot
 * @param {{ position: any, isValid?: boolean, id?: number }} e  the item entity
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>}
 */
export async function stepToDrop(bot, e, signal) {
  const here = bot?.entity?.position
  const p = e?.position
  if (!here || !p || typeof bot.setControlState !== 'function') return false
  const gone = () => e.isValid === false || (bot.entities && e.id != null && bot.entities[e.id] !== e)
  if (gone()) return true
  const flat = Math.hypot(p.x - here.x, p.z - here.z)
  // Above or below her feet means a step up or a drop into a hole: leave
  // those to the walk.
  if (flat > STEP_MAX_M || Math.abs(p.y - here.y) > 0.6) return false
  // Never fight a reflex or survival takeover for the controls.
  if (bot._seiReflexActive || bot._seiSurvivalActive || bot._seiCriticalRetreat) return false
  try { bot.pathfinder?.setGoal?.(null) } catch {}
  const budget = Math.min(STEP_MAX_MS, 250 + Math.ceil(flat * STEP_MS_PER_M))
  const t0 = Date.now()
  bot._seiGazeHold = (bot._seiGazeHold ?? 0) + 1
  try {
    while (Date.now() - t0 < budget) {
      if (signal?.aborted || gone()) break
      const at = bot.entity.position
      if (Math.hypot(p.x - at.x, p.z - at.z) < 0.25) break
      try { await bot.lookAt?.(new Vec3(p.x, at.y + 1.6, p.z), true) } catch {}
      bot.setControlState('forward', true)
      await new Promise((r) => setTimeout(r, 50))
    }
  } finally {
    if (!bot._seiReflexActive && !bot._seiSurvivalActive && !bot._seiCriticalRetreat) {
      try { bot.setControlState('forward', false) } catch {}
    }
    bot._seiGazeHold = Math.max(0, (bot._seiGazeHold ?? 1) - 1)
  }
  // The collect packet can trail the step by a tick or two.
  for (let i = 0; i < 6 && !gone() && !signal?.aborted; i++) await new Promise((r) => setTimeout(r, 50))
  return gone()
}

// 261214 (quality pass 83): a drop in water drifts or floats up while she
// walks to it. The walk went to the cell it was in when she set off: in the
// pass83 repro her sword sank into the river by her death spot and floated up
// 2 blocks over while she swam to where it had been, and the pickup said
// "walked to 1, nothing reached your inventory" (12-13 compare combat_night-02-B
// had the same sword drifting downstream). The walk now follows the drop:
// when it moves off the cell she is walking to, she turns to where it is now.
export const DRIFT_M = 1.5
const MAX_RETARGETS = 4
const DRIFT_POLL_MS = 250
// Each turn after a drop that moved buys this much more walking time.
const RETARGET_EXTRA_MS = 2500

/**
 * Walk onto a drop, re-aiming at it when it drifts away from the cell the walk
 * is headed for. Returns the last walk's result.
 */
export async function walkToDrop(bot, e, walkMs, signal, goTo, opts) {
  const alive = () => e.isValid !== false && (!bot.entities || e.id == null || bot.entities[e.id] === e)
  const deadline = Date.now() + walkMs
  let r = null
  for (let turn = 0; turn <= MAX_RETARGETS; turn++) {
    if (signal?.aborted || !alive()) break
    const left = turn === 0 ? walkMs : deadline + turn * RETARGET_EXTRA_MS - Date.now()
    if (left < 400) break
    const tx = Math.floor(e.position.x), ty = Math.floor(e.position.y), tz = Math.floor(e.position.z)
    const drifted = () => Math.hypot(e.position.x - (tx + 0.5), e.position.z - (tz + 0.5)) > DRIFT_M || Math.abs(e.position.y - ty) > DRIFT_M
    const leg = new AbortController()
    const onOuter = () => leg.abort()
    signal?.addEventListener?.('abort', onOuter, { once: true })
    let moved = false
    const poll = setInterval(() => {
      if (alive() && drifted()) { moved = true; leg.abort() }
    }, DRIFT_POLL_MS)
    try {
      r = await goTo(bot, tx, ty, tz, 0, left, leg.signal, opts)
    } finally {
      clearInterval(poll)
      signal?.removeEventListener?.('abort', onOuter)
    }
    if (signal?.aborted || !alive()) break
    // The walk ended with the drop still there: go again only if it moved.
    if (!moved && !drifted()) break
  }
  return r
}

/** Any lava in the box spanning her and the drop (one block wider, from
 * two below the lower of them to one above the higher)? */
export function lavaBetween(bot, a, b) {
  if (typeof bot?.blockAt !== 'function' || !a || !b) return false
  const x0 = Math.floor(Math.min(a.x, b.x)) - 1, x1 = Math.floor(Math.max(a.x, b.x)) + 1
  const z0 = Math.floor(Math.min(a.z, b.z)) - 1, z1 = Math.floor(Math.max(a.z, b.z)) + 1
  const y0 = Math.floor(Math.min(a.y, b.y)) - 2, y1 = Math.floor(Math.max(a.y, b.y)) + 1
  if ((x1 - x0 + 1) * (z1 - z0 + 1) * (y1 - y0 + 1) > 6000) return true // too big to check: be careful
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        let n = null
        try { n = bot.blockAt(new Vec3(x, y, z))?.name } catch { n = null }
        if (n === 'lava' || n === 'flowing_lava') return true
      }
    }
  }
  return false
}

/** Is the drop entity still lying there (not collected, not despawned)? */
function stillThere(bot, e) {
  return e?.isValid !== false && (!bot.entities || e?.id == null || bot.entities[e.id] === e)
}

/** Blocks she would pillar up to reach a drop at `y` from feet at `feetY`:
 * feet at ceil(y - 2.2) put it inside her pickup box (which reaches half a
 * block over her head). */
export function pillarBlocksFor(y, feetY) {
  return Math.max(0, Math.ceil(y - 2.2) - Math.floor(feetY + 0.01))
}

/**
 * 261215 (quality pass 85): get a drop lying high up (on top of a pillar, a
 * ledge) by pillaring up beside it. Neutral QA 12-14: a sword on a 4-high
 * pillar was refused in 0.2 s ("get up there first") with 16 dirt in her
 * bag, and a walk there would have had the pathfinder tower at a block per
 * 5 s. A player stands next to it and jumps up a couple of blocks.
 *
 * Picks the standable cell beside the drop's column (the highest one under
 * it, with open air above for the pillar), walks there without digging or
 * placing, pillars with junk blocks (climbOut's pillarTo, about a block a
 * second) until the drop is in her pickup box, and waits for it.
 * @returns {Promise<'gone'|'aborted'|string>} 'gone' when the drop went away, else why not
 */
export async function climbToDrop(bot, e, { signal, goTo, keepItems = [], pillarTo = realPillarTo, sleep }) {
  if (typeof bot?.blockAt !== 'function') return 'cannot see the blocks around it'
  const p = e.position
  const ix = Math.floor(p.x), iz = Math.floor(p.z)
  const top = Math.ceil(p.y - 2.2)
  const at = (x, y, z) => { try { return bot.blockAt(new Vec3(x, y, z)) } catch { return null } }
  const solid = (b) => !!b && !isPassable(b) && b.boundingBox === 'block' && !/water|lava/.test(b.name)
  const here = bot.entity.position
  let best = null
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const x = ix + dx, z = iz + dz
    for (let y = Math.floor(p.y); y >= Math.floor(p.y) - BUILD_UP_MAX - 1; y--) {
      if (!solid(at(x, y - 1, z))) continue
      // Room to stand and to pillar: open from the feet to a head above the top.
      let open = true
      for (let yy = y; yy <= Math.max(y, top) + 2; yy++) if (!isPassable(at(x, yy, z))) { open = false; break }
      if (open) {
        const cost = Math.hypot(x + 0.5 - here.x, z + 0.5 - here.z) + Math.max(0, top - y) * 2
        if (!best || cost < best.cost) best = { x, y, z, cost }
      }
      break
    }
  }
  if (!best) return 'there is no open spot beside it to build up from'
  const need = Math.max(0, top - best.y)
  const have = junkBlocks(bot, keepItems).reduce((n, b) => n + b.count, 0)
  if (need > have) return `it takes ${need} blocks to build up to it and you have ${have}`
  const r = await goTo(bot, best.x, best.y, best.z, 0, CLIMB_WALK_MS, signal, { canDig: false, canPlace: false })
  if (signal?.aborted) return 'aborted'
  if (!stillThere(bot, e)) return 'gone'
  const q = bot.entity.position
  if (Math.floor(q.x) !== best.x || Math.floor(q.z) !== best.z) return `could not get to the spot beside it (${r})`
  const up = await pillarTo(bot, top, signal, keepItems)
  if (up === 'aborted' || signal?.aborted) return 'aborted'
  for (let t = 0; t < CLIMB_SETTLE_MS && stillThere(bot, e); t += 100) await sleep(100)
  if (!stillThere(bot, e)) return 'gone'
  return up === 'ok' ? 'it was still out of reach from the top of your pillar' : `the pillar did not get high enough (${up})`
}

/**
 * @param {{ item?: string, maxDistance?: number }} args
 * @param {import('mineflayer').Bot} bot
 * @param {{ signal?: AbortSignal }} [config]
 * @param {{ goTo?: typeof realGoTo, sleep?: (ms:number)=>Promise<void> }} [_deps]
 */
export async function pickupAction(args, bot, config, _deps) {
  const goTo = _deps?.goTo ?? realGoTo
  const sleep = _deps?.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  const swimToDrop = _deps?.swimToDrop ?? realSwimToDrop
  const swimToShore = _deps?.swimToShore ?? realSwimToShore
  const pillarTo = _deps?.pillarTo ?? realPillarTo
  const signal = config?.signal
  if (signal?.aborted) return 'aborted'

  const maxDistance = Number.isFinite(args?.maxDistance) ? args.maxDistance : 16
  const want = typeof args?.item === 'string' && args.item.trim() ? args.item.trim().toLowerCase() : null
  const before = inventoryCounts(bot)
  const attempted = new Set()
  let seen = 0
  // 261017 (pass 14): items she tossed to the player stay theirs.
  const left = new Map()
  let skipped = null // { d, pos, above } nearest drop out of range or too high
  // 261031 (pass 33 review): picking up the weapon a death took. The player
  // in the same fight often dropped the same sword next to hers; pickup took
  // both and the bread lying with the second, and she kept them. Go for the
  // drop nearest her own death spot and stop once one is in her inventory.
  let ownWeapon = null // { pos } when `want` is the weapon her death dropped
  // 261215 (pass 85): the last drop she swam for or climbed to and did not get.
  let missed = null // { pos, why, kind: 'water'|'high' }
  let swam = false
  const start = bot.entity?.position ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z } : null
  const keepItems = want ? [want] : []
  const blocksHave = () => junkBlocks(bot, keepItems).reduce((n, b) => n + b.count, 0)
  if (want) {
    try {
      const d = lostWeaponDrop(bot)
      if (d && d.weapon === want) ownWeapon = { pos: d.pos && !d.otherDim ? d.pos : null }
    } catch { /* plain pickup */ }
  }

  for (let i = 0; i < MAX_ITEMS; i++) {
    if (signal?.aborted) break
    const here = bot.entity?.position
    if (!here) break
    let best = null
    let bestD = Infinity
    for (const e of Object.values(bot.entities ?? {})) {
      if (!isItemEntity(e) || !e.position || e.isValid === false) continue
      if (attempted.has(e.id)) continue
      if (want) {
        const it = droppedItemName(e)
        if (!it || it.name !== want) continue
      }
      const d = e.position.distanceTo(here)
      // 261215 (pass 85): high up, but within a pillar of the blocks she has.
      const high = e.position.y > here.y + ABOVE_LIMIT
      const climbable = high && e.position.y <= here.y + BUILD_UP_MAX + 2 &&
        pillarBlocksFor(e.position.y, here.y) <= blocksHave()
      // 261019 (pass 19): remember the nearest one left out, so "nothing
      // here" can say where the closest one actually is.
      if ((high && !climbable) || d > maxDistance) {
        if (!givenDropFor(bot, e) && (!skipped || d < skipped.d)) {
          skipped = { d, pos: e.position, above: e.position.y > here.y + ABOVE_LIMIT ? Math.round(e.position.y - here.y) : 0 }
        }
        continue
      }
      const given = givenDropFor(bot, e)
      if (given) {
        if (!left.has(e.id)) left.set(e.id, given)
        continue
      }
      const rank = ownWeapon?.pos
        ? Math.hypot(e.position.x - ownWeapon.pos.x, e.position.y - ownWeapon.pos.y, e.position.z - ownWeapon.pos.z)
        : d
      if (rank < bestD) { bestD = rank; best = e }
    }
    if (!best) break
    seen++
    attempted.add(best.id)
    // Digging is allowed unless the drop is wood (dropWalkOpts): a mined
    // block's drop usually sits in the hole it left. goTo cancels a dig the
    // pathfinder leaves running when the walk ends.
    const it = droppedItemName(best)
    // 261019 (pass 19): resume, so a mob hit on the way does not end the
    // walk to the drop.
    const walkMs = Math.max(WALK_MS, 1500 + Math.ceil(best.position.distanceTo(here) * WALK_MS_PER_BLOCK))
    const walkOpts = { ...dropWalkOpts(it?.name), resume: true }
    // 261215 (pass 85): already swimming and the drop is in the same water:
    // the pathfinder does not plan through water, so straight to the swim.
    const swimFirst = inDeepWater(bot) && dropInWater(bot, best.position)
    const walked = swimFirst ? null : await walkToDrop(bot, best, walkMs, signal, goTo, walkOpts)
    if (signal?.aborted) break
    await sleep(SETTLE_MS)
    if (signal?.aborted) break
    // 261215 (quality pass 85): the walk did not get it.
    if (stillThere(bot, best) && dropInWater(bot, best.position)) {
      // In water: swim out to it and dive (swimPickup.js).
      swam = true
      const sw = await swimToDrop(bot, best, { signal })
      if (signal?.aborted) break
      if (sw.status !== 'gone') missed = { pos: best.position.clone?.() ?? best.position, why: swimFailText(sw.status), kind: 'water' }
      await sleep(SETTLE_MS)
    } else if (stillThere(bot, best) && best.position.y > bot.entity.position.y + ABOVE_LIMIT) {
      // High up: pillar up beside it.
      const why = await climbToDrop(bot, best, { signal, goTo, keepItems, pillarTo, sleep })
      if (why === 'aborted' || signal?.aborted) break
      if (why !== 'gone') missed = { pos: best.position, why, kind: 'high' }
    } else if (stillThere(bot, best) && walked != null && !String(walked).startsWith('reached') && !lavaBetween(bot, bot.entity.position, best.position)) {
      // On land and the walk failed: once more, letting the pathfinder
      // sprint-jump a gap (a 2-wide trench) and, with junk blocks in the bag,
      // bridge or step up with them. Never across or next to lava: a sword
      // on a one-block island in a lava pool stays there (a sprint jump
      // onto it left her on the island, surrounded by lava).
      const canPlace = blocksHave() > 0
      await walkToDrop(bot, best, walkMs, signal, goTo, { ...walkOpts, sprint: true, ...(canPlace ? { canPlace: true, keepItems } : {}) })
      if (signal?.aborted) break
      await sleep(SETTLE_MS)
    }
    if (ownWeapon && (inventoryCounts(bot)?.get(want) ?? 0) > (before?.get(want) ?? 0)) break
  }

  // 261215 (pass 85): out of the water after a swim, the way a player
  // would; she does not stay treading water (or sinking) between actions.
  if (swam && !signal?.aborted && inDeepWater(bot)) {
    try { await swimToShore(bot, start, { signal, budgetMs: SHORE_BACK_MS }) } catch {}
  }

  const got = gained(before, inventoryCounts(bot))
  const what = want ?? 'dropped items'
  if (got.length) {
    const prefix = signal?.aborted ? 'aborted after picking up' : 'picked up'
    return `${prefix} ${got.join(', ')}`
  }
  if (signal?.aborted) return 'aborted'
  if (seen === 0 && left.size > 0) {
    const g = [...left.values()][0]
    return `nothing picked up: the ${g.item} on the ground is what you gave ${g.to ?? 'the player'}, left there for them`
  }
  if (seen === 0) {
    // 261019 (pass 19): "no stone_sword within 4m" while the sword was
    // already in her inventory (auto-collected on the walk) sent her looking
    // for it again. Say what she has and where the nearest drop really is.
    const parts = [`no ${what} on the ground within ${maxDistance}m`]
    const have = want ? (before?.get(want) ?? 0) : 0
    if (have > 0) parts.push(`you already have ${have} ${want} in your inventory`)
    if (skipped) {
      const at = `${Math.floor(skipped.pos.x)},${Math.floor(skipped.pos.y)},${Math.floor(skipped.pos.z)}`
      const blocks = blocksHave()
      parts.push(skipped.above > 0
        ? `the nearest is ${skipped.above} blocks above you at ${at}; get up there first${skipped.d > maxDistance ? '' : blocks === 0 ? ' (you have no dirt, cobblestone or similar blocks to build up with)' : skipped.above > BUILD_UP_MAX + 2 ? ' (too high to pillar up to from here)' : ` (you have ${blocks} blocks to build up with, not enough to reach it)`}`
        : `the nearest is ${skipped.d.toFixed(0)}m away at ${at}; goTo near it first${maxDistance < 32 ? ', or pickup with a larger maxDistance (up to 32)' : ''}`)
    }
    return parts.join('; ')
  }
  if (missed?.why) {
    const at = `${Math.floor(missed.pos.x)},${Math.floor(missed.pos.y)},${Math.floor(missed.pos.z)}`
    const where = missed.kind === 'water' ? `it is in the water at ${at}` : `it is up at ${at}`
    return `could not pick up the ${what}: ${where} and ${missed.why}`
  }
  return `could not pick up the ${what} (walked to ${seen}, nothing reached your inventory; they may be out of reach or your inventory is full)`
}
