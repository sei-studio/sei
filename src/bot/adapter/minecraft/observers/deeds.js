// src/bot/adapter/minecraft/observers/deeds.js
//
// What the player did in a Minecraft world, for the quest book (T904). The
// game says it (observers/advancements.js) or the body sees it: a diamond
// picked up, an iron pickaxe in the hand, wings on the back. The model is not
// asked and does not hear about it from here. Main decides whether it was the
// player and what it counts for (src/main/quests); this only says who did what
// and who else is here. Nothing is sent about the companions.
//
//   {type:'deed', game:'minecraft', deed, by, people, how:'said'|'seen', creative?, since, joined?}
//   {type:'deed', game:'minecraft', deed:'alone', by, since, joined?}   the only person here
//   since: when she came into this world. joined: another companion is here too
import { parseAdvancement } from './advancements.js'
import { droppedItemName } from './entities.js'
import { tossSourceAt } from './itemSources.js'

/** The same thing again within this time is one thing. */
const AGAIN_MS = 30_000
/** The list of players comes in pieces when she joins. */
export const SETTLE_MS = 5_000
const MOST_PEOPLE = 20
const CREATIVE = 1, SPECTATOR = 3

/** 'Item' is what it is called up to 1.10. */
const isItem = (e) => ['item', 'item_stack', 'Item'].includes(e?.name)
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
  /** Items that she or somebody else threw down: picking one up is no find. */
  const thrown = new Set()
  let settle = null
  const since = Date.now()
  const sitting = () => {
    const here = Object.keys(bot.players ?? {}).map(lower).filter((n) => n !== lower(bot.username))
    return { since, ...((config?._seiCompanions ?? []).some((c) => here.includes(lower(c))) ? { joined: true } : {}) }
  }

  const tell = (deed, by, how) => {
    if (!deed || !by || lower(by) === lower(bot.username)) return
    const people = peopleHere(bot, config?._seiCompanions)
    if (!people.some((n) => lower(n) === lower(by))) return
    const mode = bot.players?.[by]?.gamemode
    const creative = mode === CREATIVE || mode === SPECTATOR
    const key = `${deed} ${lower(by)} ${how} ${creative}`, now = Date.now()
    if (now - (said.get(key) ?? 0) < AGAIN_MS) return
    said.set(key, now)
    post({ type: 'deed', game: 'minecraft', deed, by, people, how, ...(creative ? { creative: true } : {}), ...sitting() })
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
    if (!at || !me || !isItem(e)) return
    const up = at.y - me.y, hers = Math.hypot(at.x - me.x, at.z - me.z) <= 0.8 && up >= 0.8 && up <= 1.8
    if (!hers && !tossSourceAt(bot, at)) return
    thrown.add(e.id)
    if (thrown.size > 64) thrown.delete(thrown.values().next().value)
  }))
  bot.on('playerCollect', safe((collector, item) => {
    if (!collector?.username || !isItem(item) || thrown.has(item.id)) return
    // Up to 1.10 mineflayer does not find it in the metadata; there it lies as {blockId}.
    const id = Object.values(item.metadata ?? {}).find((v) => v?.blockId > 0)?.blockId
    if ((droppedItemName(item)?.name ?? bot.registry?.items?.[id]?.name) !== 'diamond') return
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
    post({ type: 'deed', game: 'minecraft', deed: 'alone', by: people[0], ...sitting() })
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
