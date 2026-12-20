#!/usr/bin/env node
// scripts/quality-eval/pass86-repro.mjs: direct-mode (no LLM, $0) repros of
// quality pass 86 (12-15 pass85 compare, gather_craft-01-B 05:30-05:45): she
// crafted a crafting_table while holding dirt, placeBlock crafting_table put
// the DIRT down and reported "placed crafting_table", and craft furnace then
// failed "the table is not in reach" three times. Each trial boots a fresh
// companion in direct mode from --repo on the arena, sets up the bag, calls
// the actions straight and reads the world and the bag back from the server.
//
//   node scripts/quality-eval/pass86-repro.mjs --repo <bot repo> [--cases a,b] [--reps N] [--out file.jsonl]
//
// Cases (arena: flat grass at y=70, she stands at y=71):
//   held_dirt_table     dirt in hand, craft crafting_table from planks, then
//                       placeBlock crafting_table at once (the eval order)
//   full_hotbar_table   hotbar full (dirt held), so the crafted table lands in
//                       the main inventory and equip has to move it
//   carried_furnace     dirt in hand, a crafting_table crafted into the bag,
//                       then craft furnace (the carried-table path)
//   zombie_goal_table   goTo a sealed cell (cant_reach), then craft and place
//                       a crafting_table while the old walk may still run
//   zombie_goal_furnace the same goTo, then craft crafting_table and craft
//                       furnace up to 3 times (the carried-table path)
//   held_dirt_torch     dirt in hand, placeBlock torch (wall/floor name)
//
// A trial succeeds when the requested block stands near her, its count in
// the bag dropped, no dirt was put down, and the result says placed (or, for
// carried_furnace, the furnace is in the bag).
//
// Owns the server it is pointed at (reset, start, stop). Use QE_MC_DIR and
// QE_MC_PORT for a private copy so the shared 25590 server stays free.
import fs from 'node:fs'
import path from 'node:path'
import { serverCtl, cmds, itemCount, query } from './lib/server.mjs'
import { connectPlayer, countBlocks } from './lib/player.mjs'
import { startCompanion, companionName, PLAYER } from './lib/companionProc.mjs'
import { WORLD_RULES, arenaReset, playersReset, tp, S, P, Y } from './bench/arena.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const REPO = path.resolve(opt('repo', process.cwd()))
const REPS = Number(opt('reps', 3))
const OUT = opt('out', null)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(`[p86 ${new Date().toISOString().slice(11, 19)}]`, ...a)

async function serverHeld(bot) {
  const out = await query(`data get entity ${bot} SelectedItem`, { expect: /has the following|Found no elements|No entity/ })
  const m = /id: "minecraft:([a-z_]+)"/.exec(out)
  return m ? m[1] : 'nothing'
}

async function nearCount(ctx, match) {
  const pr = await ctx.comp.probe()
  const p = pr?.pos ?? S
  const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z)
  // Above the arena floor only: the floor itself is grass over stone.
  return countBlocks(ctx.pbot, { x0: bx - 6, x1: bx + 6, y0: Math.max(Y, by - 3), y1: by + 3, z0: bz - 6, z1: bz + 6 }, match)
}

async function placeAndCheck(ctx, block, { craftFirst = null } = {}) {
  const pre = []
  if (craftFirst) {
    const c = await ctx.exec('craft', { item: craftFirst, count: 1 }, { timeoutMs: 60000 })
    pre.push(`craft: ${c.result}`)
  }
  const heldBefore = (await ctx.comp.probe())?.held ?? null
  const serverHeldBefore = await serverHeld(ctx.bot)
  const before = await itemCount(ctx.bot, block)
  const dirtBefore = await itemCount(ctx.bot, 'dirt')
  const t0 = Date.now()
  const r = await ctx.exec('placeBlock', { block }, { timeoutMs: 60000 })
  const ms = Date.now() - t0
  await sleep(800)
  const near = await nearCount(ctx, (n) => n === block || n === block.replace(/^torch$/, 'wall_torch'))
  const dirtNear = await nearCount(ctx, (n) => n === 'dirt')
  const after = await itemCount(ctx.bot, block)
  const dirtAfter = await itemCount(ctx.bot, 'dirt')
  const result = String(r.result)
  const claimed = /^placed /.test(result)
  return {
    pre, result, ms, heldBefore, serverHeldBefore, near, dirtNear, bag: `${before}->${after}`, dirt: `${dirtBefore}->${dirtAfter}`,
    // The bug: a "placed" claim the world does not back.
    lied: claimed && !(near >= 1 && after < before),
    success: claimed && near >= 1 && after < before && dirtNear === 0,
  }
}

