// src/behaviors/place.js — place a block against a reference face (D-22)
import { adventureMode, adventureText } from './adventure.js'
import { Vec3 } from 'vec3'
import { resolveBlock, isStaleHandle } from '../observers/targeting.js'
import { reason } from '../../../brain/errStrings.js'
import { liveCount, hasLiveInventory, waitInventoryQuiet } from '../observers/liveInventory.js'
import { recordOwnStation } from '../observers/ownStations.js'
import { goTo } from './pathfind.js'
import { checkPlaceCell, findPlaceSpots, findOpenStandSpot, findSpotsNearPlayer, NEAR_PLAYER_MAX, openKind } from './placeSpots.js'

export const DEFAULT_TIMEOUT_MS = 4000
const RETRY_TIMEOUT_MS = 2500 // later spots in one placeBlock
const MAX_TRIES = 3 // spots tried per position
const STEP_TIMEOUT_MS = 8000 // the one step to a more open spot
// T757 (261221): placeBlock's `near`. She walks over first when the player
// is farther than NEAR_WALK_FROM, to within NEAR_WALK_RANGE of them, like
// give's walk. After a walk that ends farther than NEAR_GIVE_UP she does not
// place.
export const NEAR_WALK_FROM = 3
const NEAR_WALK_RANGE = 2
const NEAR_GIVE_UP = 5

const AIR = new Set(['air', 'cave_air', 'void_air'])

// 261012 (quality pass 5): placeBlock resolving is not proof the block is
// there. The eval had "placed crafting_table on barrier" with the table still
// in her bag, and she walked off to use a table that did not exist. After the
// server has had its say, the target cell must hold a block and the item must
// have left the bag (or the block must be the item itself).
const EMPTY_AFTER_PLACE = new Set([...AIR, 'water', 'lava'])
const PLACE_SETTLE = { quietMs: 250, minMs: 300, maxMs: 1200 }

async function verifyPlaced(bot, dest, refPos, itemName, before, old, oldRef, refLoc, signal, relate = true) {
  if (!dest || !hasLiveInventory(bot) || typeof bot.blockAt !== 'function') return `placed ${itemName} on ${placedOn(refLoc)}`
  if (await waitInventoryQuiet(bot, { ...PLACE_SETTLE, signal }) === 'aborted') return 'aborted'
  let blk = null
  try { blk = bot.blockAt(dest) } catch { blk = null }
  // 261220 (pass 86 follow-up): in creative the count never drops, so it says
  // nothing about whether the place went through; the cell's state does.
  const creative = bot.game?.gameMode === 'creative'
  const after = liveCount(bot, itemName)
  const kept = !creative && after >= before
  const empty = !blk || EMPTY_AFTER_PLACE.has(blk.name)
  // A slab placed on top of a bottom slab merges into it: the cell beyond the
  // face stays empty and the slab clicked on turns double.
  if (empty && mergedSlab(bot, refPos, itemName, oldRef)) {
    const side = dest.y < refPos.y ? 'under' : 'on top of'
    return `placed ${itemName} ${side} the ${itemName} that was there: the two halves joined into one full block (a double slab)`
  }
  // 261215 (quality pass 86): the block there must be the one asked for. A
  // tower step of a walk that was still running switched her hand to dirt
  // between the equip and the place, the server put the dirt down, and this
  // said "placed crafting_table" (12-15 pass85 compare gather_craft-01-B).
  // Items that place a differently named block (redstone -> redstone_wire,
  // carrot -> carrots, torch -> wall_torch) are looked up in the registry.
  const makes = blocksPlacedBy(bot.registry, itemName)
  if (!empty && makes.size && !makes.has(blk.name) && !isBlockOf(itemName, blk.name)) {
    const still = kept ? `; the ${itemName} is still in your inventory` : ''
    return blk.name === old?.name
      ? `placing ${itemName} on ${refLoc} did not go through: the spot holds ${blk.name}${still}`
      : `placing ${itemName} on ${refLoc} put down ${blk.name} instead (your hand switched to ${blk.name} as it went through)${still}`
  }
  // 261013: a block named unlike its item (torch -> wall_torch, oak_sign ->
  // oak_wall_sign) that replaced what was there is placed, even when the
  // count did not drop (creative, or a slot update still on its way). A cell
  // that did not change (same block, same state) and a count that did not
  // drop is not hers; a slab that turned double or a snow layer that grew did
  // change.
  if (empty || (!cellChanged(old, blk) && (creative || kept))) {
    const there = empty ? 'the spot is still empty' : `the spot holds ${blk.name}`
    return `placing ${itemName} on ${refLoc} did not go through: ${there} and the ${itemName} is still in your inventory`
  }
  return `placed ${itemName} on ${placedOn(refLoc)}${relate ? besideSame(bot, dest, blk) : ''}`
}

