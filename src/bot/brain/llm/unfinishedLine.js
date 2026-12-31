/**
 * 261231 (T891): the player's line a model on their own computer has not
 * finished answering.
 *
 * A line counts as unanswered after 20 s, but a slow model is often done at 20
 * to 29 s, and that answer still goes out. So the player is told only when the
 * line is UNFINISHED_MS old, no model call has come back since it arrived, and
 * one is still running (or ran out of time, or was cut by a newer line). Not
 * when she read the line and chose to say nothing, and not when Ollama itself
 * failed: that has its own message.
 */
export const UNFINISHED_MS = 45_000
/** An answer this late is counted (`late_replies`): it missed the 20 s window. */
export const LATE_MS = 20_000
/** What she says right after a call came back is that call's answer. */
const SAME_TURN_MS = 2_000
/** Not told again sooner than this: the first one says it all. */
export const TELL_AGAIN_MS = 10 * 60_000

/**
 * @param {object} o
 * @param {() => void} o.onUnfinished  tell the player
 * @param {(key: 'late_replies'|'unfinished') => void} [o.count]
 */
export function createUnfinishedLine({ onUnfinished, count = () => {}, now = () => Date.now() }) {
  let lineAt = null
  let timer = null
  let running = 0
  let tried = false
  let broken = false
  let toldAt = -Infinity
  let okAt = -Infinity

  const clearTimer = () => { clearTimeout(timer); timer = null }

  function check() {
    timer = null
    if (!(running > 0 || (tried && !broken))) return
    count('unfinished')
    if (now() - toldAt < TELL_AGAIN_MS) return
    toldAt = now()
    onUnfinished()
  }

  return {
    /** A turn was handed a line of the player's. A second line does not restart the wait. */
    line(at = now()) {
      if (timer) return
      lineAt = at
      tried = running > 0
      broken = false
      timer = setTimeout(check, Math.max(0, at + UNFINISHED_MS - now()))
      timer.unref?.()
    },
    callStarted() { running += 1; tried = true },
    /** @param {'ok'|'cut'|'failed'} how  cut = cancelled or out of time */
    callEnded(how) {
      running = Math.max(0, running - 1)
      broken = how === 'failed'
      if (how === 'ok') { okAt = now(); clearTimer() }
    },
    /** She said something to the player. */
    said() {
      if (lineAt !== null && now() - lineAt >= LATE_MS && now() - okAt <= SAME_TURN_MS) count('late_replies')
      lineAt = null
      clearTimer()
    },
    stop() { clearTimer(); lineAt = null },
  }
}
