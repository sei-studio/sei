// src/bot/adapter/stardew/errand.js — "come with me": a follow the player
// asked for holds her own errands off until they let her go (T724, 261219).
//
// Why: the 261219 Stardew neutral test asked "let's go to pierre's, follow
// me". She followed and bought the seeds, then left the shop for the farm on
// her own in 7 of 8 sessions. Follow is a background action, so nothing in her
// goals said the player had asked her along, while her own goal from the
// greeting turn and the chores line ("12 dry crops on the farm (water scope
// "farm")") both pointed home; water / harvest with scope "farm" walk her
// back from any map.
//
// The hold: a follow started on a turn that answers the player (the brain's
// `playerTurn` exec flag) marks her as asked along. While the mod still
// follows that player, an action she starts on her own (an idle tick, an
// action_complete continuation) that would take her to a different map than
// the player's, or an unfollow while the player is out, is not started; the
// result tells her to stay or ask first. Anything the player asks for on
// their own turn runs as before, and an unfollow or a trip the player sent
// her on ends the hold. Nothing here reads the player's words.

/** Farm buildings and the farm itself: "home" for the hold. */
export function isHomeMap(name, kind = null) {
  if (kind === 'farm' || kind === 'farmhouse') return true
  const n = String(name ?? '')
  return /^(Farm|FarmHouse|Greenhouse|Cellar\d*|Coop|Big Coop|Deluxe Coop|Barn|Big Barn|Deluxe Barn|Shed|Big Shed|Slime Hutch)$/i.test(n)
}

/** The player's map from an observation, or null when unknown. */
export function playerMapOf(obs) {
  const p = obs?.player
  if (!p) return null
  if (p.sameLocation) return String(obs.location ?? '') || null
  return p.location ? String(p.location) : null
}

/** A festival or cutscene stage: nothing reaches the player there, so the hold lifts. */
function playerAtFestival(obs) {
  return String(obs?.player?.location ?? '') === 'Temp' || !!obs?.host?.atFestival
}

/**
 * The map an action would walk her to on her own, or null when it stays on
 * the map she is on (or is not a walking job at all).
 */
export function destinationOf(name, args) {
  const a = args ?? {}
  if ((name === 'water' || name === 'harvest') && a.scope === 'farm') return 'Farm'
  if (name === 'ship') return 'Farm'
  if (name === 'goTo' && typeof a.location === 'string' && a.location.trim()) return a.location.trim()
  return null
}

function sameMap(a, b) {
  if (!a || !b) return false
  if (String(a).toLowerCase() === String(b).toLowerCase()) return true
  return isHomeMap(a) && isHomeMap(b)
}

/** "SeedShop" -> "Pierre's" for the few maps players call by another name. */
const MAP_WORDS = { SeedShop: "Pierre's shop", Blacksmith: "the Blacksmith's", Saloon: 'the Saloon', FishShop: "Willy's shop", AnimalShop: "Marnie's ranch", ScienceHouse: "Robin's house", Hospital: 'the clinic', JojaMart: 'JojaMart', ArchaeologyHouse: 'the museum', CommunityCenter: 'the Community Center', Farm: 'the farm' }
export function mapWords(name) {
  const n = String(name ?? '')
  return MAP_WORDS[n] ?? n
}

/**
 * @returns {{
 *   check(name: string, args: object, ctx: object, obs: object|null): string|null,
 *   note(name: string, args: object, ctx: object, result: string, obs: object|null): void,
 *   askedBy(obs: object|null): string|null,
 *   reset(): void,
 * }}
 */
export function createErrandHold() {
  /** The player who asked her along, or null. */
  let asked = null

  function askedBy(obs) {
    if (!asked) return null
    // The mod stopped following (an older mod ends it on a trip, a despawn):
    // the request is over as far as the body is concerned.
    if (obs && !obs.follow) { asked = null; return null }
    return asked
  }

  return {
    check(name, args, ctx, obs) {
      if (ctx?.playerTurn !== false) return null
      const who = askedBy(obs)
      if (!who || !obs || playerAtFestival(obs)) return null
      const theirs = playerMapOf(obs)
      if (!theirs) return null
      if (name === 'unfollow') {
        if (isHomeMap(theirs)) return null
        return `still following: ${who} asked you to come along to ${mapWords(theirs)} and has not let you go yet. Stay with them and help with what they came for. If you want to leave, ask them first, and go once they say yes.`
      }
      const dest = destinationOf(name, args)
      if (!dest || sameMap(dest, theirs)) return null
      return `not started: ${who} asked you to come along and is in ${mapWords(theirs)}, and this would take you to ${mapWords(dest)} on your own. The farm work waits until they let you go or you are both back. If you want to go, ask them first, and go once they say yes.`
    },
    note(name, args, ctx, result, obs) {
      const ok = !/^(failed|aborted|paused|not started|still following)/i.test(String(result ?? ''))
      if (!ok) return
      if (name === 'follow') {
        if (ctx?.playerTurn === true) asked = String(args?.player || obs?.player?.name || 'the player')
        return
      }
      if (name === 'unfollow') { asked = null; return }
      // The player sent her somewhere else on their own turn: they let her go.
      if (ctx?.playerTurn === true && asked) {
        const dest = destinationOf(name, args)
        const theirs = playerMapOf(obs)
        if (dest && theirs && !sameMap(dest, theirs)) asked = null
      }
    },
    askedBy,
    reset() { asked = null },
  }
}