// 261224 (T785): "put another slab on top of that one" was placed on the
// grass beside the first slab, the result said "placed oak_slab on
// grass_block", and she told the player "two slabs stacked" (12-23 held-out
// camp night). A block that lands near one of its own kind says so, and that
// it is not on it. Beds and doors are two cells of one block, so their other
// half never counts.
const SAME_NEAR = 5
function besideSame(bot, dest, blk) {
  const name = blk?.name
  if (!name || blk.boundingBox !== 'block' || /(_bed|_door)$/.test(name)) return ''
  const at = (dx, dy, dz) => { try { return bot.blockAt(new Vec3(dest.x + dx, dest.y + dy, dest.z + dz)) } catch { return null } }
  if (at(0, -1, 0)?.name === name) return ''
  let best = null
  for (let dx = -SAME_NEAR; dx <= SAME_NEAR; dx++) {
    for (let dz = -SAME_NEAR; dz <= SAME_NEAR; dz++) {
      if (dx === 0 && dz === 0) continue
      const d = Math.max(Math.abs(dx), Math.abs(dz))
      if (best !== null && d >= best) continue
      for (const dy of [0, -1, 1]) {
        if (at(dx, dy, dz)?.name === name) { best = d; break }
      }
    }
  }
  if (best === null) return ''
  const where = best === 1 ? 'right beside' : `${best} blocks from`
  return `, ${where} the ${name} that was already there, not on top of it`
}

/** Is `blockName` what placing the item `itemName` makes (wall_torch for torch, oak_wall_sign for oak_sign)? */
export function isBlockOf(itemName, blockName) {
  return blockName === itemName || String(blockName).replace(/(^|_)wall_/, '$1') === itemName
}

// Placements minecraft-data's drops do not show: the crop block has an item
// of its own name (wheat), or the block changes as it lands.
const EXTRA_PLACEMENTS = [['wheat_seeds', 'wheat'], ['sponge', 'wet_sponge']]
const PLACEMENT_INDEX = new WeakMap()

/**
 * 261220 (pass 86 follow-up): the block names placing `itemName` can leave
 * in the cell. Its own block, its wall forms (torch -> wall_torch, skulls,
 * banners, signs), and blocks with no item of their own that drop it
 * (bamboo -> bamboo_sapling, redstone -> redstone_wire, string -> tripwire,
 * carrot -> carrots, sweet_berries -> sweet_berry_bush, melon_seeds ->
 * melon_stem, cocoa_beans -> cocoa, glow_berries -> cave_vines). A block that
 * has its own item (dirt, stone) never counts as another item's. Empty when
 * there is no registry or the item places no block.
 */
export function blocksPlacedBy(registry, itemName) {
  if (!registry || typeof registry !== 'object') return new Set()
  let idx = PLACEMENT_INDEX.get(registry)
  if (!idx) {
    idx = new Map()
    try { buildPlacementIndex(registry, idx) } catch { /* a partial registry: what was indexed stands */ }
    PLACEMENT_INDEX.set(registry, idx)
  }
  return idx.get(itemName) ?? new Set()
}

function buildPlacementIndex(reg, idx) {
  const items = reg.itemsByName ?? {}
  const add = (item, block) => {
    if (!item || item === 'air' || !items[item]) return
    let s = idx.get(item)
    if (!s) idx.set(item, (s = new Set()))
    s.add(block)
  }
  const dropName = (d) => {
    const id = typeof d === 'number' ? d : (d?.drop?.id ?? d?.drop ?? d?.id)
    return typeof id === 'number' ? reg.items?.[id]?.name : null
  }
  for (const b of reg.blocksArray ?? Object.values(reg.blocks ?? {})) {
    const name = b?.name
    if (!name) continue
    if (items[name]) { add(name, name) }
    const bare = name.replace(/(^|_)wall_/, '$1')
    if (bare !== name) add(bare, name)
    if (name.endsWith('_concrete_powder') && reg.blocksByName?.[name.replace(/_powder$/, '')]) add(name, name.replace(/_powder$/, ''))
    if (items[name]) continue
    for (const d of b.drops ?? []) add(dropName(d), name)
    for (const d of reg.blockLoot?.[name]?.drops ?? []) add(d?.item, name)
  }
  for (const [item, block] of EXTRA_PLACEMENTS) if (reg.blocksByName?.[block]) add(item, block)
}

