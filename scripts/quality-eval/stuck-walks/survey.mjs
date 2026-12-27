#!/usr/bin/env node
// scripts/quality-eval/stuck-walks/survey.mjs: generate the ground a test world
// needs, keep it as the pristine snapshot, and write its map (worldMap.mjs).
//   QE_MC_DIR=.. QE_MC_PORT=.. QE_MC_SEED=.. node survey.mjs --box x0,y0,z0,x1,y1,z1 --out map.bin
// Two passes: walk the box once so every chunk exists and is saved, then start
// again from that snapshot and read it.
import { spawnSync } from 'node:child_process'
import { serverCtl, cmds, query, MC_DIR } from '../lib/server.mjs'
import { connectPlayer } from '../lib/player.mjs'
import { readBox, writeMap, sizeOf, indexIn } from './worldMap.mjs'
import { TEST_RULES } from './restore.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d }
const [x0, y0, z0, x1, y1, z1] = opt('box', '').split(',').map(Number)
const box = { x0, y0, z0, x1, y1, z1 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function tour(bot, visit) {
  for (let x = x0; x <= x1; x += 48) for (let z = z0; z <= z1; z += 48) {
    const tile = { x0: x, x1: Math.min(x1, x + 47), y0, y1, z0: z, z1: Math.min(z1, z + 47) }
    await cmds([`tp ${bot.username} ${x + 24} 150 ${z + 24}`])
    const t0 = Date.now()
    let got = null
    while (Date.now() - t0 < 60000 && !(got = readBox(bot, tile))) await sleep(500)
    if (!got) throw new Error(`chunks near ${x},${z} never came`)
    if (visit) { visit(tile, got); continue }
    // Fresh ground is still moving: water runs out of new springs. Stay until
    // nothing has changed for 8 s, or the clean copy is not what a trial meets.
    for (let same = Date.now(), end = Date.now() + 90000; Date.now() - same < 8000 && Date.now() < end;) {
      await sleep(1000)
      const now = readBox(bot, tile)
      if (!now || Buffer.compare(Buffer.from(now.buffer), Buffer.from(got.buffer))) { got = now ?? got; same = Date.now() }
    }
  }
}
async function pass(visit) {
  serverCtl('start')
  let bot
  try {
    bot = await connectPlayer()
    await cmds([...TEST_RULES, `gamemode spectator ${bot.username}`])
    await tour(bot, visit)
    if (!visit) { await sleep(3000); await cmds(['save-all flush']); await sleep(3000) }
  } finally { try { bot?.quit() } catch {} ; await sleep(500); serverCtl('stop') }
}

serverCtl('reset')
await pass(null)
spawnSync('rm', ['-rf', 'world.pristine'], { cwd: MC_DIR })
spawnSync('cp', ['-a', 'world', 'world.pristine'], { cwd: MC_DIR })
const states = new Uint16Array(sizeOf(box))
let again = 0
serverCtl('reset')
await pass((t, got) => { let i = 0; for (let y = t.y0; y <= t.y1; y++) for (let z = t.z0; z <= t.z1; z++) for (let x = t.x0; x <= t.x1; x++) states[indexIn(box, x, y, z)] = got[i++] })
serverCtl('reset')
await pass((t, got) => { let i = 0; for (let y = t.y0; y <= t.y1; y++) for (let z = t.z0; z <= t.z1; z++) for (let x = t.x0; x <= t.x1; x++) if (states[indexIn(box, x, y, z)] !== got[i++]) again++ })
writeMap(opt('out'), { box, states, seed: process.env.QE_MC_SEED, version: process.env.QE_MC_VERSION || '1.21.11' })
console.log(JSON.stringify({ box, cells: states.length, differOnSecondRead: again }))
process.exit(0)
