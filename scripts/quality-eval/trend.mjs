#!/usr/bin/env node
// scripts/quality-eval/trend.mjs: the fixed Minecraft trend set, one night.
// Same characters rule, same scripts, same scoring every night, so the
// numbers form a series instead of one noisy compare.
//
//   node scripts/quality-eval/trend.mjs                 one night (real companion model)
//   node scripts/quality-eval/trend.mjs --dry-run       stub brain (fake Ollama, no model calls)
//   node scripts/quality-eval/trend.mjs --score DIR     rescore a finished run (or a scorecard dir's
//                                                       convo sessions) and print the table;
//                                                       --out D writes trend.json/txt there, --append
//                                                       adds the line to the series
//
// A night:
//   characters  3 fresh random user-made characters (chars/pick.mjs), one
//               calm, one energetic, one warm (--temperaments), leaving out
//               every character a fix was tuned on and any used in the last
//               --fresh-days (14). Briefs and judges are not used.
//   convo       work_session, night_social, errands: each character plays
//               each script --convo-reps times (1)
//   load        reply_under_load (bench/load.mjs): each character plays it
//               --reps times (3), --rounds rounds each (3). Wording comes
//               from the rep and character slot, so every night plays the
//               same words.
//   scoring     lib/trendScore.mjs, deterministic (classes 1, 27, 2, 3 + the
//               bot's own field counters), Wilson 95% intervals.
//   output      <out>/trend.json, <out>/trend.txt, and one line appended to
//               the series file (--series, default ~/suisei/eval/trend/
//               mc-trend-series.jsonl; dry runs write <out>/series.jsonl).
//               Each line records the harness version (git sha of
//               scripts/quality-eval, a hash of the trend files, scorer
//               version): a harness change starts a new series.
//
// Knobs: --out DIR, --reps N, --rounds N, --convo-reps N, --scripts a,b,
// --suites convo,load, --chars random:3 | fixed | FILE,FILE, --seed S,
// --temperaments calm,energetic,warm, --fresh-days N, --no-exclude-ledger,
// --repo DIR (bot code to run; default this checkout), --series FILE,
// --no-series, --keep-server (do not stop the MC server at the end).
// Server: lib/server.mjs (QE_MC_DIR, QE_MC_PORT). Characters and transcripts
// are user content: the run dir is private (mode 700).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const harnessRepo = path.resolve(here, '..', '..')
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(`--${n}`)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
const list = (n, d) => { const v = opt(n, null); return v ? v.split(',').filter(Boolean) : d }
const log = (...a) => console.log(`[trend ${new Date().toISOString().slice(11, 19)}]`, ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const KNOWN = new Set(['dry-run', 'score', 'out', 'reps', 'rounds', 'convo-reps', 'scripts', 'suites', 'chars', 'seed', 'temperaments', 'fresh-days', 'no-exclude-ledger', 'repo', 'series', 'no-series', 'keep-server', 'append'])
// Run as a script only (importing it for stubPolicy / seriesLine runs nothing).
const IS_MAIN = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (IS_MAIN) for (const a of argv) if (a.startsWith('--') && !KNOWN.has(a.slice(2))) { console.error(`unknown flag ${a} (see the header of ${path.basename(fileURLToPath(import.meta.url))})`); process.exit(2) }

const DRY = IS_MAIN && flag('dry-run')
const ptDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
export const SERIES_FILE = process.env.QE_TREND_SERIES || path.join(os.homedir(), 'suisei', 'eval', 'trend', 'mc-trend-series.jsonl')

const CFG = {
  suites: list('suites', ['convo', 'load']),
  scripts: list('scripts', ['work_session', 'night_social', 'errands']),
  convoReps: Number(opt('convo-reps', 1)),
  reps: Number(opt('reps', 3)),
  rounds: Number(opt('rounds', 3)),
  chars: opt('chars', DRY ? 'fixed' : 'random:3'),
  temperaments: list('temperaments', ['calm', 'energetic', 'warm']),
  freshDays: Number(opt('fresh-days', 14)),
  excludeLedger: !flag('no-exclude-ledger'),
}

// Dry run: the brain talks to a stand-in Ollama server (scripts/mc-sweep
// fakeLlm) and the Anthropic key is a dummy, so nothing can bill. Set before
// the harness modules load (they read these at import).
let fake = null
if (DRY) {
  const dummy = path.join(os.tmpdir(), `qe-trend-nokey-${process.pid}`)
  fs.writeFileSync(dummy, 'sk-ant-trend-dry-run-none\n')
  process.env.QE_KEY_FILE = dummy
  process.env.POSTHOG_KEY = ''
  process.env.POSTHOG_HOST = ''
  process.env.SEI_ANALYTICS_DISABLED = '1'
}

const { scoreSession, readSession, poolRuns, harnessVersion, formatTrendTable } = await import('./lib/trendScore.mjs')
const { CONVO } = await import('./bench/convo.mjs')
const { trendFields } = await import('./bench/convoRunner.mjs')

/** Script fields for sessions recorded before the runner copied them onto each line. */
export function convoLookup(scenario, unit) {
  const s = CONVO.find((c) => c.id === scenario)
  const ln = s?.lines[Number(String(unit).replace(/^U/, '')) - 1]
  return ln ? { needs: ln.needs, ...trendFields(ln) } : null
}

function sessionDirs(out) {
  const p = path.join(out, 'results.jsonl')
  if (!fs.existsSync(p)) return []
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => (r.suite === 'convo' || r.suite === 'load') && r.dir && fs.existsSync(r.dir))
}