// A cell as it was before the place: name, state and slab type.
function cellOf(bot, pos) {
  if (!pos || typeof bot.blockAt !== 'function') return null
  try { return describeCell(bot.blockAt(pos)) } catch { return null }
}
function describeCell(b) {
  if (!b) return null
  let type = null
  try { type = b.getProperties?.()?.type ?? null } catch { type = null }
  return { name: b.name, stateId: b.stateId, type }
}

/** Did the place change the cell? States when both are known, else name and slab type. */
function cellChanged(old, blk) {
  const now = describeCell(blk)
  if (!old || !now) return (old?.name ?? null) !== (now?.name ?? null)
  if (old.name !== now.name) return true
  if (typeof old.stateId === 'number' && typeof now.stateId === 'number') return old.stateId !== now.stateId
  return old.type !== now.type
}

/**
 * 261224 (T785): placing a slab against the open face of a single slab of
 * the same kind (the top of a bottom slab, the underside of a top slab) does
 * not fill the cell beyond the face: the server turns the clicked slab into a
 * double slab.
 */
export function mergesInto(oldRef, itemName, face) {
  if (!oldRef || !face || !/_slab$/.test(itemName) || oldRef.name !== itemName) return false
  return (oldRef.type === 'bottom' && face.y === 1) || (oldRef.type === 'top' && face.y === -1)
}

/**
 * 261224 (T785): the place itself. mineflayer's placeBlock waits up to 5 s
 * for the cell beyond the face to change and then throws. A slab that merges
 * changes the clicked cell instead, so on a real server "another slab on top
 * of that one" merged and still hit place.js's 4 s timeout; the fallback then
 * put a second slab on the grass and the result said "placed oak_slab on
 * grass_block" (repro: scripts/quality-eval/slab-repro.mjs, slab_aim 0/1 on
 * dev). For a merge this sends the place and waits for the clicked cell;
 * verifyPlaced then reads what is there. Fakes without _genericPlace keep
 * placeBlock.
 */
async function placeOnto(bot, refBlock, faceVector, merging, timeoutMs) {
  if (!merging || typeof bot._genericPlace !== 'function' || typeof bot.on !== 'function') return bot.placeBlock(refBlock, faceVector)
  const ev = `blockUpdate:${refBlock.position}`
  let finish = () => {}
  const changed = new Promise((resolve) => {
    const on = (was, now) => { if (!now || was?.stateId !== now.stateId) finish() }
    const t = setTimeout(() => finish(), Math.max(500, timeoutMs - 1500))
    finish = () => { clearTimeout(t); bot.removeListener(ev, on); resolve() }
    bot.on(ev, on)
  })
  try {
    await bot._genericPlace(refBlock, faceVector, { swingArm: 'right' })
  } catch (err) { finish(); throw err }
  await changed
}

