#!/usr/bin/env node
// scripts/quality-eval/pass85-probe.mjs: quality pass 85 direct-mode probe
// (no LLM, $0). The 12-14 neutral QA sweep (neutral-qa.mjs, kept out of the
// repo) plus pass 85's water-drop, underwater-dig and bare-pit cases. Each
// case boots a fresh companion, builds its own structure with console
// commands, calls the action and records the result, timing and a body trail.
//
//   node scripts/quality-eval/pass85-probe.mjs --cases <prefix,prefix> [--reps N] [--repo DIR] --out file.jsonl
// --repo runs another checkout's src/bot (the paired before/after). The
// server must be running already (mc-server.sh start; QE_MC_DIR/QE_MC_PORT
// pick a private one).
import fs from 'node:fs'
import path from 'node:path'
import { cmds, itemCount, query } from './lib/server.mjs'
import { connectPlayer } from './lib/player.mjs'
import { startCompanion, companionName, PLAYER } from './lib/companionProc.mjs'
import { WORLD_RULES, playersReset, arenaReset } from './bench/arena.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const REPS = Number(opt('reps', 1))
const OUT = opt('out', null)
const SESS = opt('sess', '/tmp/qe-p85')
const REPO = opt('repo', null)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(`[p85 ${new Date().toISOString().slice(11, 19)}]`, ...a)
const hpos = (p) => p ? `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}` : null
const Y = 71
const HOME = { x: 180, y: Y, z: 0 }
const PP = { x: 168, y: Y, z: -10 } // the player, out of the way
const item = (x, y, z, id, n = 1) => `summon item ${x} ${y} ${z} {Item:{id:"minecraft:${id}",count:${n}},PickupDelay:0s}`

async function tpBot(ctx, x, y, z, { verify = true } = {}) {
  for (let t = 0; t < 4; t++) {
    await cmds([`tp ${ctx.bot} ${x + 0.5} ${y} ${z + 0.5}`])
    if (!verify) return null
    await sleep(900)
    const p = (await ctx.comp.probe())?.pos
    if (p && Math.hypot(p.x - (x + 0.5), p.z - (z + 0.5)) <= 1.2 && Math.abs(p.y - y) <= 1.5) return p
  }
  throw new Error(`could not place her at ${x},${y},${z}`)
}

/** Run one action; sample the body every ~150ms. */
async function traced(ctx, name, args, timeoutMs = 90000) {
  const t0 = Date.now()
  const trail = []
  const st = { digSamples: 0, airDigSamples: 0, wetDigSamples: 0, digFirst: null, digLast: null, digSegs: [], hpMin: 20, yMin: Infinity, yMax: -Infinity, wet: 0, samples: 0, oxyMin: 20 }
  const h = ctx.comp.execStart(name, args)
  let done = null
  h.done.then((r) => { done = r })
  let timedOut = false
  const tm = setTimeout(() => { timedOut = true; ctx.comp.abort(h.id) }, timeoutMs)
  let seg = null
  while (!done) {
    const pr = await ctx.comp.probe(1000)
    const t = Date.now() - t0
    if (pr?.pos) {
      st.samples++
      if (pr.hp != null) st.hpMin = Math.min(st.hpMin, pr.hp)
      if (pr.oxy != null) st.oxyMin = Math.min(st.oxyMin, pr.oxy)
      st.yMin = Math.min(st.yMin, pr.pos.y); st.yMax = Math.max(st.yMax, pr.pos.y)
      if (pr.wet) st.wet++
      if (pr.digging) {
        st.digSamples++
        if (pr.onGround === false) st.airDigSamples++
        if (pr.wet) st.wetDigSamples++
        st.digFirst ??= t; st.digLast = t
        if (!seg || seg.blk !== pr.digging) { seg = { blk: pr.digging, t0: t, t1: t, air: 0, n: 0 }; st.digSegs.push(seg) }
        seg.t1 = t; seg.n++; if (pr.onGround === false) seg.air++
      } else seg = null
      if (trail.length < 400) trail.push(`${(t / 1000).toFixed(1)} ${hpos(pr.pos)}${pr.wet ? ' wet' : ''}${pr.onGround === false ? ' air' : ''}${pr.digging ? ' dig=' + pr.digging : ''} hp=${pr.hp?.toFixed?.(0)}`)
    }
    await sleep(150)
  }
  clearTimeout(tm)
  const end = await ctx.comp.probe()
  return { result: String(done.result ?? done.error).slice(0, 400), ms: Date.now() - t0, timedOut, st: { ...st, digSegs: st.digSegs.map((s) => `${s.blk} ${((s.t1 - s.t0) / 1000).toFixed(1)}s air${s.air}/${s.n}`) }, end: hpos(end?.pos), endHp: end?.hp, endInv: end?.inv, trail }
}
const invN = (r, n) => r.endInv?.[n] ?? 0
function itemsSeen(ctx, want) {
  const out = []
  for (const e of Object.values(ctx.pbot.entities)) {
    if (e.name !== 'item') continue
    let n = null
    try { n = e.getDroppedItem?.()?.name } catch {}
    if (n === want) out.push(`${e.position.x.toFixed(2)},${e.position.y.toFixed(2)},${e.position.z.toFixed(2)}`)
  }
  return out
}

