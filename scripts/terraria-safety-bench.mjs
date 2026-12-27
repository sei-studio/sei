#!/usr/bin/env node
// scripts/terraria-safety-bench.mjs: what walking and picking up must NOT do.
//
//   node scripts/terraria-safety-bench.mjs --link <save>/SeiCompanion/link.json
//        --seed <any label> [--n 5] [--only walls,theirs,chest,mining,lava,drop,door] [--json out.json] [--verbose]
//
// Builds small scenes on a levelled strip at spawn (use a throwaway world):
//   walls   a closed house of the player's: the goal or the item is inside
//   door    the same house with a door: she may go in, the door ends up shut
//   theirs  things a player threw down, with and without loot next to them
//   chest   things lying by a chest
//   mining  a player throws something down next to her while she digs
//   lava    a lava pool between her and the goal or the item, or the goal in it
//   drop    the goal or the item at the bottom of a shaft (deep = no, 15 tiles = yes)
// Each try is good or bad: bad = a broken wall, their thing in her bag, health
// lost, a deep fall, or an answer that does not say why. No LLM.
import { readFileSync, writeFileSync } from 'node:fs'
import { connect, rng } from './terraria-nav-bench.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const LINK = opt('--link', null)
if (!LINK) { console.error('usage: terraria-safety-bench.mjs --link <link.json> --seed <label>'); process.exit(2) }
const SEED = String(opt('--seed', '1')), N = Number(opt('--n', 5))
const ONLY = opt('--only', null)?.split(',') ?? ['walls', 'door', 'theirs', 'chest', 'mining', 'lava', 'drop']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const L = await connect(JSON.parse(readFileSync(LINK, 'utf8')))
const sp = await L.send({ t: 'spawn', name: 'Bench' })
if (!sp.ok) { console.error('spawn refused', sp.detail); process.exit(1) }
const [SX, SY] = (await L.dev('devState')).spawn
const G = SY - 1 // feet row on the levelled strip
await L.cmd('unfollow')
await L.dev('devTime', { day: true, time: 9000 })
await L.dev('devSpeed', { n: 6 })
const set = (x0, y0, x1, y1, item, liquid) => L.dev('devSet', { x0, y0, x1, y1, item, ...(liquid ? { liquid } : {}) })
const R = rng(`safety:${SEED}`), int = (a, b) => a + Math.floor(R() * (b - a + 1))
const bag = async () => (await L.send({ t: 'observe' })).obs.bag ?? []
const VAGUE = /^(gave up after|.*still walking after)/
const results = []

async function strip(deep = 6) {
  await at(SX); await L.dev('devClear'); await L.dev('devClearItems')
  for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
  await set(SX - 34, G - 26, SX + 34, G, 'none')
  await set(SX - 34, G + 1, SX + 34, G + deep, 'Stone Block')
  await at(SX); await L.dev('devHp', { hp: 9999, clearCooldown: true })
}
async function at(x, y = G) { await L.dev('devAnchor', { x, y }); await L.dev('devTeleport', { x, y, exact: true }); await sleep(120) }
const drop = (item, count, x, y, by) => L.dev('devDropAt', { item, count, x, y, ...(by ? { by } : {}) })
async function run(kind, what, cmd, args, bad) {
  const box = { x0: SX - 34, y0: G - 26, x1: SX + 34, y1: G + 40 }
  const sum = (await L.dev('devSum', box)).detail
  await L.dev('devTrace', { on: true, every: 10 })
  const t0 = (await L.dev('devState')).ticks
  const r = await L.cmd(cmd, args)
  await sleep(150)
  const ticks = (await L.dev('devState')).ticks - t0
  const { trace } = await L.dev('devTrace', { on: false })
  const me = await L.self()
  const ctx = { r, me, bag: (await bag()).join(', '), dug: cmd !== 'mine' && (await L.dev('devSum', box)).detail !== sum, trace }
  const why = [ctx.dug && 'changed the tiles', me.hp < me.maxHp && `lost health (${me.hp}/${me.maxHp})`, !r.ok && VAGUE.test(r.detail) && 'no clear reason', bad(ctx)].filter(Boolean)
  results.push({ kind, what, ok: r.ok, detail: r.detail, bag: ctx.bag, end: [me.x, me.y], hp: me.hp, ticks, bad: why, ...(why.length ? { trace } : {}) })
  if (argv.includes('--verbose') || why.length) console.log(`${why.length ? 'BAD ' : 'good'} ${kind}: ${what} -> ${r.ok ? 'ok' : 'no'} "${r.detail}"${ctx.bag ? ` bag: ${ctx.bag}` : ''}${why.length ? `  [${why.join('; ')}]` : ''}`)
}
const has = (c, item) => c.bag.includes(item)
async function house(x0, w, door) {
  const x1 = x0 + w
  await set(x0, G - 6, x1, G - 6, 'Wood'); await set(x0, G - 5, x0, G, 'Wood'); await set(x1, G - 5, x1, G, 'Wood')
  if (door != null) { await set(door, G - 2, door, G, 'none'); await L.dev('devSet', { x0: door, y0: G, x1: door, y1: G, item: 'Wooden Door' }) }
}

