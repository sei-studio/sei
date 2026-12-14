#!/usr/bin/env node
// scripts/quality-eval/pass83-repro.mjs: direct-mode (no LLM, $0) repros of
// the quality pass 83 failures on the natural free-play terrain of the eval
// server (12-13 pass82 compare, gather_craft + combat_night B arm). Each
// trial boots a fresh companion in direct mode from --repo, places her where
// she stood in the transcript, calls the action straight and logs the result
// plus the pathfinder's own trace (QE_PATH_TRACE).
//
//   node scripts/quality-eval/pass83-repro.mjs --repo <bot repo> [--cases a,b] [--reps N] [--out file.jsonl] [--trace]
//
// Owns the eval server for its run (reset, start, stop): book it in
// ~/suisei/eval/QUEUE.md first.
import fs from 'node:fs'
import path from 'node:path'
import { serverCtl, cmds, itemCount } from './lib/server.mjs'
import { connectPlayer, distTo } from './lib/player.mjs'
import { startCompanion, companionName, PLAYER } from './lib/companionProc.mjs'
import { Vec3 } from 'vec3'
import { WORLD_RULES, playersReset } from './bench/arena.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const REPO = path.resolve(opt('repo', process.cwd()))
const REPS = Number(opt('reps', 3))
const OUT = opt('out', null)
const TRACE = argv.includes('--trace')
if (TRACE) process.env.QE_PATH_TRACE = '1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(`[p83 ${new Date().toISOString().slice(11, 19)}]`, ...a)

const SOFT = /^(air|cave_air|short_grass|tall_grass|fern|large_fern|snow|dead_bush|.*flower.*|dandelion|poppy|.*tulip|oxeye_daisy|cornflower|azure_bluet|allium|lily_of_the_valley|bush|.*leaves|leaf_litter|.*_bush|.*petals|wildflowers)$/
function surfaceY(pbot, x, z) {
  for (let y = 120; y > 40; y--) {
    const b = pbot.blockAt(new Vec3(x, y, z))
    if (b && !SOFT.test(b.name)) return y + 1
  }
  return 80
}
async function placeOnSurface(ctx, who, x, z) {
  await cmds([`tp ${who} ${x + 0.5} 110 ${z + 0.5}`])
  await sleep(1500)
  const y = surfaceY(ctx.pbot, x, z)
  await cmds([`tp ${who} ${x + 0.5} ${y} ${z + 0.5}`])
  return y
}
/** Place her and check the probe agrees (a tp right after the join is often lost). */
async function placeBot(ctx, x, z) {
  let p = null
  for (let t = 0; t < 4; t++) {
    // Straight onto the surface (read from the player's loaded chunks): a hop
    // to y=110 first let her fall and die before the second tp.
    const y = surfaceY(ctx.pbot, x, z)
    await cmds([`tp ${ctx.bot} ${x + 0.5} ${y} ${z + 0.5}`])
    await sleep(2000)
    p = (await ctx.comp.probe())?.pos
    if (p && Math.hypot(p.x - (x + 0.5), p.z - (z + 0.5)) <= 2) return p
  }
  throw new Error(`could not place her at ${x},${z} (probe ${hpos(p)})`)
}
const hpos = (p) => p ? `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}` : null