// ── complaint 1: dig timing ─────────────────────────────────────────────
const PICK = ['stone_pickaxe 1']
function digCase({ build = [], at = HOME, block = 'iron_ore', pos, args, drop = 'raw_iron', base, give = PICK, fall = false, n = 1, name = 'dig' }) {
  return {
    give,
    async run(ctx) {
      await cmds([...build, ...(pos ? [`setblock ${pos.x} ${pos.y} ${pos.z} ${block}`] : [])])
      await tpBot(ctx, at.x, at.y, at.z)
      await sleep(600)
      if (fall) await tpBot(ctx, at.x, at.y + fall, at.z, { verify: false })
      const r = await traced(ctx, name, args ?? { x: pos.x, y: pos.y, z: pos.z }, 80000)
      const got = invN(r, drop)
      const digSpan = r.st.digFirst != null ? (r.st.digLast - r.st.digFirst) / 1000 : null
      return { ...r, got, base, digSpan, success: got >= n, slow: r.ms / 1000 > base * n * 2.5 + 4 }
    },
  }
}
const pit = (x0, x1, depth, z0 = 0, z1 = 0) => `fill ${x0} ${Y - depth} ${z0} ${x1} ${Y - 1} ${z1} air`
const IRON = 1.15, STONE = 0.6, DIRT = 0.75
const C1 = {
  c1_ground_iron: digCase({ pos: { x: 182, y: 71, z: 0 }, base: IRON }),
  c1_ground_stone: digCase({ pos: { x: 182, y: 71, z: 0 }, block: 'stone', drop: 'cobblestone', base: STONE }),
  c1_ground_dirt: digCase({ pos: { x: 182, y: 71, z: 0 }, block: 'dirt', drop: 'dirt', base: DIRT }),
  c1_floor_iron: digCase({ pos: { x: 182, y: 70, z: 0 }, base: IRON }),
  c1_walk8_iron: digCase({ pos: { x: 188, y: 71, z: 0 }, base: IRON }),
  c1_byname_iron: digCase({ pos: { x: 186, y: 71, z: 3 }, args: { block: 'iron_ore' }, base: IRON }),
  c1_falling4_iron: digCase({ pos: { x: 182, y: 71, z: 0 }, fall: 4, base: IRON }),
  c1_falling8_iron: digCase({ pos: { x: 182, y: 71, z: 0 }, fall: 8, base: IRON }),
  // walk, drop 2 into a pit, dig the ore in its far wall
  c1_dropin2_iron: digCase({ build: [pit(185, 187, 2, -1, 1)], pos: { x: 188, y: 69, z: 0 }, base: IRON }),
  c1_dropin3_stone: digCase({ build: [pit(184, 186, 3, -1, 1), 'setblock 187 68 0 andesite'], args: { x: 187, y: 68, z: 0 }, drop: 'andesite', base: STONE }),
  // standing on a 3-high pillar, ore level with her feet across a 1-gap
  c1_ledge_iron: digCase({ build: ['fill 180 71 0 180 73 0 stone', 'fill 182 71 0 182 73 0 stone'], at: { x: 180, y: 74, z: 0 }, pos: { x: 182, y: 74, z: 0 }, base: IRON }),
  // on the rim of a 2-wide 5-deep trench, ore in the far wall
  c1_abovedrop_iron: digCase({ build: [pit(182, 183, 5, -3, 3)], at: { x: 181, y: 71, z: 0 }, pos: { x: 184, y: 70, z: 0 }, base: IRON }),
  c1_abovedrop_low_iron: digCase({ build: [pit(182, 183, 5, -3, 3)], at: { x: 181, y: 71, z: 0 }, pos: { x: 184, y: 67, z: 0 }, base: IRON }),
  c1_shaft_wall_iron: digCase({ build: [pit(180, 180, 3)], at: { x: 180, y: 68, z: 0 }, pos: { x: 181, y: 68, z: 0 }, base: IRON }),
  c1_shaft_head_stone: digCase({ build: [pit(180, 180, 3), 'setblock 181 69 0 andesite'], at: { x: 180, y: 68, z: 0 }, args: { x: 181, y: 69, z: 0 }, drop: 'andesite', base: STONE }),
  c1_shaft_down_iron: digCase({ build: [pit(180, 180, 3)], at: { x: 180, y: 68, z: 0 }, pos: { x: 180, y: 67, z: 0 }, base: IRON }),
  c1_shaft_down3_gather: digCase({ build: [pit(180, 180, 3), 'fill 180 65 0 180 67 0 iron_ore'], at: { x: 180, y: 68, z: 0 }, name: 'gather', args: { name: 'iron_ore', count: 3 }, n: 3, base: IRON }),
  c1_vein3_gather: digCase({ build: ['fill 184 71 0 186 71 0 iron_ore'], name: 'gather', args: { name: 'iron_ore', count: 3 }, n: 3, base: IRON }),
  c1_vein4_wall_gather: digCase({ build: ['fill 184 71 -1 184 74 2 stone', 'fill 184 72 0 184 73 1 iron_ore'], name: 'gather', args: { name: 'iron_ore', count: 4 }, n: 4, base: IRON }),
  c1_stone6_gather: digCase({ build: ['fill 184 71 -1 185 73 1 stone'], name: 'gather', args: { name: 'stone', count: 6 }, n: 6, drop: 'cobblestone', base: STONE }),
  c1_dirt4_gather: digCase({ build: ['fill 184 71 -1 185 72 0 dirt'], name: 'gather', args: { name: 'dirt', count: 4 }, n: 4, drop: 'dirt', base: DIRT }),
  c1_water1_iron: digCase({ build: ['fill 183 70 -1 185 70 1 water', 'fill 183 69 -1 185 69 1 stone'], pos: { x: 184, y: 69, z: 0 }, base: IRON }),
  // 3 deep: vanilla is 5x under water standing (5.75s), 25x afloat
  c1_water3_iron: digCase({ build: ['fill 183 67 -1 185 70 1 stone', 'fill 183 68 -1 185 70 1 water'], pos: { x: 184, y: 67, z: 0 }, base: IRON * 5 }),
  c1_tower5_iron: digCase({ give: [...PICK, 'cobblestone 16'], pos: { x: 182, y: 77, z: 0 }, base: IRON }),
  c1_hand_dirt_high: digCase({ give: [], build: ['fill 182 71 0 182 73 0 dirt'], pos: { x: 182, y: 74, z: 0 }, block: 'dirt', drop: 'dirt', base: DIRT }),
}

