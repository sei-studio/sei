// src/behaviors/place.js — place a block against a reference face (D-22)
import { adventureMode, adventureText } from './adventure.js'
import { Vec3 } from 'vec3'
import { resolveBlock, isStaleHandle } from '../observers/targeting.js'
import { reason } from '../../../brain/errStrings.js'
import { liveCount, hasLiveInventory, waitInventoryQuiet } from '../observers/liveInventory.js'
import { recordOwnStation } from '../observers/ownStations.js'
import { goTo } from './pathfind.js'
import { checkPlaceCell, findPlaceSpots, findOpenStandSpot, openKind } from './placeSpots.js'

export const DEFAULT_TIMEOUT_MS = 4000
const RETRY_TIMEOUT_MS = 2500 // later spots in one placeBlock
const MAX_TRIES = 3 // spots tried per position
const STEP_TIMEOUT_MS = 8000 // the one step to a more open spot

const AIR = new Set(['air', 'cave_air', 'void_air'])

// 261012 (quality pass 5): placeBlock resolving is not proof the block is
// there. The eval had "placed crafting_table on barrier" with the table still
// in her bag, and she walked off to use a table that did not exist. After the
// server has had its say, the target cell must hold a block and the item must
// have left the bag (or the block must be the item itself).
const EMPTY_AFTER_PLACE = new Set([...AIR, 'water', 'lava'])
const PLACE_SETTLE = { quietMs: 250, minMs: 300, maxMs: 1200 }

async function verifyPlaced(bot, dest, itemName, before, oldName, refLoc, signal) {
  if (!dest || !hasLiveInventory(bot) || typeof bot.blockAt !== 'function') return `placed ${itemName} on ${placedOn(refLoc)}`
  if (await waitInventoryQuiet(bot, { ...PLACE_SETTLE, signal }) === 'aborted') return 'aborted'
  let blk = null
  try { blk = bot.blockAt(dest) } catch { blk = null }
  const after = liveCount(bot, itemName)
  const empty = !blk || EMPTY_AFTER_PLACE.has(blk.name)
  // 261215 (quality pass 86): the block there must be the one asked for. A
  // tower step of a walk that was still running switched her hand to dirt
  // between the equip and the place, the server put the dirt down, and this
  // said "placed crafting_table" (12-15 pass85 compare gather_craft-01-B).
  if (!empty && placesOwnBlock(bot, itemName) && !isBlockOf(itemName, blk.name)) {
    const kept = after >= before ? `; the ${itemName} is still in your inventory` : ''
    return blk.name === oldName
      ? `placing ${itemName} on ${refLoc} did not go through: the spot holds ${blk.name}${kept}`
      : `placing ${itemName} on ${refLoc} put down ${blk.name} instead (your hand switched to ${blk.name} as it went through)${kept}`
  }
  // 261013: a block named unlike its item (torch -> wall_torch, oak_sign ->
  // oak_wall_sign) that replaced what was there is placed, even when the
  // count did not drop (creative, or a slot update still on its way). One
  // that was there already and the count did not drop is not hers.
  if (empty || (after >= before && blk.name === oldName)) {
    const there = empty ? 'the spot is still empty' : `the spot holds ${blk.name}`
    return `placing ${itemName} on ${refLoc} did not go through: ${there} and the ${itemName} is still in your inventory`
  }
  return `placed ${itemName} on ${placedOn(refLoc)}`
}

/** Is `blockName` what placing the item `itemName` makes (wall_torch for torch, oak_wall_sign for oak_sign)? */
export function isBlockOf(itemName, blockName) {
  return blockName === itemName || String(blockName).replace(/(^|_)wall_/, '$1') === itemName
}

/** Does the item place a block of its own name? Unknown (no registry) counts as no. */
function placesOwnBlock(bot, itemName) {
  try { return !!bot.registry?.blocksByName?.[itemName] } catch { return false }
}

/**
 * 261215 (quality pass 86): hold the item right before each try. Something
 * else that steers the body (a walk's tower step, a tool pick) can change the
 * hand after placeBlock's first equip, and the server places whatever is held.
 * Fakes without a heldItem are taken at their word. Returns null when held.
 */