/** Run one action and sample where she is every 400ms while it runs. */
function itemAt(ctx, want) {
  let best = null
  for (const e of Object.values(ctx.pbot.entities)) {
    if (e.name !== 'item') continue
    let n = null
    try { n = e.getDroppedItem?.()?.name } catch {}
    if (n !== want) continue
    if (!best || e.id < best.id) best = e
  }
  return best ? hpos(best.position) : null
}
async function traced(ctx, name, args, timeoutMs = 90000) {
  const t0 = Date.now()
  const trail = []
  const path = []
  const onPath = (ev) => path.push({ t: Date.now() - t0, ...ev, kind: undefined })
  ctx.comp.events.on('qe_path', onPath)
  const h = ctx.comp.execStart(name, args)
  let done = null
  h.done.then((r) => { done = r })
  const tm = setTimeout(() => ctx.comp.abort(h.id), timeoutMs)
  while (!done) {
    const pr = await ctx.comp.probe(1000)
    if (pr?.pos) trail.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${hpos(pr.pos)}${pr.wet ? ' wet' : ''}${pr.onGround === false ? ' air' : ''} held=${pr.held}${pr.digging ? ' dig=' + pr.digging : ''}${args?.item ? ' item@' + itemAt(ctx, args.item) : ''}`)
    await sleep(400)
  }
  clearTimeout(tm)
  ctx.comp.events.off('qe_path', onPath)
  return { result: String(done.result ?? done.error).slice(0, 300), ms: Date.now() - t0, trail, path }
}

// A walk from where she stood to where she was going (the transcript's call).
function walkCase({ from, to, args, player = null }) {
  return {
    async run(ctx) {
      if (player) await placeOnSurface(ctx, PLAYER, player.x, player.z)
      else await placeOnSurface(ctx, PLAYER, from.x + 2, from.z + 2)
      await placeBot(ctx, from.x, from.z)
      const start = await ctx.comp.probe()
      const r = await traced(ctx, 'goTo', args)
      const pr = await ctx.comp.probe()
      const tgt = player ? ctx.pbot.entity.position : new Vec3(to.x, to.y, to.z)
      const d = pr?.pos ? Math.hypot(pr.pos.x - tgt.x, pr.pos.z - tgt.z) : null
      return { start: hpos(start?.pos), end: hpos(pr?.pos), dist: d && Number(d.toFixed(1)), ...r, success: /^reached/.test(r.result) }
    },
  }
}

const CASES = {
  // gather_craft-01-B A36: from the iron dig spot to the furnace, 12s timeout.
  walk_furnace: walkCase({ from: { x: 207, z: 0 }, to: { x: 197, y: 66, z: 13 }, args: { x: 197, y: 66, z: 13, range: 2 } }),
  // gather_craft-02-B A28: from the iron spot to the coal, 12s timeout.
  walk_coal: walkCase({ from: { x: 207, z: 0 }, to: { x: 221, y: 62, z: 2 }, args: { x: 221, y: 62, z: 2, range: 3 } }),
  // gather_craft-02-B A31: back from the coal to the player at the furnace.
  walk_back: walkCase({ from: { x: 222, z: 0 }, player: { x: 199, z: 13 }, args: { player: PLAYER, range: 2 } }),
  // gather_craft-02-B A11: craft a furnace 7 blocks from the table (the
  // walk inside craft has 8s).
  craft_table_walk: {
    give: ['cobblestone 8', 'stone_pickaxe 1'],
    async run(ctx) {
      await placeOnSurface(ctx, PLAYER, 199, 15)
      const ty = surfaceY(ctx.pbot, 197, 12)
      await cmds([`setblock 197 ${ty} 12 crafting_table`])
      try {
        await placeBot(ctx, 202, 9)
        const start = await ctx.comp.probe()
        const r = await traced(ctx, 'craft', { item: 'furnace', count: 1 })
        const n = await itemCount(ctx.bot, 'furnace')
        return { table: `197,${ty},12`, start: hpos(start?.pos), ...r, success: n > 0 }
      } finally {
        // The next rep starts from the same ground.
        await cmds([`setblock 197 ${ty} 12 air`])
      }
    },
  },
  // gather_craft-01-B A30-A32: dig the iron at 206,66,0 then pick up its drop.
  iron_pickup: {
    give: ['stone_pickaxe'],
    async run(ctx) {
      await placeOnSurface(ctx, PLAYER, 205, 3)
      await placeBot(ctx, 207, 0)
      const start = await ctx.comp.probe()
      const dig = await traced(ctx, 'dig', { block: 'iron_ore', maxDistance: 32 })
      await sleep(800)
      const pk = await traced(ctx, 'pickup', { item: 'raw_iron', maxDistance: 6 })
      const n = await itemCount(ctx.bot, 'raw_iron')
      return { start: hpos(start?.pos), dig: dig.result, digMs: dig.ms, pickup: pk.result, trail: [...dig.trail, '--', ...pk.trail], path: [...dig.path, ...pk.path], success: n > 0 }
    },
  },
  // gather_craft-02-B A11 as it happened: she stood at 202,64,9, down a hole
  // she dug, when craft walked to the table (timeout).
  craft_from_hole: {
    give: ['cobblestone 8', 'stone_pickaxe 1'],
    async run(ctx) {
      await placeOnSurface(ctx, PLAYER, 199, 15)
      const ty = surfaceY(ctx.pbot, 197, 12)
      const gy = surfaceY(ctx.pbot, 202, 9)
      // Every block around the hole, to put back after (her stairs cut into
      // the walls, her pillar, the drops she left).
      const was = []
      for (let x = 200; x <= 204; x++) for (let y = gy - 4; y <= gy + 2; y++) for (let z = 7; z <= 11; z++) {
        const b = ctx.pbot.blockAt(new Vec3(x, y, z))
        if (b?.name) was.push(`setblock ${x} ${y} ${z} ${b.name}`)
      }
      await cmds([`setblock 197 ${ty} 12 crafting_table`, `fill 202 ${gy - 3} 9 202 ${gy - 1} 9 air`])
      try {
        await sleep(500)
        await cmds([`tp ${ctx.bot} 202.5 ${gy - 3} 9.5`])
        await sleep(2000)
        const start = await ctx.comp.probe()
        const r = await traced(ctx, 'craft', { item: 'furnace', count: 1 })
        const n = await itemCount(ctx.bot, 'furnace')
        return { table: `197,${ty},12`, hole: `202,${gy - 3}..${gy - 1},9`, start: hpos(start?.pos), ...r, success: n > 0 }
      } finally {
        // Put the ground back (her pillar or stairs included) for the next rep.
        await cmds([`setblock 197 ${ty} 12 air`, ...was, 'kill @e[type=item]'])
      }
    },
  },
  // gather_craft-01-B A30-A36: dig the iron from the surface, then walk from
  // the bottom of that hole to the furnace (A36 timed out after 12s).
  pit_to_furnace: {
    give: ['stone_pickaxe'],
    async run(ctx) {
      await placeOnSurface(ctx, PLAYER, 205, 3)
      await placeBot(ctx, 207, 0)
      const dig = await traced(ctx, 'dig', { block: 'iron_ore', maxDistance: 32 })
      await sleep(1000)
      const mid = await ctx.comp.probe()
      const { pitInfo } = await import(path.join(REPO, 'src/bot/adapter/minecraft/behaviors/climbOut.js'))
      const fake = { entity: { position: new Vec3(mid.pos.x, mid.pos.y, mid.pos.z) }, blockAt: (p) => ctx.pbot.blockAt(p) }
      const pit = pitInfo(fake, 24, { x: 197, y: 66, z: 13 })
      const fx = Math.floor(mid.pos.x), fy = Math.floor(mid.pos.y), fz = Math.floor(mid.pos.z)
      const around = []
      for (let dy = 0; dy <= 4; dy++) {
        const row = []
        for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) row.push(ctx.pbot.blockAt(new Vec3(fx + dx, fy + dy, fz + dz))?.name?.slice(0, 6))
        around.push(`y${fy + dy}: ${row.join(' ')}`)
      }
      const r = await traced(ctx, 'goTo', { x: 197, y: 66, z: 13, range: 2 })
      return { dig: dig.result, digMs: dig.ms, from: hpos(mid?.pos), pit, around, ...r, success: /^reached/.test(r.result) }
    },
  },
  // gather_craft-02-B A1 then A15: gather oak from the spawn, then from by the
  // 197,_,15 tree after walking there.
  gather_then_tree: {
    give: [],
    async run(ctx) {
      await placeOnSurface(ctx, PLAYER, 173, -11)
      await placeBot(ctx, 180, -6)
      const g1 = await traced(ctx, 'gather', { name: 'oak_log', count: 8, maxDistance: 32 })
      await placeBot(ctx, 199, 12)
      const g2 = await traced(ctx, 'gather', { name: 'oak_log', count: 4 })
      const n = await itemCount(ctx.bot, 'oak_log')
      return { g1: g1.result, g1ms: g1.ms, g2: g2.result, g2ms: g2.ms, logs: n, trail: g2.trail, success: !/^gathered 0\//.test(g2.result) }
    },
  },
  // combat_night-02-B: she dies on the bank by 163,64,-14 and her sword ends
  // up in the river; from the respawn, pickup the sword by name.
  death_sword_river: {
    give: ['stone_sword', 'bread 7'],
    async run(ctx) {
      await placeOnSurface(ctx, PLAYER, 184, -1)
      await placeBot(ctx, 163, -14)
      await cmds([`kill ${ctx.bot}`])
      await sleep(4000)
      const at = await ctx.comp.probe()
      ctx.swordAtStart = itemAt(ctx, 'stone_sword')
      const r = await traced(ctx, 'pickup', { item: 'stone_sword', maxDistance: 32 })
      const n = await itemCount(ctx.bot, 'stone_sword')
      return { respawn: hpos(at?.pos), swordAt: ctx.swordAtStart, ...r, success: n > 0 }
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
        await cmds(['kill @e[type=!player]', 'time set 1000', 'weather clear'])
        const sessDir = path.join('/tmp', `qe-p83-${id}-${rep}`)
        let comp
        try {
          comp = await startCompanion({ sessDir, mode: 'direct', botRepo: REPO, tag: `qe-p83-${id}` })
        } catch (e) { rows.push({ id, rep, success: false, error: `boot: ${e.message}` }); continue }
        let row
        try {
          await sleep(3000)
          await cmds([...playersReset([PLAYER, bot]), ...(c.give || []).map((g) => `give ${bot} ${g}`)])
          await sleep(1000)
          row = { id, rep, ...(await c.run({ bot, pbot, comp })) }
        } catch (e) {
          row = { id, rep, success: false, error: String(e?.stack || e) }
        } finally {
          try { pbot.pathfinder.setGoal(null) } catch {}
          await comp.stop().catch(() => {})
        }
        rows.push(row)
        const { trail, path: pth, ...brief } = row
        log(JSON.stringify(brief))
        if (TRACE) { for (const t of trail ?? []) log('   ', t); for (const p of pth ?? []) log('    path', JSON.stringify(p)) }
        if (OUT) fs.appendFileSync(OUT, JSON.stringify({ repo: REPO, ...row }) + '\n')
      }
    }
  } finally {
    try { pbot?.quit() } catch {}
    try { serverCtl('stop') } catch {}
  }
  const by = {}
  for (const r of rows) (by[r.id] ??= []).push(r)
  for (const [id, rs] of Object.entries(by)) {
    const ok = rs.filter((r) => r.success).length
    const ms = rs.filter((r) => r.success && r.ms).map((r) => r.ms).sort((a, b) => a - b)
    log(`${id}: ${ok}/${rs.length} success${ms.length ? `, median ${(ms[Math.floor(ms.length / 2)] / 1000).toFixed(1)}s` : ''}`)
  }
  process.exit(0)
}

main().catch((e) => { console.error(e); try { serverCtl('stop') } catch {}; process.exit(1) })
