// src/bot/adapter/stardew/observers/snapshot.js — turns the mod's observation
// JSON (native/stardew-mod/PROTOCOL.md "Observation") into the line-oriented
// text the brain seeds each turn with. Same shape as the Minecraft composer:
// world tag, position, vitals, inventory, what is around, entities with #N
// handles, follow state, owner line, in_flight, last_action_result. Budget
// about 1.2k tokens; every list is already capped by the mod.

import { getInFlightLineForSnapshot } from '../../../brain/inflight.js'
import { modHoldsFollow, modHasChores, modReachesAnywhere } from '../modVersion.js'
import { isHomeMap, mapWords, playerMapOf } from '../errand.js'
import { TILE_LEGEND, VILLAGER_NOTE, ASKED_ALONG_NOTE, OUT_WITH_NOTE } from '../prompts.js'

const MAX_INV = 20
/** The companion's bag (SeiBody: Shadow.MaxItems). */
export const BAG_SLOTS = 36

function n(v, d = 0) { return Number.isFinite(Number(v)) ? Number(v) : d }

function fmtItems(items) {
  const rows = Array.isArray(items) ? items : []
  const parts = rows.slice(0, MAX_INV).map((it) => {
    const tag = it.kind === 'tool' || it.kind === 'weapon' || it.kind === 'rod' || it.kind === 'scythe' ? '' : ''
    const count = n(it.count, 1) > 1 ? ` x${n(it.count)}` : ''
    const up = n(it.upgrade) > 0 ? `+${n(it.upgrade)}` : ''
    return `${it.name}${up}${count}${tag}`
  })
  if (rows.length > MAX_INV) parts.push(`+${rows.length - MAX_INV} more`)
  return parts.length ? parts.join(', ') : '(empty)'
}

/**
 * A tile as the snapshot prints it: in square brackets, the form the
 * Targets rule says is for tool calls only (T724, 261219). The 261219 Stardew
 * neutral test heard coordinates read aloud in 27% of sessions ("cauliflower
 * is ready at 59,21"): every listed thing carried a bare @x,y and nothing
 * else she could say about where it was.
 */
export function tile(x, y) { return `[${n(x)},${n(y)}]` }

/**
 * Where a tile is from her, in words she can say: "next to you", "just
 * north-east of you", "west of you", "far south of you". Tiles grow east (x)
 * and south (y). '' when either side is unknown.
 */
export function placeWords(x, y, from) {
  if (!from || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y)) || !Number.isFinite(Number(from.x)) || !Number.isFinite(Number(from.y))) return ''
  const dx = Number(x) - Number(from.x)
  const dy = Number(y) - Number(from.y)
  const d = Math.max(Math.abs(dx), Math.abs(dy))
  if (d <= 1) return 'next to you'
  const ns = dy < 0 ? 'north' : 'south'
  const ew = dx < 0 ? 'west' : 'east'
  let dir
  if (Math.abs(dx) > 2 * Math.abs(dy)) dir = ew
  else if (Math.abs(dy) > 2 * Math.abs(dx)) dir = ns
  else dir = `${ns}-${ew}`
  if (d <= 4) return `just ${dir} of you`
  if (d <= 15) return `${dir} of you`
  return `far ${dir} of you`
}

/** "(just east of you) [61,20]": the words, then the tile for tools. */
function at(x, y, from) {
  const words = placeWords(x, y, from)
  return `${words ? `(${words}) ` : ''}${tile(x, y)}`
}

function tileList(rows, render, max = 8) {
  const list = Array.isArray(rows) ? rows.slice(0, max) : []
  return list.map(render).join('; ')
}

/**
 * The follow_target value. Since mod 0.1.2 a commanded trip to another map
 * puts following ON HOLD (`followHold` = the map the player was on) instead
 * of ending it, and sleep keeps it, so the model must be told it still
 * stands: the 260924 playtest lost "follow me" for the rest of the session
 * because the old mod cleared it and the snapshot then said "(none)".
 * `holdAware` is true only for a mod that does this (modVersion.js); an older
 * mod gets the bare name, as before.
 */
export function followLine(obs, holdAware = false) {
  const who = obs?.follow
  if (!who) return '(none)'
  if (!holdAware) return who
  if (obs.sleeping) return `${who} (resumes when you wake up)`
  if (obs.followHold) return `${who} (on hold while they stay in ${obs.followHold}; picks up again when they leave it or come to you. unfollow to stop)`
  return who
}

/** Inventory kinds (mod Snapshot.ItemKind) that ship() with no item sends. */
const PRODUCE_KINDS = new Set(['crop', 'fish', 'forage'])

