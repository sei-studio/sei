#!/usr/bin/env node
// scripts/terraria-player-bench.mjs: what a real player does around her that the
// other benches leave out. No LLM.
//
//   node scripts/terraria-player-bench.mjs --link <save>/SeiCompanion/link.json
//        --seed <any label> [--n 5] [--only kit,air,...] [--json out.json] [--verbose]
//
//   kit    her bag in a world she is new in, a tree felled with it, and no
//          second set of tools once the player took the first
//   air    following a player who jumps, flies or crosses a pit; come and give
//          to one who jumps, and to one who stays up in the air
//   apart  the player 60 tiles away while something bites her
//   wall   an enemy sealed in behind a wall while the player walks off; a door
//          with a zombie outside at night, and one inside with her; no hit
//          through a wall between them
//   high   an enemy in sight on a ledge she cannot get up to, the player walks off
//   two    two enemies at once, one on each side, while she follows
//   work   chopping and digging at night with a zombie every few seconds, and
//          thrown far off in the middle: nothing falls while she is out of reach
//   ways   goTo through a pond, up and down platforms, over a pit
//   stop   the player calls it off on the way and in the middle of a jump
//   trees  chop at random places of the world as it is. Every miss names its
//          cause: what devTrees sees from her spot, and the job's own trace
//
// Scenes are built on a levelled strip at spawn: use a throwaway world. Runs on
// an older mod too (same frames), so old and new can be compared by seed.
import { readFileSync, writeFileSync } from 'node:fs'
import { connect, rng } from './terraria-nav-bench.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const LINK = opt('--link', null)
if (!LINK) { console.error('usage: terraria-player-bench.mjs --link <link.json> --seed <label>'); process.exit(2) }
const SEED = String(opt('--seed', '1')), N = Number(opt('--n', 5))
const ONLY = opt('--only', null)?.split(',') ?? ['kit', 'air', 'apart', 'wall', 'high', 'two', 'work', 'ways', 'stop', 'trees']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const L = await connect(JSON.parse(readFileSync(LINK, 'utf8')))
const sp = await L.send({ t: 'spawn', name: 'Bench' })
if (!sp.ok) { console.error('spawn refused', sp.detail); process.exit(1) }
const [SX, SY] = (await L.dev('devState')).spawn, G = SY - 1
const R = rng(`player:${SEED}`), int = (a, b) => a + Math.floor(R() * (b - a + 1))
await L.dev('devSpeed', { n: 6 })

const results = []
const set = (x0, y0, x1, y1, item, liquid) => L.dev('devSet', { x0, y0, x1, y1, item, ...(liquid ? { liquid } : {}) })
const bag = async () => (await L.send({ t: 'observe' })).obs.bag ?? []
const count = (b, item) => { for (const e of b) { const m = new RegExp(`^${item}(?: x(\\d+))?$`).exec(e); if (m) return Number(m[1] ?? 1) } return 0 }
const ticks = async () => (await L.dev('devState')).ticks
const wait = async (n, each) => { const t0 = await ticks(); let t = 0; while (t < n) { if (await each?.(t)) return t; await sleep(20); t = (await ticks()) - t0 } return n }
const anchor = (x, y = G) => L.dev('devAnchor', { x, y })
const night = (on) => L.dev('devTime', on ? { day: false, time: 0 } : { day: true, time: 9000 })
const deaths = (from) => L.events.slice(from).filter((e) => e.t === 'death').length
const give = async (...items) => { for (const [item, n = 1] of items) await L.dev('devGive', { item, count: n }) }
const spawnAt = async (npc, x, y = G) => { const me = await L.self(); return (await L.dev('devSpawn', { npc, dx: x - me.x, dy: y - me.y })).npc }
const pinned = async () => (await L.dev('devState')).pinned

