#!/usr/bin/env node
// scripts/quality-eval/slab-repro.mjs: direct-mode (no LLM) reproductions of
// "put another slab on top of that one" (T785, 12-23 held-out camp night:
// slab on slab failed 7 of 9, and the result still read "placed"). Each trial
// rebuilds the arena, boots a fresh companion in direct mode from --repo,
// sets up the block to stack on, calls placeBlock straight and reads the
// world from the player's view.
//
//   QE_MC_DIR=... QE_MC_PORT=... node scripts/quality-eval/slab-repro.mjs --repo <bot repo> [--cases a,b] [--reps N] [--out file.jsonl]
//
// Cases (arena: flat grass at y=70, she stands at y=71, the target block is
// two blocks east of her on the grass):
//   slab_aim        bottom oak_slab, placeBlock oak_slab against it (what the
//                   model sends for "on top of that one"); success = the cell
//                   turned into a double slab and no other slab went down
//   slab_aim_named  the same with `block:"oak_slab"` in against, as the model
//                   often writes it
//   slab_other      bottom oak_slab, placeBlock stone_slab against it; success
//                   = a stone_slab sits in the cell above
//   block_aim       cobblestone, placeBlock cobblestone against it; success =
//                   cobblestone in the cell above
//   slab_noaim      bottom oak_slab, placeBlock oak_slab with no target; it
//                   goes on the ground beside her. Success = the result does
//                   not read as on top of a slab and says it is not on top of
//                   the one already there (truthfulness check)
//   slab_aim_far    bottom oak_slab 6 blocks off, aimed at: out of reach, so
//                   it goes down beside her; success = the result says it is
//                   not where she aimed it
//
// Owns its server for the run (reset, start, stop): point QE_MC_DIR and
// QE_MC_PORT at a private copy unless the shared one is booked for you in
// ~/suisei/eval/QUEUE.md.
import fs from 'node:fs'
import path from 'node:path'
import { Vec3 } from 'vec3'
import { serverCtl, cmds, itemCount } from './lib/server.mjs'
import { connectPlayer, findBlocks } from './lib/player.mjs'
import { startCompanion, companionName, PLAYER } from './lib/companionProc.mjs'
import { WORLD_RULES, arenaReset, playersReset, tp, S, P, Y } from './bench/arena.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const REPO = path.resolve(opt('repo', process.cwd()))
const REPS = Number(opt('reps', 2))
const OUT = opt('out', null)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(`[slab ${new Date().toISOString().slice(11, 19)}]`, ...a)

const T = { x: S.x + 2, y: Y, z: S.z } // the block to stack on
const UP = { x: T.x, y: T.y + 1, z: T.z }
const box = { x0: S.x - 7, x1: S.x + 7, y0: Y - 1, y1: Y + 3, z0: S.z - 7, z1: S.z + 7 }

function cellAt(pbot, p) {
  const b = pbot.blockAt(new Vec3(p.x, p.y, p.z))
  let type = null
  try { type = b?.getProperties?.()?.type ?? null } catch { type = null }
  return { name: b?.name ?? null, type }
}

async function run(ctx, block, against, check) {
  const before = await itemCount(ctx.bot, block)
  const t0 = Date.now()
  const r = await ctx.exec('placeBlock', { block, ...(against ? { against } : {}) }, { timeoutMs: 60000 })
  const ms = Date.now() - t0
  await sleep(1000)
  const after = await itemCount(ctx.bot, block)
  const target = cellAt(ctx.pbot, T), above = cellAt(ctx.pbot, UP)
  const slabs = findBlocks(ctx.pbot, box, (n) => /_slab$|^cobblestone$/.test(n)).map((p) => `${p.x - S.x},${p.y - Y},${p.z - S.z}`)
  const result = String(r.result ?? r.error)
  return { result, ms, bag: `${before}->${after}`, target: `${target.name}${target.type ? `[${target.type}]` : ''}`, above: above.name, blocks: slabs, success: check({ result, target, above, before, after, slabs }) }
}

const onlyTarget = (slabs, n = 1) => slabs.length === n
const CASES = {
  slab_aim: {
    world: [`setblock ${T.x} ${T.y} ${T.z} oak_slab[type=bottom]`],
    give: ['oak_slab 4'],
    run: (ctx) => run(ctx, 'oak_slab', { x: T.x, y: T.y, z: T.z },
      (o) => o.target.type === 'double' && o.after === o.before - 1 && onlyTarget(o.slabs) && /^placed /.test(o.result)),
  },
  slab_aim_named: {
    world: [`setblock ${T.x} ${T.y} ${T.z} oak_slab[type=bottom]`],
    give: ['oak_slab 4'],
    run: (ctx) => run(ctx, 'oak_slab', { x: T.x, y: T.y, z: T.z, block: 'oak_slab' },
      (o) => o.target.type === 'double' && o.after === o.before - 1 && onlyTarget(o.slabs) && /^placed /.test(o.result)),
  },
  slab_other: {
    world: [`setblock ${T.x} ${T.y} ${T.z} oak_slab[type=bottom]`],
    give: ['stone_slab 4'],
    run: (ctx) => run(ctx, 'stone_slab', { x: T.x, y: T.y, z: T.z },
      (o) => o.above.name === 'stone_slab' && onlyTarget(o.slabs, 2) && /^placed /.test(o.result)),
  },
  block_aim: {
    world: [`setblock ${T.x} ${T.y} ${T.z} cobblestone`],
    give: ['cobblestone 4'],
    run: (ctx) => run(ctx, 'cobblestone', { x: T.x, y: T.y, z: T.z },
      (o) => o.above.name === 'cobblestone' && onlyTarget(o.slabs, 2) && /^placed /.test(o.result)),
  },
  slab_noaim: {
    world: [`setblock ${T.x} ${T.y} ${T.z} oak_slab[type=bottom]`],
    give: ['oak_slab 4'],
    // Not on top: the result must not read as on top of a slab.
    run: (ctx) => run(ctx, 'oak_slab', null,
      (o) => o.target.type === 'bottom' && !/^placed oak_slab on (top of )?(the )?oak_slab/.test(o.result) && /not on top of it/.test(o.result)),
  },
  slab_aim_far: {
    // Out of reach (6 blocks east): her aim cannot be used. Success = the
    // result says the block is not where she aimed it.
    world: [`setblock ${S.x + 6} ${Y} ${S.z} oak_slab[type=bottom]`],
    give: ['oak_slab 4'],
    run: (ctx) => run(ctx, 'oak_slab', { x: S.x + 6, y: Y, z: S.z },
      (o) => /not where you aimed it/.test(o.result)),
  },
}

async function main() {
  const which = (opt('cases', null) || Object.keys(CASES).join(',')).split(',').filter(Boolean)
  const bot = companionName()
  log(`repo ${REPO}, cases ${which.join(',')}, reps ${REPS}, port ${process.env.QE_MC_PORT || 25590}`)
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
        const sessDir = path.join('/tmp', `qe-slab-${id}-${rep}`)
        let comp
        try {
          comp = await startCompanion({ sessDir, mode: 'direct', botRepo: REPO, tag: `qe-slab-${id}` })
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
  for (const [id, rs] of Object.entries(by)) log(`${id}: ${rs.filter((r) => r.success).length}/${rs.length} success`)
  process.exit(0)
}

main().catch((e) => { console.error(e); try { serverCtl('stop') } catch {}; process.exit(1) })