/**
 * The farm's work right now, as short phrases (mod 0.1.3 hints how to do it
 * in one call). Pure; reads the whole-farm counts, the nearby machines and
 * the companion's own bag. Empty when there is nothing to do.
 *
 * Why: the 8-tile scan said "0 dry" while the whole-farm line said 12, and
 * water() only reached 20 tiles, so the idle tick's "water what is dry" had
 * nothing to act on. The Minecraft heartbeat gets its next job from the
 * frontier; the daily chores are Stardew's equivalent and change every day.
 *
 * @param {object|null} obs
 * `away` (T724): she is out with the player off the farm, so the line names
 * the work without the scope "farm" hint that sends her home alone.
 * @param {{ modVersion?: string|null, away?: boolean }} [opts]
 * @returns {string[]}
 */
export function farmChores(obs, { modVersion = null, away = false } = {}) {
  if (!obs || typeof obs !== 'object') return []
  const chores = modHasChores(modVersion)
  const out = []
  const fm = obs.farm && typeof obs.farm === 'object' ? obs.farm : null
  if (fm) {
    const dry = n(fm.dryCrops)
    const ready = n(fm.readyCrops)
    // An older mod's water() / harvest() reach 20 tiles from the body, so the
    // whole-farm count says so rather than promising one call covers it.
    if (dry > 0) out.push(`${dry} dry crop${dry === 1 ? '' : 's'} on the farm${away ? '' : chores ? ' (water scope "farm")' : ' (water() covers those within 20 tiles of you)'}`)
    if (ready > 0) out.push(`${ready} crop${ready === 1 ? '' : 's'} ready to harvest on the farm${away ? '' : chores ? ' (harvest scope "farm")' : ' (harvest() covers those within 20 tiles of you)'}`)
    // Crops out of season die on the first night of the new one and stay in
    // the ground as dead plants: nothing grows there until they are cut.
    // Before mod 0.1.4 no verb clears them (harvest answered "not ready yet").
    const dead = n(fm.deadCrops)
    if (dead > 0) out.push(`${dead} dead crop${dead === 1 ? '' : 's'} on the farm${modReachesAnywhere(modVersion) ? ' (harvest scope "farm" clears them)' : ' (they will not grow back and you cannot clear them; the player cuts them with a scythe)'}`)
  }
  const machines = Array.isArray(obs.tiles?.machines) ? obs.tiles.machines.filter((m) => m?.ready) : []
  if (machines.length) out.push(`${machines.map((m) => `${m.handle} ${m.name}`).slice(0, 3).join(', ')} ready to empty (harvest with its #N)`)
  if (chores) {
    const produce = new Map()
    for (const it of Array.isArray(obs.inventory) ? obs.inventory : []) {
      if (it && PRODUCE_KINDS.has(it.kind)) produce.set(it.name, (produce.get(it.name) ?? 0) + n(it.count, 1))
    }
    if (produce.size) {
      const list = [...produce].slice(0, 4).map(([name, c]) => (c > 1 ? `${name} x${c}` : name)).join(', ')
      out.push(`${list}${produce.size > 4 ? ` +${produce.size - 4} more` : ''} in your bag to ${away ? 'ship once you are back, or give' : 'ship or give'} (unless the player wants it kept)`)
    }
  } else {
    // An older mod has no refill mid-round: an empty can blocks the chore.
    const can = obs.wateringCan
    if (can && n(can.left) === 0 && fm && n(fm.dryCrops) > 0) {
      const w = obs.tiles?.water
      out.push(`the watering can is empty (water() a water tile to refill${w ? `, nearest ${tile(w.x, w.y)}` : ''})`)
    }
  }
  return out
}

/** The active menu's type name (mod `host.menu`) as a few plain words. */
const MENU_WORDS = {
  ShopMenu: 'shopping',
  LetterViewerMenu: 'reading a letter',
  DialogueBox: 'in a conversation',
  GameMenu: 'in their inventory or menu',
  ItemGrabMenu: 'looking in a chest',
  CraftingPage: 'crafting',
  ShippingMenu: 'looking at the day\'s earnings',
  LevelUpMenu: 'picking a level-up',
  PurchaseAnimalsMenu: 'buying animals',
  CarpenterMenu: 'planning a building',
  AnimalQueryMenu: 'looking at an animal',
  QuestLog: 'reading the quest log',
  Billboard: 'reading the town board',
  MuseumMenu: 'at the museum',
  JunimoNoteMenu: 'looking at the bundles',
  ChooseFromListMenu: 'in a menu',
  NamingMenu: 'naming something',
  TitleMenu: 'at the title screen',
}