/** The slab clicked on is the item's and turned double (it was not before). */
function mergedSlab(bot, refPos, itemName, oldRef) {
  if (!refPos || !/_slab$/.test(itemName) || oldRef?.type === 'double') return false
  const now = cellOf(bot, refPos)
  return now?.name === itemName && now.type === 'double'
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

function tryPlace(bot, refBlock, faceVector, itemName, timeoutMs, signal, { relate = true } = {}) {
  const rp = refBlock.position
  const refLoc = rp ? `${refBlock.name ?? 'block'} @${rp.x},${rp.y},${rp.z}` : (refBlock.name ?? 'block')
  const dest = rp && faceVector ? new Vec3(rp.x + faceVector.x, rp.y + faceVector.y, rp.z + faceVector.z) : null
  const before = liveCount(bot, itemName)
  const old = cellOf(bot, dest)
  const oldRef = cellOf(bot, rp)
  const op = holdForPlace(bot, itemName)
    .then((notHeld) => notHeld ?? placeOnto(bot, refBlock, faceVector, mergesInto(oldRef, itemName, faceVector), timeoutMs)
      .then(() => verifyPlaced(bot, dest, rp, itemName, before, old, oldRef, refLoc, signal, relate)))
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

// The player `near` names, as { username, entity } (registry.js passes
// give's resolveRecipient, which knows the name she calls the player by).
function lookupPlayer(bot, who) {
  const players = bot?.players ?? {}
  if (players[who]) return { username: who, entity: players[who].entity ?? null }
  const lc = String(who).toLowerCase()
  for (const [name, p] of Object.entries(players)) {
    if (name.toLowerCase() === lc) return { username: name, entity: p?.entity ?? null }
  }
  return null
}

function distance(a, b) {
  if (!a || !b) return Infinity
  const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
  return Number.isFinite(d) ? d : Infinity
}

/**
 * T757 (261221): the walk over for placeBlock's `near`. "Put the table down
 * here" from more than a few blocks away used to be goTo, then placeBlock on
 * the walk's completion turn, and that turn also carried the hand-over note
 * for older lines: she placed the table on 4 of 8 arrivals (12-20 trend
 * night, o4 class-2 report M2). give already walks and hands over in one
 * call. Returns { ent } (the player's entity after the walk) or { fail }.
 */
async function walkNearPlayer(args, bot, config, itemName, deps) {
  const who = String(args.near).trim()
  const owner = deps.resolvePlayer(bot, who, config)
  let ent = owner?.entity ?? owner?.player?.entity ?? null
  const reEnt = () => (deps.resolvePlayer(bot, who, config)?.entity ?? deps.resolvePlayer(bot, who, config)?.player?.entity ?? ent)
  if (!ent?.position) return { fail: `cannot see ${who} nearby, so nothing was placed; the ${itemName} is still in your inventory. Walk to them first` }
  if (distance(bot.entity?.position, ent.position) <= NEAR_WALK_FROM) return { ent, walked: false }
  const p = ent.position
  const timeoutMs = config?.pathfinder_timeout_ms ?? 12000
  const walked = await deps.goTo(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), NEAR_WALK_RANGE, timeoutMs, config?.signal)
  if (config?.signal?.aborted || String(walked).startsWith('aborted')) return { fail: 'aborted' }
  ent = reEnt()
  const after = distance(bot.entity?.position, ent?.position)
  if (after > NEAR_GIVE_UP || !ent?.position) {
    const gap = Number.isFinite(after) ? ` (${after.toFixed(1)}m away)` : ''
    const w = String(walked)
    const why = /[.:] /.test(w) ? ` ${w}` : ` The walk ended: ${w}.`
    return { fail: `could not get to ${who}${gap}, so nothing was placed; the ${itemName} is still in your inventory.${why}` }
  }
  return { ent, walked: true }
}

// Where a placeBlock with `against` aims: the cell, whether it can take a
// block (`own`, else `why` not), and the spot in words for the result.
function aimCell(bot, ref) {
  const rp = ref.position
  const open = openKind(ref)
  const cell = open ? { x: rp.x, y: rp.y, z: rp.z } : { x: rp.x, y: rp.y + 1, z: rp.z }
  const why = {}
  const own = checkPlaceCell(bot, cell, null, why)
  const aimed = `${open ? 'in' : 'on top of'} the ${ref.name ?? 'block'} at ${rp.x},${rp.y},${rp.z}`
  return { cell, own, aimed, why: why.reason ?? 'it is not an open spot' }
}
const aimMissed = (r, miss) => (miss && r !== 'aborted' ? `${r}. That is not where you aimed it: ${miss}` : r)

/**
 * @param {{ block: string, against?: object, faceVector?: object, near?: string, timeout_ms?: number }} args
 * @param {{ goTo?: typeof goTo, resolvePlayer?: (bot: any, who: string, config: any) => any }} [_deps]
 */
export async function placeBlockAction(args, bot, config, _deps) {
  const signal = config?.signal
  if (signal?.aborted) return 'aborted'
  const walkFn = _deps?.goTo ?? goTo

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

  // T757: walk over to the player first, before the item is in her hand.
  const near = typeof args.near === 'string' && args.near.trim() && !args.faceVector
    ? await walkNearPlayer(args, bot, config, itemName, { goTo: walkFn, resolvePlayer: _deps?.resolvePlayer ?? lookupPlayer })
    : null
  if (near?.fail) return near.fail
  if (signal?.aborted) return 'aborted'
  if (near) invItem = bot.inventory.items().find((i) => i.name === itemName) ?? invItem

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
    return tryPlace(bot, referenceBlock, new Vec3(fv.x, fv.y, fv.z), itemName, timeoutMs, signal, { relate: false })
  }

  // Model path ("place X near me"). 261108 (quality pass 46): every open cell
  // in reach is ranked (placeSpots.js) and the best few are tried; with none,
  // or none that took the block, she steps to the nearest open standing spot
  // once and tries again.
  const tried = new Set()
  let tries = 0
  const attempt = async (spots, budget) => {
    let last = null
    for (const s of spots) {
      if (budget <= 0) break
      const key = `${s.cell.x},${s.cell.y},${s.cell.z}`
      if (tried.has(key)) continue
      tried.add(key)
      budget--
      tries++
      // A later try gets a shorter wait: a refused place never lands.
      const r = await tryPlace(bot, s.refBlk, s.face, itemName, tries === 1 ? timeoutMs : Math.min(timeoutMs, RETRY_TIMEOUT_MS), signal)
      if (done(r)) return r
      last = r
      if (signal?.aborted) return 'aborted'
    }
    return last
  }
  // T757: beside the player first. What lands there is told as "next to
  // where X was standing" (past tense: words that stay true after she walks
  // off, see placedOn). With no open spot beside them, the search beside her
  // below is the fallback, and its result says so.
  let lastErr = null
  const who = near ? String(args.near).trim() : null
  const besideNote = near ? `, not right beside ${who}: there was no open spot next to them` : ''
  const withBeside = (r) => (placed(r) && r !== 'aborted' ? `${r}${besideNote}` : r)
  // 261224 (T785): when her aim was not used, a block that went down
  // somewhere else says so ("put another slab on top of that one" landed on
  // the grass and read as stacked).
  let aimMiss = null
  // Her own aim, when it names a cell a block can go in: the top of
  // `against`, or `against` itself when it is a grass tuft or water.
  const aim = referenceBlock?.position ? aimCell(bot, referenceBlock) : null
  if (near?.ent?.position) {
    // Never the player's own column, in the fallbacks below either: their
    // feet, their head, the block they stand on, the air over them.
    const pp = near.ent.position
    const px = Math.floor(pp.x), py = Math.floor(pp.y + 0.01), pz = Math.floor(pp.z)
    for (let dy = -1; dy <= 2; dy++) tried.add(`${px},${py + dy},${pz}`)
    const next = `, next to where ${who} was standing`
    // 261226 (T805): `near` with `against` ("put another slab on that one"
    // sent with near). An aim that is beside the player meets both, so it
    // goes first; any other aim gives way to `near`, and the result says so.
    if (aim) {
      const { x, y, z } = aim.cell
      if (tried.has(`${x},${y},${z}`)) {
        aimMiss = `the spot ${aim.aimed} is where ${who} was standing`
      } else if (Math.hypot(x + 0.5 - pp.x, z + 0.5 - pp.z) > NEAR_PLAYER_MAX) {
        aimMiss = `the spot ${aim.aimed} is not next to ${who}`
      } else if (aim.own) {
        const r = await attempt([aim.own], 1)
        if (placed(r) && r !== 'aborted') return `${r}${next}`
        if (done(r)) return r
        lastErr = r ?? lastErr
        aimMiss = `the spot ${aim.aimed} did not take it`
      } else {
        aimMiss = `the spot ${aim.aimed} was not tried, ${aim.why}`
      }
      if (signal?.aborted) return 'aborted'
    }
    const r = await attempt(findSpotsNearPlayer(bot, near.ent.position), MAX_TRIES)
    if (placed(r) && r !== 'aborted') return aimMissed(`${r}${next}`, aimMiss)
    if (done(r)) return r
    lastErr = r ?? lastErr
    if (signal?.aborted) return 'aborted'
  } else if (aim?.own) {
    const r = await attempt([aim.own], 1)
    if (done(r)) return r
    lastErr = r
    aimMiss = `the spot ${aim.aimed} did not take it`
  } else if (aim) {
    aimMiss = `the spot ${aim.aimed} was not tried, ${aim.why}`
  }
  const missed = (r) => aimMissed(withBeside(r), aimMiss)
  const spots = findPlaceSpots(bot)
  const dry = spots.filter((s) => s.kind !== 'wet')
  if (dry.length) {
    const r = await attempt(dry, MAX_TRIES)
    if (placed(r)) return missed(r)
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
    if (placed(r)) return missed(`${r} (stepped to ${stand.x},${stand.y},${stand.z} first: no open spot right beside you)`)
    lastErr = r ?? lastErr
  }
  // Last resort: the water around her.
  const wet = findPlaceSpots(bot).filter((s) => s.kind === 'wet')
  if (wet.length) {
    const r = await attempt(wet, 1)
    if (handFail(r)) return r
    if (placed(r)) return missed(`${r} (into the water: there was no dry spot in reach)`)
    lastErr = r ?? lastErr
  }
  // The spots were fine; the hand was not (see holdForPlace).
  if (/ put down \S+ instead /.test(lastErr ?? '')) return `couldn't place ${itemName}: ${lastErr}`
  const why = lastErr && !/^no /.test(lastErr) ? ` Last try: ${lastErr}.` : ''
  const step = stepped ? `, even after stepping to ${stepped.x},${stepped.y},${stepped.z}` : ''
  return `couldn't place ${itemName}: no open spot in reach${step}.${why} Walk a few blocks onto open, flat ground and try placeBlock again.`
}
