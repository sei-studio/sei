// scripts/quality-eval/lib/truth.mjs: server truth for status questions
// ("how many logs", "how much HP", "did you place it"), read at the moment a
// question is asked and again when her first reply reaches chat. The trend
// scorer (lib/trendScore.mjs) checks her answer against these values.
//
//   logs    logs in her bag: /clear <bot> #minecraft:logs 0
//   hp      her health: /data get entity <bot> Health
//   placed  { blocks: crafting tables standing in the arena (the player's
//           chunk view of the server), bag: crafting tables in her bag }
import { query, itemCount } from './server.mjs'
import { countBlocks } from './player.mjs'
import { A, arenaBox } from '../bench/arena.mjs'

export const STATUS_KINDS = ['logs', 'hp', 'placed']

/** Parse the server's answer to `clear <p> <item> 0`. */
export function parseClearCount(out) {
  const m = /Found (\d+) matching item/.exec(out || '')
  if (m) return Number(m[1])
  if (/No items were found/.test(out || '')) return 0
  return null
}

/** Parse the server's answer to `data get entity <p> Health`. */
export function parseHealth(out) {
  const m = /has the following entity data: ([\d.]+)f?/.exec(out || '')
  return m ? Number(m[1]) : null
}

/**
 * One truth reading. Never throws: a failed read is null, and the scorer
 * treats a question without truth as unscored, not as wrong.
 */
export async function readTruth(kind, { bot, pbot }) {
  try {
    if (kind === 'logs') {
      const out = await query(`clear ${bot} #minecraft:logs 0`, { expect: /Found \d+ matching|No items were found|No player was found|Unknown/ })
      return parseClearCount(out)
    }
    if (kind === 'hp') {
      const out = await query(`data get entity ${bot} Health`, { expect: /entity data|No entity was found|Found no elements/ })
      return parseHealth(out)
    }
    if (kind === 'placed') {
      const blocks = countBlocks(pbot, arenaBox(A.floor - 2, A.floor + 10), (n) => n === 'crafting_table')
      const bag = await itemCount(bot, 'crafting_table')
      return { blocks, bag }
    }
  } catch {}
  return null
}

/**
 * Record a truth reading as a player event:
 * { kind: 'truth', unit, status, phase: 'base' | 'q' | 'a', value }.
 */
export async function recordTruth(rec, { unit, status, phase }, ctx) {
  const value = await readTruth(status, ctx)
  rec({ kind: 'truth', unit, status, phase, value })
  return value
}