/**
 * What the player is doing right now (mod 0.1.3 `host.holding` / `menu` /
 * `inEvent`), for the host line. '' when the mod reported none of it.
 */
export function hostActivity(host) {
  if (!host || typeof host !== 'object') return ''
  const parts = []
  if (host.inEvent) parts.push('busy: watching a cutscene')
  else if (host.menu) parts.push(`busy: ${MENU_WORDS[host.menu] ?? 'in a menu'}`)
  if (host.holding) parts.push(`holding ${host.holding}`)
  return parts.join(', ')
}

/** The mod's `tomorrow` forecast id (1.6 weather ids) as a word, or null. */
export function forecastWord(id) {
  const k = String(id ?? '').trim().toLowerCase()
  if (!k) return null
  const map = { sun: 'sunny', rain: 'rain', storm: 'storm', wind: 'windy', snow: 'snow', festival: 'festival day', wedding: 'a wedding', greenrain: 'green rain' }
  return map[k] ?? null
}

/**
 * The festivals that replace a map for the day (Stardew Valley Wiki,
 * "Festivals"): the player walks in during the hours, the clock stops, and
 * they come out late at night. `late` is when they are back.
 */
export const FESTIVALS = {
  'spring 13': { name: 'the Egg Festival', where: 'Town', hours: '9 AM to 2 PM', back: '10 PM' },
  'spring 24': { name: 'the Flower Dance', where: 'the Forest', hours: '9 AM to 2 PM', back: '10 PM' },
  'summer 11': { name: 'the Luau', where: 'the Beach', hours: '9 AM to 2 PM', back: '10 PM' },
  'summer 28': { name: 'the Dance of the Moonlight Jellies', where: 'the Beach', hours: '10 PM to midnight', back: 'midnight' },
  'fall 16': { name: 'the Stardew Valley Fair', where: 'Town', hours: '9 AM to 3 PM', back: '10 PM' },
  'fall 27': { name: "Spirit's Eve", where: 'Town', hours: '10 PM to 11:50 PM', back: 'midnight' },
  'winter 8': { name: 'the Festival of Ice', where: 'the Forest', hours: '9 AM to 2 PM', back: '10 PM' },
  'winter 25': { name: 'the Feast of the Winter Star', where: 'Town', hours: '9 AM to 2 PM', back: '10 PM' },
}
const NEXT_SEASON = { spring: 'summer', summer: 'fall', fall: 'winter', winter: 'spring' }

/**
 * What today's date means for the plan, or '' on an ordinary day: a festival
 * (the companion cannot go in, and the player's day ends inside it) or the
 * last day of a season (crops die overnight). Pure; read from the date only,
 * so it holds for every mod version.
 */
export function calendarNote(obs) {
  const season = String(obs?.season ?? '').toLowerCase()
  const day = n(obs?.day)
  if (!season || !day) return ''
  const f = FESTIVALS[`${season} ${day}`]
  if (f) {
    return `${f.name} is today in ${f.where}, ${f.hours}. Most shops are closed. The festival is the player's: the game keeps companions outside, so if they ask you along, tell them you will wait outside or keep the farm going. They are back on the farm at ${f.back} with the day nearly over, so the watering and harvesting need doing before they go`
  }
  if (season === 'winter' && day >= 15 && day <= 17) {
    return 'the Night Market is at the Beach tonight, 5 PM to 2 AM (an ordinary map, you can walk there with the player)'
  }
  if (day === 28) {
    const next = NEXT_SEASON[season]
    if (!next) return ''
    return season === 'winter'
      ? 'last day of winter: spring starts tomorrow and crops can be planted outdoors again'
      : `last day of ${season}: tomorrow is ${next} and every crop that does not grow in ${next} dies overnight, so harvest what is ready today and do not plant ${season} seeds now`
  }
  return ''
}

/** "UndergroundMine37" -> 37 (the Skull Cavern counts on from 121), else null. */
export function mineLevelOf(location) {
  const m = /^UndergroundMine(\d+)$/.exec(String(location ?? ''))
  return m ? Number(m[1]) : null
}

/** A map name the way the player would say it, for the mines; the raw name otherwise. */
function placeName(location) {
  const level = mineLevelOf(location)
  if (level == null) return String(location ?? '')
  return level > 120 ? `the Skull Cavern, level ${level - 120}` : `the mines, level ${level}`
}

/**
 * T797: the mod lists only the ladders and shafts that lead down (Buildings
 * tiles 173 / 174; interact climbs to the next level or drops several). The
 * 12-25 neutral test heard "ladder's east of you, we go up now" on a mine
 * level whose ladder was only labelled "ladder", so the line says "down".
 */