const HOTBAR_FILL = ['oak_log 3', 'cobblestone 3', 'stick 2', 'wheat_seeds 2', 'sand 2', 'gravel 2', 'oak_sapling 1', 'flint 1']

const CASES = {
  held_dirt_table: {
    give: ['dirt 8', 'oak_planks 4'],
    async run(ctx) {
      await ctx.exec('equip', { item: 'dirt' }, { timeoutMs: 10000 })
      await sleep(500)
      return placeAndCheck(ctx, 'crafting_table', { craftFirst: 'crafting_table' })
    },
  },
  full_hotbar_table: {
    // dirt first so it sits in hotbar slot 0, then 8 fillers: hotbar full.
    give: ['dirt 8', ...HOTBAR_FILL, 'oak_planks 4'],
    async run(ctx) {
      await ctx.exec('equip', { item: 'dirt' }, { timeoutMs: 10000 })
      await sleep(500)
      return placeAndCheck(ctx, 'crafting_table', { craftFirst: 'crafting_table' })
    },
  },
  carried_furnace: {
    give: ['dirt 8', 'oak_planks 4', 'cobblestone 8'],
    async run(ctx) {
      await ctx.exec('equip', { item: 'dirt' }, { timeoutMs: 10000 })
      await sleep(500)
      const c1 = await ctx.exec('craft', { item: 'crafting_table', count: 1 }, { timeoutMs: 60000 })
      const t0 = Date.now()
      const c2 = await ctx.exec('craft', { item: 'furnace', count: 1 }, { timeoutMs: 60000 })
      const ms = Date.now() - t0
      await sleep(800)
      const furnace = await itemCount(ctx.bot, 'furnace')
      const tables = await nearCount(ctx, (n) => n === 'crafting_table')
      const dirtNear = await nearCount(ctx, (n) => n === 'dirt')
      return { pre: [`craft: ${c1.result}`], result: String(c2.result), ms, furnace, tables, dirtNear, success: furnace >= 1 && dirtNear === 0 }
    },
  },
  // The 12-15 chain: a goTo that ends cant_reach leaves mineflayer-pathfinder
  // walking its partial path (a dirt tower), and that walk re-equips dirt
  // under placeBlock.
  zombie_goal_table: {
    world: [
      `fill ${S.x + 11} ${Y + 5} ${S.z - 1} ${S.x + 13} ${Y + 7} ${S.z + 1} barrier`,
      `setblock ${S.x + 12} ${Y + 6} ${S.z} air`,
    ],
    give: ['dirt 32', 'oak_planks 4'],
    async run(ctx) {
      const g = await ctx.exec('goTo', { x: S.x + 12, y: Y + 6, z: S.z, range: 1 }, { timeoutMs: 60000 })
      const after = await ctx.comp.probe()
      await sleep(1500)
      const later = await ctx.comp.probe()
      const row = await placeAndCheck(ctx, 'crafting_table', { craftFirst: 'crafting_table' })
      return { goTo: String(g.result), movingAfterGoTo: after?.moving ?? null, yAfter: after?.pos?.y, yLater: later?.pos?.y, heldLater: later?.held, ...row }
    },
  },
  // The same chain into the carried-table craft (the three furnace retries).
  zombie_goal_furnace: {
    world: [
      `fill ${S.x + 11} ${Y + 5} ${S.z - 1} ${S.x + 13} ${Y + 7} ${S.z + 1} barrier`,
      `setblock ${S.x + 12} ${Y + 6} ${S.z} air`,
    ],
    give: ['dirt 32', 'oak_planks 4', 'cobblestone 8'],
    async run(ctx) {
      const g = await ctx.exec('goTo', { x: S.x + 12, y: Y + 6, z: S.z, range: 1 }, { timeoutMs: 60000 })
      const c1 = await ctx.exec('craft', { item: 'crafting_table', count: 1 }, { timeoutMs: 60000 })
      const results = []
      for (let i = 0; i < 3; i++) {
        const c = await ctx.exec('craft', { item: 'furnace', count: 1 }, { timeoutMs: 60000 })
        results.push(String(c.result))
        if (/^crafted /.test(String(c.result))) break
      }
      await sleep(800)
      const furnace = await itemCount(ctx.bot, 'furnace')
      const tables = await nearCount(ctx, (n) => n === 'crafting_table')
      const dirtNear = await nearCount(ctx, (n) => n === 'dirt')
      return { goTo: String(g.result), pre: [`craft: ${c1.result}`], result: results.join(' || '), furnace, tables, dirtNear, success: furnace >= 1 }
    },
  },
  held_dirt_torch: {
    give: ['dirt 8', 'torch 4'],
    async run(ctx) {
      await ctx.exec('equip', { item: 'dirt' }, { timeoutMs: 10000 })
      await sleep(500)
      return placeAndCheck(ctx, 'torch')
    },
  },
}

