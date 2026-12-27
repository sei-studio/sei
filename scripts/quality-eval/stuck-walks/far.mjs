#!/usr/bin/env node
// scripts/quality-eval/stuck-walks/far.mjs: make the far strip where the clean
// copies go (restore.mjs) part of the pristine snapshot, so no trial has to
// wait for new chunks. Run once per world, after survey.mjs.
//   node far.mjs --map map-s1.bin
import { spawnSync } from 'node:child_process'
import { serverCtl, cmds, query, MC_DIR } from '../lib/server.mjs'
import { loadMap } from './worldMap.mjs'
import { TEST_RULES, FAR, forceLoad, releaseBoxes } from './restore.mjs'

const { box: b } = loadMap(process.argv[process.argv.indexOf('--map') + 1])
serverCtl('reset'); serverCtl('start')
try {
  await cmds(TEST_RULES)
  for (let x = b.x0; x <= b.x1; x += 48) { // 3 chunks wide at a time
    await forceLoad({ ...b, x0: x, x1: Math.min(b.x1, x + 47) }, { tries: 400 })
    await releaseBoxes()
  }
  await cmds(['save-all flush'])
  await query('time query gametime', { timeoutMs: 60000, expect: /The time is/ })
} finally { serverCtl('stop') }
spawnSync('rm', ['-rf', 'world.pristine'], { cwd: MC_DIR })
spawnSync('cp', ['-a', 'world', 'world.pristine'], { cwd: MC_DIR })
console.log(`far strip at x+${FAR} saved`)
process.exit(0)
