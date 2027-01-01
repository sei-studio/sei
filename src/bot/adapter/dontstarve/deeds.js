// src/bot/adapter/dontstarve/deeds.js
//
// What happened in the player's Don't Starve Together world, for the quest
// book (T904), from what the helper mod already sends. Main decides what it
// counts for (src/main/quests); the model is not asked.
//
// The player is the one who opened the world (`nearUserid`, `nearName`): the
// helper only runs there. Without that name nothing is said.
//
//   {type:'deed', game:'dontstarve', deed, world, day}
//   fire      dusk or night, and a fire burns near the player
//   machine   a science machine stands near them
//   meal      a cooked dish is ready in a pot near them
//   winter / spring   the season turns while she is there
//   winterday         a day of winter that she sees something of
//   died / back       the player is a ghost (also when she comes) / alive again
//   day100    a morning on day one hundred or later

const CHECK_MS = 1_000
const AGAIN_MS = 5 * 60_000
/** World units; a tile is 4, the screen shows about 20 around the player. */
const NEAR = 14

export function watchDstDeeds(link, post, { now = Date.now } = {}) {
  let checked = 0, season = '', day = 0, ghost = false, met = false
  const said = new Map()
  const tell = (deed, once = true) => {
    const at = now()
    if (once && at - (said.get(deed) ?? -Infinity) < AGAIN_MS) return
    said.set(deed, at)
    post({ type: 'deed', game: 'dontstarve', deed, world: String(link.session ?? '').slice(0, 64), day: link.state.world?.day ?? 0 })
  }
  const known = () => !!link.playerUserid?.() && !!link.playerName?.()
  const onObs = () => {
    const at = now(), { world, ents } = link.state
    if (at - checked < CHECK_MS || !known() || !world) return
    checked = at
    const all = [...(ents?.values?.() ?? [])]
    const you = all.find((e) => e.flags.includes('player') && !e.flags.includes('companion') && e.name === link.playerName())
    if (you && !met) {
      met = true
      // It happened before she came. Afterwards the helper says it (onGhost).
      if (you.flags.includes('ghost') && !ghost) {
        ghost = true
        tell('died', false)
      }
    }
    if (world.season) {
      if (season && season !== world.season && !ghost) {
        if (world.season === 'winter') tell('winter', false)
        else if (season === 'winter' && world.season === 'spring') tell('spring', false)
      }
      season = world.season
    }
    if (world.season === 'winter' && world.day !== day) tell('winterday', false)
    if (day && world.day > day && world.day >= 100 && !ghost) tell('day100', false)
    day = world.day
    if (!you || you.flags.includes('ghost') || ghost) return
    for (const e of all) {
      if (Math.hypot(e.x - you.x, e.z - you.z) > NEAR) continue
      if (e.flags.includes('burning') && (e.flags.includes('fire') || e.prefab === 'campfire' || e.prefab === 'firepit') && !world.caves && (world.phase === 'dusk' || world.phase === 'night')) tell('fire')
      else if (e.prefab === 'researchlab') tell('machine')
      else if (e.product && e.product !== 'wetgoop' && /cookpot$/.test(e.prefab)) tell('meal')
    }
  }
  const onGhost = (ev) => {
    if (!known() || ev?.userid !== link.playerUserid()) return
    if (ev.ghost === true) {
      ghost = true
      tell('died', false)
    } else if (ghost) {
      ghost = false
      tell('back', false)
    }
  }
  const safe = (fn) => (x) => { try { fn(x) } catch { /* never into the link */ } }
  const a = safe(onObs), b = safe(onGhost)
  link.events.on('obs', a)
  link.events.on('leaderghost', b)
  return () => {
    link.events.off('obs', a)
    link.events.off('leaderghost', b)
  }
}
