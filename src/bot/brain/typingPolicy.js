// How long a finished line of hers waits before it goes to the in-game chat
// ("realistic typing", config.realistic_typing, on by default).
//
// The wait was 0.8 to 7.5 s on every line, and nothing looked at the line
// again. While she or the player was busy that was the main cause of two old
// complaints: 89% of the late or out of date answers in the December evals
// (T820), and 34 of 45 untrue lines about the game, true when written and
// false when shown (T827). So how long to wait is one choice, here. It is not
// a user setting: the existing switch turns the wait off altogether.
//
// Only in-world lines wait (emitChatMessages in orchestrator.js). A voice call
// and the Sei app's chat never reach this code.

/**
 * The open product choice (261227), one of:
 *   'when_calm'  A: at once while she or the player is busy (see `busyNow` in
 *                orchestrator.js), the full typing feel when they hang out. A
 *                line already waiting goes out the moment things get busy.
 *   'shorter'    B: every line waits, busy or not, but a third as long and
 *                1.5 s at most.
 *   'never'      C: always at once.
 */
export const TYPING_POLICY = 'when_calm'

/** B: how much of the full wait is left, and its limit. */
export const SHORTER_SHARE = 1 / 3
export const SHORTER_MAX_MS = 1500

/**
 * Stays "busy" this long after an action ended or after the last hit or
 * threat. Between two jobs of hers lie about 7 s (5 s idle, then a model
 * call), and hits are reported at most every 3.5 s.
 */
export const BUSY_TAIL_MS = 10_000

// Pacing of the full wait. Mirrors the in-app chat store
// (src/renderer/.../useChatStore.ts): chars/sec ≈ wpm * 5 / 60 for a very fast
// typist (~200 wpm) and a faster-than-average reader (~300 wpm), clamped so
// the delay stays bounded no matter the length. typingDelayMs keys ONLY on the
// say() output; readingDelayMs keys ONLY on the parsed player message, never
// the full in-game prompt or the model's scratchpad. Empty text → 0 (e.g. an
// idle-triggered say has no message to read).
export function typingDelayMs(text) {
  const len = String(text ?? '').length
  if (!len) return 0
  return Math.min(5000, Math.max(500, Math.round((len / 16.67) * 1000)))
}
export function readingDelayMs(text) {
  const len = String(text ?? '').length
  if (!len) return 0
  return Math.min(2500, Math.max(300, Math.round((len / 25) * 1000)))
}

/**
 * How long this line waits, in ms. The whole policy.
 *
 * @param {object} a
 * @param {'when_calm'|'shorter'|'never'} [a.policy]
 * @param {boolean} a.realistic  the user's switch; off = no wait anywhere
 * @param {boolean} a.busy       she or the player is busy (or it is unclear)
 * @param {string} [a.heard]     the player's line she is reading, if any
 * @param {string} a.line        her line
 */
export function typingLeadMs({ policy = TYPING_POLICY, realistic, busy, heard, line }) {
  if (!realistic || policy === 'never') return 0
  const full = readingDelayMs(heard) + typingDelayMs(line)
  if (policy === 'shorter') return Math.min(SHORTER_MAX_MS, Math.round(full * SHORTER_SHARE))
  return busy ? 0 : full
}

/** Does a line that is already waiting go out when things get busy? */
export const releasesWhenBusy = (policy = TYPING_POLICY) => policy === 'when_calm'