export async function holdForPlace(bot, itemName) {
  if (bot.heldItem === undefined) return null
  if (bot.heldItem?.name === itemName) return null
  const it = bot.inventory?.items?.().find((i) => i.name === itemName)
  if (!it) return `no ${itemName} in inventory`
  try { await bot.equip(it, 'hand') } catch (err) {
    const r = reason(err)
    return r ? `cannot hold ${itemName} to place: ${r}` : `cannot hold ${itemName} to place`
  }
  if (bot.heldItem?.name === itemName) return null
  return `cannot hold ${itemName} to place: your hand still holds ${bot.heldItem?.name ?? 'nothing'}`
}

// 261114 (quality pass 55): a placed block is told without coordinates.
// "placed crafting_table on grass_block @174,70,-2" was read out in chat
// ("already got one down at 174,70,-2 lol"). It goes beside her, and the
// snapshot lists it with its coordinates for the tools and where it is in
// words. Words here would go stale in the history once she walks off (a
// "right by you" she repeated 13 blocks away). Failures keep the
// coordinates for aiming a retry.
const placedOn = (refLoc) => refLoc.replace(/ @.*$/, '')

function tryPlace(bot, refBlock, faceVector, itemName, timeoutMs, signal) {
  const rp = refBlock.position
  const refLoc = rp ? `${refBlock.name ?? 'block'} @${rp.x},${rp.y},${rp.z}` : (refBlock.name ?? 'block')
  const dest = rp && faceVector ? new Vec3(rp.x + faceVector.x, rp.y + faceVector.y, rp.z + faceVector.z) : null
  const before = liveCount(bot, itemName)
  let oldName = null
  try { oldName = dest && typeof bot.blockAt === 'function' ? (bot.blockAt(dest)?.name ?? null) : null } catch { oldName = null }
  const op = holdForPlace(bot, itemName)
    .then((notHeld) => notHeld ?? bot.placeBlock(refBlock, faceVector)
      .then(() => verifyPlaced(bot, dest, itemName, before, oldName, refLoc, signal)))
    .then((r) => {
      // 261017 (pass 14b): a station she put down is hers for the progression spine.
      if (dest && typeof r === 'string' && r.startsWith('placed ')) recordOwnStation(bot, itemName, dest)
      return r
    })
    .catch((err) => {
      const r = reason(err)
      return r ? `cannot place ${itemName} on ${refLoc}: ${r}` : `cannot place ${itemName} on ${refLoc}`
    })
  const tmo = new Promise((r) => setTimeout(() => r(`timeout placing ${itemName} on ${refLoc}`), timeoutMs))
  const abrt = new Promise((r) => {
    if (!signal) return
    signal.addEventListener('abort', () => r('aborted'), { once: true })
  })
  return Promise.race([op, tmo, abrt])
}

const placed = (r) => r === 'aborted' || (typeof r === 'string' && r.startsWith('placed '))
// The item left the bag or the hand would not take it: no other spot helps.
const handFail = (r) => typeof r === 'string' && /^(no \S+ in inventory|cannot hold )/.test(r)
const done = (r) => placed(r) || handFail(r)

