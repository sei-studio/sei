#!/usr/bin/env node
// scripts/quality-eval/claimCheck.mjs: is what she says about the game true?
// Decided by code from the saved record of a session, once at the moment she
// wrote the line and once at the moment the player saw it. Reads files only:
// no server, no model, $0. Rules: lib/claimCheck.mjs; what is read as a claim:
// lib/claimParse.mjs (English only).
//
//   node scripts/quality-eval/claimCheck.mjs <run dir> [<run dir> ...]
//     each run dir is searched for session folders (companion.events.jsonl
//     next to player.events.jsonl): a scorecard, one arm, one session
//   --compare A B   two run sets against each other, paired by scene, repeat
//                   and character where both have it
//   --arm X         only sessions whose folder name ends in -X (a compare run
//                   keeps both arms in one folder: --compare D:A D:B)
//   --only a,b      session paths containing one of these ("combat_night")
//   --each          also one line per session
//   --power         sessions per side needed to see the delay kind fall by half
//   --delay MS      judge as if every line had come MS later (or, negative,
//                   earlier): a check of this tool, and what a delay costs
//   --json FILE     numbers and every claim, no chat text
//   --moments FILE  every line WITH chat text, for hand checks. Private: keep
//                   it out of the repo
import fs from 'node:fs'
import path from 'node:path'
import { loadRecord } from './lib/claimRecord.mjs'
import { checkSession, CLAIM_CHECK_VERSION } from './lib/claimCheck.mjs'
import { METRICS, ACTIVITIES, countSession, clusterRate, pairSessions, compareRates, sessionsNeeded, simulatePower, MIN_CLEAR } from './lib/claimStats.mjs'

const USAGE = 'usage: node scripts/quality-eval/claimCheck.mjs <run dir> [...] | --compare A B  [--only combat_night] [--arm A] [--each] [--power] [--delay MS] [--json FILE] [--moments FILE]'
const argv = process.argv.slice(2)
const VALUED = new Set(['only', 'json', 'moments', 'arm', 'delay']), FLAGS = new Set(['each', 'power'])
const opts = {}, dirs = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (!a.startsWith('--')) { dirs.push(a); continue }
  const n = a.slice(2)
  if (n === 'compare') { opts.compare = [argv[++i], argv[++i]]; continue }
  if (VALUED.has(n)) opts[n] = argv[++i]
  else if (FLAGS.has(n)) opts[n] = true
  else { console.error(`unknown flag ${a}\n${USAGE}`); process.exit(2) }
}
if (opts.compare ? opts.compare.some((x) => !x) || dirs.length : !dirs.length) { console.error(USAGE); process.exit(2) }
const delayMs = opts.delay === undefined ? 0 : Number(opts.delay)
if (!Number.isFinite(delayMs)) { console.error('--delay wants milliseconds'); process.exit(2) }
const only = opts.only?.split(',').filter(Boolean)

function sessionsIn(dir, depth = 5) {
  let names
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  if (names.some((e) => e.name === 'companion.events.jsonl') && names.some((e) => e.name === 'player.events.jsonl')) return [dir]
  if (!depth) return []
  return names.filter((e) => e.isDirectory() && e.name !== 'node_modules').sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => sessionsIn(path.join(dir, e.name), depth - 1))
}

const moments = []
/** Check every session under "dir" or "dir:arm". One record in memory at a time. */
function checkSet(spec) {
  const m = /^(.*):([A-Za-z0-9_.-]+)$/.exec(spec)
  const [root, arm] = m && !fs.existsSync(spec) ? [m[1], m[2]] : [spec, opts.arm]
  const dir = path.resolve(root)
  const found = sessionsIn(dir).filter((d) => (!arm || path.basename(d).endsWith(`-${arm}`)) && (!only || only.some((o) => path.relative(path.dirname(dir), d).includes(o))))
  if (!found.length) { console.error(`no sessions in ${spec}`); if (opts.compare) process.exit(1) }
  return found.map((d) => {
    const rec = loadRecord(d)
    const lines = checkSession(rec, { delayMs })
    if (opts.moments) for (const l of lines) moments.push(JSON.stringify({ dir: d, ...l }))
    const scene = rec.meta.scenario ?? path.basename(d).replace(/-\d\d.*$/, '')
    const who = rec.meta.characterId ?? rec.meta.companion ?? ''
    const rep = /-(\d\d)(?:-|$)/.exec(path.basename(d))?.[1] ?? rec.meta.rep ?? ''
    return { dir: d, key: `${scene}|${rep}|${who}`, scene, lines, loose: rec.loose, hasWorld: rec.hasWorld }
  })
}

