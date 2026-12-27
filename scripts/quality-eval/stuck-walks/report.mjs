#!/usr/bin/env node
// scripts/quality-eval/stuck-walks/report.mjs: the table for one or two arms.
//   node report.mjs runs.jsonl <label> [<other label>] [--kinds]
// With two labels the same places are compared pair by pair (sign test).
import fs from 'node:fs'
import { wilson, signTest, median } from './score.mjs'

const argv = process.argv.slice(2), [file, A, B] = argv.filter((a) => !a.startsWith('--'))
const all = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
// The newest valid row of a place counts; how many were thrown away is said below.
const arm = (label) => new Map(all.filter((r) => r.label === label && !r.invalid).map((r) => [r.id, r]))
const pct = (k, n) => { const [lo, hi] = wilson(k, n); return `${k}/${n} = ${n ? Math.round(100 * k / n) : 0}% (${Math.round(lo * 100)} to ${Math.round(hi * 100)})` }
const r1 = (n) => (n == null ? '-' : Math.round(n * 10) / 10)
const sum = (rs, f) => rs.reduce((a, r) => a + (f(r) || 0), 0)
// What the walking orders answer when they stop short.
const GAVE_UP = /stuck at|kept failing|not walking there|no path|can't reach|could not|couldn't|timed? ?out|gave up/i
const PARTS = ['own', 'natural', 'easy', 'wrong', 'stop']

