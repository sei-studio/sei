// scripts/quality-eval/stuck-walks/restore.mjs: put the ground of one trial
// back and prove it. The untouched box is copied once to a far strip of the
// same world, and copied back (block for block, no block updates) after each
// trial. The proof does not use that copy: the client's own view of the box is
// compared cell by cell with the map survey.mjs wrote from the clean world.
import { cmds, query, serverCtl } from '../lib/server.mjs'
import { readBox, diffBox, indexIn } from './worldMap.mjs'

export const FAR = 4096 // blocks east: where the clean copies live
export const TEST_RULES = [
  'gamerule max_block_modifications 4000000',
  'gamerule random_tick_speed 0',
  'gamerule advance_time false',
  'gamerule advance_weather false',
  'gamerule spawn_monsters false',
  'gamerule spawn_mobs false',
  'gamerule spawn_phantoms false',
  'gamerule spawn_wandering_traders false',
  'gamerule spawn_patrols false',
  'gamerule mob_griefing false',
  'gamerule immediate_respawn true',
  'gamerule respawn_radius 0',
  'difficulty normal',
  'time set 1000',
  'weather clear',
]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const chunks = (b, dx = 0) => `${b.x0 + dx} ${b.z0} ${b.x1 + dx} ${b.z1}`
const corner = (b, dx = 0) => [`${b.x0 + dx} ${b.y0} ${b.z0}`, `${b.x1 + dx} ${b.y1} ${b.z1}`]
const CLONE_ANSWER = /Successfully cloned (\d+)|No blocks were cloned|not loaded|Too many blocks|cannot overlap|Unknown or incomplete|Incorrect argument/

async function clone(b, fromDx, toDx) {
  const [a, c] = corner(b, fromDx)
  const out = await query(`clone ${a} ${c} ${b.x0 + toDx} ${b.y0} ${b.z0} strict replace`, { timeoutMs: 20000, expect: CLONE_ANSWER })
  if (!/Successfully cloned|No blocks were cloned/.test(out)) throw new Error(`clone failed: ${out.slice(0, 200) || 'no answer'}`)
}

export async function forceLoad(b, { tries = 60 } = {}) {
  for (const dx of [0, FAR]) {
    await cmds([`forceload add ${chunks(b, dx)}`])
    for (let i = 0; ; i++) {
      const out = await query(`execute if loaded ${b.x0 + dx} ${b.y0} ${b.z0} if loaded ${b.x1 + dx} ${b.y0} ${b.z1} if loaded ${b.x0 + dx} ${b.y0} ${b.z1} if loaded ${b.x1 + dx} ${b.y0} ${b.z0}`, { expect: /Test (passed|failed)/ })
      if (/passed/.test(out)) break
      if (!out) serverCtl('status').startsWith('running') || (() => { throw new Error('the server is gone') })()
      if (i > tries) throw new Error('forced chunks never loaded')
      await sleep(500)
    }
  }
}
export async function saveBox(b) { await forceLoad(b); await clone(b, 0, FAR) }
export async function releaseBoxes() { await cmds(['forceload remove all']) }

/** Copy the clean box back over the played one and clear what was left lying. */
export async function restoreBox(b) {
  await cmds(['kill @e[type=!player]'])
  await clone(b, FAR, 0)
  await cmds(['kill @e[type=!player]'])
}

/**
 * Compare the client's view of the box with the map of the clean world.
 * Waits for the copy to reach the client; returns the cells still different.
 */
export async function checkBox(bot, b, map, { timeoutMs = 15000 } = {}) {
  const t0 = Date.now()
  let bad = null
  while (Date.now() - t0 < timeoutMs) {
    const now = readBox(bot, b)
    if (now) {
      bad = diffBox(b, map.at, (x, y, z) => now[indexIn(b, x, y, z)])
      if (!bad.length) return bad
    }
    await sleep(400)
  }
  return bad ?? [{ unloaded: true }]
}