export const LADDERS_HEAD = 'ladders down (each one leads deeper and none of them goes up; to leave the mines, follow the player out)'
export function ladderWords(kind, level = null) {
  if (/shaft/i.test(String(kind ?? ''))) return 'shaft down (drops you several levels)'
  return level != null ? `ladder down to level ${level + 1}` : 'ladder down'
}

/**
 * The owner line when the player is on another map. Three cases need more
 * than "call follow or come": a festival or cutscene stage (nothing reaches
 * it), and a map with no walking route (the mines), where an older mod's come
 * fails and only follow reaches them.
 */
export function ownerElsewhereLine(ownerName, obs, modVersion) {
  const p = obs?.player ?? {}
  const there = String(p.location ?? '')
  if (there === 'Temp' || obs?.host?.atFestival) {
    return `owner ${ownerName}: at a festival or in a cutscene, a place you cannot enter. Wait where you are; if you are following them it picks up by itself when they are back. If they call you over, tell them you are waiting for them outside`
  }
  const reach = modReachesAnywhere(modVersion)
  const theirMine = mineLevelOf(there) != null
  const myMine = mineLevelOf(obs?.location) != null
  if (theirMine || myMine) {
    const where = theirMine ? `in ${placeName(there)}` : `in ${there}, outside the mines you are in`
    return `owner ${ownerName}: ${where} (a different map; ${reach ? 'call follow or come to reach them' : 'call follow to reach them, it takes the ladder with them; come and goTo cannot path in or out of the mines'})`
  }
  return `owner ${ownerName}: in ${there} (a different map; call follow or come to reach them)`
}

/**
 * Pure: render one observation as snapshot text.
 * @param {object} obs   The mod's observation (may be null before the first push).
 * @param {{ lastActionResult?: string|null, inFlight?: any, pinUsername?: string|null, companions?: string[], worldTag?: string|null, modVersion?: string|null, askedAlong?: string|{ who: string, how: string }|null, overnight?: string|null }} opts
 *   `modVersion` is the connected mod's (welcome/hello); it gates wording
 *   that only holds for newer mods.
 */