/** Level ground, an empty bag, full health, the player and her at spawn. */
async function clean() {
  for (let k = 0; k < 100 && (await L.send({ t: 'observe' })).obs?.self?.knockedOut > 0; k++) await sleep(100)
  await L.cmd('unfollow'); await L.cmd('stance', { mode: 'defensive' }); await night(false)
  await L.dev('devClear'); await L.dev('devClearItems'); await L.dev('devStrip')
  for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
  for (const x of [SX - 70, SX]) await set(x, G - 26, x + 70, G, 'none')
  for (const x of [SX - 70, SX]) await set(x, G + 1, x + 70, G + 12, 'Stone Block')
  await L.dev('devWall', { x0: SX - 34, y0: G - 26, x1: SX + 34, y1: G + 12, wall: 0 })
  await stand(SX); await L.dev('devHp', { hp: 9999, clearCooldown: true })
}
async function stand(x, y = G) { await anchor(x, y); await L.dev('devTeleport', { x, y, exact: true }); await sleep(100) }

/** Watches her while `body` runs. A move of more than 4 tiles in 5 ticks is a teleport. */
async function watch(kind, what, body) {
  const from = L.events.length
  await L.dev('devTrace', { on: true, every: 5 })
  const { r, bad } = await body(from)
  const { trace } = await L.dev('devTrace', { on: false })
  let warps = 0, was = null
  for (const l of trace) {
    const m = /^(\d+) .*px=\((-?[\d.]+),(-?[\d.]+)\)/.exec(l); if (!m) continue
    const at = m.slice(1).map(Number)
    if (was && Math.max(Math.abs(at[1] - was[1]), Math.abs(at[2] - was[2])) > 4) warps++
    was = at
  }
  const why = bad({ warps, hits: trace.filter((l) => / hit /.test(l)).length, died: deaths(from), me: await L.self() }).filter(Boolean)
  results.push({ kind, what, ok: r?.ok, detail: r?.detail, warps, bad: why, ...(why.length ? { trace } : {}) })
  if (argv.includes('--verbose') || why.length) console.log(`${why.length ? 'BAD ' : 'good'} ${kind}: ${what}${r ? ` -> ${r.ok ? 'ok' : 'no'} "${r.detail}"` : ''}${why.length ? `  [${why.join('; ')}]` : ''}`)
}
const near = (me, x, y = G) => Math.abs(me.x - x) <= 6 && Math.abs(me.y - y) <= 4
const FALSE_STUCK = /could not find a way|no way to/

