#!/usr/bin/env node
// scripts/quality-eval/answerScore.mjs: score saved sessions for "she answers
// only after the action, late, out of date, or not at all". Rules and log
// sources: lib/answerScore.mjs. Reads files only: no server, no model, $0.
//
//   node scripts/quality-eval/answerScore.mjs <run dir> [<run dir> ...]
//     each run dir is searched for session folders (player.events.jsonl next
//     to companion.events.jsonl): a trend night, a scorecard, one session
//   --only a,b      session paths containing one of these ("load", "freeplay")
//   --all-lines     free play has no "needs a reply" marks: only questions are
//                   scored there. This scores every line but bare "ok"s
//   --each          one table per run dir, then the pooled one
//   --json FILE     pooled numbers and every scored line, no chat text
//   --moments FILE  every scored line WITH chat text, for hand checks. Private:
//                   keep it out of the repo
import fs from 'node:fs'
import path from 'node:path'
import { readAnswerSession, scoreAnswers, poolAnswers, formatAnswerTable } from './lib/answerScore.mjs'
import { CONVO } from './bench/convo.mjs'

const argv = process.argv.slice(2)
const VALUED = new Set(['only', 'json', 'moments'])
const opts = {}, dirs = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (!a.startsWith('--')) { dirs.push(path.resolve(a)); continue }
  const n = a.slice(2)
  if (VALUED.has(n)) opts[n] = argv[++i]
  else if (n === 'each') opts.each = true
  else if (n === 'all-lines') opts.allLines = true
  else { console.error(`unknown flag ${a} (see the header of answerScore.mjs)`); process.exit(2) }
}
if (!dirs.length) { console.error('usage: node scripts/quality-eval/answerScore.mjs <run dir> [...] [--only load] [--all-lines] [--each] [--json FILE] [--moments FILE]'); process.exit(2) }

/** Fields of a scripted line, for sessions recorded before they were copied onto each line. */
function lookup(scenario, unit) {
  const ln = CONVO.find((c) => c.id === scenario)?.lines[Number(String(unit).replace(/^U/, '')) - 1]
  if (!ln) return null
  return Object.fromEntries(['needs', 'expect', 'status', 'cancels'].filter((k) => ln[k] !== undefined).map((k) => [k, ln[k]]))
}

function sessionsIn(dir, depth = 5) {
  let names
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  if (names.some((e) => e.name === 'player.events.jsonl') && names.some((e) => e.name === 'companion.events.jsonl')) return [dir]
  if (!depth) return []
  return names.filter((e) => e.isDirectory() && e.name !== 'node_modules').sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => sessionsIn(path.join(dir, e.name), depth - 1))
}

const only = opts.only?.split(',').filter(Boolean)
const all = [], momentLines = []
for (const dir of dirs) {
  const found = sessionsIn(dir).filter((d) => !only || only.some((o) => path.relative(path.dirname(dir), d).includes(o)))
  if (!found.length) { console.error(`no sessions in ${dir}`); process.exit(1) }
  const runs = []
  for (const d of found) {
    // One session in memory at a time.
    const r = scoreAnswers(await readAnswerSession(d), { lookup, withText: Boolean(opts.moments), allLines: opts.allLines })
    if (opts.moments) for (const l of r.lines) momentLines.push(JSON.stringify({ dir: d, ...l }))
    runs.push(r)
  }
  all.push(...runs)
  if (opts.each && dirs.length > 1) console.log(formatAnswerTable(poolAnswers(runs), `== ${dir}`) + '\n')
}
const pooled = poolAnswers(all)
console.log(formatAnswerTable(pooled, dirs.length > 1 ? `== pooled: ${dirs.length} runs` : `== ${dirs[0]}`))
if (opts.json) {
  const clean = all.map((r) => ({ ...r, lines: r.lines.map(({ text, older, answer, action, ...l }) => l) }))
  fs.writeFileSync(opts.json, JSON.stringify({ pooled, runs: clean }, null, 1), { mode: 0o600 })
}
if (opts.moments) fs.writeFileSync(opts.moments, momentLines.join('\n') + '\n', { mode: 0o600 })
