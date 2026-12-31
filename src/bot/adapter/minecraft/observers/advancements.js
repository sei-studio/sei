// src/bot/adapter/minecraft/observers/advancements.js
//
// The game's own message about somebody's advancement (T904): "Kai has made
// the advancement [Diamonds!]". It goes to everybody in the world, near or
// far, once per player and world. The proof is the CODE in it (a translation
// key), never the words: they are in the language of whoever reads them.
//
// 1.12 and later: `chat.type.advancement.task|goal|challenge` with the player
// and the bracketed title. Before that: `chat.type.achievement`.

const SAID = /^chat\.type\.(?:advancement\.(?:task|goal|challenge)|achievement)$/
const TITLE = /^(?:advancements\.(.+)\.title|(achievement\.\w+))$/

/** What each code is in the quest book (shared/quests). Every other advancement is only told to the companion. */
const DEEDS = {
  'adventure.sleep_in_bed': 'sleep',
  'story.iron_tools': 'iron_pick',
  'husbandry.tame_an_animal': 'tame',
  'story.mine_diamond': 'diamond',
  'story.enter_the_nether': 'nether',
  'story.enter_the_end': 'end',
  'end.kill_dragon': 'dragon',
  'end.elytra': 'wings',
  'achievement.diamonds': 'diamond',
  'achievement.portal': 'nether',
  'achievement.theEnd': 'end',
  'achievement.theEnd2': 'dragon',
}

/** The raw component: mineflayer wraps it, and leaves parts out. */
const raw = (m) => (m && typeof m === 'object' && m.json !== undefined ? m.json : m)

function* parts(c, depth = 0) {
  if (c == null || depth > 8) return
  yield c
  if (typeof c !== 'object') return
  for (const list of [c.with, c.extra, Array.isArray(c) ? c : null]) {
    if (Array.isArray(list)) for (const x of list) yield* parts(raw(x), depth + 1)
  }
}
const flat = (c) => [...parts(c)].map((x) => (typeof x === 'string' ? x : typeof x?.text === 'string' ? x.text : typeof x?.[''] === 'string' ? x[''] : '')).join('').trim()

/** The login of the player it is about. A team or a rank around it is not part of the name. */
function nameOf(c, players) {
  const known = (n) => typeof n === 'string' && /^\S{1,32}$/.test(n) && n
  for (const x of parts(c)) {
    const said = known(x?.insertion) || known(/^\/(?:tell|msg|w) (\S+)/.exec(x?.clickEvent?.value ?? x?.click_event?.command ?? '')?.[1])
    if (said) return said
  }
  const text = flat(c)
  if (known(text)) return text
  return text.split(/\s+/).find((w) => players && Object.hasOwn(players, w)) ?? null
}

/**
 * @param {any} jsonMsg  the message as mineflayer hands it to `messagestr`
 * @param {Record<string, any>} [players]  bot.players
 * @returns {{ who: string, code: string | null, deed: string | null, title: string | null } | null}
 *   `title` in English, null when the server sent its own.
 */
export function parseAdvancement(jsonMsg, players) {
  const m = raw(jsonMsg)
  if (typeof m?.translate !== 'string' || !SAID.test(m.translate) || !Array.isArray(m.with)) return null
  const who = nameOf(raw(m.with[0]), players)
  if (!who) return null
  let code = null
  for (const x of parts(raw(m.with[1]))) {
    const hit = TITLE.exec(typeof x?.translate === 'string' ? x.translate : '')
    if (hit) { code = hit[1] ?? hit[2]; break }
  }
  let title = null
  try {
    const said = jsonMsg?.with?.[1]
    title = (typeof said?.toString === 'function' && said.toString !== Object.prototype.toString ? String(said) : flat(raw(said))).replace(/^\s*\[|\]\s*$/g, '').trim() || null
  } catch { /* the code is enough */ }
  return { who, code, deed: code && Object.hasOwn(DEEDS, code) ? DEEDS[code] : null, title }
}
