// scripts/quality-eval/stuck-walks/restore.mjs: put the ground of one trial
// back and prove it. Every cell that is not what the map of the clean world
// (survey.mjs) says is set back to the exact block state, without block
// updates, until the client's own view of the box equals the map cell by cell.
// Nothing else is touched: copying whole boxes back made still water at the
// edge of the box start to run.
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cmds } from '../lib/server.mjs'
import { readBox, diffBox, indexIn } from './worldMap.mjs'

const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'package.json'))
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

/** The cells of the box that are not as the map says; [{unloaded}] before the client has the chunks. */
export function dirtOf(bot, b, map) {
  const now = readBox(bot, b)
  return now ? diffBox(b, map.at, (x, y, z) => now[indexIn(b, x, y, z)]) : [{ unloaded: true }]
}

/** `stone`, `oak_door[facing=south,half=lower]` ... for a state id. */
export function stateText(registry) {
  const Block = require('prismarine-block')(registry), memo = new Map()
  return (id) => {
    if (!memo.has(id)) {
      const b = Block.fromStateId(id, 0), p = Object.entries(b.getProperties())
      memo.set(id, b.name + (p.length ? `[${p.map(([k, v]) => `${k}=${v}`).join(',')}]` : ''))
    }
    return memo.get(id)
  }
}

/** One fill per run of equal states along x. cells: [{x,y,z,from}] where `from` is what belongs there. */
export function putBack(cells, text) {
  const s = [...cells].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x), out = []
  for (let i = 0; i < s.length;) {
    let j = i
    while (j + 1 < s.length && s[j + 1].y === s[i].y && s[j + 1].z === s[i].z && s[j + 1].x === s[j].x + 1 && s[j + 1].from === s[i].from) j++
    out.push(`fill ${s[i].x} ${s[i].y} ${s[i].z} ${s[j].x} ${s[j].y} ${s[j].z} ${text(s[i].from)} strict`)
    i = j + 1
  }
  return out
}

/** Set the box back to the map. Returns the cells still wrong after `timeoutMs` ([] = clean). */
export async function restoreBox(bot, b, map, text, { timeoutMs = 40000 } = {}) {
  const t0 = Date.now()
  let clean = 0, bad = []
  await cmds(['kill @e[type=!player]'])
  while (Date.now() - t0 < timeoutMs) {
    bad = dirtOf(bot, b, map)
    if (!bad.length) { if (++clean === 2) { await cmds(['kill @e[type=!player]']); return bad } await sleep(600); continue }
    clean = 0
    if (!bad[0].unloaded) await cmds(putBack(bad, text), 2)
    await sleep(500)
  }
  return bad.length ? bad : [{ unsettled: true }]
}