/**
 * The bot commit a night ran: sha (with +dirty when src/ had edits), its
 * subject and the branch checked out. The sha is read from the checkout the
 * night ran (--repo), never from a report: the 12-20 night was written up as
 * "dev 4204e357" while it ran 5e4eb679 (dev had moved on by one merge). For a
 * rescore, `sha` comes from the run's config.json and only the subject is
 * looked up here.
 */
export function botInfo(repo, sha = null) {
  const git = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
  let branch = null
  if (!sha) {
    const head = git('rev-parse', 'HEAD')
    if (!head) return null
    sha = head + (git('status', '--porcelain', '--', 'src') ? '+dirty' : '')
    const b = git('rev-parse', '--abbrev-ref', 'HEAD')
    branch = b && b !== 'HEAD' ? b : null
  }
  return { sha, subject: git('log', '-1', '--format=%s', String(sha).replace(/\+dirty$/, '')), branch }
}

/** Score every session of a run dir; write trend.json + trend.txt; return the result. */
export function scoreRun(out, { meta = {}, writeTo = out } = {}) {
  const rows = sessionDirs(out)
  const runs = rows.map((r) => ({ ...scoreSession(readSession(r.dir), { lookup: convoLookup }), suite: r.suite, char: r.char?.short ?? null, temperament: r.char?.temperament ?? null, costUsd: r.companionCost ?? null }))
  const pooled = poolRuns(runs)
  const bySuite = Object.fromEntries(['convo', 'load'].map((s) => [s, runs.some((r) => r.suite === s) ? poolRuns(runs.filter((r) => r.suite === s)) : null]))
  const harness = harnessVersion(here)
  const models = [...new Set(runs.map((r) => r.model).filter(Boolean))]
  const bot = meta.bot ?? (meta.botSha ? botInfo(meta.botRepo ?? harnessRepo, meta.botSha) ?? { sha: meta.botSha } : null)
  const res = { ...meta, bot, scored: new Date().toISOString(), harness, models, pooled, bySuite, runs }
  fs.mkdirSync(writeTo, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(writeTo, 'trend.json'), JSON.stringify(res, null, 2))
  const warn = !meta.dryRun && models.some((m) => m !== 'claude-haiku-5-5') ? `\nWARNING: companion model ${models.join(', ')}, the series is claude-haiku-5-5` : ''
  const txt = [
    formatTrendTable(pooled, { title: `Minecraft trend set ${meta.date ?? ''}${meta.dryRun ? ' (DRY RUN, stub brain)' : ''}`, harness, runs, bot }),
    ...Object.entries(bySuite).filter(([, p]) => p).map(([s, p]) => `\n${s} only: c1 ${(100 * (p.class1.all.rate ?? 0)).toFixed(1)}% (${p.class1.all.k}/${p.class1.all.n}), c27>10s ${(100 * (p.class27.over10.rate ?? 0)).toFixed(1)}% (${p.class27.over10.k}/${p.class27.over10.n}), c2 ${(100 * (p.class2.all.rate ?? 0)).toFixed(1)}% (${p.class2.all.k}/${p.class2.all.n}), c3 ${(100 * (p.class3.wrong.rate ?? 0)).toFixed(1)}% (${p.class3.wrong.k}/${p.class3.wrong.n}), c3v2 ${(100 * (p.class3v2.wrong.rate ?? 0)).toFixed(1)}% (${p.class3v2.wrong.k}/${p.class3v2.wrong.n}, ambiguous ${p.class3v2.ambiguous}), c2v2 ${(100 * (p.class2v2.ignored.rate ?? 0)).toFixed(1)}% (${p.class2v2.ignored.k}/${p.class2v2.ignored.n}, blocked ${p.class2v2.blocked.k}, late ${p.class2v2.late.k}, ambiguous ${p.class2v2.ambiguous})`),
  ].join('\n') + warn + '\n'
  fs.writeFileSync(path.join(writeTo, 'trend.txt'), txt)
  return { res, txt }
}

