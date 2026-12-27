#!/usr/bin/env node
// scripts/terraria-nav-bench.mjs: walking (goTo) and picking up (take) on the
// natural ground of a real tModLoader world, with every miss written down.
//
//   node scripts/terraria-nav-bench.mjs --link <save>/SeiCompanion/link.json
//        --seed <any label> [--n 40] [--only walk,take,bench] [--speed 4] [--json out.json]
//
// Same --seed on the same world = the same tries (starts, goals, items), so
// two builds of the mod can be compared. Unlike terraria-bench.mjs the ground
// is left as the world made it: hills, cliffs, ponds, trees. No LLM.
//
// A walk goal is either a real surface spot ("ground") or the start's own
// height in another column ("level": often inside a hill or in the air, which
// is what a guessed coordinate looks like). Outcomes:
//   arrived    she stands within 1 tile across and 2 up or down of the goal
//   near       nobody can stand at the spot; she got to that column within 10 rows and said so
//   refused    said why within 20 s of game time, and the search agrees there is no way
//   miss       anything else (gave up on a reachable goal, a silent timeout, a false "arrived")
import { readFileSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const LINK = opt('--link', null)
const MAIN = process.argv[1]?.endsWith('terraria-nav-bench.mjs')
if (MAIN && !LINK) { console.error('usage: terraria-nav-bench.mjs --link <link.json> --seed <label>'); process.exit(2) }
const SEED = String(opt('--seed', '1')), N = Number(opt('--n', 40)), SPEED = Number(opt('--speed', 4))
const ONLY = opt('--only', null)?.split(',') ?? ['walk', 'take', 'bench']
const TRY = opt('--try', null)?.split(',').map(Number) // only these tries of the set, same places as in a full run
const JSON_OUT = opt('--json', null)
const link = MAIN ? JSON.parse(readFileSync(LINK, 'utf8')) : null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function rng(label) { // mulberry32 over a string hash
  let h = 1779033703
  for (const ch of label) h = Math.imul(h ^ ch.charCodeAt(0), 3432918353), h = (h << 13) | (h >>> 19)
  return () => { h |= 0; h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export async function connect(link) {
  const ws = new WebSocket(`ws://127.0.0.1:${link.port}/ws?token=${encodeURIComponent(link.token)}`)
  const pending = new Map(), events = []
  let seq = 0
  ws.onmessage = (ev) => {
    for (const line of String(ev.data).split('\n')) {
      if (!line.trim()) continue
      const f = JSON.parse(line)
      if (f.t === 'result' && pending.has(f.id)) { pending.get(f.id)(f); pending.delete(f.id) } else if (f.t !== 'obs') events.push(f)
    }
  }
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = (e) => no(new Error(`link: ${e.message ?? 'error'}`)) })
  const send = (frame, ms = 200_000) => new Promise((resolve) => {
    const id = `n${++seq}`
    const t = setTimeout(() => { pending.delete(id); resolve({ ok: false, detail: 'no answer', lost: true }) }, ms)
    pending.set(id, (f) => { clearTimeout(t); resolve(f) })
    ws.send(JSON.stringify({ ...frame, id }) + '\n')
  })
  return { ws, events, send, cmd: (name, args = {}) => send({ t: 'cmd', name, args }), dev: (t, a = {}) => send({ t, ...a }), self: async () => (await send({ t: 'observe' })).obs.self }
}

if (MAIN) await main()

async function main() {
  const L = await connect(link)
  const sp = await L.send({ t: 'spawn', name: 'Bench' })
  if (!sp.ok) { console.error('spawn refused', sp.detail); process.exit(1) }
  const st = await L.dev('devState')
  const [SX] = st.spawn
  await L.cmd('unfollow')
  await L.dev('devSpeed', { n: SPEED })
  await L.dev('devTime', { day: true, time: 9000 })
  const surf = async (x) => (await L.dev('devSurface', { x })).y
  const ticksNow = async () => (await L.dev('devState')).ticks
  const nav = (s, g, tx = 1, ty = 2) => L.dev('devNav', { x0: s.x, y0: s.y, x: g.x, y: g.y, tx, ty, nodes: 60000 })
  const standable = async (g) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -2; dy <= 2; dy++) if ((await L.dev('devNav', { x0: g.x + dx, y0: g.y + dy, x: g.x + dx, y: g.y + dy, tx: 0, ty: 0, nodes: 2 })).reached) return true; return false }
  const tries = []

  async function begin(at) {
    await L.dev('devClear'); await L.dev('devClearItems'); await L.dev('devHp', { hp: 9999, clearCooldown: true })
    for (const e of (await L.send({ t: 'observe' })).obs.bag ?? []) await L.dev('devTake', { item: String(e).replace(/ x\d+$/, '') })
    await L.dev('devAnchor', at)
    await L.dev('devTeleport', { ...at, exact: true })
    await sleep(120)
    await L.dev('devTrace', { on: true, every: Number(opt('--every', 30)) })
  }
  async function end(rec, r, t0) {
    rec.ticks = (await ticksNow()) - t0
    const me = await L.self()
    rec.end = { x: me.x, y: me.y }; rec.hp = me.hp; rec.ok = r.ok === true; rec.detail = r.detail
    rec.trace = (await L.dev('devTrace', { on: false })).trace
    if (rec.outcome === undefined) rec.outcome = judge(rec)
    if (rec.outcome === 'miss') rec.map = (await L.dev('devTiles', { r: 16, x: rec.goal.x, y: rec.goal.y })).map
    tries.push(rec)
  }
  const close = (a, b, dx, dy) => Math.abs(a.x - b.x) <= dx && Math.abs(a.y - b.y) <= dy
  function judge(rec) {
    if (rec.kind === 'take') {
      if (rec.got) return 'arrived'
      if (/within 20 tiles/.test(rec.detail) && rec.item && Math.hypot(rec.item.x - rec.end.x, rec.item.y - rec.end.y) > 18) return 'refused' // it is that far
      return !rec.reachable && !rec.ok && rec.ticks < 1200 && !/gave up/.test(rec.detail) ? 'refused' : 'miss'
    }
    if (close(rec.end, rec.goal, 1, 2)) return rec.ok ? 'arrived' : 'miss'
    if (rec.ok && /closest I can stand/.test(rec.detail) && !rec.standable && close(rec.end, rec.goal, 1, 11)) return 'near'
    return !rec.reachable && !rec.ok && rec.ticks < 1200 && !/still walking|gave up/.test(rec.detail) ? 'refused' : 'miss'
  }

  if (ONLY.includes('walk')) {
    const R = rng(`walk:${SEED}`)
    for (let i = 0; i < N; i++) {
      const sx = SX + Math.round((R() - 0.5) * 600), dx = (R() < 0.5 ? -1 : 1) * (10 + Math.floor(R() * 30)), type = i % 2 ? 'level' : 'ground'
      const start = { x: sx, y: await surf(sx) }, gy = await surf(sx + dx)
      const goal = { x: sx + dx, y: type === 'ground' ? gy : start.y }
      if (TRY && !TRY.includes(i)) continue
      await begin(start)
      const rec = { kind: 'walk', i, type, start, goal, ground: gy, standable: await standable(goal), reachable: (await nav(start, goal)).reached }
      const t0 = await ticksNow()
      await end(rec, await L.cmd('goTo', goal), t0)
    }
  }
  if (ONLY.includes('take')) {
    const R = rng(`take:${SEED}`)
    for (let i = 0; i < N; i++) {
      const sx = SX + Math.round((R() - 0.5) * 600), dx = (R() < 0.5 ? -1 : 1) * (2 + Math.floor(R() * 14)), up = 1 + Math.floor(R() * 6)
      const start = { x: sx, y: await surf(sx) }
      const at = { x: sx + dx, y: (await surf(sx + dx)) - up }
      const wait = R() < 0.5 // half the time it has landed, half the time it is still in the air
      if (TRY && !TRY.includes(i)) continue
      await begin(start)
      const d = await L.dev('devDropAt', { item: 'Gold Bar', count: 4, ...at })
      if (wait) await sleep(400)
      const t0 = await ticksNow()
      const r = await L.cmd('take', { item: 'Gold Bar' })
      const left = (await L.dev('devItems')).items.filter((x) => x.i === d.item && x.name === 'Gold Bar')[0]
      const goal = left ? { x: Math.floor(left.x), y: Math.floor(left.y) } : at
      const rec = { kind: 'take', i, start, goal, dropped: at, landedFirst: wait, got: !left, item: left ?? null, reachable: left ? (await nav(start, goal, 1, 1)).reached : true }
      await end(rec, r, t0)
    }
  }
  if (ONLY.includes('bench')) { // what terraria-bench.mjs does: a levelled strip at spawn
    const R = rng(`bench:${SEED}`), S = { x: SX, y: st.spawn[1] }
    const level = async () => {
      await L.dev('devFill', { x0: S.x - 30, x1: S.x + 30, y0: S.y + 1, y1: S.y + 12 })
      await L.dev('devKillTile', { x: S.x - 12, x1: S.x + 12, y: S.y - 8, y1: S.y - 1, keep: 'trees' })
    }
    for (let i = 0; i < N; i++) {
      const goalX = i % 2 ? S.x + (R() < 0.5 ? -1 : 1) * (10 + Math.floor(R() * 30)) : 0
      if (TRY && !TRY.includes(i)) continue
      await level()
      const start = { x: S.x - 3 - 2, y: await surf(S.x - 5) }
      await begin(start)
      if (i % 2) {
        const goal = { x: goalX, y: S.y }
        const rec = { kind: 'walk', set: 'bench', i, type: 'level', start, goal, ground: await surf(goal.x), standable: await standable(goal), reachable: (await nav(start, goal)).reached }
        const t0 = await ticksNow()
        await end(rec, await L.cmd('goTo', goal), t0)
      } else {
        const d = await L.dev('devDrop', { item: 'Wood', count: 4, dx: 4 })
        const t0 = await ticksNow()
        const r = await L.cmd('take', { item: 'Wood' })
        const idx = Number(/#(\d+)/.exec(d.detail)?.[1])
        const left = (await L.dev('devItems')).items.filter((x) => x.i === idx && x.name === 'Wood')[0]
        const goal = left ? { x: Math.floor(left.x), y: Math.floor(left.y) } : { x: start.x + 4, y: start.y }
        const rec = { kind: 'take', set: 'bench', i, start, goal, got: !left, item: left ?? null, reachable: left ? (await nav(start, goal, 1, 1)).reached : true }
        await end(rec, r, t0)
      }
    }
  }
  const sum = {}
  for (const t of tries) { const k = `${t.set ?? 'terrain'}/${t.kind}${t.type ? `/${t.type}` : ''}`; (sum[k] ??= { n: 0, arrived: 0, near: 0, refused: 0, miss: 0 }).n++; sum[k][t.outcome]++ }
  for (const [k, v] of Object.entries(sum)) console.log(k.padEnd(20), JSON.stringify(v))
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ seed: SEED, sum, tries }))
  await L.dev('devSpeed', { n: 1 }); await L.dev('devClearItems')
  await L.send({ t: 'despawn' })
  L.ws.close()
  setTimeout(() => process.exit(0), 200)
}