for (let i = 0; i < N; i++) {
  const dir = R() < 0.5 ? -1 : 1
  if (ONLY.includes('kit')) {
    await clean(); await L.send({ t: 'despawn' }); await L.send({ t: 'spawn', name: 'Newcomer', characterId: `new-${SEED}-${i}` }); await L.cmd('unfollow'); await stand(SX)
    const b = await bag()
    await watch('kit', 'chop with what she has in a new world', async () => {
      for (let k = 0; k < 6; k++) if ((await L.dev('devTree', { x: SX + dir * 9 })).ok) break
      const r = await L.cmd('chop', { count: 1 }), wood = count(await bag(), 'Wood')
      return { r, bad: () => [!['Copper Shortsword', 'Copper Pickaxe', 'Copper Axe'].every((t) => count(b, t) === 1) && `starts with: ${b.join(', ') || 'nothing'}`, wood < 1 && 'no wood'] }
    })
    for (const reload of [false, true]) {
      for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
      await L.send({ t: 'despawn' }); if (reload) await L.dev('devSaveLoad')
      await L.send({ t: 'spawn', name: 'Newcomer', characterId: `new-${SEED}-${i}` }); await L.cmd('unfollow')
      await watch('kit', `the player took everything, ${reload ? 'the world closed and opened' : 'she left and came back'}`, async () => { const now = await bag(), r = await L.cmd('chop', { count: 1 }); return { r, bad: () => [now.length > 0 && `has again: ${now.join(', ')}`, !/no axe/.test(r.detail) && 'does not say what she lacks'] } })
    }
    await L.send({ t: 'despawn' }); await L.send({ t: 'spawn', name: 'Bench' })
  }
  if (ONLY.includes('air')) {
    const arc = (t, h) => Math.round(h * Math.max(0, Math.sin(((t % 60) / 45) * Math.PI)))
    for (const [what, lift] of [['the player jumps on the spot', (t) => arc(t, 6)], ['the player flies 12 up', () => 12], ['the player flies 30 up', () => 30]]) {
      await clean(); await L.cmd('follow'); await wait(60)
      await watch('air', what, async () => { await wait(600, (t) => anchor(SX, G - lift(t)).then(() => false)); return { bad: (s) => [s.warps > 0 && `teleported ${s.warps} times`, !near(s.me, SX) && `is at (${s.me.x},${s.me.y})`] } })
    }
    await clean(); await L.cmd('follow'); await wait(60)
    await watch('air', 'the player runs and jumps 40 tiles', async () => { await wait(480, (t) => anchor(SX + dir * Math.min(40, Math.floor(t / 6)), G - arc(t, 6)).then(() => false)); await anchor(SX + dir * 40); await wait(240); return { bad: (s) => [s.warps > 0 && `teleported ${s.warps} times`, !near(s.me, SX + dir * 40) && 'did not keep up'] } })
    await clean()
    for (const [name, args] of [['come', {}], ['give', { item: 'Gold Bar' }]]) for (const up of [0, 20]) {
      // Fresh bars each time: the scene before may have handed them over.
      await L.dev('devClearItems'); for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
      if (name === 'give') await give(['Gold Bar', 5])
      await L.dev('devTeleport', { x: SX - dir * 15, y: G, exact: true })
      await watch('air', `${name}, ${up ? 'the player stays 20 up' : 'the player jumps'}`, async () => {
        let done = false; const p = L.cmd(name, args).then((r) => { done = true; return r })
        await wait(1200, async (t) => { await anchor(SX, G - (up || arc(t, 6))); return done })
        const r = await p, left = count(await bag(), 'Gold Bar')
        return { r, bad: (s) => [up ? r.ok && 'says it worked' : !r.ok && 'says no', !up && s.warps > 0 && 'teleported', name === 'give' && up > 0 && left !== 5 && 'the bars are gone'] }
      })
    }
  }
  if (ONLY.includes('apart')) for (const foe of ['Zombie', 'Demon Eye']) {
    await clean(); await give(['Copper Shortsword']); await L.cmd('equip', { item: 'Copper Shortsword' }); await anchor(SX + dir * 60)
    await watch('apart', `${foe} on her, the player 60 tiles away`, async () => { await night(true); await spawnAt(foe, SX + dir * 5, G - (foe === 'Zombie' ? 0 : 3)); await wait(1200, async () => !(await pinned())); return { bad: (s) => [s.hits < 1 && 'never hit back', s.died && 'was knocked out'] } })
  }
  if (ONLY.includes('wall')) {
    await clean(); await give(['Copper Shortsword']); await L.cmd('equip', { item: 'Copper Shortsword' })
    const x = SX - dir * 5
    await set(x - 2, G - 4, x + 2, G, 'Stone Block'); await set(x - 1, G - 3, x + 1, G, 'none')
    await L.cmd('follow'); await spawnAt('Zombie', x)
    await watch('wall', 'a zombie walled in 5 tiles away, the player walks off', async () => { await wait(60); await anchor(SX + dir * 30); await wait(480); return { bad: (s) => [!near(s.me, SX + dir * 30) && `stayed at (${s.me.x},${s.me.y})`] } })
    for (const wall of [true, false]) {
      await clean(); await give(['Iron Broadsword']); await L.cmd('equip', { item: 'Iron Broadsword' })
      // A pen two wide right beside her; `wall` false leaves her side of it open.
      const a = SX + dir * 2
      await set(Math.min(a, a + dir * 3), G - 3, Math.max(a, a + dir * 3), G, 'Stone Block'); await set(Math.min(a + dir, a + dir * 2), G - 2, Math.max(a + dir, a + dir * 2), G, 'none')
      if (!wall) await set(a, G - 2, a, G, 'none')
      await L.dev('devTeleport', { x: SX + dir, y: G, exact: true })
      await watch('wall', wall ? 'a zombie right behind a wall' : 'the same without the wall', async () => { await spawnAt('Zombie', a + dir); await wait(400, async () => !(await pinned())); return { bad: (s) => [wall ? s.hits > 0 && `hit it through the wall ${s.hits} times` : s.hits < 1 && 'did not hit it'] } })
    }
    for (const inside of [false, true]) {
      await clean(); await give(['Copper Shortsword']); await L.cmd('equip', { item: 'Copper Shortsword' })
      const x0 = SX - 6, x1 = SX + 6, door = dir > 0 ? x1 : x0
      await set(x0, G - 6, x1, G - 6, 'Wood'); await set(x0, G - 5, x0, G, 'Wood'); await set(x1, G - 5, x1, G, 'Wood'); await set(door, G - 2, door, G, 'none'); await set(door, G, door, G, 'Wooden Door')
      await stand(SX + dir * 3); await anchor(SX); await L.cmd('follow')
      await watch('wall', inside ? 'a zombie in the house with her' : 'a zombie outside the door at night', async () => {
        await night(true); await spawnAt('Zombie', inside ? SX - dir * 3 : door + dir * 3); let out = false
        await wait(900, async () => { const me = await L.self(); if (me.x < x0 || me.x > x1) out = true; return !(await pinned()) })
        return { bad: (s) => inside ? [s.hits < 1 && 'did not fight it'] : [out && 'went out to it'] }
      })
    }
  }
  if (ONLY.includes('high')) {
    await clean(); await give(['Copper Shortsword']); await L.cmd('equip', { item: 'Copper Shortsword' })
    const a = SX + dir * 2, x0 = Math.min(a, a + dir * 6), y = G - 9
    await set(x0, y + 1, x0 + 6, y + 1, 'Stone Block'); await set(x0, y, x0, y, 'Stone Block'); await set(x0 + 6, y, x0 + 6, y, 'Stone Block')
    await L.cmd('follow'); await spawnAt('Zombie', x0 + 3, y)
    await watch('high', 'a zombie on a ledge 9 up, the player walks off', async () => { await wait(120); await anchor(SX - dir * 30); await wait(600); return { bad: (s) => [!near(s.me, SX - dir * 30) && `stayed at (${s.me.x},${s.me.y})`] } })
  }
  if (ONLY.includes('two')) for (const foes of [['Zombie', 'Zombie'], ['Zombie', 'Demon Eye']]) {
    await clean(); await give(['Copper Shortsword']); await L.cmd('equip', { item: 'Copper Shortsword' }); await L.cmd('follow')
    await watch('two', foes.join(' and '), async () => { await night(true); await spawnAt(foes[0], SX + 8); await spawnAt(foes[1], SX - 8, G - (foes[1] === 'Zombie' ? 0 : 3)); let left = '', strays = 0, dealt = 0
      // No real player is here for them to come to, so one that has wandered out of
      // everyone's reach is brought back, as the game itself would do. It comes
      // back with full health, so it counts as beaten once she has dealt that much in all.
      const t = await wait(2400, async () => {
        if (!(await pinned())) return true
        const me = await L.self(), h = (await L.send({ t: 'observe' })).obs.hostiles ?? []
        left = h.map((n) => `${n.name} ${n.hp} hp at ${n.x - SX},${n.y - G}`).join(', ') || 'one more than 45 tiles away'
        if (strays < 40 && h.every((n) => Math.abs(n.x - SX) > 9 && Math.abs(n.x - me.x) > 9)) { strays++; if (h[0]?.name === foes[1]) dealt += h[0].maxHp - h[0].hp; if (h[0] && dealt >= h[0].maxHp) { await L.dev('devClear'); return true }; await L.dev('devClear'); await (foes[1] === 'Zombie' ? spawnAt(foes[1], SX - 8) : spawnAt(foes[1], me.x - 4, G - 1)) }
      })
      if (strays) console.log(`     brought back ${strays} times, ${dealt} damage dealt to those before they left`)
      await wait(240) // the walk back to the player
      return { bad: (s) => [s.died && 'was knocked out', t >= 2400 && `did not finish them: ${left} (she at ${s.me.x - SX},${s.me.y - G})`, !near(s.me, SX) && 'is not back'] } })
  }
  if (ONLY.includes('work')) for (const what of ['chop', 'mine']) {
    await clean(); await give(['Copper Shortsword'], ['Copper Axe'], ['Copper Pickaxe']); await L.cmd('equip', { item: 'Copper Shortsword' })
    if (what === 'chop') for (const x of [SX + 10, SX - 14, SX + 22]) for (let k = 0; k < 6; k++) if ((await L.dev('devTree', { x })).ok) break
    await watch('work', `${what} at night, a zombie every 5 s`, async (from) => {
      await night(true); let done = false, last = -300
      const p = L.cmd(what, what === 'chop' ? { count: 3 } : { block: 'Stone Block', count: 12 }).then((r) => { done = true; return r })
      await wait(5400, async (t) => { if (t - last >= 300 && (await pinned()) < 2) { last = t; const me = await L.self(); await spawnAt('Zombie', me.x + (R() < 0.5 ? -9 : 9)) } return done })
      const r = await p, died = deaths(from)
      return { r, bad: () => [!r.ok && FALSE_STUCK.test(r.detail) && 'gave up on a way that is there', !r.ok && !died && 'not done'] }
    })
  }
  if (ONLY.includes('work')) for (const what of ['chop', 'mine', 'place']) {
    await clean(); await give(['Copper Axe'], ['Copper Pickaxe'], ['Stone Block', 40])
    const x = SX + dir * 8
    if (what === 'chop') for (let k = 0; k < 6; k++) if ((await L.dev('devTree', { x })).ok) break
    if (what === 'mine') await set(Math.min(x, x + dir * 3), G - 1, Math.max(x, x + dir * 3), G, 'Stone Block')
    await watch('work', `${what}, thrown 20 tiles off in the middle`, async () => {
      let done = false, far = 0
      const args = { chop: { count: 1 }, mine: { x: Math.min(x, x + dir * 3), y: G - 1, width: 4, height: 2 }, place: { item: 'Stone Block', x: Math.min(x, x + dir * 13), y: G, width: 14 } }[what]
      const p = L.cmd(what, args).then((r) => { done = true; return r })
      await wait(900, async () => { const me = await L.self(); return done || Math.abs(me.x - x) <= 5 }); await wait(20)
      const left = async () => { const b = await bag(); return what === 'place' ? -count(b, 'Stone Block') : count(b, what === 'chop' ? 'Wood' : 'Stone Block') }
      const early = done
      await L.dev('devTeleport', { x: x - dir * 20, y: G, exact: true })
      let had = await left()
      await wait(5400, async () => { const a = await L.self(), now = await left(), b = await L.self(); if (now > had && Math.max((a.x - x) * dir, (b.x - x) * dir) < -8) far++; had = now; return done })
      const r = await p
      return { r, bad: () => [early && 'scene: done before she was thrown off', far > 0 && `worked from a distance ${far} times`, !r.ok && 'did not finish'] }
    })
  }
  const ways = {
    pond: async () => { const a = SX + dir * 6, x0 = Math.min(a, a + dir * 10); await set(x0, G + 1, x0 + 10, G + 4, 'none', 'water'); return [SX + dir * 22, G] },
    'platforms up': async () => { for (const h of [5, 10, 15]) await set(SX + dir * 6 - 2, G + 1 - h, SX + dir * 6 + 2, G + 1 - h, 'Wood Platform'); return [SX + dir * 6, G - 15] },
    'platforms down': async () => { for (const h of [5, 10, 15]) await set(SX - 2, G + 1 - h, SX + 2, G + 1 - h, 'Wood Platform'); await stand(SX, G - 15); return [SX + dir * 10, G] },
    pit: async () => { const a = SX + dir * 6, x0 = Math.min(a, a + dir * 3); await set(x0, G + 1, x0 + 3, G + 9, 'none'); return [SX + dir * 20, G] },
  }
  if (ONLY.includes('ways')) for (const [what, build] of Object.entries(ways)) {
    await clean(); const [x, y] = await build()
    await watch('ways', what, async () => { const r = await L.cmd('goTo', { x, y }); return { r, bad: (s) => [!r.ok && 'did not arrive', s.warps > 0 && 'teleported', r.ok && (Math.abs(s.me.x - x) > 3 || Math.abs(s.me.y - y) > 3) && 'is not there'] } })
  }
  if (ONLY.includes('stop')) for (const [what, build] of [['on flat ground', null], ['in a jump over a pit', ways.pit], ['in a pond', ways.pond], ['on platforms', ways['platforms up']]]) {
    await clean(); const [x, y] = build ? await build() : [SX + dir * 30, G]
    await watch('stop', what, async () => {
      const p = L.cmd('goTo', { x, y })
      await wait(600, async () => { const me = await L.self(); return build ? me.y !== G : Math.abs(me.x - SX) > 8 })
      await L.cmd('unfollow'); const r = await p; await wait(90)
      const a = await L.self(); await wait(60); const b = await L.self(), again = await L.cmd('goTo', { x, y })
      return { r, bad: () => [r.ok && 'says she arrived', (a.x !== b.x || a.y !== b.y) && 'keeps moving', !again.ok && `cannot go on from there: ${again.detail}`] }
    })
  }
  if (ONLY.includes('trees')) for (let k = 0; k < 3; k++) {
    const x = SX + (R() < 0.5 ? -1 : 1) * int(90, 420), { y } = await L.dev('devSurface', { x })
    await L.cmd('unfollow'); await night(false); await L.dev('devClear'); await L.dev('devClearItems'); await L.dev('devHp', { hp: 9999 })
    for (const e of await bag()) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
    await give(['Copper Axe']); await stand(x, y)
    const seen = await L.dev('devTrees'), trees = seen.trees ?? [`not told: ${seen.detail}`], can = trees.filter((t) => t.endsWith(': reachable')).length
    await watch('trees', `chop 2 at ${x},${y}`, async () => { const r = await L.cmd('chop', { count: 2 }), wood = (await bag()).reduce((n, e) => n + (/wood\b|^Cactus/i.test(e) ? Number(/ x(\d+)$/.exec(e)?.[1] ?? 1) : 0), 0); return { r, bad: () => [(can > 0 || !seen.trees) && !r.ok && 'did not fell any', can > 1 && !/^chopped 2/.test(r.detail) && 'did not fell both', /^chopped/.test(r.detail) && wood < 2 && 'left the wood'] } })
    // One line for each try, good or bad: how many trees there were, and what was wrong with the others.
    const last = results.at(-1); last.trees = trees
    const why = {}; for (const t of trees) { const w = t.split(': ').slice(1).join(': '); why[w] = (why[w] ?? 0) + 1 }
    console.log(`     trees at ${x},${y}: ${Object.entries(why).map(([w, n]) => `${n} ${w}`).join(', ') || 'none in 30 tiles'} -> "${last.detail}"${(last.trace ?? []).filter((l) => / tree \(/.test(l)).map((l) => `\n       ${l}`).join('')}`)
  }
}
const sum = {}
for (const r of results) { (sum[r.kind] ??= { good: 0, bad: 0 })[r.bad.length ? 'bad' : 'good']++ }
for (const [k, v] of Object.entries(sum)) console.log(k.padEnd(8), JSON.stringify(v))
if (opt('--json', null)) writeFileSync(opt('--json'), JSON.stringify({ seed: SEED, sum, results }))
await L.dev('devClear'); await night(false); await L.dev('devSpeed', { n: 1 }); await L.send({ t: 'despawn' }); L.ws.close()
setTimeout(() => process.exit(0), 200)