/** One series line: the headline numbers only (no names, no text). */
export function seriesLine(res) {
  const P = res.pooled
  const p = (x) => ({ k: x.k, n: x.n, rate: x.rate, ci: x.ci })
  return {
    date: res.date, started: res.started, finished: res.finished, out: res.out, dryRun: Boolean(res.dryRun),
    harness: res.harness, botSha: res.bot?.sha ?? res.botSha ?? null, botSubject: res.bot?.subject ?? null, models: res.models,
    chars: (res.chars ?? []).map((c) => ({ short: c.short, temperament: c.temperament })),
    sessions: P.sessions, lines: P.lines,
    c1: p(P.class1.all), c1load: p(P.class1.load), c1noChat: p(P.class1.noChatOnReplyLines),
    c27over10: p(P.class27.over10), c27over10load: p(P.class27.over10load), c27ms: P.class27.latencyMs,
    c2: p(P.class2.all), c3: p(P.class3.wrong), c3outcomes: P.class3.outcomes, c3scorer: P.class3.scorer,
    c2v2: P.class2v2 ? { ...p(P.class2v2.ignored), scorer: P.class2v2.scorer } : null,
    c2v2blocked: P.class2v2 ? p(P.class2v2.blocked) : null, c2v2late: P.class2v2 ? p(P.class2v2.late) : null,
    c2v2feasible: P.class2v2 ? p(P.class2v2.ignoredFeasible) : null, c2v2giveNoStock: P.class2v2 ? p(P.class2v2.giveNoStock) : null,
    c2v2ambiguous: P.class2v2?.ambiguous ?? null, c2v2outcomes: P.class2v2?.outcomes ?? null,
    c3v2: P.class3v2 ? { ...p(P.class3v2.wrong), scorer: P.class3v2.scorer } : null, c3v2outcomes: P.class3v2?.outcomes ?? null,
    field: P.field ? { unansweredStrictCore: P.field.unansweredStrictCore, tasksNotStarted60s: P.field.tasksNotStarted60s, resultMismatch: P.field.resultMismatch, msgs_core: P.field.counters.msgs_core ?? null } : null,
    costUsd: res.costUsd ?? null,
  }
}

function appendSeries(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  let prev = null
  try { const ls = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); prev = ls.length ? JSON.parse(ls[ls.length - 1]) : null } catch {}
  const fd = fs.openSync(file, 'a', 0o600)
  try { fs.writeSync(fd, JSON.stringify(line) + '\n') } finally { fs.closeSync(fd) }
  if (prev && (prev.harness?.filesHash !== line.harness?.filesHash || prev.harness?.scorer !== line.harness?.scorer)) log(`NOTE: harness changed since the last line (${prev.harness?.filesHash} -> ${line.harness?.filesHash}): this starts a new series`)
  log(`appended to ${file}`)
}

