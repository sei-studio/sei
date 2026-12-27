#!/usr/bin/env node
/**
 * One command for every version of the needless-concern work (T812).
 *
 *   node scripts/call-conduct/arm.mjs <arm,arm,... | all> [app | ingame | both]
 *
 * All arms go through THIS checkout's probe, scenes and grader. An arm that is
 * another commit runs from a checkout of it: one that is already there, or a
 * new detached worktree next to this one. Every other knob is an environment
 * variable (README.md), so PROBE_STUB=1 is a free dry run and an OpenRouter
 * model works for all of them.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, realpathSync, symlinkSync } from 'node:fs'
import path from 'node:path'

const ARMS = {
  dev: { commit: '36df1a12', what: 'dev, the one merged into this branch last' },
  gate: { commit: '630ee37d', what: 'the hang-up check only (fix/no-needless-concern-hangups)' },
  b: { commit: '3f8e594c', what: "the check on the player's line only (fix/concern-second-opinion)" },
  c: { commit: 'f72a5f0d', what: 'no hour, clock() tool, wide self-harm sentence (fix/concern-triggers)' },
  combined: { what: 'this checkout: hang-up check, check on the line, hour only when needed, goodbye cue' },
  'combined-nocue': { what: 'combined without the goodbye cue', arm: 'nocue' },
  'combined-wide': { what: "combined with C's wide self-harm sentence", arm: 'wide' },
}
/** Attempt A's prompt designs (arms.ts), left out of "all". */
const A = { commit: 'f3b62109', what: 'the prompt design of that letter (fix/no-needless-concern)' }
const EXTRA = Object.fromEntries(['a', 'b', 'd', 'e', 'f'].map((l) => [`a-${l}`, { ...A, arm: l }]))
const armOf = (n) => ARMS[n] ?? EXTRA[n]
const [which, surface = 'both'] = process.argv.slice(2)
const names = which === 'all' ? Object.keys(ARMS) : (which ?? '').split(',').filter(Boolean)
const surfaces = { app: ['app'], ingame: ['ingame'], both: ['app', 'ingame'] }[surface]
if (!names.length || !surfaces || names.some((n) => !armOf(n))) {
  console.error(`usage: arm.mjs <arm,... | all> [app | ingame | both]\n${Object.entries({ ...ARMS, 'a-a ... a-f': A }).map(([n, a]) => `  ${n.padEnd(14)} ${a.what}`).join('\n')}`)
  process.exit(1)
}

const here = path.join(import.meta.dirname, '../..')
const git = (...args) => execFileSync('git', ['-C', here, ...args], { encoding: 'utf8' }).trim()

/** A checkout of that commit with nothing changed in src/. */
function treeOf(name, commit) {
  const full = git('rev-parse', `${commit}^{commit}`)
  const trees = git('worktree', 'list', '--porcelain').split('\n\n').map((t) => ({ dir: /^worktree (.*)$/m.exec(t)?.[1], head: /^HEAD (.*)$/m.exec(t)?.[1], loose: /^detached$/m.test(t) }))
  // Detached ones only: a checkout on a branch is somebody's work and moves.
  const found = trees.slice(1).find((t) => t.loose && t.head === full && existsSync(path.join(t.dir, 'node_modules')) && !execFileSync('git', ['-C', t.dir, 'status', '--porcelain', '--', 'src'], { encoding: 'utf8' }).trim())
  if (found) return found.dir
  const dir = path.join(here, '..', `sei-arm-${name}`)
  git('worktree', 'add', '--detach', dir, full)
  symlinkSync(realpathSync(path.join(here, 'node_modules')), path.join(dir, 'node_modules'))
  return dir
}

let failed = 0
for (const name of names) {
  const a = armOf(name)
  const tree = a.commit ? treeOf(name, a.commit) : ''
  for (const s of surfaces) {
    console.log(`\n=== ${name}, ${s}: ${a.what}${tree ? ` (${tree})` : ''}`)
    const env = { ...process.env, PROBE_NAME: name, PROBE_SURFACE: s, PROBE_ARM: a.arm ?? 'src', PROBE_TREE: tree }
    const r = spawnSync('npx', ['vitest', 'run', '--config', path.join(here, 'scripts/call-conduct/probe.config.mts')], { cwd: here, env, stdio: 'inherit' })
    if (r.status !== 0) failed++
  }
}
process.exit(failed ? 1 : 0)
