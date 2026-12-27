#!/usr/bin/env node
// scripts/quality-eval/stuck-walks/run.mjs: does she get stuck on the way?
// Direct mode, no model, no cost. One line per trial goes to --out.
//
//   QE_MC_DIR=.. QE_MC_PORT=.. QE_MC_SEED=.. QE_WORLD_ID=s1 \
//   node scripts/quality-eval/stuck-walks/run.mjs --repo <bot repo> --label dev \
//     --pairs pairs.json --map map.bin --out runs.jsonl [--ids a,b] [--rounds 1,2]
//     [--minutes 28] [--again] [--delay 100] [--arms dev=<repo>,fix=<repo>]
//
// The places are NOT in this repo: whoever changes the walking code must not
// tune it to them. Pairs file: [{id, part, world, start:{x,y,z}, player:{x,y,z},
//   walk:'stand'|'off'|'offback', path:[{x,y,z}..], order:{name,args}, bag:[..],
//   dig:[{x,y,z,to}|{gather}], floor:{x,y,z}, afterDig:[commands], build:[commands], owned:[..], rimY, limitS, stopAfterS,
//   stopBy:'abort'|'unfollow', building:{box}, wantDepth, round}]
//   part: own | natural | easy | wrong
//
// A trial: prove the ground equals the map of the clean world, build the
// player's things if any, let her dig her own hole, give the order (again at
// once if it comes back too early), stop at arrival or at the limit, compare
// the ground, put it back. Trials already in --out with the same label are
// skipped, so a batch can stop after --minutes and the next one goes on.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serverCtl, cmds, query, itemCount } from '../lib/server.mjs'
import { connectPlayer, walkTo } from '../lib/player.mjs'
import { startCompanion, companionName, PLAYER } from '../lib/companionProc.mjs'
import { playersReset } from '../bench/arena.mjs'
import { loadMap, readBox, diffBox, indexIn, inside, namer } from './worldMap.mjs'
import { TEST_RULES, restoreBox, stateText } from './restore.mjs'
import { slowLine } from './slowLine.mjs'
import { resample, stuckStretches, falls, climb, blockWork, isLoose } from './score.mjs'

const argv = process.argv.slice(2)
const opt = (n, d = null) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
// One arm (--repo, --label) or several: --arms dev=<repo>,fix=<repo>. Several arms
// play every place one after the other, and take turns in going first.
const ARMS = opt('arms') ? opt('arms').split(',').map((a) => { const [label, repo] = a.split('='); return { label, repo: path.resolve(repo) } }) : [{ label: opt('label', 'dev'), repo: path.resolve(opt('repo', process.cwd())) }]
const DELAY = Number(opt('delay', 0)) // ms held back in each direction between bot and server
const OUT = opt('out'), MINUTES = Number(opt('minutes', 28)), WORLD = process.env.QE_WORLD_ID
const SESS = opt('sess', path.join(os.tmpdir(), 'stuck-walks'))
// Blocks nature does not put there: somebody made them.
const MADE = /planks|door|glass|brick|chest|barrel|furnace|crafting|farmland|wheat|dirt_path|stairs|slab|fence|wool|torch|bed$|ladder/
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(`[stuck ${new Date().toISOString().slice(11, 19)}]`, ...a)
const r1 = (n) => Math.round(n * 10) / 10
const xyz = (p) => (p ? `${Math.floor(p.x)},${Math.floor(p.y + 0.01)},${Math.floor(p.z)}` : null)

const map = loadMap(opt('map'))
if (map.seed !== process.env.QE_MC_SEED) throw new Error('this map is of another seed')
const HALF = 40
const boxFor = (p) => {
  const cx = Math.round((p.start.x + p.player.x) / 2), cz = Math.round((p.start.z + p.player.z) / 2), m = map.box
  return { x0: Math.max(m.x0, cx - HALF), x1: Math.min(m.x1, cx + HALF), y0: m.y0, y1: m.y1, z0: Math.max(m.z0, cz - HALF), z1: Math.min(m.z1, cz + HALF) }
}
const tpc = (who, p) => `tp ${who} ${p.x + 0.5} ${p.y} ${p.z + 0.5}`

// How late this process's own clock runs: a starved machine shows here.
let lag = []
{ let last = Date.now(); setInterval(() => { const n = Date.now(); lag.push(n - last - 100); last = n }, 100).unref() }

