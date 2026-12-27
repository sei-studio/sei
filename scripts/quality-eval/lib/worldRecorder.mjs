// scripts/quality-eval/lib/worldRecorder.mjs: writes down the game state
// around the companion while a session runs, so claimCheck.mjs can look up what
// was true at the moment a line was shown. Harness only: it reads the live
// mineflayer bot the eval process already holds and never touches bot code.
//
//   world.jsonl          { kind: 'state', t, pos, hp, food, inv, held, blocks, mobs, items, player }
//     the companion's client. Written when anything changed (looked at
//     4 times a second) and at least every 2 s, so between two lines the
//     older one holds.
//   player.world.jsonl   { kind: 'player', t, hp, inv }
//     the test player's own client: what is really in their bag.
//
// Runs recorded before this (all up to 2026-12-27) have neither file. There the
// only full states are the ones in her prompts, up to 30 s apart, and what the
// player carries is not known at all.
import fs from 'node:fs'
import { HOSTILE, WATCHED_BLOCK } from './claimRecord.mjs'

export const TICK_MS = 250
export const HOLD_MS = 2000
const MOB_RANGE = 40, ITEM_RANGE = 24, BLOCK_RANGE = 16, BLOCK_EVERY_MS = 1000

const r1 = (n) => Math.round(n * 10) / 10
const at = (p) => (p ? { x: r1(p.x), y: r1(p.y), z: r1(p.z) } : null)
const bagOf = (bot) => {
  const inv = {}
  for (const it of bot?.inventory?.items?.() ?? []) inv[it.name] = (inv[it.name] ?? 0) + it.count
  // items() leaves out the off hand.
  const off = bot?.inventory?.slots?.[45]
  if (off) inv[off.name] = (inv[off.name] ?? 0) + off.count
  return inv
}
const healthOf = (bot, e) => {
  const i = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf('health') ?? -1
  const v = i < 0 ? null : e.metadata?.[i]
  return typeof v === 'number' && v >= 0 && v <= 1024 ? r1(v) : null
}
function droppedItem(e) {
  try { const it = e.getDroppedItem?.(); if (it) return { name: it.name, n: it.count } } catch { /* metadata not in yet */ }
  return null
}

/** Watched blocks (tables, furnaces, beds, chests, doors, torches, slabs) within 16 blocks. */
function watched(bot) {
  const ids = (bot.__qeWatchIds ??= Object.values(bot.registry?.blocksByName ?? {}).filter((b) => WATCHED_BLOCK.test(b.name)).map((b) => b.id))
  if (!ids.length || !bot.findBlocks) return []
  return bot.findBlocks({ matching: ids, maxDistance: BLOCK_RANGE, count: 24 }).map((p) => ({ name: bot.blockAt(p, false)?.name ?? null, n: 1, pos: { x: p.x, y: p.y, z: p.z } })).filter((b) => b.name)
}

/** One state of the world around the companion, or null before it has a body. */
export function stateOf(bot, player, blocks = []) {
  const me = bot?.entity?.position
  if (!me) return null
  const mobs = [], items = []
  let owner = null
  for (const e of Object.values(bot.entities ?? {})) {
    if (!e?.position || e === bot.entity) continue
    const d = me.distanceTo(e.position)
    if (e.type === 'player') { if (e.username === player) owner = { pos: at(e.position), hp: healthOf(bot, e), held: e.heldItem?.name ?? null } } else if (HOSTILE.has(e.name)) { if (d <= MOB_RANGE) mobs.push({ name: e.name, id: e.id, pos: at(e.position) }) } else if (e.name === 'item' && d <= ITEM_RANGE) { const it = droppedItem(e); if (it) items.push({ ...it, pos: at(e.position) }) }
  }
  return { pos: at(me), hp: typeof bot.health === 'number' ? r1(bot.health) : null, food: bot.food ?? null, inv: bagOf(bot), held: bot.heldItem?.name ?? null, blocks, mobs, items, player: owner }
}

function writer(file, make, { tickMs = TICK_MS, holdMs = HOLD_MS, onWarn = () => {} } = {}) {
  let last = '', lastT = 0, warned = false, n = 0, busy = 0
  const tick = () => {
    const t = Date.now()
    try {
      const s = make(t)
      if (!s) return
      const body = JSON.stringify(s)
      if (body !== last || t - lastT >= holdMs) { fs.appendFileSync(file, `{"kind":${JSON.stringify(s.kind ?? 'state')},"t":${t},${body.slice(1)}\n`); last = body; lastT = t; n++ }
    } catch (e) { if (!warned) { warned = true; onWarn(`world recorder: ${e?.message}`) } }
    busy += Date.now() - t
  }
  const h = setInterval(tick, tickMs)
  h.unref?.()
  return { tick, stop() { clearInterval(h); return { samples: n, busyMs: busy } } }
}

/** Record the companion's world to file until its connection ends. */
export function recordWorld(bot, { file, player, ...opts }) {
  let blocks = [], blocksT = 0
  const w = writer(file, (t) => {
    if (t - blocksT >= BLOCK_EVERY_MS && bot.entity) { blocksT = t; blocks = watched(bot) }
    const s = stateOf(bot, player, blocks)
    // Dead: no state, so nothing is read as "has an empty bag".
    return s && s.hp !== 0 ? s : null
  }, opts)
  bot.once?.('end', () => w.stop())
  return w
}

/** Record what the test player carries, from its own client. */
export function recordPlayer(bot, { file, ...opts }) {
  const w = writer(file, () => (bot.entity ? { kind: 'player', hp: typeof bot.health === 'number' ? r1(bot.health) : null, inv: bagOf(bot) } : null), opts)
  bot.once?.('end', () => w.stop())
  return w
}