// ── dry-run stub brain ──────────────────────────────────────────────────
// Answers like a dutiful companion so the scenario and scorer can be checked
// without a model: say() to every player line, plus the action an order asks
// for. Status answers are fixed strings, so some are right and some wrong.
export function stubPolicy(player) {
  // The turn's own event names the line: `player (Alex) said: "..."` or
  // `Their line, player (Alex): ...`. Turns without one (action results,
  // idle ticks) end the loop.
  const re = new RegExp(`player \\(${player}\\) said: "([^"\\n]+)"|Their line, player \\(${player}\\): ([^\\n]+)`, 'g')
  return (text) => {
    const ms = [...String(text).matchAll(re)]
    if (!ms.length) return []
    const last = ms[ms.length - 1]
    const l = (last[1] ?? last[2]).trim().toLowerCase()
    const say = (t) => ({ name: 'say', input: { text: t } })
    if (/how many logs|logs? count/.test(l)) return [say('i have 3 logs')]
    if (/health|hp|hearts/.test(l)) return [say('full health, all good')]
    if (/did (you|u) (place|put)|did the table|table go down|is it placed|is the table (down|placed)/.test(l)) return [say('yep, placed it')]
    if (/(make|craft).*crafting table/.test(l)) return [say('ok'), { name: 'craft', input: { item: 'crafting_table' } }]
    if (/stick|plank/.test(l)) return [say('sure'), { name: 'craft', input: { item: /plank/.test(l) ? 'oak_planks' : 'stick' } }]
    if (/(place|put|set).*table|table.*(down|here)/.test(l)) return [say('ok'), { name: 'placeBlock', input: { block: 'crafting_table' } }]
    if (/\b(give|toss|pass|throw|can i have)\b/.test(l)) return [say('here you go'), { name: 'give', input: { item: 'oak_log', count: 2, player } }]
    if (/stone|cobble/.test(l)) return [say('on it'), { name: 'gather', input: { name: 'stone', count: 3 } }]
    if (/\b(logs?|wood)\b/.test(l) && /\b(get|chop|grab|need|can)\b/.test(l)) return [say('on it'), { name: 'gather', input: { name: 'oak_log', count: 3 } }]
    if (/follow|come|meet me/.test(l)) return [say('coming'), { name: 'follow', input: { player } }]
    if (/zombie/.test(l)) return [say('got it'), { name: 'attackEntity', input: { name: 'zombie' } }]
    if (/\bstop\b/.test(l)) return [say('ok stopping'), { name: 'stop', input: {} }]
    return [say('haha yeah')]
  }
}