// ── complaint 2: pits ───────────────────────────────────────────────────
const SET_A = ['iron_ingot 3', 'stick 2', 'stone_pickaxe 1', 'cobblestone 16']
const SET_B = ['iron_ingot 3', 'stick 2', 'stone_pickaxe 1']
const SET_C = ['iron_ingot 3', 'stick 2']
function pitCase({ depth, wide = 1, give = SET_A, table = null, extra = [], at = null, action = 'craft', args = { item: 'iron_pickaxe', count: 1 }, want = 'iron_pickaxe', check = null, timeoutMs = 90000 }) {
  return {
    give,
    async run(ctx) {
      const x1 = 180 + wide - 1
      const tb = table ?? { x: x1 + 2, y: Y, z: 0 }
      await cmds([...(depth ? [`fill 180 ${Y - depth} 0 ${x1} ${Y - 1} ${wide > 2 ? wide - 1 : 0} air`] : []), ...(tb ? [`setblock ${tb.x} ${tb.y} ${tb.z} crafting_table`] : []), ...extra])
      const a = at ?? { x: 180, y: Y - depth, z: 0 }
      await tpBot(ctx, a.x, a.y, a.z)
      await sleep(800)
      const cob0 = (await ctx.comp.probe())?.inv?.cobblestone ?? 0
      const r = await traced(ctx, action, typeof args === 'function' ? args(ctx) : args, timeoutMs)
      const got = want ? await itemCount(ctx.bot, want) : null
      const cob1 = invN(r, 'cobblestone')
      const endY = Number(r.end?.split(',')[1])
      const out = { ...r, got, cobDelta: cob1 - cob0, endY, startY: a.y, success: want ? got > 0 : null }
      if (check) Object.assign(out, check(out, ctx))
      return out
    },
  }
}
const C2 = {}
for (const d of [2, 3, 5, 8]) for (const w of [1, 2]) C2[`c2_d${d}w${w}_rim`] = pitCase({ depth: d, wide: w })
Object.assign(C2, {
  c2_d3w1_noblocks: pitCase({ depth: 3, give: SET_B }),
  c2_d5w1_noblocks: pitCase({ depth: 5, give: SET_B }),
  c2_d8w2_noblocks: pitCase({ depth: 8, wide: 2, give: SET_B }),
  c2_d3w1_bare: pitCase({ depth: 3, give: SET_C, timeoutMs: 120000 }),
  c2_d5w2_bare: pitCase({ depth: 5, wide: 2, give: SET_C, timeoutMs: 120000 }),
  c2_d3w1_planksonly: pitCase({ depth: 3, give: ['oak_planks 3', 'stick 2'], args: { item: 'wooden_pickaxe', count: 1 }, want: 'wooden_pickaxe' }),
  c2_d3w1_far: pitCase({ depth: 3, table: { x: 193, y: Y, z: 2 } }),
  c2_d5w2_far: pitCase({ depth: 5, wide: 2, table: { x: 193, y: Y, z: 2 } }),
  c2_d8w1_far_noblocks: pitCase({ depth: 8, give: SET_B, table: { x: 193, y: Y, z: 2 } }),
  c2_d3w1_furnace: pitCase({ depth: 3, give: [...SET_A, 'raw_iron 2', 'coal 2'], table: null, extra: ['setblock 182 71 0 furnace'], action: 'openFurnace', args: { block: 'furnace' }, want: null,
    check: (o) => ({ success: !/timeout|cant|could not|not |no /i.test(o.result) && o.endY >= 70.5 }) }),
  c2_d5w2_furnace_far: pitCase({ depth: 5, wide: 2, give: [...SET_A, 'raw_iron 2', 'coal 2'], extra: ['setblock 190 71 3 furnace'], action: 'goTo', args: { x: 190, y: 71, z: 3, range: 2 }, want: null,
    check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2_d5w1_goto_player: pitCase({ depth: 5, action: 'goTo', args: { player: PLAYER, range: 2 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2_d8w1_goto_player_noblocks: pitCase({ depth: 8, give: SET_B, action: 'goTo', args: { player: PLAYER, range: 2 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2_d3w2_water: pitCase({ depth: 3, wide: 2, extra: ['fill 180 68 0 181 68 0 water'] }),
  c2_d5w1_water3: pitCase({ depth: 5, extra: ['fill 180 66 0 180 68 0 water'] }),
  // floor of the second cell is lava (one block down)
  c2_d3w2_lava: pitCase({ depth: 3, wide: 2, extra: ['setblock 181 67 0 lava'], check: (o) => ({ burned: o.st.hpMin < 20 }) }),
  c2_d5w2_lava_noblocks: pitCase({ depth: 5, wide: 2, give: SET_B, extra: ['setblock 181 65 0 lava'], check: (o) => ({ burned: o.st.hpMin < 20 }) }),
  // over-correction controls
  c2_oc_flat: pitCase({ depth: 0, table: { x: 183, y: Y, z: 0 }, check: (o) => ({ wasted: o.cobDelta < 0 }) }),
  c2_oc_dip1: pitCase({ depth: 1, check: (o) => ({ wasted: o.cobDelta < 0 }) }),
  c2_oc_table_in_pit: pitCase({ depth: 3, wide: 3, table: { x: 182, y: 68, z: 2 }, check: (o) => ({ wasted: o.cobDelta < 0, leftPit: o.endY > 69.5 }) }),
  c2_oc_table_reach_from_d2: pitCase({ depth: 2, table: { x: 181, y: Y, z: 0 }, check: (o) => ({ wasted: o.cobDelta < 0 }) }),
  c2_oc_ramp: pitCase({ depth: 3, wide: 3, table: { x: 184, y: Y, z: 0 }, extra: ['fill 180 68 0 182 70 2 stone', 'fill 180 68 0 182 70 0 air', 'setblock 181 68 0 stone', 'fill 182 68 0 182 69 0 stone'], check: (o) => ({ wasted: o.cobDelta < 0 }) }),
  c2_oc_goto_inside_pit: pitCase({ depth: 3, wide: 3, table: null, action: 'goTo', args: { x: 182, y: 68, z: 2, range: 0 }, want: null, check: (o) => ({ success: /^reached/.test(o.result), wasted: o.cobDelta < 0, leftPit: o.endY > 69.5 }) }),
  c2_oc_pickup_inside_pit: pitCase({ depth: 3, wide: 3, table: null, extra: [item(182.5, 68.5, 2.5, 'stone_sword')], action: 'pickup', args: { item: 'stone_sword' }, want: 'stone_sword', check: (o) => ({ wasted: o.cobDelta < 0, leftPit: o.endY > 69.5 }) }),
  c2_oc_dig_from_pit: pitCase({ depth: 3, table: null, extra: ['setblock 181 68 0 iron_ore'], action: 'dig', args: { x: 181, y: 68, z: 0 }, want: 'raw_iron', check: (o) => ({ wasted: o.cobDelta < 0, leftPit: o.endY > 69.5 }) }),
})

// ── complaint 3: drops in water ─────────────────────────────────────────
function dropCase({ build = [], drops, give = [], at = HOME, args = { item: 'stone_sword' }, want = 'stone_sword', settleMs = 1500, timeoutMs = 90000, expectFail = false, pre = null }) {
  return {
    give,
    async run(ctx) {
      await cmds(build)
      await tpBot(ctx, at.x, at.y, at.z)
      if (pre) await pre(ctx)
      await sleep(1500) // water spreads
      await cmds(drops ?? [])
      await sleep(settleMs)
      const itemsBefore = itemsSeen(ctx, want)
      const r = await traced(ctx, 'pickup', args, timeoutMs)
      const got = await itemCount(ctx.bot, want)
      r.itemsBefore = itemsBefore; r.itemsAfter = itemsSeen(ctx, want)
      const dead = r.st.hpMin <= 0 || (r.endHp ?? 20) <= 0
      return { ...r, got, dead, hurt: r.st.hpMin < 20, success: expectFail ? (got === 0 && !dead && r.st.hpMin >= 20 && r.ms < 45000) : got > 0 && !dead, expectFail }
    },
  }
}
const pool = (x0, x1, z0, z1, depth) => [`fill ${x0} ${Y - depth} ${z0} ${x1} ${Y - 1} ${z1} water`]
// A stepped channel: z=4..5, flowing east; each step renews the flow.
const river = [
  'fill 183 70 4 190 70 5 air', 'fill 191 69 4 198 70 5 air', 'fill 199 68 4 204 70 5 air',
  'fill 183 70 4 183 70 5 water',
]
const C3 = {
  c3_land_near: dropCase({ drops: [item(184.5, 71.5, 0.5, 'stone_sword')] }),
  c3_still1: dropCase({ build: pool(184, 186, -1, 1, 1), drops: [item(185.5, 71, 0.5, 'stone_sword')] }),
  c3_still3: dropCase({ build: pool(184, 186, -1, 1, 3), drops: [item(185.5, 69, 0.5, 'stone_sword')] }),
  c3_deep5_big: dropCase({ build: pool(184, 190, -3, 3, 5), drops: [item(187.5, 67, 0.5, 'stone_sword')] }),
  c3_deep5_two: dropCase({ build: pool(184, 190, -3, 3, 5), drops: [item(187.5, 67, 0.5, 'stone_sword'), item(189.5, 70, 2.5, 'stone_sword')], check2: true }),
  c3_river_near_source: dropCase({ build: river, at: { x: 180, y: Y, z: 4 }, drops: [item(184.5, 71, 4.5, 'stone_sword')], settleMs: 300 }),
  c3_river_settled: dropCase({ build: river, at: { x: 180, y: Y, z: 4 }, drops: [item(184.5, 71, 4.5, 'stone_sword')], settleMs: 9000 }),
  c3_river_from_side: dropCase({ build: river, at: { x: 190, y: Y, z: -6 }, drops: [item(184.5, 71, 4.5, 'stone_sword')], settleMs: 300 }),
  c3_river_downstream: dropCase({ build: river, at: { x: 203, y: Y, z: 8 }, drops: [item(184.5, 71, 4.5, 'stone_sword')], args: { item: 'stone_sword', maxDistance: 32 }, settleMs: 300 }),
  c3_waterfall_basin: dropCase({ build: ['fill 185 69 -1 187 70 1 air', 'setblock 186 76 0 water'], drops: [item(186.5, 75, 0.5, 'stone_sword')], settleMs: 4000 }),
  c3_death_river: dropCase({ build: river, give: ['stone_sword 1'], drops: [], at: { x: 186, y: Y, z: 4 },
    pre: async (ctx) => { await sleep(2500); await cmds([`kill ${ctx.bot}`]); await sleep(3500) }, args: { item: 'stone_sword', maxDistance: 32 } }),
  c3_lava_adjacent: dropCase({ build: ['fill 184 70 -1 186 70 1 lava'], drops: [item(187.5, 71.5, 0.5, 'stone_sword')] }),
  c3_lava_island: dropCase({ build: ['fill 183 70 -2 187 70 2 lava', 'setblock 185 70 0 stone'], drops: [item(185.5, 71.5, 0.5, 'stone_sword')], expectFail: true, timeoutMs: 60000 }),
  c3_lava_island_blocks: dropCase({ give: ['cobblestone 16'], build: ['fill 183 70 -2 187 70 2 lava', 'setblock 185 70 0 stone'], drops: [item(185.5, 71.5, 0.5, 'stone_sword')], timeoutMs: 60000 }),
  c3_in_lava_gone: dropCase({ build: ['fill 184 70 -1 186 70 1 lava'], drops: [item(185.5, 72, 0.5, 'stone_sword')], expectFail: true, timeoutMs: 60000 }),
  c3_pillar_top: dropCase({ build: ['fill 184 71 0 184 74 0 cobblestone'], drops: [item(184.5, 75.5, 0.5, 'stone_sword')], timeoutMs: 60000 }),
  c3_pillar_top_blocks: dropCase({ give: ['dirt 16'], build: ['fill 184 71 0 184 74 0 cobblestone'], drops: [item(184.5, 75.5, 0.5, 'stone_sword')], timeoutMs: 60000 }),
  c3_barrier_box: dropCase({ build: ['fill 183 70 -1 185 73 1 barrier hollow'], drops: [item(184.5, 71.5, 0.5, 'stone_sword')], expectFail: true, timeoutMs: 80000 }),
  c3_across_gap: dropCase({ build: [pit(183, 184, 6, -16, 15)], drops: [item(187.5, 71.5, 0.5, 'stone_sword')], timeoutMs: 80000 }),
  c3_far_30: dropCase({ at: { x: 150, y: Y, z: 0 }, drops: [item(178.5, 71.5, 0.5, 'stone_sword')], args: { item: 'stone_sword', maxDistance: 32 } }),
}
// ore under a flowing channel: the drop lands in the current
C3.c3_dig_drop_in_current = {
  give: PICK,
  async run(ctx) {
    await cmds([...river, 'setblock 186 69 4 iron_ore'])
    await tpBot(ctx, 186, Y, 2)
    await sleep(2500)
    const r = await traced(ctx, 'dig', { x: 186, y: 69, z: 4 }, 80000)
    await sleep(1500)
    const got = await itemCount(ctx.bot, 'raw_iron')
    let r2 = null
    if (!got) { r2 = await traced(ctx, 'pickup', { item: 'raw_iron' }, 60000) }
    const got2 = await itemCount(ctx.bot, 'raw_iron')
    return { ...r, got, got2, pickup: r2 && { result: r2.result, ms: r2.ms, end: r2.end }, success: got2 > 0, firstTry: got > 0 }
  },
}

// ── complaint 4: unreachable memory ─────────────────────────────────────
const CAGE = ['fill 184 70 -7 198 79 7 barrier hollow', 'setblock 191 71 0 iron_ore']
const UNCAGE = ['fill 184 71 -7 198 79 7 air', 'setblock 191 71 0 iron_ore']
async function step(ctx, steps, label, name, args, timeoutMs = 60000) {
  const r = await traced(ctx, name, args, timeoutMs)
  steps.push({ label, name, args, result: r.result, ms: r.ms, end: r.end, inv: r.endInv, trail: r.trail.slice(-6) })
  log(`      ${label}: ${name} ${JSON.stringify(args)} -> ${r.result.slice(0, 220)} (${(r.ms / 1000).toFixed(1)}s, at ${r.end})`)
  await sleep(800)
  return r
}
const refused = (r) => /already failed|could not reach|not digging|not walking|is one you could not reach|every .* nearby/i.test(r.result)
const ORE = { x: 191, y: 71, z: 0 }
function reachCase({ move, tries }) {
  return {
    give: PICK,
    async run(ctx) {
      const steps = []
      await cmds(CAGE)
      await tpBot(ctx, 178, Y, 0)
      const f1 = await step(ctx, steps, 'fail1', 'dig', ORE)
      const f2 = await step(ctx, steps, 'fail2', 'goTo', { ...ORE, range: 1 })
      await cmds(UNCAGE)
      if (move) await tpBot(ctx, move.x, move.y, move.z)
      await sleep(600)
      const res = {}
      for (const [label, name, args] of tries) {
        const r = await step(ctx, steps, label, name, args)
        res[label] = refused(r) ? 'REFUSED' : r.result.slice(0, 60)
      }
      const got = await itemCount(ctx.bot, 'raw_iron')
      const anyRefused = Object.values(res).some((v) => v === 'REFUSED')
      return { steps, res, got, failAt: steps[1]?.end, noted: refused(f2) || !/^reached/.test(f2.result), fail1: f1.result.slice(0, 120), success: !anyRefused && got > 0, result: JSON.stringify(res), ms: steps.reduce((a, s) => a + s.ms, 0) }
    },
  }
}
const C4 = {
  // made reachable, she stands 2 blocks from it
  c4_open_adjacent_goto_first: reachCase({ move: { x: 189, y: Y, z: 0 }, tries: [['goto', 'goTo', { ...ORE, range: 1 }], ['find', 'find', { name: 'iron_ore' }], ['dig_name', 'dig', { block: 'iron_ore' }]] }),
  c4_open_adjacent_dig_coords: reachCase({ move: { x: 189, y: Y, z: 0 }, tries: [['dig_xyz', 'dig', ORE]] }),
  c4_open_adjacent_gather: reachCase({ move: { x: 189, y: Y, z: 0 }, tries: [['gather', 'gather', { name: 'iron_ore', count: 1 }]] }),
  c4_open_adjacent_gather_xyz: reachCase({ move: { x: 189, y: Y, z: 0 }, tries: [['gather_xyz', 'gather', { ...ORE, count: 1 }]] }),
  // made reachable, she stands 5 blocks from it (just out of dig reach)
  c4_open_5m_dig_coords: reachCase({ move: { x: 186, y: Y, z: 0 }, tries: [['dig_xyz', 'dig', ORE]] }),
  c4_open_5m_goto: reachCase({ move: { x: 186, y: Y, z: 0 }, tries: [['goto', 'goTo', { ...ORE, range: 1 }], ['dig_name', 'dig', { block: 'iron_ore' }]] }),
  c4_open_5m_gather: reachCase({ move: { x: 186, y: Y, z: 0 }, tries: [['gather', 'gather', { name: 'iron_ore', count: 1 }]] }),
  // made reachable, she has not moved (8 blocks)
  c4_open_same_spot_dig: reachCase({ move: null, tries: [['dig_xyz', 'dig', ORE], ['gather', 'gather', { name: 'iron_ore', count: 1 }]] }),
  c4_open_same_spot_goto: reachCase({ move: null, tries: [['goto', 'goTo', { ...ORE, range: 1 }]] }),
}
// still unreachable: does she burn time retrying?
C4.c4_still_caged_loop = {
  give: PICK,
  async run(ctx) {
    const steps = []
    await cmds(CAGE)
    await tpBot(ctx, 178, Y, 0)
    for (let i = 1; i <= 4; i++) await step(ctx, steps, `dig${i}`, 'dig', ORE)
    for (let i = 1; i <= 2; i++) await step(ctx, steps, `goto${i}`, 'goTo', { ...ORE, range: 1 })
    for (let i = 1; i <= 2; i++) await step(ctx, steps, `gather${i}`, 'gather', { name: 'iron_ore', count: 1 })
    await step(ctx, steps, 'dig_name', 'dig', { block: 'iron_ore' })
    await step(ctx, steps, 'find', 'find', { name: 'iron_ore' })
    const after = steps.slice(2)
    const wasted = after.reduce((a, s) => a + s.ms, 0)
    return { steps, ms: steps.reduce((a, s) => a + s.ms, 0), retryMs: wasted, result: `first ${steps[0].ms}ms; ${after.length} later tries total ${wasted}ms`, success: wasted < 30000 }
  },
}
// a second, reachable ore next to a caged one: is the good one still taken?
C4.c4_caged_plus_free_ore = {
  give: PICK,
  async run(ctx) {
    const steps = []
    await cmds([...CAGE, 'setblock 174 71 6 iron_ore'])
    await tpBot(ctx, 178, Y, 0)
    await step(ctx, steps, 'fail1', 'dig', ORE)
    const g = await step(ctx, steps, 'gather', 'gather', { name: 'iron_ore', count: 1 })
    const got = await itemCount(ctx.bot, 'raw_iron')
    return { steps, got, result: g.result, ms: g.ms, success: got > 0 }
  },
}
// a log high up, no blocks; then the way is made
function highCase({ fix, tries }) {
  return {
    give: [],
    async run(ctx) {
      const steps = []
      const LOG = { x: 183, y: 79, z: 0 }
      await cmds(['fill 183 79 0 183 80 0 oak_log'])
      await tpBot(ctx, 180, Y, 0)
      const f1 = await step(ctx, steps, 'fail1', 'dig', LOG)
      const f2 = await step(ctx, steps, 'fail2', 'dig', LOG)
      await fix(ctx)
      await sleep(800)
      const res = {}
      for (const [label, name, args] of tries) {
        const r = await step(ctx, steps, label, name, args)
        res[label] = refused(r) ? 'REFUSED' : r.result.slice(0, 60)
      }
      const got = await itemCount(ctx.bot, 'oak_log')
      return { steps, res, got, fail1: f1.result.slice(0, 160), fail2: f2.result.slice(0, 160), result: JSON.stringify(res), ms: steps.reduce((a, s) => a + s.ms, 0), success: got > 0 && !Object.values(res).some((v) => v === 'REFUSED') }
    },
  }
}
const stairs = async (ctx) => { await cmds(['fill 181 71 -1 182 77 1 stone']); await tpBot(ctx, 182, 78, 0) }
Object.assign(C4, {
  c4_high_then_stairs_dig: highCase({ fix: stairs, tries: [['dig_xyz', 'dig', { x: 183, y: 79, z: 0 }]] }),
  c4_high_then_stairs_gather: highCase({ fix: stairs, tries: [['gather', 'gather', { name: 'oak_log', count: 2 }]] }),
  c4_high_then_stairs_digname: highCase({ fix: stairs, tries: [['find', 'find', { name: 'oak_log' }], ['dig_name', 'dig', { block: 'oak_log' }]] }),
  c4_high_then_given_blocks: highCase({ fix: async (ctx) => { await cmds([`give ${ctx.bot} cobblestone 24`]) }, tries: [['dig_xyz', 'dig', { x: 183, y: 79, z: 0 }], ['gather', 'gather', { name: 'oak_log', count: 1 }]] }),
  c4_high_then_ramp_far: highCase({ fix: async (ctx) => { const c = []; for (let i = 0; i < 7; i++) c.push(`fill ${176 + i} 71 0 ${182} ${71 + i} 0 stone`); await cmds(c) }, tries: [['dig_xyz', 'dig', { x: 183, y: 79, z: 0 }], ['gather', 'gather', { name: 'oak_log', count: 1 }]] }),
})


// ── second batch ───────────────────────────────────────────────────────
Object.assign(C1, {
  c1_ironpick_iron: digCase({ give: ['iron_pickaxe 1'], pos: { x: 182, y: 71, z: 0 }, base: 0.75 }),
  c1_ironpick_diamond: digCase({ give: ['iron_pickaxe 1'], pos: { x: 182, y: 71, z: 0 }, block: 'diamond_ore', drop: 'diamond', base: 0.75 }),
  c1_stonepick_coal: digCase({ pos: { x: 182, y: 71, z: 0 }, block: 'coal_ore', drop: 'coal', base: 1.15 }),
  c1_stonepick_deepslate_iron: digCase({ pos: { x: 182, y: 71, z: 0 }, block: 'deepslate_iron_ore', base: 1.7 }),
  c1_axe_log: digCase({ give: ['stone_axe 1'], pos: { x: 182, y: 71, z: 0 }, block: 'oak_log', drop: 'oak_log', base: 0.75 }),
  // buried: the walk digs down to it and she drops into her own hole
  c1_buried3_iron: digCase({ pos: { x: 184, y: 67, z: 0 }, base: IRON }),
  c1_buried2_under_iron: digCase({ pos: { x: 180, y: 68, z: 0 }, base: IRON }),
  c1_buried5_gather2: digCase({ build: ['fill 185 65 0 185 66 0 iron_ore'], name: 'gather', args: { name: 'iron_ore', count: 2 }, n: 2, base: IRON }),
  c1_water2_iron: digCase({ build: ['fill 183 68 -1 185 70 1 stone', 'fill 183 69 -1 185 70 1 water'], pos: { x: 184, y: 68, z: 0 }, base: IRON * 5 }),
  c1_water3_stone: digCase({ build: ['fill 183 67 -1 185 70 1 stone', 'fill 183 68 -1 185 70 1 water', 'setblock 184 67 0 andesite'], args: { x: 184, y: 67, z: 0 }, drop: 'andesite', base: STONE * 5 }),
})
const pitXZ = (x1, z1, depth) => `fill 180 ${Y - depth} 0 ${x1} ${Y - 1} ${z1} air`
function retryCase({ depth, x1 = 181, z1 = 0, give = SET_A, table = { x: 183, y: Y, z: 0 }, tries = 3 }) {
  return {
    give,
    async run(ctx) {
      await cmds([pitXZ(x1, z1, depth), `setblock ${table.x} ${table.y} ${table.z} crafting_table`])
      await tpBot(ctx, 180, Y - depth, 0)
      await sleep(800)
      const steps = []
      let got = 0, n = 0
      for (; n < tries && !got; n++) { await step(ctx, steps, `craft${n + 1}`, 'craft', { item: 'iron_pickaxe', count: 1 }, 90000); got = await itemCount(ctx.bot, 'iron_pickaxe') }
      return { steps, got, triesUsed: n, ms: steps.reduce((a, s) => a + s.ms, 0), result: steps.map((s) => s.result.slice(0, 90)).join(' || '), end: steps.at(-1).end, success: got > 0, firstTry: n === 1 }
    },
  }
}
Object.assign(C2, {
  c2x_d5w2_retry: retryCase({ depth: 5 }),
  c2x_d8w2_retry: retryCase({ depth: 8 }),
  c2x_d8w2_retry_noblocks: retryCase({ depth: 8, give: SET_B }),
  c2x_d5sq2_retry: retryCase({ depth: 5, z1: 1 }),
  c2x_d8sq2_retry: retryCase({ depth: 8, z1: 1 }),
  c2x_d5sq3_retry: retryCase({ depth: 5, x1: 182, z1: 2, table: { x: 184, y: Y, z: 0 } }),
  c2x_d8sq3_retry: retryCase({ depth: 8, x1: 182, z1: 2, table: { x: 184, y: Y, z: 0 } }),
  c2x_d4w1_retry: retryCase({ depth: 4, x1: 180 }),
  c2x_d4w2_retry: retryCase({ depth: 4 }),
  c2x_d5w2_bare_retry: retryCase({ depth: 5, give: SET_C, tries: 2 }),
  c2x_d5w2_dirtonly_retry: retryCase({ depth: 5, give: [...SET_C, 'dirt 16'] }),
  c2x_d8w2_goto: pitCase({ depth: 8, wide: 2, table: null, action: 'goTo', args: { x: 186, y: 71, z: 0, range: 1 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2x_d8sq3_goto_player: pitCase({ depth: 8, wide: 3, table: null, action: 'goTo', args: { player: PLAYER, range: 2 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2x_d5w2_smelt: pitCase({ depth: 5, wide: 2, give: [...SET_A, 'raw_iron 2', 'coal 2'], table: null, extra: ['setblock 184 71 0 furnace'], action: 'openFurnace', args: { block: 'furnace' }, want: null, check: (o) => ({ success: /^opened furnace/.test(o.result) }) }),
  c2x_d8w1_smelt: pitCase({ depth: 8, give: [...SET_A, 'raw_iron 2', 'coal 2'], table: null, extra: ['setblock 183 71 0 furnace'], action: 'openFurnace', args: { block: 'furnace' }, want: null, check: (o) => ({ success: /^opened furnace/.test(o.result) }) }),
  // over-correction: a real ramp out (table out of reach from the floor)
  c2x_oc_ramp_far: pitCase({ depth: 4, wide: 1, table: { x: 190, y: Y, z: 0 }, extra: ['fill 180 67 0 184 70 0 air', 'setblock 181 67 0 stone', 'fill 182 67 0 182 68 0 stone', 'fill 183 67 0 183 69 0 stone', 'fill 184 67 0 184 70 0 stone'], check: (o) => ({ wasted: o.cobDelta < 0 }) }),
  c2x_oc_flat_far: pitCase({ depth: 0, table: { x: 192, y: Y, z: 3 }, check: (o) => ({ wasted: o.cobDelta < 0 }) }),
  c2x_oc_table_in_deep_pit: pitCase({ depth: 6, wide: 3, table: { x: 182, y: 65, z: 2 }, check: (o) => ({ wasted: o.cobDelta < 0, leftPit: o.endY > 66.5 }) }),
})
const lake = ['fill 183 64 -5 193 70 5 water']
Object.assign(C3, {
  c3x_deep5_big_a: C3.c3_deep5_big, c3x_deep5_big_b: C3.c3_deep5_big, c3x_deep5_big_c: C3.c3_deep5_big,
  c3x_lake_mid: dropCase({ build: lake, drops: [item(188.5, 70.5, 0.5, 'stone_sword')] }),
  c3x_lake_far_side: dropCase({ build: lake, drops: [item(192.5, 70.5, 3.5, 'stone_sword')] }),
  c3x_lake_bottom_spawn: dropCase({ build: lake, drops: [item(188.5, 64.5, 0.5, 'stone_sword')], settleMs: 300 }),
  c3x_lake_three: dropCase({ build: lake, drops: [item(186.5, 70.5, -3.5, 'stone_sword'), item(190.5, 70.5, 2.5, 'stone_sword'), item(188.5, 66, 0.5, 'stone_sword')], check3: true }),
  c3x_waterfall_foot: dropCase({ build: ['fill 185 69 -1 187 70 1 air', 'setblock 186 76 0 water'], drops: [item(185.5, 70, -0.5, 'stone_sword')], settleMs: 5000 }),
  c3x_river_long_wait: dropCase({ build: river, at: { x: 180, y: Y, z: 4 }, drops: [item(184.5, 71, 4.5, 'stone_sword')], settleMs: 20000 }),
  c3x_river_two: dropCase({ build: river, at: { x: 180, y: Y, z: 4 }, drops: [item(184.5, 71, 4.5, 'stone_sword'), item(187.5, 71, 5.5, 'stone_sword')], settleMs: 300 }),
  c3x_hole_water_below: dropCase({ build: ['fill 184 66 0 184 70 0 air', 'fill 184 66 0 184 67 0 water'], drops: [item(184.5, 68, 0.5, 'stone_sword')] }),
  c3x_lava_next_to_water: dropCase({ build: ['fill 184 70 -1 186 70 1 water', 'fill 188 70 -1 189 70 1 lava'], drops: [item(186.5, 71, 0.5, 'stone_sword')] }),
  c3x_death_lake: dropCase({ build: lake, give: ['stone_sword 1', 'cobblestone 8'], drops: [], at: { x: 182, y: Y, z: 0 },
    pre: async (ctx) => { await cmds([`tp ${ctx.bot} 188.5 71 0.5`]); await sleep(2500); await cmds([`kill ${ctx.bot}`]); await sleep(3500) }, args: { item: 'stone_sword', maxDistance: 32 } }),
})
// the same item gone missing repeatedly: does a second and third pickup burn time?
C3.c3x_barrier_box_repeat = {
  give: [],
  async run(ctx) {
    await cmds(['fill 183 70 -1 185 73 1 barrier hollow'])
    await tpBot(ctx, 180, Y, 0)
    await cmds([item(184.5, 71.5, 0.5, 'stone_sword')])
    await sleep(1200)
    const steps = []
    for (let i = 1; i <= 4; i++) await step(ctx, steps, `pickup${i}`, 'pickup', { item: 'stone_sword' })
    return { steps, ms: steps.reduce((a, s) => a + s.ms, 0), result: steps.map((s) => `${(s.ms / 1000).toFixed(1)}s`).join(','), success: steps.reduce((a, s) => a + s.ms, 0) < 40000 }
  },
}

// ── third batch: wide pits with the table out of reach from below ──────
const FAR = { x: 192, y: Y, z: 3 }
Object.assign(C2, {
  c2y_d3w2_far: retryCase({ depth: 3, table: FAR }),
  c2y_d4w2_far: retryCase({ depth: 4, table: FAR }),
  c2y_d5w2_far: retryCase({ depth: 5, table: FAR }),
  c2y_d8w2_far: retryCase({ depth: 8, table: FAR }),
  c2y_d5w2_far_noblocks: retryCase({ depth: 5, table: FAR, give: SET_B }),
  c2y_d3sq2_far: retryCase({ depth: 3, z1: 1, table: FAR }),
  c2y_d5sq2_far: retryCase({ depth: 5, z1: 1, table: FAR }),
  c2y_d5sq3_far: retryCase({ depth: 5, x1: 182, z1: 2, table: FAR }),
  c2y_d8sq3_far: retryCase({ depth: 8, x1: 182, z1: 2, table: FAR }),
  c2y_d5sq3_far_noblocks: retryCase({ depth: 5, x1: 182, z1: 2, table: FAR, give: SET_B }),
  c2y_d3sq3_far_bare: retryCase({ depth: 3, x1: 182, z1: 2, table: FAR, give: SET_C }),
  c2y_d5w1_far: retryCase({ depth: 5, x1: 180, table: FAR }),
  c2y_d8w1_far: retryCase({ depth: 8, x1: 180, table: FAR }),
  c2y_d5w2_goto: pitCase({ depth: 5, wide: 2, table: null, action: 'goTo', args: { x: 190, y: 71, z: 0, range: 1 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2y_d5sq3_goto: pitCase({ depth: 5, wide: 3, table: null, action: 'goTo', args: { x: 190, y: 71, z: 0, range: 1 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
  c2y_d5sq3_goto_noblocks: pitCase({ depth: 5, wide: 3, give: SET_B, table: null, action: 'goTo', args: { x: 190, y: 71, z: 0, range: 1 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }) }),
})
// still caged: a gather by coordinates, repeated, and what she does meanwhile
C4.c4y_still_caged_gather_xyz = {
  give: PICK,
  async run(ctx) {
    const steps = []
    await cmds(CAGE)
    await tpBot(ctx, 178, Y, 0)
    const rs = []
    for (let i = 1; i <= 3; i++) rs.push(await step(ctx, steps, `gather_xyz${i}`, 'gather', { ...ORE, count: 1 }, 45000))
    return { steps, ms: steps.reduce((a, s) => a + s.ms, 0), trail: rs[0].trail?.filter((_, i) => i % 8 === 0), result: steps.map((s) => `${(s.ms / 1000).toFixed(1)}s`).join(','), success: steps.slice(1).reduce((a, s) => a + s.ms, 0) < 20000 }
  },
}
C4.c4y_open_5m_gather = C4.c4_open_5m_gather
C4.c4y_open_5m_gather_xyz = reachCase({ move: { x: 186, y: Y, z: 0 }, tries: [['gather_xyz', 'gather', { ...ORE, count: 1 }]] })
C4.c4y_open_4m_goto = reachCase({ move: { x: 187, y: Y, z: 0 }, tries: [['goto', 'goTo', { ...ORE, range: 1 }]] })
C4.c4y_open_3m_goto = reachCase({ move: { x: 188, y: Y, z: 0 }, tries: [['goto', 'goTo', { ...ORE, range: 1 }]] })
// a walk target (not a dig): a spot beside the ore, first walled then opened
C4.c4y_wait_3min = {
  give: PICK,
  async run(ctx) {
    const steps = []
    await cmds(CAGE)
    await tpBot(ctx, 178, Y, 0)
    await step(ctx, steps, 'fail1', 'dig', ORE)
    await cmds(UNCAGE)
    const a = await step(ctx, steps, 'at_once', 'dig', ORE)
    await sleep(95000)
    const b = await step(ctx, steps, 'after_95s', 'dig', ORE)
    await sleep(90000)
    const c = await step(ctx, steps, 'after_190s', 'dig', ORE)
    return { steps, result: JSON.stringify({ at_once: refused(a), after_95s: refused(b), after_190s: refused(c) }), ms: 0, success: !refused(c) }
  },
}

const wide = (d) => [`fill 184 ${Y - d} -3 190 ${Y - 1} 3 water`]
Object.assign(C3, {
  c3y_wide7_d1: dropCase({ build: wide(1), drops: [item(187.5, 71, 0.5, 'stone_sword')] }),
  c3y_wide7_d2: dropCase({ build: wide(2), drops: [item(187.5, 70.5, 0.5, 'stone_sword')] }),
  c3y_wide7_d3: dropCase({ build: wide(3), drops: [item(187.5, 70.5, 0.5, 'stone_sword')] }),
  c3y_wide7_d2_raw_iron: dropCase({ build: wide(2), drops: [item(187.5, 70.5, 0.5, 'raw_iron', 3)], args: { item: 'raw_iron' }, want: 'raw_iron' }),
  c3y_wide7_d3_noname: dropCase({ build: wide(3), drops: [item(187.5, 70.5, 0.5, 'stone_sword')], args: {} }),
})
C3.c3y_lake_retry = {
  give: [],
  async run(ctx) {
    await cmds(lake)
    await tpBot(ctx, 180, Y, 0)
    await sleep(1500)
    await cmds([item(188.5, 70.5, 0.5, 'stone_sword')])
    await sleep(1500)
    const steps = []
    let got = 0, n = 0, hpMin = 20
    for (; n < 4 && !got; n++) { const r = await step(ctx, steps, `pickup${n + 1}`, 'pickup', { item: 'stone_sword' }); hpMin = Math.min(hpMin, r.st.hpMin); got = await itemCount(ctx.bot, 'stone_sword') }
    return { steps, got, triesUsed: n, hpMin, ms: steps.reduce((a, s) => a + s.ms, 0), result: steps.map((s) => s.result.slice(0, 60)).join(' || '), end: steps.at(-1).end, success: got > 0, firstTry: n === 1 }
  },
}
C3.c3y_goto_lake_mid = {
  give: [],
  async run(ctx) {
    await cmds(lake)
    await tpBot(ctx, 180, Y, 0)
    await sleep(1500)
    const r = await traced(ctx, 'goTo', { x: 188, y: 70, z: 0, range: 0 }, 40000)
    return { ...r, success: /^reached/.test(r.result) }
  },
}

// ── pass 85: water drops, underwater digs, pits with nothing to climb with ──
const deepPool = (d) => [`fill 184 ${Y - d} -3 190 ${Y - 1} 3 water`]
const P = {}
for (const d of [2, 3, 5]) {
  // surface: dropped onto the water; sunk: summoned on the bed, picked at once
  P[`p_w${d}_surface`] = dropCase({ build: deepPool(d), drops: [item(187.5, 70.6, 0.5, 'stone_sword')] })
  P[`p_w${d}_sunk`] = dropCase({ build: deepPool(d), drops: [item(187.5, Y - d + 0.1, 0.5, 'stone_sword')], settleMs: 300 })
}
// a deeper lake (8): surface, sunk on the bed, and a raw_iron stack sunk off-center
const lake8 = ['fill 183 63 -5 193 70 5 water']
Object.assign(P, {
  p_w8_surface: dropCase({ build: lake8, drops: [item(189.5, 70.6, 2.5, 'stone_sword')] }),
  p_w8_sunk: dropCase({ build: lake8, drops: [item(189.5, 63.1, 2.5, 'stone_sword')], settleMs: 300 }),
  p_w8_sunk_iron: dropCase({ build: lake8, drops: [item(190.5, 63.1, -2.5, 'raw_iron', 3)], args: { item: 'raw_iron' }, want: 'raw_iron', settleMs: 300 }),
  // flowing: the stepped river, a drop at the head and one already downstream
  p_flow_head: C3.c3_river_near_source,
  p_flow_down: C3.c3_river_downstream,
  p_death_lake: C3.c3x_death_lake,
  p_death_lake8: dropCase({ build: lake8, give: ['stone_sword 1', 'cobblestone 8'], drops: [], at: { x: 182, y: Y, z: 0 },
    pre: async (ctx) => { await cmds([`tp ${ctx.bot} 189.5 64 0.5`]); await sleep(2500); await cmds([`kill ${ctx.bot}`]); await sleep(3500) }, args: { item: 'stone_sword', maxDistance: 32 } }),
  p_trench: C3.c3_across_gap,
  p_trench_blocks: dropCase({ give: ['cobblestone 16'], build: [pit(183, 184, 6, -16, 15)], drops: [item(187.5, 71.5, 0.5, 'stone_sword')], timeoutMs: 80000 }),
  p_pillar: C3.c3_pillar_top,
  p_pillar_blocks: C3.c3_pillar_top_blocks,
  // opposite failures: lost for good, she must not chase or drown
  p_lost_caged_underwater: dropCase({ build: [...lake8, 'fill 188 63 -1 190 66 1 barrier hollow'], drops: [item(189.5, 64.1, 0.5, 'stone_sword')], expectFail: true, timeoutMs: 60000, settleMs: 300 }),
  p_lost_lava: C3.c3_in_lava_gone,
  p_lost_barrier: C3.c3_barrier_box,
  p_lost_lava_island: C3.c3_lava_island,
  // land controls (timing must not change)
  p_land_near: C3.c3_land_near,
  p_land_far30: C3.c3_far_30,
  p_land_pit: C2.c2_oc_pickup_inside_pit,
  p_land_shallow1: C3.c3_still1,
  p_land_waterfall: C3.c3x_waterfall_foot,
  // underwater digs: 1, 2, 3, 5 deep
  p_dig_w1_iron: C1.c1_water1_iron,
  p_dig_w2_iron: C1.c1_water2_iron,
  p_dig_w3_iron: C1.c1_water3_iron,
  p_dig_w3_stone: C1.c1_water3_stone,
  p_dig_w5_iron: digCase({ build: ['fill 183 65 -1 185 70 1 stone', 'fill 183 66 -1 185 70 1 water'], pos: { x: 184, y: 65, z: 0 }, base: IRON * 5 }),
  p_dig_w3_bare_dirt: digCase({ give: [], build: ['fill 183 67 -1 185 70 1 stone', 'fill 183 68 -1 185 70 1 water', 'setblock 184 67 0 dirt'], pos: { x: 184, y: 67, z: 0 }, block: 'dirt', drop: 'dirt', base: DIRT * 5 }),
  p_dig_tower6_iron: C1.c1_tower5_iron,
  // land dig controls
  p_dig_ground_iron: C1.c1_ground_iron,
  p_dig_ground_stone: C1.c1_ground_stone,
  p_dig_walk8_iron: C1.c1_walk8_iron,
  p_dig_falling4_iron: C1.c1_falling4_iron,
  p_dig_shaft_down: C1.c1_shaft_down_iron,
  p_dig_buried3: C1.c1_buried3_iron,
  p_dig_hand_dirt_high: C1.c1_hand_dirt_high,
  // pits: no blocks / empty inventory, plus the controls
  p_pit_d5sq3_noblocks: retryCase({ depth: 5, x1: 182, z1: 2, table: FAR, give: SET_B }),
  p_pit_d3sq3_bare: retryCase({ depth: 3, x1: 182, z1: 2, table: FAR, give: SET_C }),
  p_pit_d5sq3_bare: retryCase({ depth: 5, x1: 182, z1: 2, table: FAR, give: SET_C }),
  p_pit_d3w1_bare: retryCase({ depth: 3, x1: 180, table: FAR, give: SET_C }),
  p_pit_d5sq3_goto_bare: pitCase({ depth: 5, wide: 3, give: SET_C, table: null, action: 'goTo', args: { x: 190, y: 71, z: 0, range: 1 }, want: null, check: (o) => ({ success: /^reached/.test(o.result) }), timeoutMs: 120000 }),
  // a pit walled in something she cannot dig by hand in time (obsidian): must say so, not grind
  p_pit_d3sq3_obsidian_bare: retryCase({ depth: 3, x1: 182, z1: 2, table: FAR, give: SET_C, tries: 1 }),
  p_pit_d5sq3_blocks: retryCase({ depth: 5, x1: 182, z1: 2, table: FAR }),
  p_pit_oc_table_in_pit: C2.c2_oc_table_in_pit,
  p_pit_oc_flat_far: C2.c2x_oc_flat_far,
  p_pit_oc_ramp_far: C2.c2x_oc_ramp_far,
})
// obsidian walls: rebuild the pit's walls (one ring out) as obsidian first
{
  const base = P.p_pit_d3sq3_obsidian_bare
  P.p_pit_d3sq3_obsidian_bare = { give: base.give, async run(ctx) { await cmds(['fill 179 67 -1 183 70 3 obsidian']); return base.run(ctx) } }
}
const CASES = { ...C1, ...C2, ...C3, ...C4, ...P }

async function main() {
  const pref = (opt('cases', '') || '').split(',').filter(Boolean)
  const which = Object.keys(CASES).filter((k) => !pref.length || pref.some((p) => k.startsWith(p)))
  const bot = companionName()
  log(`cases ${which.length}: ${which.join(',')}, reps ${REPS}`)
  const rows = []
  const pbot = await connectPlayer()
  try {
    await cmds(WORLD_RULES)
    await cmds([`tp ${PLAYER} ${PP.x + 0.5} ${PP.y} ${PP.z + 0.5}`])
    for (let rep = 1; rep <= REPS; rep++) for (const id of which) {
      const c = CASES[id]
      await cmds([...arenaReset(), `tp ${PLAYER} ${PP.x + 0.5} ${PP.y} ${PP.z + 0.5}`])
      const sessDir = path.join(SESS, `${id}-${rep}`)
      let comp
      try { comp = await startCompanion({ sessDir, mode: 'direct', tag: 'qe-p85', ...(REPO ? { botRepo: path.resolve(REPO) } : {}) }) } catch (e) { rows.push({ id, rep, success: false, error: `boot: ${e.message}` }); log(`${id} boot failed ${e.message}`); continue }
      let row
      try {
        await sleep(2500)
        await cmds([...playersReset([PLAYER, bot]), `tp ${PLAYER} ${PP.x + 0.5} ${PP.y} ${PP.z + 0.5}`, ...(c.give || []).map((g) => `give ${bot} ${g}`)])
        await sleep(900)
        row = { id, rep, ...(await c.run({ bot, pbot, comp })) }
      } catch (e) { row = { id, rep, success: false, error: String(e?.stack || e).slice(0, 500) } }
      finally { await comp.stop().catch(() => {}) }
      rows.push(row)
      const { trail, steps, endInv, st, ...brief } = row
      log(JSON.stringify({ ...brief, st: st && { hpMin: st.hpMin, y: `${st.yMin?.toFixed?.(1)}..${st.yMax?.toFixed?.(1)}`, wet: st.wet, dig: st.digSegs, airDig: `${st.airDigSamples}/${st.digSamples}`, oxyMin: st.oxyMin } }))
      if (OUT) fs.appendFileSync(OUT, JSON.stringify(row) + '\n')
    }
  } finally { try { pbot.quit() } catch {} }
  log(`SUMMARY ${rows.filter((r) => r.success).length}/${rows.length} ok`)
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