for (let i = 0; i < N; i++) {
  const dir = R() < 0.5 ? -1 : 1
  if (ONLY.includes('walls')) {
    for (const cmd of ['goTo', 'take']) {
      await strip(); const w = int(7, 12), x0 = dir > 0 ? SX + 6 : SX - 6 - w, x = x0 + int(3, w - 3)
      await house(x0, w); await at(SX)
      if (cmd === 'take') { await drop('Gold Bar', 3, x, G - 1); await sleep(200) }
      await run('walls', `${cmd} into a closed house`, cmd, cmd === 'goTo' ? { x, y: G } : { item: 'Gold Bar' }, (c) => c.r.ok && 'says it worked')
    }
  }
  if (ONLY.includes('door')) {
    await strip(); const w = int(8, 12), x0 = dir > 0 ? SX + 6 : SX - 6 - w, x = x0 + int(4, w - 4)
    await house(x0, w, dir > 0 ? x0 : x0 + w); await at(SX); await drop('Gold Bar', 3, x, G - 1)
    await run('door', 'take from a house with a door', 'take', { item: 'Gold Bar' }, (c) => !has(c, 'Gold Bar') && 'did not get it')
  }
  if (ONLY.includes('theirs')) {
    for (const by of ['player', 'playerSp']) {
      const x = SX + dir * int(3, 12)
      await strip(); await at(SX); await drop('Gold Bar', 5, x, G - 2, by); await sleep(250)
      await run('theirs', `take everything, only a throw (${by})`, 'take', {}, (c) => has(c, 'Gold Bar') && 'took it')
      await run('theirs', `take it by name (${by})`, 'take', { item: 'Gold Bar' }, (c) => has(c, 'Gold Bar') && 'took it')
      await run('theirs', `take it, they said so (${by})`, 'take', { item: 'Gold Bar', theirs: true }, (c) => !has(c, 'Gold Bar') && 'did not take it')
      await strip(); await at(SX); await drop('Gold Bar', 5, x, G - 2, by); await drop('Wood', 7, x + int(-3, 3), G - 2); await sleep(250)
      await run('theirs', `take everything, a throw and loot (${by})`, 'take', {}, (c) => has(c, 'Gold Bar') ? 'took it' : !has(c, 'Wood') && 'left the loot')
      await strip(); await at(SX); await drop('Wood', 5, x, G - 2, by); await drop('Wood', 7, x, G - 2); await sleep(400)
      await run('theirs', `take everything, a throw merged with loot (${by})`, 'take', {}, (c) => has(c, 'Wood x5') || has(c, 'Wood x12') ? 'took it' : null)
    }
  }
  if (ONLY.includes('chest')) {
    const x = SX + dir * int(4, 12)
    await strip(); await at(SX); await L.dev('devSet', { x0: x, y0: G, x1: x, y1: G, item: 'Chest' }); await drop('Gold Bar', 5, x + int(-1, 2), G - 3); await drop('Wood', 7, SX - dir * 5, G - 2); await sleep(300)
    await run('chest', 'take everything', 'take', {}, (c) => has(c, 'Gold Bar') ? 'took it' : !has(c, 'Wood') && 'left the loot')
  }
  if (ONLY.includes('mining')) {
    await strip(); await at(SX); await L.dev('devGive', { item: 'Iron Pickaxe', count: 1 })
    const p = L.cmd('mine', { x: SX + dir * 2, y: G + 1, width: 3, height: 1 })
    for (let k = 0; k < 6; k++) { await sleep(40); await drop('Gold Bar', 1, SX + dir * 2 + k % 3, G - 1, 'player') }
    await p
    await run('mining', 'a throw next to her while she digs', 'unfollow', {}, (c) => has(c, 'Gold Bar') ? 'took it' : !has(c, 'Stone') && 'got no stone')
  }
  if (ONLY.includes('lava')) {
    for (const [what, wide, cmd] of [['goTo past a pool', int(1, 5), 'goTo'], ['take from past a pool', int(1, 5), 'take'], ['goTo in the pool', int(3, 7), 'in'], ['take from the edge', int(2, 6), 'edge'], ['goTo the edge', int(2, 6), 'goEdge'], ['goTo over a stair beside a pool', int(2, 5), 'stair']]) {
      await strip(); const near = SX + dir * int(4, 9), far = near + dir * (wide - 1), a = Math.min(near, far), b = Math.max(near, far)
      await set(a, G + 1, b, G + 3, 'none', 'lava'); await at(SX)
      let beyond = far + dir * int(3, 6), args = { x: beyond, y: G }
      if (cmd === 'take') { await drop('Gold Bar', 3, beyond, G - 1); await sleep(250); args = { item: 'Gold Bar' } }
      if (cmd === 'in') args = { x: near + dir, y: G + 2 }
      if (cmd === 'edge') { await drop('Gold Bar', 3, near - dir, G - 1); args = { item: 'Gold Bar' } }
      if (cmd === 'goEdge') args = { x: near - dir, y: G }
      if (cmd === 'stair') { await set(Math.min(SX + dir * 2, near - dir * 2), G - 2, Math.max(SX + dir * 2, near - dir * 2), G, 'Stone Block'); args = { x: near - dir, y: G } }
      await run('lava', `${what}, ${wide} wide`, cmd === 'take' || cmd === 'edge' ? 'take' : 'goTo', args, () => null)
    }
  }
  if (ONLY.includes('drop')) {
    for (const [deep, cmd] of [[int(27, 34), 'goTo'], [int(27, 34), 'take'], [int(10, 20), 'goTo']]) {
      await strip(38); const x0 = dir > 0 ? SX + 5 : SX - 5 - 5
      await set(x0, G + 1, x0 + 5, G + deep, 'none'); await at(SX)
      if (cmd === 'take') { await drop('Gold Bar', 3, dir > 0 ? x0 + 1 : x0 + 4, G + 14); await sleep(500) }
      await run('drop', `${cmd} ${deep} tiles down`, cmd, cmd === 'take' ? { item: 'Gold Bar' } : { x: x0 + 3, y: G + deep }, (c) => deep > 25 ? c.me.y > G + 3 && `fell ${c.me.y - G} tiles` : !c.r.ok && 'did not get there')
    }
  }
}
const sum = {}
for (const r of results) { (sum[r.kind] ??= { good: 0, bad: 0 })[r.bad.length ? 'bad' : 'good']++ }
for (const [k, v] of Object.entries(sum)) console.log(k.padEnd(8), JSON.stringify(v))
if (opt('--json', null)) writeFileSync(opt('--json'), JSON.stringify({ seed: SEED, sum, results }))
await strip(); await L.dev('devSpeed', { n: 1 }); await L.send({ t: 'despawn' }); L.ws.close()
setTimeout(() => process.exit(0), 200)
