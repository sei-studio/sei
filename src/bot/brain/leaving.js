// The time between her goodbye (quit_game) and her leaving the game.
//
// quit_game used to disconnect her as soon as the goodbye was sent. When the
// player had not meant to end the session ("i'm done for today" about a day in
// the game), she was gone and their next line reached nobody. When they had
// meant it, they leave and their world closes, so a short wait costs nothing.
// Now she stays reachable for LEAVE_GRACE_MS after the goodbye:
//   - a line from the player that is hers to answer keeps her (hold), and the
//     turn that answers it decides: calling quit_game again leaves at once;
//   - silence lets her go;
//   - her body going away (world closed, kick, the Stop button) ends the wait
//     at once and still counts as her goodbye (now).
// She never stands around after a goodbye nobody answered: the only thing that
// stops the timer is the player talking to her.

export const LEAVE_GRACE_MS = 20_000

/**
 * @param {{ onLeave: (plan: any) => void }} opts  called once per goodbye that
 *   goes through, synchronously from the timer or from now()
 */
export function createLeaving({ onLeave }) {
  let timer = null
  let plan = null
  let pending = false
  let held = false

  function leave() {
    if (!pending) return false
    clearTimeout(timer)
    const p = plan
    timer = null; plan = null; pending = false; held = false
    onLeave(p)
    return true
  }

  return {
    /** Her goodbye is said and she has not left yet. */
    get pending() { return pending },
    /** The player answered her goodbye and no turn has read that line yet. */
    get held() { return held },
    /** Start leaving in `ms`. A goodbye already on its way keeps its time. */
    begin(ms, newPlan) {
      if (pending) return false
      plan = newPlan
      pending = true
      held = false
      timer = setTimeout(leave, ms)
      return true
    },
    /** The player said something to her: she stays. True when that stopped a leave. */
    hold() {
      if (!pending) return false
      clearTimeout(timer)
      timer = null; plan = null; pending = false
      held = true
      return true
    },
    /** A turn has read the line that kept her. */
    answered() { held = false },
    /** Leave right now if a goodbye is on its way. */
    now: leave,
  }
}