const pct = (x) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : 'n/a')
const pad = (s, n) => String(s).padEnd(n), lpad = (s, n) => String(s).padStart(n)
const cell = (r) => (r.n ? `${pct(r.p)} (${pct(r.lo)} to ${pct(r.hi)})  ${r.k}/${r.n}${r.few ? ' *' : ''}` : '-')
const counted = (sessions, metric, act) => sessions.map((s) => countSession(s.lines, act)[metric])

function summary(name, sessions) {
  const all = sessions.flatMap((s) => s.lines), shown = all.filter((l) => l.shown !== null)
  const foreign = shown.filter((l) => l.foreign).length, read = shown.filter((l) => l.claims.length).length
  console.log(`\n${name}: ${sessions.length} sessions, ${shown.length} lines shown (${all.length - shown.length} written but never shown)`)
  console.log(`  read: ${read} lines hold a claim this tool can check (${pct(read / shown.length)}); ${shown.length - read - foreign} have none it can read; ${foreign} not in English (not checked)`)
  const loose = sessions.reduce((n, s) => n + s.loose, 0)
  if (loose) console.log(`  left out: ${loose} chat messages with no model turn in the log (stub or local brain, or a line sent by code)`)
  const w = sessions.filter((s) => s.hasWorld).length
  console.log(`  world recording: ${w}/${sessions.length} sessions${w < sessions.length ? ' (without it, more is unknown when shown)' : ''}`)
  const out = { sessions: sessions.length, shown: shown.length, read, foreign, rates: {} }
  console.log(`\n  ${pad('share of checked lines', 34)}95% range over whole sessions, then lines`)
  for (const [m, d] of Object.entries(METRICS)) {
    const r = clusterRate(counted(sessions, m))
    out.rates[m] = r
    console.log(`  ${pad(d.label, 34)}${cell(r)}`)
  }
  console.log(`\n  ${pad('', 10)}${pad('false when shown', 38)}${pad('delay kind', 38)}unknown`)
  out.activity = {}
  for (const a of ACTIVITIES) {
    const rs = ['falseShown', 'delay', 'unknown'].map((m) => clusterRate(counted(sessions, m, a)))
    out.activity[a] = { falseShown: rs[0], delay: rs[1], unknown: rs[2] }
    console.log(`  ${pad(a, 10)}${rs.map((r) => pad(cell(r), 38)).join('').trimEnd()}`)
  }
  const types = {}
  for (const l of shown) for (const c of l.claims) { const t = (types[c.type] ??= { true: 0, false: 0, unknown: 0, delay: 0, clear: 0 }); if (c.shown) t[c.shown]++; if (c.kind === 'delay') t.delay++; if (c.severity === 'clear') t.clear++ }
  console.log(`\n  ${pad('claims about', 14)}${['true', 'false', 'delay', 'clear', 'unknown'].map((x) => lpad(x, 9)).join('')}`)
  for (const [t, c] of Object.entries(types).sort((a, b) => b[1].false - a[1].false)) console.log(`  ${pad(TYPE_NAMES[t] ?? t, 14)}${[c.true, c.false, c.delay, c.clear, c.unknown].map((x) => lpad(x, 9)).join('')}`)
  out.types = types
  if (opts.each) for (const s of sessions) { const c = countSession(s.lines); console.log(`  ${pad(path.basename(s.dir), 44)} false when shown ${c.falseShown.join('/')}, delay ${c.delay[0]}, unknown ${c.unknown.join('/')}`) }
  if (Object.values(out.rates).some((r) => r.few)) console.log('  * few sessions, or none/all: the range is only a rough floor')
  return out
}
const TYPE_NAMES = { hp: 'health', count: 'item counts', have: 'has/holds', placed: 'placed/built', made: 'made/done', almost: 'almost done', togo: 'more to go', working: 'cooking/craft', gave: 'gave you', mobdead: 'mob is dead', safe: 'nothing near', mobon: 'mob on us', fight: 'fighting it', died: 'who died', hurt: 'got hit', near: 'with you', dist: 'how far/where', sight: 'sees/no X', doing: 'doing X now' }