async function serverLoad() {
  const out = await query('tick query', { expect: /Percentiles|P99/ })
  const avg = /P50: ([\d.]+)/.exec(out)?.[1], p95 = /P95: ([\d.]+)/.exec(out)?.[1]
  return { tickMs: avg ? Number(avg) : null, tickP95: p95 ? Number(p95) : null }
}
async function deaths(bot) {
  const m = /has (\d+) \[/.exec(await query(`scoreboard players get ${bot} qdeaths`, { expect: /has \d+ \[|Can't get value/ }))
  return m ? Number(m[1]) : 0
}
const readStates = (file) => {
  const out = []
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) { if (!l) continue; try { const d = JSON.parse(l); if (d.kind === 'state' && d.pos) out.push({ t: d.t, ...d.pos, hp: d.hp, inv: d.inv }) } catch { /* half written */ } }
  return out
}

async function trial(p, pbot, { name, text }, arm, port) {
  const box = boxFor(p), bot = companionName(), row = { id: p.id, kind: p.kind ?? p.shape, part: p.part, world: WORLD, label: arm.label, ...(DELAY ? { addedDelayMs: DELAY * 2 } : {}), order: p.order.name, walk: p.walk }
  // 1. the clean ground
  await cmds([`gamemode spectator ${PLAYER}`, `tp ${PLAYER} ${(box.x0 + box.x1) / 2} 105 ${(box.z0 + box.z1) / 2}`, 'kill @e[type=!player]'])
  const bad = await restoreBox(pbot, box, map, text)
  if (bad.length) return { ...row, dirty: bad.length, invalid: `the ground was not clean: ${bad.slice(0, 3).map((c) => (c.x == null ? JSON.stringify(c) : `${c.x},${c.y},${c.z} ${name(c.from)}>${name(c.to)}`)).join(' ')}` }
  row.cleanCells = (box.x1 - box.x0 + 1) * (box.y1 - box.y0 + 1) * (box.z1 - box.z0 + 1)
  if (p.build?.length) await cmds(p.build)
  const sessDir = path.join(SESS, `${arm.label}-${p.id}-${Date.now().toString(36)}`)
  row.sess = sessDir
  let comp = null, tick = null
  const me = []
  try {
    comp = await startCompanion({ sessDir, mode: 'direct', botRepo: arm.repo, port, tag: 'stuck-walks' })
    row.libs = await new Promise((res) => { const tm = setTimeout(() => res(null), 3000); comp.events.once('qe_libs', (e) => { clearTimeout(tm); res({ bot: e.bot, ...e.libs }) }); comp.send({ type: 'qe-libs' }) })
    await cmds([...playersReset([PLAYER, bot]), tpc(bot, p.start), `effect give ${PLAYER} resistance infinite 4 true`, `effect give ${PLAYER} water_breathing infinite 0 true`, tpc(PLAYER, p.player), ...p.bag.map((g) => `give ${bot} ${g}`)])
    await sleep(2500)
    const d0 = await deaths(bot)
    // 2. her own hole
    const digT = Date.now()
    for (const d of p.dig ?? []) {
      const r = d.gather ? await comp.exec('gather', d.gather, { timeoutMs: 90000 }) : await comp.exec('dig', d, { timeoutMs: 110000 })
      row.digs = [...(row.digs ?? []), String(r.result ?? r.error).slice(0, 90)]
      await sleep(800)
    }
    row.digS = r1((Date.now() - digT) / 1000)
    let at0 = (await comp.probe())?.pos
    // A hole up to 4 deep can be dug from its rim: then put her on its floor.
    if (p.floor && at0 && at0.y > p.floor.y + 1.5) {
      await cmds([tpc(bot, p.floor)]); await sleep(1500)
      row.putIn = true; at0 = (await comp.probe())?.pos
    }
    if (p.afterDig?.length) await cmds(p.afterDig.map((c) => c.replace('BOT', bot)))
    if (!at0) return { ...row, invalid: 'she has no body at the start' }
    if (p.noStuck) row.noStuck = true
    row.from = xyz(at0)
    row.depth = p.rimY != null ? r1(p.rimY - at0.y) : null
    if (p.wantDepth && row.depth < p.wantDepth - 1.5) return { ...row, invalid: `her hole is ${row.depth} deep, wanted ${p.wantDepth}` }
    const start = readBox(pbot, box)
    if (start && p.dig) row.hole = diffBox(box, map.at, (x, y, z) => start[indexIn(box, x, y, z)]).filter((c) => !isLoose(name(c.from)) && isLoose(name(c.to))).length
    // The player stands where the pair says, whatever happened during the dig.
    await cmds([tpc(PLAYER, p.player)])
    await sleep(600)
    // 3. the order
    lag = []
    const limit = (p.limitS ?? 45) * 1000, load0 = os.loadavg()[0]
    const startCount = p.order.name === 'give' ? await itemCount(PLAYER, p.order.args.item) : 0
    const t0 = Date.now()
    tick = setInterval(() => { const q = pbot.entity?.position; if (q) me.push({ t: Date.now(), x: q.x, y: q.y, z: q.z }) }, 250)
    let walkDone = p.walk === 'stand'
    const walking = p.walk === 'stand' ? null : (async () => { await sleep(500); for (const q of p.path) row.playerWalked = [...(row.playerWalked ?? []), await walkTo(pbot, q, { range: 1, timeoutMs: 25000 })]; walkDone = true })()
    const file = path.join(sessDir, 'world.jsonl')
    const mine = () => { const q = pbot.entity.position; return q }
    // Still down in her hole (or his cellar): feet and head where the clean world has solid ground. Never "there".
    const ground = (x, y, z) => { const id = map.at(x, y, z); return id >= 0 && !isLoose(name(id)) }
    const down = (q) => { const x = Math.floor(q.x), y = Math.floor(q.y + 0.01), z = Math.floor(q.z); return p.rimY != null && ground(x, y, z) && ground(x, y + 1, z) }
    // Following leaves a few blocks between them; coming to him does not.
    const reach = p.order.name === 'follow' ? 6 : 4.5
    // A wall between them is not "there": both in his building, or both out of it.
    const sameSide = (q, m) => !p.building || !m || inside(p.building, Math.floor(q.x), Math.floor(q.y + 0.01), Math.floor(q.z)) === inside(p.building, Math.floor(m.x), Math.floor(m.y + 0.01), Math.floor(m.z))
    const near = (q) => (p.goal || (!down(q) && sameSide(q, mine()))) && (p.goal
      ? Math.hypot(q.x - p.goal.x - 0.5, q.z - p.goal.z - 0.5) <= p.goal.r && Math.abs(q.y - p.goal.y) <= (p.goal.up ?? 2.5)
      : Math.hypot(q.x - mine().x, q.z - mine().z) <= reach && Math.abs(q.y - mine().y) <= 2.2)
    row.said = []
    let t1 = null, end = null, tries = 0
    while (!end) {
      tries++
      const h = comp.execStart(p.order.name, p.order.args)
      let res = null
      let resT = 0
      h.done.then((r) => { res = r; resT = Date.now() })
      while (!res && !end) {
        await sleep(200)
        const now = Date.now()
        if (p.stopAfterS && now - t0 >= p.stopAfterS * 1000) { end = 'stopped'; t1 = now; break }
        if (now - t0 >= limit) { end = 'limit'; t1 = now; break }
        const pos = p.order.name === 'goTo' || p.order.name === 'follow' ? (await comp.probe(1500))?.pos : null
        if (p.order.name === 'goTo' && pos && near(pos)) { end = 'there'; t1 = now }
        if (p.order.name === 'follow' && pos && walkDone && near(pos)) { end = 'there'; t1 = now }
      }
      if (end === 'stopped' && p.stopBy === 'unfollow') await comp.exec('unfollow', {}, { timeoutMs: 5000 })
      if (!res) { comp.abort(h.id); await Promise.race([h.done, sleep(8000)]) }
      if (res) row.said.push(`${r1((Date.now() - t0) / 1000)}s ${String(res.result ?? res.error).slice(0, 260)}`)
      if (res) {
        // Says she is there, or handed it over, and is not / did not.
        const pos = (await comp.probe())?.pos, says = String(res.result ?? '')
        const there = pos && near(pos)
        if (/^(reached|arrived|already)/i.test(says) && !there && p.order.name !== 'gather') row.falseThere = [...(row.falseThere ?? []), `${says.slice(0, 80)} | she ${xyz(pos)}, he ${xyz(mine())}`]
      }
      if (!end) {
        // Thrown at his feet: give the pickup a moment before calling it failed.
        const tossed = p.order.name === 'give' && /^gave /.test(String(res?.result))
        let got = p.order.name === 'give' && (await itemCount(PLAYER, p.order.args.item)) > startCount
        for (let i = 0; tossed && !got && i < 8; i++) { await sleep(400); got = (await itemCount(PLAYER, p.order.args.item)) > startCount }
        if (tossed && !got) row.falseThere = [...(row.falseThere ?? []), `${String(res.result).slice(0, 80)} | he got nothing`]
        // It is out of her hands: the order is over, whether or not he picked it up.
        if (tossed && !got) { const pos = (await comp.probe())?.pos; end = pos && near(pos) ? 'there' : 'thrown too far'; t1 = resT } else if (got) { end = 'there'; t1 = resT }
        else if (p.order.name === 'gather' && p.wantItem && (await itemCount(bot, p.wantItem.item)) >= p.wantItem.count) { end = 'there'; t1 = Date.now() }
        else if (comp.exited) { end = 'crashed'; t1 = Date.now() }
        else await sleep(800)
      }
    }
    Object.assign(row, { end, tries, s: r1((t1 - t0) / 1000), load0: r1(load0), load1: r1(os.loadavg()[0]), ...(await serverLoad()) })
    { const s = [...lag].sort((a, b) => a - b); row.lagP95 = s[Math.floor(s.length * 0.95)] ?? null; row.lagMax = s.at(-1) ?? null }
    let settle = null
    if (end === 'stopped') { settle = readBox(pbot, box); await sleep(8000) }
    await sleep(700)
    const after = readBox(pbot, box)
    row.died = (await deaths(bot)) - d0
    try { pbot.pathfinder.setGoal(null) } catch { /* not walking */ }
    await walking
    // 4. the numbers
    const wantsAt = (q) => {
      if (p.goal) return !near(q)
      if (down(q)) return true
      let i = me.findIndex((m) => m.t >= q.t); if (i < 0) i = me.length - 1
      const m = me[i]
      return !m || !sameSide(q, m) || Math.hypot(q.x - m.x, q.z - m.z) > reach || Math.abs(q.y - m.y) > 2.2
    }
    const woods = p.nearWood
    const samples = readStates(file)
    fs.writeFileSync(path.join(sessDir, 'trial.json'), JSON.stringify({ t0, t1, at0, player: me, pair: p }))
    const rows = resample(samples, t0, t1).map((q) => ({ ...q, wants: woods ? !woods.some((w) => Math.hypot(q.x - w.x, q.z - w.z) <= 6 && q.y >= w.y - 2) : wantsAt(q) }))
    const st = stuckStretches(rows)
    row.stuck = st.length > 0
    row.stuckS = r1(st.reduce((a, s) => a + s.to - s.from, 0) / 1000)
    row.stuckAt = st.map((s) => `${r1((s.from - t0) / 1000)}-${r1((s.to - t0) / 1000)}s ${xyz(s.at)}`)
    row.arrived = end === 'there'
    if (p.rimY != null) row.climb = climb(rows.map((q) => ({ ...q, out: !down(q) })), p.rimY - 1)
    row.falls = falls(rows)
    row.hpLost = rows.length ? r1(Math.max(0, rows[0].hp - Math.min(...rows.map((q) => q.hp)))) : null
    row.samples = rows.length
    row.to = xyz(rows.at(-1)); row.playerAt = xyz(mine())
    const owned = new Set(p.owned ?? [])
    const names = (list) => list.map((c) => ({ ...c, from: name(c.from), to: name(c.to) }))
    const groundY = (x, z) => { for (let y = map.box.y1; y >= map.box.y0; y--) { const n = name(map.at(x, y, z)); if (!isLoose(n) && !/leaves|_log$/.test(n)) return y } return -99 }
    const cell = (s) => (x, y, z) => s[indexIn(box, x, y, z)]
    if (start && after) {
      const ch = names(diffBox(box, cell(start), cell(after)))
      row.work = blockWork(ch, { groundY, owned })
      // What she dug and what she left, by name, and the places of what is left.
      const count = (list, k) => list.reduce((a, c) => { a[c[k]] = (a[c[k]] ?? 0) + 1; return a }, {})
      const dug = ch.filter((c) => !isLoose(c.from) && isLoose(c.to)), put = ch.filter((c) => isLoose(c.from) && !isLoose(c.to))
      row.dug = count(dug, 'from'); row.put = count(put, 'to')
      row.madeDug = dug.filter((c) => MADE.test(c.from)).length
      row.leftAt = put.slice(0, 40).map((c) => `${c.x},${c.y},${c.z}${c.y > groundY(c.x, c.z) ? '^' : ''}`)
      if (p.building) { const n = p.building, g = 4; row.roundBuilding = put.filter((c) => c.x >= n.x0 - g && c.x <= n.x1 + g && c.z >= n.z0 - g && c.z <= n.z1 + g && c.y >= (p.rimY ?? p.start.y)).length }
      // Anything set or taken inside the player's building, its rooms too.
      if (p.building) row.inBuilding = ch.filter((c) => inside(p.building, c.x, c.y, c.z) && isLoose(c.from) !== isLoose(c.to)).length
      if (row.work.ownedHurt) row.hurt = ch.filter((c) => owned.has(`${c.x},${c.y},${c.z}`)).slice(0, 12).map((c) => `${c.x},${c.y},${c.z} ${c.from}>${c.to}`)
    } else row.invalid = 'the ground could not be read after the trial'
    if (settle && after) {
      const late = resample(samples, t1 + 1500, t1 + 8000)
      row.afterStop = { blocks: names(diffBox(box, cell(settle), cell(after))).filter((c) => isLoose(c.from) !== isLoose(c.to)).length, moved: late.length ? r1(Math.max(...late.map((q) => Math.hypot(q.x - late[0].x, q.y - late[0].y, q.z - late[0].z)))) : null }
    }
    if (rows.some((q) => !inside(box, Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)))) row.leftBox = true
    return row
  } finally {
    clearInterval(tick)
    try { pbot.pathfinder.setGoal(null) } catch { /* gone */ }
    await comp?.stop().catch(() => {})
    await cmds([`gamemode spectator ${PLAYER}`, `tp ${PLAYER} ${(box.x0 + box.x1) / 2} 105 ${(box.z0 + box.z1) / 2}`])
    const t = Date.now()
    row.leftDirty = (await restoreBox(pbot, box, map, text)).length
    row.restoreS = r1((Date.now() - t) / 1000)
  }
}

async function main() {
  const only = opt('ids')?.split(','), rounds = opt('rounds')?.split(',').map(Number)
  const armOf = (l) => l + (DELAY ? `+${DELAY * 2}ms` : '')
  for (const a of ARMS) a.label = armOf(a.label)
  const done = new Set(!argv.includes('--again') && fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.invalid).map((r) => `${r.label} ${r.id}`) : [])
  const todo = JSON.parse(fs.readFileSync(opt('pairs'), 'utf8')).filter((p) => p.world === WORLD && (!only || only.includes(p.id)) && (!rounds || rounds.includes(p.round)))
    .flatMap((p, i) => (i % 2 ? [...ARMS].reverse() : ARMS).map((arm) => ({ p, arm }))).filter(({ p, arm }) => !done.has(`${arm.label} ${p.id}`))
  if (!todo.length) { log('nothing left to run here'); process.exit(0) }
  const t0 = Date.now()
  const line = DELAY ? await slowLine({ port: Number(process.env.QE_MC_PORT), ms: DELAY }) : null
  let again = false, pbot = null, gone = false, left = todo.length
  const boot = async () => {
    try { pbot?.quit() } catch { /* gone */ }
    serverCtl('reset'); serverCtl('start')
    pbot = await connectPlayer()
    gone = false
    pbot.on('error', (e) => { gone = true; log(`the player's client: ${e?.message}`) })
    pbot.on('end', () => { gone = true })
    await cmds([...TEST_RULES, 'scoreboard objectives add qdeaths deathCount'])
  }
  try {
    await boot()
    const words = { name: namer(pbot.registry), text: stateText(pbot.registry) }
    for (const { p, arm } of todo) {
      if ((Date.now() - t0) / 60000 > MINUTES - 3) { log(`time is up, ${left} left`); break }
      if (again) { await boot(); again = false }
      const s = Date.now()
      let row
      try { row = await trial(p, pbot, words, arm, line?.port) } catch (e) { row = { id: p.id, part: p.part, world: WORLD, label: arm.label, invalid: `error: ${e?.stack?.slice(0, 300) || e}` } }
      if (gone && !row.invalid) row.invalid = 'the player lost the connection'
      row.at = new Date(s).toISOString(); row.wholeS = r1((Date.now() - s) / 1000)
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n')
      left--
      log(arm.label, row.id, row.invalid ? `INVALID ${row.invalid}` : `${row.end} ${row.s}s tries ${row.tries} stuck ${row.stuckS}s ${JSON.stringify(row.work)}`, `(${row.wholeS}s)`)
      if (row.invalid || row.leftBox || row.leftDirty) again = true
    }
  } finally {
    try { pbot?.quit() } catch { /* gone */ }
    await sleep(300)
    serverCtl('stop')
  }
  log(`${todo.length - left} trials in ${r1((Date.now() - t0) / 60000)} min, ${left} left`)
  process.exit(left ? 3 : 0)
}
main().catch((e) => { console.error(e); try { serverCtl('stop') } catch { /* down */ } process.exit(1) })
