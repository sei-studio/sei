// src/bot/adapter/dontstarve/worldPause.js — is the Don't Starve Together
// world paused or gone? (261213, T684)
//
// Two clocks run in the helper. Its discovery heartbeat to main (/hello) runs
// on wall-clock time (DoStaticPeriodicTask) and keeps beating while the game
// is autopaused (the Esc menu, the map, the player status screens), but the
// body's own link to this runtime (the /cmd poll, the /obs frames) runs on
// sim time and stops dead with the world. Before this, a silent body link for
// HEARTBEAT_LOSS_MS ended the session as `world_closed`, main rejoined ~2 s
// later into the same paused world, and the loop repeated every ~12 s (a new
// bot, an LLM turn, a "played for 10 seconds" row and a dropped inventory
// each time).
//
// Now a silent link asks main whether the world still beats
// ({type:'dst-world-query'} -> {type:'dst-world', open, paused?}):
//   open   -> the world is paused: hold the brain, keep the body, keep asking
//   closed -> the world is gone: end as before (`world_closed`, main rejoins)
//   no answer within WORLD_ANSWER_WAIT_MS -> end as before
// and a pause that never ends is cut at WORLD_PAUSE_MAX_MS.
//
// Helper 0.3.7+ also pings the body link from its wall-clock heartbeat while
// the body lives ({kind:'alive', paused}), so the link never goes silent
// during a pause and the pause is reported directly. With such a helper a
// silent link means the body (or the world) is gone, never a pause; and a
// body that goes quiet while the pings still say "not paused" (the sim
// stalled some other way) is held as a 'stall' under the same cap (QA bug 4),
// so the brain does not take turns against a world that does not move.
//
// Pure: the runtime feeds it the link gap each second and main's answers.

/** How long main may go without answering (from the silence or its last answer) before the session ends as before. */
export const WORLD_ANSWER_WAIT_MS = 4_000
/** An answer older than this is not trusted (main is asked every second while silent). */
export const WORLD_ANSWER_FRESH_MS = 2_500
/** A pause longer than this ends the session (DST_WORLD_PAUSED, no rejoin). */
export const WORLD_PAUSE_MAX_MS = 10 * 60_000

/**
 * @param {{ now?: () => number, maxPausedMs?: number, answerWaitMs?: number }} [opts]
 */
export function createWorldPause(opts = {}) {
  const now = opts.now ?? Date.now
  const maxPausedMs = Number.isFinite(opts.maxPausedMs) ? opts.maxPausedMs : WORLD_PAUSE_MAX_MS
  const answerWaitMs = Number.isFinite(opts.answerWaitMs) ? opts.answerWaitMs : WORLD_ANSWER_WAIT_MS
  /** main's last answer: { open, paused, at } */
  let answer = null
  /** when this silent stretch of the link started (the first tick past the limit) */
  let silentSince = null
  /** when the current pause began, or null */
  let pausedSince = null
  /** 'gap' (old helper: inferred from a silent link), 'mod' (helper pings) or 'stall' (pings, body quiet) */
  let source = null
  /** when the last helper-reported pause ended (stall silence starts no earlier) */
  let modReleasedAt = null
  let pausedMs = 0
  let pauses = 0
  /** the helper pings from wall-clock time (0.3.7+) */
  let pings = false

  function startPause(at, from) {
    pausedSince = at
    source = from
    pauses += 1
  }
  function endPause() {
    pausedMs += Math.max(0, now() - pausedSince)
    pausedSince = null
    source = null
  }

  return {
    get paused() { return pausedSince != null },
    get pings() { return pings },
    /** main's reply to a query. */
    noteWorld(msg) {
      answer = { open: msg?.open === true, paused: msg?.paused === true, at: now() }
    },
    /**
     * A wall-clock ping from the helper (0.3.7+), `paused` = the server is
     * paused. Returns 'hold' / 'release' on an edge, else null.
     */
    notePing({ paused }) {
      pings = true
      if (paused === true && pausedSince == null) {
        startPause(now(), 'mod')
        return 'hold'
      }
      // Already held for a stall: the helper now says why. One pause.
      if (paused === true && source === 'stall') {
        source = 'mod'
        return null
      }
      if (paused !== true && pausedSince != null && source === 'mod') {
        endPause()
        modReleasedAt = now()
        return 'release'
      }
      return null
    },
    /**
     * One watchdog tick. `gap` = ms since the link last heard anything,
     * `bodyGap` = ms since the body's own (sim-time) traffic, pings left out
     * (defaults to `gap`), `limit` = the heartbeat-loss limit. Returns what to do:
     *   { ask }     post a query to main
     *   { hold }    the world is paused: hold the brain
     *   { release } the link is back: release the brain
     *   { end }     'closed' | 'no_answer' | 'gone' (all end as world_closed)
     *               or 'pause_cap' (DST_WORLD_PAUSED)
     */
    tick({ gap, bodyGap = gap, limit }) {
      const t = now()
      if (pausedSince != null && t - pausedSince > maxPausedMs) return { end: 'pause_cap' }
      if (pings) {
        // A helper that pings from wall-clock time went quiet: the body or
        // the world is gone, not paused.
        if (gap > limit) return { end: 'gone' }
        if (source === 'stall' && bodyGap <= limit) {
          endPause()
          return { release: true }
        }
        // Body silence counts from the end of a reported pause at the
        // earliest: the "running" ping can land before the body's first frame
        // after it, and that pause is already counted (QA r2).
        const quiet = modReleasedAt != null ? Math.min(bodyGap, t - modReleasedAt) : bodyGap
        if (pausedSince == null && quiet > limit) {
          startPause(t - quiet, 'stall')
          return { hold: true }
        }
        return {}
      }
      if (gap <= limit) {
        silentSince = null
        if (pausedSince != null && source === 'gap') {
          endPause()
          return { release: true }
        }
        return {}
      }
      if (silentSince == null) silentSince = t
      const current = answer != null && answer.at >= silentSince
      const fresh = current && t - answer.at <= WORLD_ANSWER_FRESH_MS
      if (!fresh) {
        // Counted from the newest answer of this silence (or its start), so a
        // late answer mid-pause does not end a long pause at once.
        const since = current ? answer.at : silentSince
        if (t - since > answerWaitMs) return { end: 'no_answer' }
        return { ask: true }
      }
      if (!answer.open) return { end: 'closed' }
      if (pausedSince == null) {
        // The world stopped when the link did.
        startPause(t - gap, 'gap')
        return { ask: true, hold: true }
      }
      return { ask: true }
    },
    /** Counters for analytics, an ongoing pause included. */
    stats() {
      const ongoing = pausedSince != null ? Math.max(0, now() - pausedSince) : 0
      return { pausedMs: pausedMs + ongoing, pauses }
    },
  }
}