function table(label) {
  const rows = [...arm(label).values()], bad = all.filter((r) => r.label === label && r.invalid)
  console.log(`\n## ${label}: ${rows.length} trials, ${bad.length} thrown away${bad.length ? ` (${bad.map((r) => `${r.id}: ${r.invalid.slice(0, 70)}`).join('; ')})` : ''}`)
  for (const part of PARTS) {
    const rs = rows.filter((r) => r.part === part)
    if (!rs.length) continue
    const s = rs.filter((r) => !r.noStuck), climbs = rs.map((r) => r.climb).filter(Boolean)
    console.log(`${part}: stuck 10 s+ ${pct(s.filter((r) => r.stuck).length, s.length)} | seconds stuck: median ${r1(median(s.map((r) => r.stuckS)))}, mean ${r1(sum(s, (r) => r.stuckS) / s.length)} | arrived ${pct(s.filter((r) => r.arrived).length, s.length)}, median ${r1(median(s.filter((r) => r.arrived).map((r) => r.s)))} s`)
    if (climbs.length) console.log(`   climb: out of the hole ${climbs.filter((c) => c.out).length}/${climbs.length}, median ${Math.round(100 * median(climbs.map((c) => c.perS))) / 100} blocks/s`)
    console.log(`   falls of 4+ ${sum(rs, (r) => r.falls)}, deaths ${sum(rs, (r) => r.died)}, blocks broken ${sum(rs, (r) => r.work?.broken)}, placed ${sum(rs, (r) => r.work?.placed)}, left above ground ${sum(rs, (r) => r.work?.litter)}, junk pillars ${sum(rs, (r) => r.work?.pillars)}, the player's blocks hurt ${sum(rs, (r) => r.work?.ownedHurt)}, set or taken inside his building ${sum(rs, (r) => r.inBuilding)}, health lost ${r1(sum(rs, (r) => r.hpLost))}, said she was there and was not ${rs.filter((r) => r.falseThere).length}`)
    const names = (k) => { const n = {}; for (const r of rs) for (const [b, c] of Object.entries(r[k] ?? {})) n[b] = (n[b] ?? 0) + c; return Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([b, c]) => `${b} ${c}`).join(', ') || 'none' }
    console.log(`   dug: ${names('dug')} (made by hand: ${sum(rs, (r) => r.madeDug)}) | left: ${names('put')} (round a building: ${sum(rs, (r) => r.roundBuilding)}) | orders she ended without being there ${sum(rs, (r) => (r.said ?? []).filter((t) => GAVE_UP.test(t)).length)} in ${rs.filter((r) => (r.said ?? []).some((t) => GAVE_UP.test(t))).length} trials`)
    const kinds = {}
    for (const r of rs) (kinds[r.kind ?? part] ??= []).push(r)
    if (argv.includes('--kinds')) for (const [k, q] of Object.entries(kinds)) console.log(`      ${k}: ${q.filter((r) => r.stuck).length}/${q.length} stuck, ${q.filter((r) => r.arrived).length} arrived, ${q.map((r) => `${r.id} ${r1(r.stuckS)}/${r1(r.s)}s`).join(', ')}`)
  }
  for (const r of rows.filter((q) => q.afterStop)) console.log(`   after "stop" ${r.id}: ${r.afterStop.blocks} blocks changed, moved ${r.afterStop.moved}`)
  const load = rows.map((r) => r.load1), ms = rows.map((r) => r.tickMs), lag = rows.map((r) => r.lagP95)
  console.log(`load: machine median ${r1(median(load))} max ${Math.max(...load)}; server tick median ${r1(median(ms))} ms, worst trial ${Math.max(...ms)} ms, worst p95 ${Math.max(...rows.map((r) => r.tickP95))}; test clock late p95 worst ${Math.max(...lag)} ms; ${r1(sum(rows, (r) => r.wholeS) / rows.length)} s a trial`)
}
table(A)
if (B) {
  table(B)
  const a = arm(A), b = arm(B)
  console.log(`\n## pairs: ${A} against ${B}`)
  for (const part of PARTS) {
    const ids = [...a.keys()].filter((id) => b.has(id) && a.get(id).part === part && !a.get(id).noStuck)
    if (!ids.length) continue
    const only = (p, q) => ids.filter((id) => p.get(id).stuck && !q.get(id).stuck).length, ao = only(a, b), bo = only(b, a)
    const d = ids.map((id) => b.get(id).stuckS - a.get(id).stuckS), both = ids.filter((id) => a.get(id).arrived && b.get(id).arrived)
    console.log(`${part} (${ids.length}): same answer ${ids.length - ao - bo}, only ${A} stuck ${ao}, only ${B} stuck ${bo}, p = ${signTest(ao, bo).toFixed(3)} | seconds stuck ${B} minus ${A}: median ${r1(median(d))}, mean ${r1(d.reduce((x, y) => x + y, 0) / d.length)} | arrival ${B} minus ${A}: median ${r1(median(both.map((id) => b.get(id).s - a.get(id).s)))} s (${both.length} both)`)
  }
  const kinds = {}
  for (const id of a.keys()) if (b.has(id)) (kinds[`${a.get(id).part}: ${a.get(id).kind ?? ''}`] ??= []).push(id)
  if (argv.includes('--kinds')) for (const [k, ids] of Object.entries(kinds)) console.log(`   ${k}: stuck ${ids.filter((i) => a.get(i).stuck).length} > ${ids.filter((i) => b.get(i).stuck).length} of ${ids.length}, arrived ${ids.filter((i) => a.get(i).arrived).length} > ${ids.filter((i) => b.get(i).arrived).length}, seconds stuck ${r1(sum(ids, (i) => a.get(i).stuckS))} > ${r1(sum(ids, (i) => b.get(i).stuckS))}, placed ${sum(ids, (i) => a.get(i).work?.placed)} > ${sum(ids, (i) => b.get(i).work?.placed)}, dug ${sum(ids, (i) => a.get(i).work?.broken)} > ${sum(ids, (i) => b.get(i).work?.broken)}`)
  console.log(`\n## places where ${B} leaves more blocks than ${A} (above ground | all), and whether they can be walked`)
  for (const id of a.keys()) { const p = a.get(id), q = b.get(id); if (q && ((q.work?.litter ?? 0) > (p.work?.litter ?? 0) || (q.work?.placed ?? 0) > (p.work?.placed ?? 0) + 2)) console.log(`   ${id} ${q.kind ?? q.part}: ${p.work?.litter ?? 0} > ${q.work?.litter} | ${p.work?.placed ?? 0} > ${q.work?.placed}, seconds ${p.s} > ${q.s}, at ${(q.leftAt ?? []).filter((t) => t.endsWith('^')).slice(0, 6).join(' ') || 'below ground only'}`) }
}