async function main() {
  const which = (opt('cases', null) || Object.keys(CASES).join(',')).split(',').filter(Boolean)
  const bot = companionName()
  log(`repo ${REPO}, cases ${which.join(',')}, reps ${REPS}`)
  serverCtl('reset')
  serverCtl('start')
  const rows = []
  let pbot
  try {
    pbot = await connectPlayer()
    await cmds(WORLD_RULES)
    for (let rep = 1; rep <= REPS; rep++) {
      for (const id of which) {
        const c = CASES[id]
        if (!c) throw new Error(`unknown case ${id}`)
        await cmds([...arenaReset(), ...(c.world || [])])
        const sessDir = path.join('/tmp', `qe-p86-${id}-${rep}`)
        let comp
        try {
          comp = await startCompanion({ sessDir, mode: 'direct', botRepo: REPO, tag: `qe-p86-${id}` })
        } catch (e) { rows.push({ id, rep, success: false, error: `boot: ${e.message}` }); continue }
        let row
        try {
          await cmds([...playersReset([PLAYER, bot]), tp(bot, S, P), tp(PLAYER, P, S), ...(c.give || []).map((g) => `give ${bot} ${g}`)])
          await sleep(1500)
          const ctx = { bot, pbot, comp, exec: (name, args, o) => comp.exec(name, args, o) }
          row = { id, rep, ...(await c.run(ctx)) }
        } catch (e) {
          row = { id, rep, success: false, error: String(e?.message || e) }
        } finally {
          await comp.stop().catch(() => {})
        }
        rows.push(row)
        log(JSON.stringify(row))
        if (OUT) fs.appendFileSync(OUT, JSON.stringify({ repo: REPO, ...row }) + '\n')
      }
    }
  } finally {
    try { pbot?.quit() } catch {}
    try { serverCtl('stop') } catch {}
  }
  const by = {}
  for (const r of rows) { (by[r.id] ??= []).push(r) }
  for (const [id, rs] of Object.entries(by)) {
    const ok = rs.filter((r) => r.success).length
    const lied = rs.filter((r) => r.lied).length
    log(`${id}: ${ok}/${rs.length} success, ${lied} false "placed"`)
  }
  process.exit(0)
}

main().catch((e) => { console.error(e); try { serverCtl('stop') } catch {}; process.exit(1) })