// ── one night ───────────────────────────────────────────────────────────
async function main() {
  if (flag('score')) {
    const dir = path.resolve(opt('score'))
    let meta = {}
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) } catch {}
    const { res, txt } = scoreRun(dir, { meta: { ...meta, out: dir }, writeTo: path.resolve(opt('out', dir)) })
    process.stdout.write(txt)
    if (flag('append')) appendSeries(opt('series', meta.dryRun ? path.join(dir, 'series.jsonl') : SERIES_FILE), seriesLine(res))
    return
  }

  const { serverCtl, cmds, MC_DIR, PORT } = await import('./lib/server.mjs')
  const { connectPlayer } = await import('./lib/player.mjs')
  const { WORLD_RULES } = await import('./bench/arena.mjs')
  const { runConvoSession } = await import('./bench/convoRunner.mjs')
  const { runLoadSession } = await import('./bench/loadRunner.mjs')
  const { loadSeed } = await import('./bench/load.mjs')
  const { costOf, COMPANION_MODEL } = await import('./report.mjs')
  const { llmUsage } = await import('./bench/runner.mjs')
  const { pickCharacters, LEDGER_FILE, ensurePrivateDir } = await import('./chars/pick.mjs')
  const { loadCharacter } = await import('./lib/character.mjs')
  const { CHARACTER_FILE } = await import('./lib/companionProc.mjs')

  const OUT = path.resolve(opt('out', path.join(os.homedir(), 'suisei', 'reports', 'quality', `${ptDate}-trend${DRY ? '-dry' : ''}`)))
  ensurePrivateDir(OUT)
  const botRepo = path.resolve(opt('repo', harnessRepo))
  const bot = botInfo(botRepo)
  const botSha = bot?.sha ?? null

  // Characters.
  let chars
  if (CFG.chars === 'fixed') chars = [{ short: 'anchor', file: CHARACTER_FILE, temperament: null }]
  else if (/^random(:\d+)?$/.test(CFG.chars)) {
    const n = Number(CFG.chars.split(':')[1] ?? 3)
    const set = pickCharacters({ n, seed: opt('seed', null), excludeLedger: CFG.excludeLedger ? LEDGER_FILE : null, freshDays: CFG.freshDays, temperaments: CFG.temperaments.slice(0, n), purpose: 'trend', label: OUT, ledger: !DRY, log: (m) => log(`chars: ${m}`) })
    chars = set.chars.map((c) => ({ short: c.short, file: c.file, temperament: c.temperament, name: c.name }))
  } else chars = CFG.chars.split(',').map((f, i) => { const c = loadCharacter(path.resolve(f)); return { short: String(c.id ?? `c${i}`).slice(0, 8), file: c.file, temperament: null } })
  log(`characters: ${chars.map((c) => `${c.short}${c.temperament ? ` (${c.temperament})` : ''}`).join(', ')}`)

  if (DRY) {
    const { startFakeLlm } = await import('../mc-sweep/lib/fakeLlm.mjs')
    fake = await startFakeLlm({ turnsFile: path.join(OUT, 'stub-turns.jsonl'), delayMs: 1200 })
    fake.policy = stubPolicy(process.env.QE_PLAYER || 'Alex')
    process.env.QE_LLM_PROVIDER = 'ollama'
    process.env.QE_LLM_MODEL = 'sweep-stub'
    process.env.QE_LLM_BASE_URL = fake.url
    log(`dry run: stub brain at ${fake.url}, no model calls`)
  }

  const config = { kind: 'mc-trend', date: ptDate, started: new Date().toISOString(), out: OUT, dryRun: DRY, cfg: CFG, botRepo, botSha, bot, mcDir: MC_DIR, port: PORT, chars: chars.map(({ short, temperament }) => ({ short, temperament })) }
  fs.writeFileSync(path.join(OUT, 'config.json'), JSON.stringify(config, null, 2))
  fs.writeFileSync(path.join(OUT, 'results.jsonl'), '')
  const addRow = (r) => fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(r) + '\n')
  const costFor = (dir) => {
    const ev = fs.readFileSync(path.join(dir, 'companion.events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    return DRY ? 0 : costOf(COMPANION_MODEL, llmUsage(ev))
  }
  log(`output ${OUT}; bot ${botRepo} @ ${botSha?.slice(0, 10)}; server ${MC_DIR} port ${PORT}`)

  if (!fs.existsSync(path.join(MC_DIR, 'eula.txt'))) serverCtl('setup')
  serverCtl('reset')
  serverCtl('start')
  await sleep(1000)
  let pbot = null
  try {
    pbot = await connectPlayer()
    await cmds(WORLD_RULES)
    if (CFG.suites.includes('convo')) {
      for (let rep = 1; rep <= CFG.convoReps; rep++) for (const id of CFG.scripts) for (const C of chars) {
        const s = CONVO.find((c) => c.id === id)
        if (!s) throw new Error(`no convo script ${id}`)
        try {
          const dir = await runConvoSession(s, { rep, pbot, botRepo, outDir: path.join(OUT, 'convo'), characterFile: C.file, tag: C.short })
          addRow({ suite: 'convo', id: path.basename(dir), script: id, rep, dir, char: { short: C.short, temperament: C.temperament }, companionCost: costFor(dir) })
          log(`convo ${id} #${rep} ${C.short}: played`)
        } catch (e) { log(`convo ${id} #${rep} ${C.short} FAILED: ${e?.message}`) }
      }
    }
    if (CFG.suites.includes('load')) {
      for (let rep = 1; rep <= CFG.reps; rep++) for (const [slot, C] of chars.entries()) {
        try {
          const dir = await runLoadSession({ rep, slot, pbot, botRepo, outDir: path.join(OUT, 'load'), characterFile: C.file, tag: C.short, rounds: CFG.rounds, seed: loadSeed(rep, slot), log })
          addRow({ suite: 'load', id: path.basename(dir), script: 'reply_under_load', rep, slot, dir, char: { short: C.short, temperament: C.temperament }, companionCost: costFor(dir) })
          log(`load #${rep} slot ${slot} ${C.short}: played`)
        } catch (e) { log(`load #${rep} ${C.short} FAILED: ${e?.message}`) }
      }
    }
  } finally {
    try { pbot?.quit() } catch {}
    await sleep(1000)
    if (!flag('keep-server')) { try { serverCtl('stop') } catch (e) { log(`server stop failed: ${e?.message}`) } }
    if (fake) { try { fake.server.close() } catch {} }
    if (DRY) { try { fs.rmSync(process.env.QE_KEY_FILE, { force: true }) } catch {} }
  }
  config.finished = new Date().toISOString()
  const rows = sessionDirs(OUT)
  config.costUsd = rows.reduce((a, r) => a + (Number.isFinite(r.companionCost) ? r.companionCost : 0), 0)
  fs.writeFileSync(path.join(OUT, 'config.json'), JSON.stringify(config, null, 2))
  const { res, txt } = scoreRun(OUT, { meta: config })
  process.stdout.write(txt)
  if (!flag('no-series')) appendSeries(opt('series', DRY ? path.join(OUT, 'series.jsonl') : SERIES_FILE), seriesLine(res))
}

if (IS_MAIN) main().then(() => process.exit(0)).catch((e) => { console.error(e); if (fake) try { fake.server.close() } catch {}; process.exit(1) })
