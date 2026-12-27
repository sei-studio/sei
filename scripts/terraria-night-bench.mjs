#!/usr/bin/env node
// scripts/terraria-night-bench.mjs: does she live through a night fight, and
// if not, how did she die? Zombies (or --foes) on the world's own ground, no LLM.
//
//   node scripts/terraria-night-bench.mjs --link <save>/SeiCompanion/link.json
//        --seed <any label> [--n 12] [--kit starter,archer,firstNight] [--stance aggressive,defensive]
//        [--wave together,apart] [--foes "Zombie,Demon Eye,Blue Slime"] [--potions 0] [--secs 60] [--react 0] [--speed 6] [--try i,j] [--json out.json]
//
// The same seed gives the same spots, sides and distances. A stand-in for the
// player stays at the spot, so "far" is how far from them the fight took her.
// --react: ticks (60 a second) before she steps back from an enemy that is too
// close, the one number that decides how strong she is (0 = at once, the default).
// Needs `devCommands` and `headlessTick`; use a throwaway world.
import { readFileSync, writeFileSync } from 'node:fs'
import { connect, rng } from './terraria-nav-bench.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const LINK = opt('--link', null)
if (!LINK) { console.error('usage: terraria-night-bench.mjs --link <link.json> --seed <label>'); process.exit(2) }
const SEED = String(opt('--seed', '1')), N = Number(opt('--n', 12)), SECS = Number(opt('--secs', 60)), POTIONS = Number(opt('--potions', 0))
const list = (n, d) => opt(n, d).split(',')
const FOES = list('--foes', 'Zombie') // three come, in this order, round and round
const TRY = opt('--try', null)?.split(',').map(Number)
const KITS = {
  starter: ['Copper Shortsword'],
  archer: ['Wooden Bow', 'Wooden Arrow'],
  firstNight: ['Iron Broadsword', 'Copper Helmet', 'Copper Chainmail', 'Copper Greaves'],
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const L = await connect(JSON.parse(readFileSync(LINK, 'utf8')))
const sp = await L.send({ t: 'spawn', name: 'Bench' })
if (!sp.ok) { console.error('spawn refused', sp.detail); process.exit(1) }
const [SX] = (await L.dev('devState')).spawn
await L.dev('devSpeed', { n: Number(opt('--speed', 6)) })
if (opt('--react', null) != null) console.log('react:', (await L.dev('devReflex', { stepBackAfter: Number(opt('--react', 0)) })).detail)
const surf = async (x) => (await L.dev('devSurface', { x })).y
const observe = async () => (await L.send({ t: 'observe' })).obs
const ticks = async () => (await L.dev('devState')).ticks

async function fight({ kit, stance, wave, i }) {
  const R = rng(`night:${SEED}:${i}`), int = (a, b) => a + Math.floor(R() * (b - a + 1))
  const x = SX + int(-120, 120), y = await surf(x)
  const zs = [0, 1, 2].map((k) => ({ dx: (R() < 0.5 ? -1 : 1) * int(10, 16), at: wave === 'apart' ? k * 480 : 0 }))
  for (let k = 0; k < 60 && (await observe())?.self?.knockedOut > 0; k++) await sleep(200)
  await L.cmd('unfollow'); await L.dev('devClear')
  for (const e of (await observe()).bag ?? []) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
  await L.dev('devStrip')
  await L.dev('devAnchor', { x, y }); await L.dev('devTeleport', { x: x + (R() < 0.5 ? -2 : 2), y: y - 1 })
  for (const item of KITS[kit]) { await L.dev('devGive', { item, count: item.endsWith('Arrow') ? 200 : 1 }); if (!item.endsWith('Arrow')) await L.cmd('equip', { item }) }
  if (POTIONS) await L.dev('devGive', { item: 'Lesser Healing Potion', count: POTIONS })
  await L.cmd('stance', { mode: stance }); await L.cmd('follow')
  await L.dev('devTime', { day: false, time: 0 })
  await sleep(100); await L.dev('devClear')
  await L.dev('devHp', { hp: 9999, clearCooldown: true })
  await L.dev('devTrace', { on: true, every: 15 })
  const from = L.events.length, t0 = await ticks()
  let far = 0, t = 0, died = false, left = 3
  const deaths = () => L.events.slice(from).filter((e) => e.t === 'death').length
  while (t < SECS * 60) {
    for (const z of zs) {
      if (z.id != null || t < z.at) continue
      const me = await L.self(), zx = x + z.dx
      z.id = (await L.dev('devSpawn', { npc: FOES[zs.indexOf(z) % FOES.length], dx: zx - me.x, dy: (await surf(zx)) - 1 - me.y })).npc
    }
    await sleep(40)
    const st = await L.dev('devState')
    t = st.ticks - t0; left = st.pinned + zs.filter((z) => z.id == null).length
    const o = await observe()
    if (o?.self) far = Math.max(far, Math.abs(o.self.x - x))
    if (deaths() > 0) { died = true; break }
    if (!left) break
  }
  const { trace } = await L.dev('devTrace', { on: false })
  await L.dev('devClear')
  const hurts = trace.filter((l) => / hurt /.test(l)), hits = trace.filter((l) => / hit /.test(l))
  const me = await L.self()
  return { kit, stance, wave, i, x, y, zs: zs.map((z) => z.dx), died, secs: Math.round(t / 60), kills: 3 - left, hp: died ? 0 : me.hp, hurts: hurts.length, hits: hits.length, far, trace }
}

const results = []
for (const kit of list('--kit', 'starter')) for (const stance of list('--stance', 'aggressive')) for (const wave of list('--wave', 'together,apart')) {
  const runs = []
  for (let i = 0; i < N; i++) if (!TRY || TRY.includes(i)) runs.push(await fight({ kit, stance, wave, i }))
  results.push(...runs)
  const med = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(runs.length / 2)]
  console.log(`${kit}/${stance}/${wave}`.padEnd(32), JSON.stringify({ n: runs.length, survived: runs.filter((r) => !r.died).length, kills: `${runs.reduce((a, r) => a + r.kills, 0)}/${3 * runs.length}`, medHp: med('hp'), medSecs: med('secs'), medHurts: med('hurts'), medHits: med('hits'), medFar: med('far') }))
}
if (opt('--json', null)) writeFileSync(opt('--json'), JSON.stringify({ seed: SEED, results }))
await L.cmd('stance', { mode: 'defensive' }); await L.dev('devSpeed', { n: 1 }); await L.dev('devTime', { day: true, time: 9000 }); await L.send({ t: 'despawn' }); L.ws.close()
setTimeout(() => process.exit(0), 200)