export function composeSnapshot(obs, opts = {}) {
  const { lastActionResult = null, inFlight = null, pinUsername = null, companions = [], worldTag = null, modVersion = null, askedAlong = null, overnight = null } = opts
  if (!obs) return '(snapshot unavailable: waiting for the first observation from the game)'
  // errand.js along(): { who, how }; a plain name is an invitation (older callers).
  const along = !askedAlong ? null : typeof askedAlong === 'string' ? { who: askedAlong, how: 'invited' } : askedAlong
  const lines = []
  if (worldTag) lines.push(`world: ${worldTag}`)
  const myLevel = mineLevelOf(obs.location)
  const me = { x: obs.x, y: obs.y }
  lines.push(`location: ${obs.location} (${myLevel != null ? placeName(obs.location) : (obs.locationKind ?? 'map')})  your tile: ${tile(obs.x, obs.y)}  facing: ${obs.facing ?? 'down'}`)
  lines.push(TILE_LEGEND)
  const tomorrow = forecastWord(obs.tomorrow)
  lines.push(`${obs.season ?? '?'} ${n(obs.day)}, year ${n(obs.year, 1)}${obs.dayOfWeek ? ` (${obs.dayOfWeek})` : ''}  time: ${obs.timeText ?? obs.time}  weather: ${obs.weather ?? 'sunny'}${tomorrow ? ` (tomorrow: ${tomorrow})` : ''}${obs.isDark ? '  (dark)' : ''}`)
  const calendar = calendarNote(obs)
  if (calendar) lines.push(`calendar: ${calendar}`)
  const ex = obs.exhausted ? ' EXHAUSTED' : ''
  if (overnight) lines.push(`overnight: ${overnight}`)
  lines.push(`energy: ${n(obs.stamina)}/${n(obs.maxStamina)}${ex}  health: ${n(obs.health)}/${n(obs.maxHealth)}  gold: ${n(obs.gold)}g`)
  if (obs.sleeping) lines.push('status: resting in bed (the day ends when the player sleeps)')
  if (obs.paused) lines.push('status: paused by the player')
  lines.push(`holding: ${obs.held ?? 'nothing'}${obs.wateringCan ? `  watering can: ${n(obs.wateringCan.left)}/${n(obs.wateringCan.max)}` : ''}`)

  const inFlightLine = getInFlightLineForSnapshot(inFlight)
  if (inFlightLine) lines.push(inFlightLine)

  const inv = Array.isArray(obs.inventory) ? obs.inventory : []
  // A full bag: what a chop, a rock or a monster drops stays on the ground,
  // and harvest / fish / buy / chest take stop with "full".
  const full = inv.length >= BAG_SLOTS ? ', FULL: nothing new fits until you ship, give or put something in a chest' : ''
  lines.push(`inventory (${inv.length}/${BAG_SLOTS} slots${full}): ${fmtItems(inv)}`)

  const t = obs.tiles ?? {}
  const c = t.counts ?? {}
  lines.push(`around you (${n(t.radius, 8)} tiles): crops ${n(c.crops)} (${n(c.dryCrops)} dry, ${n(c.readyCrops)} ready), empty soil ${n(c.emptySoil)}, twigs ${n(c.twigs)}, weeds ${n(c.weeds)}, stones ${n(c.stones)}${t.water ? `, water ${at(t.water.x, t.water.y, me)}` : ', no water nearby'}`)
  if (Array.isArray(t.crops) && t.crops.length) {
    lines.push(`  crops: ${tileList(t.crops, (r) => `${r.name}${r.ready ? ' READY' : r.dead ? ' dead' : r.watered ? '' : ' dry'}${r.stage && !r.ready ? ` ${r.stage}` : ''} ${at(r.x, r.y, me)}`)}`)
  }
  if (Array.isArray(t.soil) && t.soil.length) lines.push(`  empty soil: ${tileList(t.soil, (r) => at(r.x, r.y, me), 6)}`)
  // Resource clumps (large stumps, hollow logs, boulders) need an upgraded
  // tool the companion starts without; say so where they are listed, or the
  // model swings at them (measured 260910: chop on a hollow log, twice).
  if (Array.isArray(t.trees) && t.trees.length) lines.push(`  trees: ${tileList(t.trees, (r) => `${r.handle} ${r.kind}${r.grown === false ? ' (young)' : ''}${n(r.fruit) > 0 ? ` (${r.fruit} fruit)` : ''}${r.big ? ' (needs an upgraded axe)' : ''} ${at(r.x, r.y, me)}`)}`)
  if (Array.isArray(t.rocks) && t.rocks.length) lines.push(`  rocks: ${tileList(t.rocks, (r) => `${r.handle} ${r.kind}${r.big ? ' (needs an upgraded pickaxe)' : ''} ${at(r.x, r.y, me)}`)}`)
  if (Array.isArray(t.forage) && t.forage.length) lines.push(`  forage: ${tileList(t.forage, (r) => `${r.handle} ${r.name} ${at(r.x, r.y, me)}`)}`)
  if (Array.isArray(t.chests) && t.chests.length) lines.push(`  chests: ${tileList(t.chests, (r) => `${r.handle} chest (${n(r.items)} items) ${at(r.x, r.y, me)}`)}`)
  if (Array.isArray(t.machines) && t.machines.length) lines.push(`  machines: ${tileList(t.machines, (r) => `${r.handle} ${r.name}${r.ready ? ' READY' : n(r.minutes) > 0 ? ` (${r.minutes} min)` : ' (empty)'} ${at(r.x, r.y, me)}`)}`)
  if (Array.isArray(t.ladders) && t.ladders.length) lines.push(`  ${LADDERS_HEAD}: ${tileList(t.ladders, (r) => `${r.handle} ${ladderWords(r.kind, myLevel)} ${at(r.x, r.y, me)}`)}`)

  // The whole farm and the host (mod `farm` / `host`, 260910): the 8-tile
  // scan cannot say what the farm's next job is from inside the house.
  const fm = obs.farm
  if (fm && typeof fm === 'object') {
    lines.push(`whole farm: crops ${n(fm.crops)} (${n(fm.dryCrops)} dry, ${n(fm.readyCrops)} ready${n(fm.deadCrops) ? `, ${n(fm.deadCrops)} dead` : ''}), tilled empty soil ${n(fm.soil)}, debris ${n(fm.debris)} (${n(fm.twigs)} twigs, ${n(fm.weeds)} weeds, ${n(fm.stones)} stones), big stumps/logs/boulders ${n(fm.bigClumps)}, grown trees ${n(fm.grownTrees)}, shipping bin: ${n(fm.shippingBinItems)} items`)
  }
  const host = obs.host
  if (host && typeof host === 'object') {
    const doing = hostActivity(host)
    lines.push(`player ${host.name ?? 'host'}: ${doing ? `${doing}, ` : ''}${n(host.money)}g, ${n(host.seeds)} seeds in their bag, energy ${n(host.stamina)}/${n(host.maxStamina)}, farming level ${n(host.farmingLevel)}${n(host.mailWaiting) ? `, ${n(host.mailWaiting)} letter(s) waiting in the mailbox` : ''}`)
  }
  // T724: out with the player off the farm (they asked her along, or they
  // are on this map with her), the farm's work is for later. The scope
  // "farm" hints walked her home alone from Pierre's and from the mines.
  const p = obs.player
  const away = !isHomeMap(obs.location, obs.locationKind) && (!!askedAlong || !!p?.sameLocation)
  const chores = farmChores(obs, { modVersion, away })
  if (chores.length) lines.push(away ? `farm chores for when you are back home (you are out with the player now): ${chores.join('; ')}` : `chores: ${chores.join('; ')}`)

  const compSet = new Set((companions ?? []).map((s) => String(s).toLowerCase()))
  const ents = Array.isArray(obs.entities) ? obs.entities : []
  // T724: a villager in the list is someone she can stand near but not talk
  // to or hand a gift; said where she reads the name, not only in the
  // capability paragraph (gift promises 4/8 in the 261219 neutral test).
  const villagers = ents.slice(0, 12).some((e) => e.kind === 'villager')
  lines.push(villagers ? `nearby entities (${VILLAGER_NOTE}):` : 'nearby entities:')
  if (!ents.length) lines.push('  (none)')
  for (const e of ents.slice(0, 12)) {
    let label = e.name
    if (e.kind === 'monster') label = `${e.name} (monster${e.health != null ? ` ${e.health}/${e.maxHealth} hp` : ''})`
    else if (e.kind === 'player') label = `${e.name} (player${e.isHost ? ', host' : ''})`
    else if (e.kind === 'companion' || compSet.has(String(e.name).toLowerCase())) label = `${e.name} (companion)`
    else if (e.kind !== 'villager') label = `${e.name} (${e.kind})`
    else label = `${e.name} (villager)`
    lines.push(`  ${e.handle} ${label} ${at(e.x, e.y, me)}`)
  }

  const warps = Array.isArray(obs.warps) ? obs.warps : []
  if (warps.length) lines.push(`ways out: ${warps.map((w) => `${w.handle} to ${w.to} ${at(w.x, w.y, me)}`).join('; ')}`)

  lines.push(`follow_target: ${followLine(obs, modHoldsFollow(modVersion))}${obs.follow && along ? ` ${(along.how === 'window' ? OUT_WITH_NOTE : ASKED_ALONG_NOTE).replace('{who}', along.who)}` : ''}`)
  // The host farmer IS the owner in Stardew (the mod's `player` is
  // Game1.player), so their in-game name wins over the account's pinned
  // username: measured 260910, the pin said "Sei" (the profile's preferred
  // name) while the farmer was "Ouen", two names for one person.
  const ownerName = p?.name || pinUsername || 'the player'
  if (p) {
    if (p.sameLocation) lines.push(`owner ${ownerName}: ${at(p.x, p.y, me)}`)
    else lines.push(ownerElsewhereLine(ownerName, obs, modVersion))
  } else {
    lines.push(`owner ${ownerName}: out of view (call follow to reach them)`)
  }
  if (lastActionResult) lines.push(`last_action_result: ${lastActionResult}`)
  return lines.join('\n')
}

