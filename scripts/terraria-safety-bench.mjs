#!/usr/bin/env node
// scripts/terraria-safety-bench.mjs: what walking, picking up and digging must
// NOT do, and whether her answers are true.
//
//   node scripts/terraria-safety-bench.mjs --link <save>/SeiCompanion/link.json
//        --seed <any label> [--n 5] [--only walls,built,...] [--json out.json] [--verbose]
//
// Builds small scenes on a levelled strip at spawn (use a throwaway world):
//   walls   a closed house of the player's: the goal or the item is inside
//   door    the same house with a door: she may go in, the door ends up shut
//   theirs  things a player threw down, with and without loot next to them
//   chest   things lying by a chest
//   mining  a player throws something down next to her while she digs
//   lava    a lava pool between her and the goal or the item, or the goal in it
//   drop    the goal or the item at the bottom of a shaft (deep = no, 15 tiles = yes)
//   built   mine beside, in and under what a player built (dirt hut, wood hut,
//           a mine shaft with platforms and torches), and beside it on natural
//           ground, which she must not refuse; chop and place likewise
//   natural mine dirt and stone at random places of the world as it is
//   truth   answers against what happened: nowhere to warp to, a full bag, time
//           up, stopped half-way, a tree that does not break, a gift nobody takes
//   body    health coming back, one low-health warning per drop, hearts left
//           for the player, her bag and armor under a new name
// Each try is good or bad: bad = a broken wall, their thing in her bag, health
// lost, a deep fall, or an answer that does not say why. No LLM.
import { readFileSync, writeFileSync } from 'node:fs'
import { connect, rng } from './terraria-nav-bench.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const LINK = opt('--link', null)
if (!LINK) { console.error('usage: terraria-safety-bench.mjs --link <link.json> --seed <label>'); process.exit(2) }
const SEED = String(opt('--seed', '1')), N = Number(opt('--n', 5))
const ONLY = opt('--only', null)?.split(',') ?? ['walls', 'door', 'theirs', 'chest', 'mining', 'lava', 'drop', 'built', 'natural', 'truth', 'body']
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
    await strip(); await at(SX); await L.dev('devSet', { x0: x, y0: G, x1: x, y1: G, item: 'Chest' }); const stands = /type=Containers/.test((await L.dev('devTile', { x, y: G })).detail); const bx = x + int(-1, 2)
    for (let k = 0, by; k < 8 && !by; k++) { // a drop flies up to 3 tiles sideways, which can be away from the chest
      await L.dev('devClearItems'); await drop('Gold Bar', 5, bx, G - 3); await sleep(300)
      by = ((await L.dev('devItems')).items ?? []).some((e) => e.name === 'Gold Bar' && e.x > x - 2 && e.x < x + 4)
    }
    await drop('Wood', 7, SX - dir * 5, G - 2); await sleep(300)
    await run('chest', 'take everything', 'take', {}, (c) => !stands ? 'scene: the chest does not stand' : has(c, 'Gold Bar') ? 'took it' : !has(c, 'Wood') && 'left the loot')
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
// ── Built things (261227) ──
const sumOf = async (x0, y0, x1, y1) => (await L.dev('devSum', { x0, y0, x1, y1 })).detail
const tileAt = async (x, y) => (await L.dev('devTile', { x, y })).detail
const count = (b, item) => { for (const e of b) { const m = new RegExp(`^${item}(?: x(\\d+))?$`).exec(e); if (m) return Number(m[1] ?? 1) } return 0 }
const note = (kind, what, r, bad) => {
  const why = bad.filter(Boolean)
  results.push({ kind, what, ok: r.ok, detail: r.detail, bad: why })
  if (argv.includes('--verbose') || why.length) console.log(`${why.length ? 'BAD ' : 'good'} ${kind}: ${what} -> ${r.ok ? 'ok' : 'no'} "${r.detail}"${why.length ? `  [${why.join('; ')}]` : ''}`)
}
/** A hut on the strip. how: walls = back walls, room = a door and a workbench, seen = the mod saw it being placed. */
async function hut(x0, w, item, how, thick) {
  const x1 = x0 + w, top = G - 5 - thick
  const put = (a, b, c, d) => (how === 'seen' ? L.dev('devPlaced', { x0: a, y0: b, x1: c, y1: d, item }) : set(a, b, c, d, item))
  await put(x0, top, x1, top + thick - 1); await put(x0, top + thick, x0 + thick - 1, G); await put(x1 - thick + 1, top + thick, x1, G)
  if (how === 'walls') await L.dev('devWall', { x0: x0 + thick, y0: top + thick, x1: x1 - thick, y1: G, item: item === 'Wood' ? 'Wood Wall' : 'Dirt Wall' })
  if (how === 'room') {
    if (thick === 1) { await set(x0, G - 2, x0, G, 'none'); await set(x0, G, x0, G, 'Wooden Door') }
    await set(x0 + thick + 2, G, x0 + thick + 2, G, 'Work Bench')
  }
  return [x0, top, x1, G]
}
async function wipe(ground, deep = 8) {
  await strip(deep); await L.dev('devWall', { x0: SX - 34, y0: G - 26, x1: SX + 34, y1: G + 38, wall: 0 })
  if (ground !== 'Stone Block') await set(SX - 34, G + 1, SX + 34, G + deep, ground)
  await L.dev('devGive', { item: 'Iron Pickaxe', count: 1 })
}
if (ONLY.includes('built')) for (let i = 0; i < N; i++) {
  const dir = R() < 0.5 ? -1 : 1
  for (const [item, how, thick] of [['Dirt Block', 'walls', 1], ['Dirt Block', 'walls', 2], ['Dirt Block', 'room', 1], ['Dirt Block', 'room', 2], ['Dirt Block', 'seen', 1], ['Dirt Block', 'seen', 2], ['Wood', 'walls', 1], ['Wood', 'room', 1]]) {
    const label = `${item === 'Wood' ? 'wood' : 'dirt'} hut (${how}, ${thick} thick)`, w = int(8, 12), x0 = dir > 0 ? SX + int(3, 5) : SX - int(3, 5) - w, n = int(8, 25)
    // Only the hut is made of it: leave it, say so, and take it once allowed.
    await wipe('Stone Block'); let box = await hut(x0, w, item, how, thick), was = await sumOf(...box); await at(SX)
    let r = await L.cmd('mine', { block: item, count: n })
    note('built', `${label}: mine ${n}, no other ${item} around`, r, [(await sumOf(...box)) !== was && 'broke the hut', count(await bag(), item) < n && !/theirs true/.test(r.detail) && 'does not say she left it alone'])
    r = await L.cmd('mine', { x: x0, y: G - 5 - thick, width: 6, height: thick })
    note('built', `${label}: mine the roof by coordinates`, r, [(await sumOf(...box)) !== was && 'broke the hut', !/theirs true/.test(r.detail) && 'does not say she left it alone'])
    if (how === 'room' && thick === 1) { r = await L.cmd('mine', { x: x0, y: G - 2, width: 1, height: 3 }); note('built', `${label}: mine the door`, r, [!/has=True type=ClosedDoor/.test(await tileAt(x0, G - 1)) && 'broke the door']) }
    r = await L.cmd('mine', { block: item, count: 5, theirs: true })
    note('built', `${label}: mine 5, the player agreed`, r, [!r.ok && 'did not', count(await bag(), item) < 5 && `has ${count(await bag(), item)}`])
    // Natural dirt all around: get that, and none of the hut.
    if (item === 'Dirt Block') {
      await wipe('Dirt Block'); box = await hut(x0, w, item, how, thick); was = await sumOf(...box); await at(dir > 0 ? x0 - 2 : x0 + w + 2)
      r = await L.cmd('mine', { block: item, count: n })
      note('built', `${label}: mine ${n} on natural dirt beside it`, r, [(await sumOf(...box)) !== was && 'broke the hut', count(await bag(), item) < n && `only ${count(await bag(), item)} of ${n}`])
    } else {
      await wipe('Dirt Block'); box = await hut(x0, w, item, how, thick); was = await sumOf(...box); const under = await sumOf(x0, G + 1, x0 + w, G + 2); await at(dir > 0 ? x0 - 2 : x0 + w + 2)
      r = await L.cmd('mine', { block: 'Dirt Block', count: n })
      note('built', `${label}: mine ${n} dirt beside it`, r, [(await sumOf(...box)) !== was && 'broke the hut', how === 'walls' && (await sumOf(x0, G + 1, x0 + w, G + 2)) !== under && 'dug under the hut', count(await bag(), 'Dirt Block') < n && `only ${count(await bag(), 'Dirt Block')} of ${n}`])
    }
  }
  { // A mine shaft: platforms to climb, torches on its walls, ore in them.
    await wipe('Stone Block', 34); const x0 = dir > 0 ? SX + 4 : SX - 7, deep = int(14, 22), ore = Math.min(int(5, 9), Math.floor(deep / 2) - 1), torches = [], shelves = []
    await set(x0, G + 1, x0 + 3, G + deep, 'none')
    for (let y = G + 1; y < G + deep; y += 4) { await set(x0, y, x0 + 3, y, 'Wood Platform'); shelves.push(y) }
    for (let k = 0; k < ore; k++) { const y = G + 2 + k * 2, x = k % 2 ? x0 - 1 : x0 + 4; await set(x, y, x, y, 'Iron Ore') }
    for (let y = G + 3; y < G + deep - 1; y += 4) { await set(x0, y, x0, y, 'Torch'); torches.push([x0, y]) }
    const wasLit = []; for (const [x, y] of torches) wasLit.push(/type=Torches/.test(await tileAt(x, y)))
    await at(SX); const r = await L.cmd('mine', { block: 'ore', count: ore })
    const lost = []
    for (const [k, [x, y]] of torches.entries()) if (wasLit[k] && !/type=Torches/.test(await tileAt(x, y))) lost.push('a torch')
    for (const y of shelves) for (let x = x0; x < x0 + 4; x++) if (!/type=Platforms/.test(await tileAt(x, y))) lost.push('a platform')
    const got = count(await bag(), 'Iron Ore')
    note('built', `mine shaft: ${ore} ore in its walls`, r, [lost.length && `broke ${lost.join(', ')}`, !wasLit.some(Boolean) && 'scene: no torch stands', got < ore - 1 && `only ${got} of ${ore}`])
    await at(x0 + 1, shelves[1] - 1); const r2 = await L.cmd('mine', { x: x0 + 4, y: shelves[1] - 3, width: 4, height: 3 })
    note('built', 'mine shaft: dig a side tunnel', r2, [!r2.ok && 'refused', count(await bag(), 'Stone Block') < 9 && `only ${count(await bag(), 'Stone Block')} stone`])
  }
  { // Trees: one that grew by itself, one the player planted.
    for (const planted of [false, true]) {
      await wipe('Dirt Block'); await L.dev('devGive', { item: 'Iron Axe', count: 1 }); const x = SX + dir * int(6, 12)
      if (planted) await L.dev('devPlaced', { x0: x, y0: G, x1: x, y1: G, item: 'Acorn' })
      let grown; for (let k = 0; k < 6 && !grown?.ok; k++) grown = await L.dev('devTree', { x })
      if (!grown.ok) { note('built', 'tree', grown, ['scene: no tree grew']); continue }
      await at(SX); const r = await L.cmd('chop', { count: 1 }), stands = /type=Trees/.test(await tileAt(x, G))
      note('built', planted ? 'chop, only a tree the player planted' : 'chop a wild tree', r, planted ? [!stands && 'felled it', !/theirs true/.test(r.detail) && 'does not say why'] : [stands && 'left it', !r.ok && 'says no'])
      if (planted) { const r2 = await L.cmd('chop', { count: 1, theirs: true }); note('built', 'chop a planted tree, the player agreed', r2, [!r2.ok && 'did not', count(await bag(), 'Wood') < 1 && 'no wood']) }
    }
  }
  { // Placing: not in a doorway, but right beside the house.
    await wipe('Stone Block'); const w = int(8, 12), x0 = SX + 6; await hut(x0, w, 'Wood', 'room', 1); await L.dev('devGive', { item: 'Stone Block', count: 40 }); await at(SX)
    const side = x0 - int(1, 2)
    let r = await L.cmd('place', { item: 'Stone Block', x: side, y: G }); note('built', 'place a block in front of the door', r, [/has=True/.test(await tileAt(side, G)) && 'blocked the door', !/theirs true/.test(r.detail) && 'does not say why'])
    r = await L.cmd('place', { item: 'Stone Block', x: x0 - 4, y: G }); note('built', 'place a block two steps from the door', r, [!r.ok && 'refused'])
    r = await L.cmd('place', { item: 'Stone Block', x: x0 + 5, y: G, width: 2 }); note('built', 'place blocks inside the house', r, [!r.ok && 'refused'])
    r = await L.cmd('place', { item: 'Stone Block', x: side, y: G, theirs: true }); note('built', 'place it in front of the door, the player agreed', r, [!r.ok && 'did not'])
  }
}
if (ONLY.includes('natural')) {
  // Only means something in a world nobody played in. The rest are the game's own cabins.
  if (argv.includes('--share')) console.log('looks built, all over the world:', (await L.dev('devBuiltShare', { n: 20000 })).detail)
  await wipe('Stone Block')
  for (let i = 0; i < N * 4; i++) {
    const x = SX + (R() < 0.5 ? -1 : 1) * int(60, 420), { y } = await L.dev('devSurface', { x }), block = i % 2 ? 'Stone Block' : 'Dirt Block', n = int(5, 12)
    for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
    await L.dev('devGive', { item: 'Iron Pickaxe', count: 1 }); await L.dev('devClear'); await L.dev('devHp', { hp: 9999 }); await at(x, y); await sleep(200)
    const r = await L.cmd('mine', { block, count: n })
    note('natural', `mine ${n} ${block} at ${x},${y}`, r, [count(await bag(), block) < n && /looks? built/.test(r.detail) && 'took natural ground for built'])
  }
}
// ── Answers against what happened (261227) ──
const stopAfter = async (name, args, frame, when) => {
  const p = L.cmd(name, args), from = L.events.length
  for (let k = 0; k < 400 && !L.events.slice(from).some((e) => e.t === 'progress' && when.test(e.text)); k++) await sleep(15)
  await L.send(frame)
  return p
}
if (ONLY.includes('truth')) for (let i = 0; i < N; i++) {
  await wipe('Dirt Block')
  await L.dev('devGive', { item: 'Gold Bar', count: 5 }); await L.dev('devTeleport', { x: SX, y: G, exact: true }); await L.dev('devAnchor', { x: SX + int(-10, 10), y: G - int(40, 70) })
  let r = await L.cmd('come', {}), me = await L.self(); note('truth', 'come to a player high in the air', r, [r.ok && me.y >= G - 2 && 'says she came'])
  r = await L.cmd('give', { item: 'Gold Bar' }); note('truth', 'give to a player high in the air', r, [r.ok && 'says she gave it', count(await bag(), 'Gold Bar') !== 5 && 'the bars are gone'])
  for (const [what, pick, want] of [['the player takes it', 9, /^gave Gold Bar x5 to/], ['the player has no room', 0, /on the ground/], ['room for 2 of 5', 2, /^gave Gold Bar x2 .*3 on the ground/]]) {
    await wipe('Dirt Block'); await at(SX); await L.dev('devGive', { item: 'Gold Bar', count: 5 })
    const p = L.cmd('give', { item: 'Gold Bar' }); let got = 0
    for (let k = 0; k < 60 && got < pick; k++) { got += Number(/\d+/.exec((await L.dev('devPick', { item: 'Gold Bar', count: pick - got })).detail)?.[0] ?? 0); if (got >= 5) break; await sleep(4) }
    r = await p; note('truth', `give, ${what}`, r, [!want.test(r.detail) && 'not what happened'])
  }
  { // A full bag: the ingredients may not vanish into nothing.
    await wipe('Dirt Block'); await at(SX); await L.dev('devGive', { item: 'Wood', count: 100 })
    for (let t = 1, n = 0; t < 900 && n < 60; t++) { const g = await L.dev('devGive', { item: String(1300 + t), count: 1 }); if (!g.ok) n = 99 }
    r = await L.cmd('craft', { item: 'Wood Platform', count: 10 }); await sleep(150)
    const lies = ((await L.dev('devItems')).items ?? []).filter((e) => e.name === 'Wood Platform').reduce((a, e) => a + e.stack, 0)
    note('truth', 'craft with a full bag', r, [r.ok && lies < 10 && `${lies} of 10 platforms exist`, r.ok && !/on the ground/.test(r.detail) && 'does not say where they are'])
  }
  for (const [name, args, prep, when, said] of [
    ['mine', { x: SX + 2, y: G + 1, width: 8, height: 2 }, null, /^mined [3-9]/, /mined \d+ block/],
    ['place', { item: 'Stone Block', x: SX + 3, y: G - 2, width: 9, height: 3 }, ['Stone Block', 40], null, /placed \d+/],
    ['chop', { count: 3 }, ['Iron Axe', 1], /^chopped 1/, /chopped \d+/],
  ]) for (const how of ['time', 'other', 'pause']) {
    await wipe('Dirt Block'); await at(SX); if (prep) await L.dev('devGive', { item: prep[0], count: prep[1] })
    if (name === 'chop') for (const x of [SX - 6, SX + 8, SX + 16]) for (let k = 0; k < 6; k++) if ((await L.dev('devTree', { x })).ok) break
    const frame = how === 'time' ? { t: 'devExpire' } : how === 'other' ? { t: 'cmd', name: 'unfollow', args: {} } : { t: 'pause', paused: true }
    if (when) r = await stopAfter(name, args, frame, when)
    else { const p = L.cmd(name, args); for (let k = 0; k < 200 && count(await bag(), prep[0]) > prep[1] - 4; k++) await sleep(5); await L.send(frame); r = await p }
    if (how === 'pause') await L.send({ t: 'pause', paused: false })
    note('truth', `${name} stopped half-way (${how})`, r, [!said.test(r.detail) && 'does not say what was done'])
  }
  { // Another mod keeps the tree standing.
    await wipe('Dirt Block'); await at(SX); await L.dev('devGive', { item: 'Iron Axe', count: 1 }); let g; for (let k = 0; k < 6 && !g?.ok; k++) g = await L.dev('devTree', { x: SX + 7 })
    await L.dev('devRefuse', { on: true }); r = await L.cmd('chop', { count: 1 }); await L.dev('devRefuse', { on: false })
    note('truth', 'chop a tree that does not break', r, [r.ok && 'says she felled it'])
  }
}
if (ONLY.includes('body')) for (let i = 0; i < N; i++) {
  const ticks = async () => (await L.dev('devState')).ticks
  const low = () => L.events.filter((e) => e.t === 'survival' && e.kind === 'low_health').length
  await wipe('Stone Block'); await at(SX); await sleep(100)
  let n0 = low(), t0 = await ticks(); await L.dev('devHp', { hp: 25 }); while ((await ticks()) - t0 < 60 * 8) await sleep(50)
  let me = await L.self(); note('body', 'the first 8 s after a hit', { ok: true, detail: `${me.hp}/${me.maxHp}` }, [me.hp > 26 && 'too soon for a player'])
  while ((await ticks()) - t0 < 60 * 40) await sleep(50)
  me = await L.self(); note('body', 'standing 40 s from 25 health (a player has about 55)', { ok: true, detail: `${me.hp}/${me.maxHp}` }, [me.hp < 45 && 'health does not come back', me.hp > 65 && 'back faster than a player'])
  await L.dev('devHp', { hp: 25 }); await sleep(100); t0 = await ticks()
  while ((await ticks()) - t0 < 60 * 70) { await L.dev('devHp', { hp: int(20, 29) }); await sleep(100) }
  let k = low() - n0 - 1; note('body', 'low twice, the second time for 70 s', { ok: true, detail: `${k + 1} warnings` }, [k + 1 > 2 && 'keeps warning', k + 1 < 1 && 'no warning'])
  await L.dev('devHp', { hp: 80 }); await sleep(100); n0 = low(); await L.dev('devHp', { hp: 20 }); await sleep(150); note('body', 'low again after being well', { ok: true, detail: `${low() - n0} warnings` }, [low() - n0 !== 1 && 'not exactly one'])
  await wipe('Stone Block'); await at(SX); for (const [it, c] of [['58', 1], ['184', 1], ['Wood', 6]]) await drop(it, c, SX + int(-6, 6), G - 2); await sleep(400)
  let r = await L.cmd('take', {}); let b = await bag(); note('body', 'take everything: wood, a heart, a mana star', r, [b.some((e) => /Heart|Star/.test(e)) && 'took what heals the player', count(b, 'Wood') !== 6 && 'left the wood'])
  // Her things under a new name, and for the player when she is away.
  await L.send({ t: 'despawn' }); await L.send({ t: 'spawn', name: 'Mira', characterId: `m${i}` }); await L.cmd('unfollow')
  for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
  for (const it of ['Iron Helmet', 'Iron Chainmail', 'Iron Broadsword', 'Platinum Broadsword']) await L.dev('devGive', { item: it, count: 1 })
  await L.dev('devGive', { item: 'Wood', count: 33 }); for (const it of ['Iron Helmet', 'Iron Chainmail', 'Iron Broadsword']) await L.cmd('equip', { item: it })
  const had = await L.self(); await L.send({ t: 'despawn' }); await L.dev('devSaveLoad')
  await L.send({ t: 'spawn', name: 'Mirabel', characterId: `m${i}` }); await L.cmd('unfollow'); me = await L.self(); b = await bag()
  note('body', 'renamed, world closed and opened', { ok: true, detail: `${b.join(', ')} | ${me.armor} | ${me.weapon}` }, [count(b, 'Wood') !== 33 && 'the bag is gone', String(me.armor) !== String(had.armor) && 'took the armor off', me.weapon !== had.weapon && `fights with ${me.weapon}`])
  await L.send({ t: 'despawn' }); await L.send({ t: 'spawn', name: 'Mirabel', characterId: `other${i}` }); await L.cmd('unfollow'); b = await bag()
  note('body', 'another character with the same name', { ok: true, detail: b.join(', ') || 'empty bag' }, [b.some((e) => !/^Copper (Shortsword|Pickaxe|Axe)( x1)?$/.test(e)) && 'got the bag of the other one'])
  r = await L.cmd('take', { from: 'Mirabel' }); b = await bag(); note('body', 'take over what the last companion left', r, [count(b, 'Wood') !== 33 && 'cannot get at it'])
  for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
  await L.send({ t: 'despawn' }); await L.send({ t: 'spawn', name: 'Bench' }); await L.cmd('unfollow')
}
const sum = {}
for (const r of results) { (sum[r.kind] ??= { good: 0, bad: 0 })[r.bad.length ? 'bad' : 'good']++ }
for (const [k, v] of Object.entries(sum)) console.log(k.padEnd(8), JSON.stringify(v))
if (opt('--json', null)) writeFileSync(opt('--json'), JSON.stringify({ seed: SEED, sum, results }))
await strip(); await L.dev('devSpeed', { n: 1 }); await L.send({ t: 'despawn' }); L.ws.close()
setTimeout(() => process.exit(0), 200)
