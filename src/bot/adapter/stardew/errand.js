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
//
// 261225 (T797): the 12-25 neutral test asked "wanna walk down to the beach
// with me?". She often answered with a chore first and called follow on a
// later turn of her own (an action_complete continuation), so the hold never
// armed in 3/8 runs and she walked home mid-errand in 2 of them. Now a follow
// she starts within INVITE_WINDOW_MS of the player's last line to her also
// arms it: the player spoke, and her answer, on whichever turn it lands, was
// to go with them. Only the timing of the player's line is read, never its
// words. The same test saw her ask to go home up to 5 times in one shop
// visit: the hold text now offers asking once, on the first refusal only.
// A hold armed only by that window never says the player asked her along
// (they may just have said good morning): its note and refusals say she is
// out with them, which is all that is known. It holds her own trips the same
// way, since the walk home mid-errand is the same failure either way. A
// `come` does not end the follow (the mod clears FollowTarget only on
// unfollow), so the hold stays through one.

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

/** How long after the player's last line a follow she starts herself still counts as her answer to it. */
export const INVITE_WINDOW_MS = 60_000

/**
 * @param {{ now?: () => number, windowMs?: number }} [opts]
 * @returns {{
 *   check(name: string, args: object, ctx: object, obs: object|null): string|null,
 *   note(name: string, args: object, ctx: object, result: string, obs: object|null): void,
 *   notePlayerLine(who?: string|null): void,
 *   askedBy(obs: object|null): string|null,
 *   along(obs: object|null): { who: string, how: 'invited'|'window' }|null,
 *   reset(): void,
 * }}
 */
export function createErrandHold({ now = () => Date.now(), windowMs = INVITE_WINDOW_MS } = {}) {
  /** The player who asked her along, or null. */
  let asked = null
  /** How the hold armed: 'invited' (a follow on the player's turn) or 'window' (her own turn, soon after they spoke). */
  let how = null
  /** The player's last line to her: when, and who said it. */
  let lastLine = null
  /** Refusals since the hold armed; only the first one offers asking to leave. */
  let refusals = 0

  function arm(who, kind) {
    if (asked !== who) { refusals = 0; how = null }
    asked = who
    // An invitation stays one; a window hold becomes one on a player-turn follow.
    if (how !== 'invited') how = kind
  }
  function clear() { asked = null; how = null; refusals = 0 }

  function askedBy(obs) {
    if (!asked) return null
    // The mod stopped following (an older mod ends it on a trip, a despawn):
    // the request is over as far as the body is concerned.
    if (obs && !obs.follow) { clear(); return null }
    return asked
  }

  /** True when the player spoke to her recently enough that a follow now answers them. */
  function answersPlayer() {
    return !!lastLine && now() - lastLine.at <= windowMs
  }

  /** The tail of a refusal: the first one offers asking once, later ones do not. */
  function leaveTail() {
    refusals += 1
    return refusals === 1
      ? 'If you have not asked yet and want to go, you can ask them once, and go when they say yes.'
      : 'They will tell you when it is time to go back.'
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
        if (how === 'window') return `still following: you are out with ${who} in ${mapWords(theirs)}. Stay with them for now and help with what they are doing. ${leaveTail()}`
        return `still following: ${who} asked you to come along to ${mapWords(theirs)} and has not let you go yet. Stay with them and help with what they came for. ${leaveTail()}`
      }
      const dest = destinationOf(name, args)
      if (!dest || sameMap(dest, theirs)) return null
      if (how === 'window') return `not started: you are out with ${who}, who is in ${mapWords(theirs)}, and this would take you to ${mapWords(dest)} on your own. The farm work waits until you are both back. ${leaveTail()}`
      return `not started: ${who} asked you to come along and is in ${mapWords(theirs)}, and this would take you to ${mapWords(dest)} on your own. The farm work waits until they let you go or you are both back. ${leaveTail()}`
    },
    note(name, args, ctx, result, obs) {
      const ok = !/^(failed|aborted|paused|not started|still following)/i.test(String(result ?? ''))
      if (!ok) return
      if (name === 'follow') {
        // On the player's turn, or on a later turn of her own soon after
        // they spoke: either way the follow is her answer to them.
        if (ctx?.playerTurn === true || answersPlayer()) {
          arm(String(args?.player || lastLine?.who || obs?.player?.name || 'the player'), ctx?.playerTurn === true ? 'invited' : 'window')
        }
        return
      }
      if (name === 'unfollow') { clear(); return }
      // The player sent her somewhere else on their own turn: they let her go.
      if (ctx?.playerTurn === true && asked) {
        const dest = destinationOf(name, args)
        const theirs = playerMapOf(obs)
        if (dest && theirs && !sameMap(dest, theirs)) clear()
      }
    },
    /**
     * The player said something to her (a chat line from a player, not a
     * sibling companion). Only the time and the speaker are kept.
     * @param {string|null} [who]
     */
    notePlayerLine(who = null) {
      lastLine = { at: now(), who: who ? String(who) : null }
    },
    askedBy,
    /** Who she is out with and how the hold armed, or null. */
    along(obs) {
      const who = askedBy(obs)
      return who ? { who, how: how ?? 'invited' } : null
    },
    reset() { clear(); lastLine = null },
  }
}