const json = { version: CLAIM_CHECK_VERSION, delayMs }
if (delayMs) console.log(`judged as if every line had come ${delayMs} ms ${delayMs > 0 ? 'later' : 'earlier'}`)
if (opts.compare) {
  const [A, B] = opts.compare.map(checkSet)
  json.a = summary(`A ${opts.compare[0]}`, A); json.b = summary(`B ${opts.compare[1]}`, B)
  const { pairs, loneA, loneB } = pairSessions(A, B)
  const paired = pairs.length >= 4 && pairs.length >= 0.7 * Math.max(A.length, B.length)
  const [a, b] = paired ? [pairs.map((p) => p[0]), pairs.map((p) => p[1])] : [A, B]
  console.log(`\nB against A: ${paired ? `${pairs.length} pairs (same scene, repeat and character)${loneA.length + loneB.length ? `, ${loneA.length + loneB.length} sessions without a partner left out` : ''}` : `not paired (${pairs.length} pairs of ${A.length} and ${B.length} sessions)`}`)
  console.log(`  ${pad('', 34)}${pad('A', 8)}${pad('B', 8)}${pad('change (95% range)', 36)}smallest change it could have caught`)
  json.compare = { paired, pairs: pairs.length, rates: {} }
  for (const [m, d] of Object.entries(METRICS)) {
    const r = compareRates(counted(a, m), counted(b, m), { paired })
    json.compare.rates[m] = r
    const pts = (x) => (Number.isFinite(x) ? `${x > 0 ? '+' : ''}${(100 * x).toFixed(1)}` : 'n/a')
    console.log(`  ${pad(d.label, 34)}${pad(pct(r.pA), 8)}${pad(pct(r.pB), 8)}${pad(`${pts(r.diff)} points (${pts(r.lo)} to ${pts(r.hi)})${r.clear ? ' CLEAR' : ''}`, 36)}${Number.isFinite(r.smallest) ? `${(100 * r.smallest).toFixed(1)} points${r.pA > 0 ? `, ${Math.round((100 * r.smallest) / r.pA)}% of A` : ''}` : 'n/a'}`)
  }
  const wa = a.filter((s) => s.hasWorld).length / a.length, wb = b.filter((s) => s.hasWorld).length / b.length
  if (Math.abs(wa - wb) > 0.1) console.log('  WARNING: one side has the world recording and the other does not. It alone moves what can be seen as false: do not read this as a change in her.')
  if (Math.min(a.length, b.length) < MIN_CLEAR) console.log(`  Fewer than ${MIN_CLEAR} sessions a side: nothing is marked CLEAR, the ranges are too narrow to trust.`)
  console.log('  CLEAR = the 95% range leaves out no change. Not clear is not "the same": see the last column.')
} else {
  const sessions = dirs.flatMap(checkSet)
  if (!sessions.length) process.exit(1)
  json.all = summary(dirs.length === 1 ? dirs[0] : `${dirs.length} run sets`, sessions)
  if (opts.power) {
    console.log('\nSessions per side to see a rate fall by half (caught 4 times in 5, 95%)')
    console.log(`  ${pad('scene', 22)}${pad('sessions', 10)}${pad('checked lines', 15)}${pad('delay kind', 24)}${pad('delay or late news', 24)}false when shown`)
    const scenes = Map.groupBy(sessions, (s) => s.scene)
    json.power = {}
    const row = (name, ss) => {
      const d = sessionsNeeded(counted(ss, 'delay')), l = sessionsNeeded(counted(ss, 'delayOrLate')), f = sessionsNeeded(counted(ss, 'falseShown'))
      json.power[name] = { delay: d, delayOrLate: l, falseShown: f }
      const say = (x) => (x.need ? `${pct(x.p)}: ${x.need} a side` : `${pct(x.p)}: too few to say`)
      console.log(`  ${pad(name, 22)}${pad(ss.length, 10)}${pad(d.n ? (d.n / ss.length).toFixed(1) + ' each' : '-', 15)}${pad(say(d), 24)}${pad(say(l), 24)}${say(f)}`)
      return d
    }
    for (const [name, ss] of [...scenes].sort((x, y) => y[1].length - x[1].length)) row(name, ss)
    const d = row('all together', sessions)
    if (d.need) {
      const c = counted(sessions, 'delay')
      json.power.check = { per: d.need, halved: simulatePower(c, d.need), same: simulatePower(c, d.need, { drop: 0 }) }
      console.log(`  tried on these sessions with ${d.need} a side: a halved rate came out clear ${pct(json.power.check.halved)} of the time, an unchanged one ${pct(json.power.check.same)} (should be 80% and 5%)`)
    }
  }
}
if (opts.json) {
  fs.writeFileSync(opts.json, JSON.stringify(json, null, 1))
  console.log(`\nwrote ${opts.json}`)
}
if (opts.moments) { fs.writeFileSync(opts.moments, moments.join('\n') + '\n'); console.log(`wrote ${opts.moments} (${moments.length} lines with chat text: private)`) }