export async function placeBlockAction(args, bot, config) {
  const signal = config?.signal
  if (signal?.aborted) return 'aborted'

  // 261212 (deep sweep): adventure mode places nothing; say why.
  if (adventureMode(bot)) return adventureText('place', args.block)
  const itemName = args.block
  let invItem = bot.inventory.items().find((i) => i.name === itemName)
  if (!invItem && hasLiveInventory(bot)) {
    // 261012: an item crafted or picked up a moment ago may still be landing.
    if (await waitInventoryQuiet(bot, { quietMs: 250, maxMs: 1000, signal }) === 'aborted') return 'aborted'
    invItem = bot.inventory.items().find((i) => i.name === itemName)
  }
  if (!invItem) return `no ${itemName} in inventory`

  try {
    await bot.equip(invItem, 'hand')
  } catch (err) {
    const r = reason(err)
    return r ? `cannot hold ${itemName} to place: ${r}` : `cannot hold ${itemName} to place`
  }

  const timeoutMs = args.timeout_ms ?? config?.place_timeout_ms ?? DEFAULT_TIMEOUT_MS
  // build (and any caller naming an exact face) owns its geometry: one strict
  // attempt against the cell it chose, no near-bot fallback.
  const hasExplicitFace = !!args.faceVector
  const referenceBlock = await resolveBlock(args.against ?? {}, bot)

  if (hasExplicitFace) {
    if (!referenceBlock) return isStaleHandle(args.against ?? {}) ? 'stale reference block' : 'no reference block'
    const fv = args.faceVector
    return tryPlace(bot, referenceBlock, new Vec3(fv.x, fv.y, fv.z), itemName, timeoutMs, signal)
  }

  // Model path ("place X near me"). 261108 (quality pass 46): every open cell
  // in reach is ranked (placeSpots.js) and the best few are tried; with none,
  // or none that took the block, she steps to the nearest open standing spot
  // once and tries again.
  const tried = new Set()
  const attempt = async (spots, budget) => {
    let last = null
    for (const s of spots) {
      if (budget <= 0) break
      const key = `${s.cell.x},${s.cell.y},${s.cell.z}`
      if (tried.has(key)) continue
      tried.add(key)
      budget--
      // A later try gets a shorter wait: a refused place never lands.
      const r = await tryPlace(bot, s.refBlk, s.face, itemName, tried.size === 1 ? timeoutMs : Math.min(timeoutMs, RETRY_TIMEOUT_MS), signal)
      if (done(r)) return r
      last = r
      if (signal?.aborted) return 'aborted'
    }
    return last
  }
  // Her own aim first, when it names a cell a block can go in: the top of
  // `against`, or `against` itself when it is a grass tuft or water.
  let lastErr = null
  if (referenceBlock?.position) {
    const rp = referenceBlock.position
    const cell = openKind(referenceBlock) ? { x: rp.x, y: rp.y, z: rp.z } : { x: rp.x, y: rp.y + 1, z: rp.z }
    const own = checkPlaceCell(bot, cell)
    if (own) {
      const r = await attempt([own], 1)
      if (done(r)) return r
      lastErr = r
    }
  }
  const spots = findPlaceSpots(bot)
  const dry = spots.filter((s) => s.kind !== 'wet')
  if (dry.length) {
    const r = await attempt(dry, MAX_TRIES)
    if (done(r)) return r
    lastErr = r ?? lastErr
  }
  if (signal?.aborted) return 'aborted'
  // Nothing dry beside her took it: one step to an open spot, then again.
  const stand = findOpenStandSpot(bot)
  let stepped = null
  if (stand) {
    const walk = await goTo(bot, stand.x, stand.y, stand.z, 0.5, STEP_TIMEOUT_MS, signal)
    if (walk === 'aborted' || signal?.aborted) return 'aborted'
    stepped = stand
    const r = await attempt(findPlaceSpots(bot, { dryOnly: true }), MAX_TRIES)
    if (handFail(r)) return r
    if (placed(r)) return `${r} (stepped to ${stand.x},${stand.y},${stand.z} first: no open spot right beside you)`
    lastErr = r ?? lastErr
  }
  // Last resort: the water around her.
  const wet = findPlaceSpots(bot).filter((s) => s.kind === 'wet')
  if (wet.length) {
    const r = await attempt(wet, 1)
    if (handFail(r)) return r
    if (placed(r)) return `${r} (into the water: there was no dry spot in reach)`
    lastErr = r ?? lastErr
  }
  // The spots were fine; the hand was not (see holdForPlace).
  if (/ put down \S+ instead /.test(lastErr ?? '')) return `couldn't place ${itemName}: ${lastErr}`
  const why = lastErr && !/^no /.test(lastErr) ? ` Last try: ${lastErr}.` : ''
  const step = stepped ? `, even after stepping to ${stepped.x},${stepped.y},${stepped.z}` : ''
  return `couldn't place ${itemName}: no open spot in reach${step}.${why} Walk a few blocks onto open, flat ground and try placeBlock again.`
}