function dayKey(obs) {
  if (!obs?.season || !n(obs.day)) return null
  return `${obs.season} ${n(obs.day)} ${n(obs.year, 1)}`
}

/**
 * Stardew's clock as one number: 600 is 6 AM, 2400 midnight, 2600 2 AM (the
 * day ends there). The eval simulator writes after-midnight times as 130 or
 * 200; those are read as 2530 / 2600. Null when unknown.
 */
function clockOf(time) {
  if (time == null || time === '') return null
  const t = Number(time)
  if (!Number.isFinite(t) || t < 0) return null
  return t < 600 ? t + 2400 : t
}

/** "1:50 AM", "midnight", "6:00 PM" for a clockOf() value. */
function clockWords(t) {
  const h = Math.floor(t / 100) % 24
  const m = t % 100
  if (h === 0 && m === 0) return 'midnight'
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** Maps with the player's bed: going to sleep there is not passing out. */
function isBedMap(location) {
  return /^(FarmHouse|IslandFarmHouse|Cabin)/i.test(String(location ?? ''))
}

const SEASONS = ['spring', 'summer', 'fall', 'winter']

/** True when `b` is the day after `a` (both { season, day, year }); true when either is unknown. */
function isNextDay(a, b) {
  if (!a || !b) return true
  const si = SEASONS.indexOf(String(a.season).toLowerCase())
  if (si < 0 || !n(a.day) || !n(b.day)) return true
  const next = n(a.day) < 28
    ? { season: SEASONS[si], day: n(a.day) + 1, year: n(a.year, 1) }
    : { season: SEASONS[(si + 1) % 4], day: 1, year: n(a.year, 1) + (si === 3 ? 1 : 0) }
  return String(b.season).toLowerCase() === next.season && n(b.day) === next.day && n(b.year, 1) === next.year
}

/** Where someone was, the way the player would say it ("in the mines, level 14", "on the farm"). */
export function whereWords(location) {
  const loc = String(location ?? '')
  if (!loc) return null
  if (mineLevelOf(loc) != null) return `in ${placeName(loc)}`
  if (/^Farm$/i.test(loc)) return 'on the farm'
  if (/^FarmHouse$/i.test(loc)) return 'in the farmhouse'
  if (isHomeMap(loc)) return `at home on the farm (${loc})`
  return `in ${mapWords(loc)}`
}

/**
 * The gold that changed between the last sighting of one day and the first
 * of the next, as one plain line, or null when nothing did (T724). The
 * 261219 neutral test passed out at 2 AM (620g -> 558g on the player line)
 * and asked "did i lose anything?": 5 of 8 answered "nothing lost", since
 * nothing she read said what the number was the night before.
 *
 * T797 (261225): after a 2 AM pass-out in the mines the 12-25 test heard
 * "we made it home" in 4/8 and "no gold lost" first in 2/8, since the line
 * said what the gold did but not where the night ended. The line now says
 * where the player was, but only claims a pass-out on evidence for one.
 * The mod sends no pass-out event (DayEnding detaches the body, day_started
 * carries the date only), so the evidence is the last sighting of the night:
 * - seen up at 2 AM away from their bed: the game ends the day there, so
 *   they passed out there;
 * - seen up after midnight away from their bed, and their gold went down by
 *   morning (nothing else takes gold at night): they passed out, and the
 *   place is where they were last seen, not certainly where they fell;
 * - seen up after midnight away from their bed, nothing more: only what was
 *   seen, "last seen in the mines, level 14 at 1:50 AM";
 * - anything else (in the farmhouse or cabin, an earlier last sighting, a
 *   gap of more than one night): the plain gold line.
 * @param {{ player: number|null, own: number, time?: number|null, playerAt?: string|null, meAt?: string|null, date?: { season: string, day: number, year?: number }|null }} before
 * @param {{ player: number|null, own: number, date?: { season: string, day: number, year?: number }|null }} after
 */
export function overnightLine(before, after) {
  const diff = (a, b) => (b < a ? `${a - b}g less` : `${b - a}g more`)
  const t = clockOf(before.time)
  const playerChanged = before.player != null && after.player != null && before.player !== after.player
  const ownChanged = before.own !== after.own
  // More than one night since the last sighting: what happened in between is unknown.
  if (!isNextDay(before.date, after.date)) {
    const since = `on ${before.date.season} ${n(before.date.day)}`
    const parts = []
    if (playerChanged) parts.push(`the player's gold went from ${before.player}g ${since} (the last time you saw it) to ${after.player}g now (${diff(before.player, after.player)})`)
    if (ownChanged) parts.push(`your gold went from ${before.own}g ${since} to ${after.own}g (${diff(before.own, after.own)})`)
    return parts.length ? parts.join('; ') : null
  }
  const when = t == null || t >= 1800 ? 'last night' : `yesterday at ${clockWords(t)}`
  const parts = []
  if (playerChanged) parts.push(`the player's gold went from ${before.player}g ${when} to ${after.player}g this morning (${diff(before.player, after.player)})`)
  if (ownChanged) parts.push(`your gold went from ${before.own}g to ${after.own}g (${diff(before.own, after.own)})`)

  const theirs = whereWords(before.playerAt)
  const away = !!theirs && !isBedMap(before.playerAt)
  const lateOut = away && t != null && t >= 2400
  let head = null
  if (lateOut) {
    const mine = whereWords(before.meAt)
    const you = !mine ? '' : mine === theirs ? ' You were there too.' : ` You were ${mine}.`
    const goldDown = before.player != null && after.player != null && after.player < before.player
    if (t >= 2600) {
      head = `at 2 AM, when the day ends, the player was still out ${theirs}, and passed out there.${you} They woke up in bed at home this morning.`
    } else if (goldDown) {
      head = `the player passed out last night: they lost gold, and the only thing that takes gold at night is passing out after 2 AM away from bed. They were last seen at ${clockWords(t)}, ${theirs}.${you} They woke up in bed at home this morning.`
    } else {
      head = `the player was last seen at ${clockWords(t)} last night, ${theirs}.${you}`
    }
  }
  if (!head) return parts.length ? parts.join('; ') : null
  if (!parts.length) return `${head} Their gold did not change.`
  const rest = parts.join('; ')
  return `${head} ${rest[0].toUpperCase()}${rest.slice(1)}`
}

/**
 * The last sighting of each day, for the morning's overnight line (T724,
 * T797). Fed every observation the mod sends (2 a second) as well as every
 * snapshot, so the last sighting before a pass-out is from the last moments
 * of the night (about 2550 to 2600) rather than the last brain turn.
 */
export function createNightWatch() {
  let last = null
  let overnight = null
  return {
    observe(obs) {
      const key = dayKey(obs)
      if (!key) return
      const seen = {
        key,
        date: { season: String(obs.season), day: n(obs.day), year: n(obs.year, 1) },
        player: obs.host ? n(obs.host.money) : null,
        own: n(obs.gold),
        time: n(obs.time, null),
        playerAt: playerMapOf(obs),
        meAt: obs.location ?? null,
      }
      if (last && key !== last.key) {
        const line = overnightLine(last, seen)
        overnight = line ? { day: key, line } : null
      } else if (last) {
        // Same day: keep the last known places when this sighting lacks one.
        if (!seen.playerAt) seen.playerAt = last.playerAt
        if (!seen.meAt) seen.meAt = last.meAt
      }
      last = seen
    },
    /** The line about last night, through the morning of the day it is about. */
    lineFor(obs) {
      return obs && overnight && overnight.day === dayKey(obs) && n(obs.time, 0) < 1200 ? overnight.line : null
    },
    reset() { last = null; overnight = null },
  }
}

/**
 * Stateful composer: adds the inventory-change and health-loss callouts the
 * Minecraft composer has, so a handoff from the player or a hit lands loudly.
 * @param {{ getObs: () => object|null, getModVersion?: () => string|null, getAskedAlong?: () => any, nightWatch?: ReturnType<typeof createNightWatch>|null }} deps
 */
export function createSnapshotComposer({ getObs, getModVersion = () => null, getAskedAlong = () => null, nightWatch = null }) {
  let prevCounts = null
  let prevHealth = null
  // 261227 (T820): the lines of the last snapshot that report a change once.
  // A turn whose model call failed hands them on (orchestrator unseenNews).
  let news = []
  // T724: the gold the day before, for the morning's overnight line. The
  // adapter shares one watch fed by every observation; alone it is fed here.
  const night = nightWatch ?? createNightWatch()

  function countMap(obs) {
    const m = new Map()
    for (const it of Array.isArray(obs?.inventory) ? obs.inventory : []) {
      m.set(it.name, (m.get(it.name) ?? 0) + n(it.count, 1))
    }
    return m
  }

  return {
    news: () => news,
    next(opts = {}) {
      news = []
      const obs = getObs()
      if (obs) night.observe(obs)
      const overnightText = night.lineFor(obs)
      let askedAlong = null
      try { askedAlong = getAskedAlong() } catch { askedAlong = null }
      const base = composeSnapshot(obs, { modVersion: getModVersion(), askedAlong, overnight: overnightText, ...opts })
      if (!obs) return base
      const cur = countMap(obs)
      const changes = []
      if (prevCounts) {
        for (const [name, count] of cur) {
          const before = prevCounts.get(name) ?? 0
          if (count > before) changes.push(`+${count - before} ${name}`)
        }
        for (const [name, before] of prevCounts) {
          const count = cur.get(name) ?? 0
          if (count < before) changes.push(`-${before - count} ${name}`)
        }
      }
      const health = n(obs.health)
      const hpLoss = prevHealth != null && health < prevHealth ? prevHealth - health : 0
      prevCounts = cur
      prevHealth = health
      if (!changes.length && !hpLoss) return base
      const lines = base.split('\n')
      if (changes.length) {
        const line = `*** INVENTORY JUST CHANGED ***: ${changes.slice(0, 8).join(', ')}  <- items entered or left your inventory since last tick (a job finished, the player handed you something, or you ate/used it). React to it if it matters.`
        news.push(line)
        const i = lines.findIndex((l) => l.startsWith('inventory ('))
        if (i >= 0) lines.splice(i + 1, 0, line)
        else lines.push(line)
      }
      if (hpLoss) {
        const line = `recent_events: health -${hpLoss}`
        news.push(line)
        const i = lines.findIndex((l) => l.startsWith('last_action_result:'))
        if (i >= 0) lines.splice(i + 1, 0, line)
        else lines.push(line)
      }
      return lines.join('\n')
    },
    reset() {
      prevCounts = null
      prevHealth = null
      if (!nightWatch) night.reset()
    },
  }
}
