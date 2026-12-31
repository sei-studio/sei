// src/bot/adapter/minecraft/observers/deeds.js
//
// What the player did in a Minecraft world, for the quest book (T904). The
// game says it (observers/advancements.js) or the body sees it: a diamond
// picked up, an iron pickaxe in the hand, wings on the back. The model is not
// asked and does not hear about it from here. Main decides whether it was the
// player and what it counts for (src/main/quests); this only says who did what
// and who else is here. Nothing is sent about the companions.
//
//   {type:'deed', game:'minecraft', deed, by, people, how:'said'|'seen', creative?}
//   {type:'deed', game:'minecraft', deed:'alone', by}   the only person here
import { parseAdvancement } from './advancements.js'
import { droppedItemName } from './entities.js'

/** The same thing again within this time is one thing. */
const AGAIN_MS = 30_000
/** The list of players comes in pieces when she joins. */
export const SETTLE_MS = 5_000
const MOST_PEOPLE = 20
const CREATIVE = 1, SPECTATOR = 3

const lower = (n) => String(n ?? '').toLowerCase()

/** Everybody in the world who is no companion. */
export function peopleHere(bot, companions) {
  const not = new Set([bot?.username, ...(Array.isArray(companions) ? companions : [])].filter(Boolean).map(lower))
  return Object.keys(bot?.players ?? {}).filter((n) => !not.has(lower(n))).slice(0, MOST_PEOPLE)
}

export function watchDeeds(bot, config, post) {
  if (!bot || typeof bot.on !== 'function' || typeof post !== 'function') return
  const said = new Map()
  const alone = new Set()
  /** Items she threw down herself: picking one up is no find. */
  const hers = new Set()
  let settle = null

  const tell = (deed, by, how) => {
    if (!deed || !by || lower(by) === lower(bot.username)) return
    const people = peopleHere(bot, config?._seiCompanions)
    if (!people.some((n) => lower(n) === lower(by))) return
    const key = `${deed} ${lower(by)} ${how}`, now = Date.now()
    if (now - (said.get(key) ?? 0) < AGAIN_MS) return
    said.set(key, now)
    const mode = bot.players?.[by]?.gamemode
    post({ type: 'deed', game: 'minecraft', deed, by, people, how, ...(mode === CREATIVE || mode === SPECTATOR ? { creative: true } : {}) })
  }
  const safe = (fn) => (...a) => { try { fn(...a) } catch { /* never into the event loop */ } }

  bot.on('messagestr', safe((_text, position, jsonMsg) => {
    // A player's own line can never look like it: those come as 'chat'.
    if (position === 'chat') return
    const a = parseAdvancement(jsonMsg, bot.players)
    if (a) tell(a.deed, a.who, 'said')
  }))
  bot.on('entitySpawn', safe((e) => {
    const at = e?.position, me = bot.entity?.position
    if (!at || !me || !(e.name === 'item' || e.name === 'item_stack')) return
    if (Math.hypot(at.x - me.x, at.z - me.z) > 0.8 || at.y - me.y < 0.8 || at.y - me.y > 1.8) return
    hers.add(e.id)
    if (hers.size > 64) hers.delete(hers.values().next().value)
  }))
  bot.on('playerCollect', safe((collector, item) => {
    if (!collector?.username || droppedItemName(item)?.name !== 'diamond') return
    // Handed over by her or by somebody else (itemSources.js knows who threw it).
    if (hers.has(item.id) || bot._seiItemSources?.tags?.get?.(item.id)?.toss) return
    tell('diamond', collector.username, 'seen')
  }))
  bot.on('entityEquip', safe((e) => {
    if (!e?.username) return
    const has = (name) => e.heldItem?.name === name || (Array.isArray(e.equipment) && e.equipment.some((i) => i?.name === name))
    if (has('iron_pickaxe')) tell('iron_pick', e.username, 'seen')
    if (Array.isArray(e.equipment) && e.equipment.slice(1).some((i) => i?.name === 'elytra')) tell('wings', e.username, 'seen')
  }))
  const look = safe(() => {
    settle = null
    const people = peopleHere(bot, config?._seiCompanions)
    if (people.length !== 1 || alone.has(people[0])) return
    alone.add(people[0])
    post({ type: 'deed', game: 'minecraft', deed: 'alone', by: people[0] })
  })
  const later = () => {
    if (settle) clearTimeout(settle)
    settle = setTimeout(look, SETTLE_MS)
    settle.unref?.()
  }
  bot.on('playerJoined', later)
  bot.on('playerLeft', later)
  bot.on('end', () => { if (settle) clearTimeout(settle); settle = null })
}
