// The time between her goodbye (quit_game) and her leaving the game.
//
// quit_game used to disconnect her as soon as the goodbye was sent. When the
// player had not meant to end the session ("i'm done for today" about a day in
// the game), she was gone and their next line reached nobody. When they had
// meant it, they leave and their world closes, so a short wait costs nothing.
// Now she stays reachable for LEAVE_GRACE_MS after the goodbye:
//   - a line from the player that is hers to answer holds the goodbye (hold).
//     The turn on it can leave at once (quit_game again) or stay by starting
//     something. If it does neither, the goodbye stands with a new wait
//     (resume), and one small call reads the last lines and decides
//     (goodbyeQuestion). A closing "thanks!" so never makes her stay for good,
//     and "ok, i'm staying" is never followed by her leaving;
//   - silence lets her go;
//   - her body going away (world closed, kick, the Stop button) ends the wait
//     at once and still counts as her goodbye (now).
// While a turn or that call may still keep her (`busy`) she is not taken out.
export const LEAVE_GRACE_MS = 20_000
/** After this many full waits for one goodbye the next ones are short: she does not hang on forever. */
export const MAX_FULL_WAITS = 2
export const LEAVE_SHORT_MS = 3_000
/** Between a leave-or-stay call that failed or picked nothing and its second try. */
export const ASK_AGAIN_MS = 6_000
const BUSY_RECHECK_MS = 250

/**
 * @param {object} opts
 * @param {(plan: any) => void} opts.onLeave  called once per goodbye that goes
 *   through, synchronously from the timer or from now()
 * @param {(plan: any) => void} [opts.onBegin]  each time a wait starts
 * @param {() => boolean} [opts.busy]  her time is up, but a turn may still keep her
 */
export function createLeaving({ onLeave, onBegin = () => {}, busy = () => false }) {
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

  function due() {
    if (busy()) timer = setTimeout(due, BUSY_RECHECK_MS)
    else leave()
  }

  return {
    /** Her goodbye is said and she has not left yet. */
    get pending() { return pending },
    /** The player answered her goodbye and nobody has decided yet whether she goes. */
    get held() { return held },
    /** Start leaving in `ms`. A goodbye already on its way keeps its time. */
    begin(ms, newPlan) {
      if (pending) return false
      plan = newPlan
      pending = true
      held = false
      timer = setTimeout(due, ms)
      onBegin(plan)
      return true
    },
    /** The player said something to her: the goodbye waits. True when that stopped a leave. */
    hold() {
      if (!pending) return false
      clearTimeout(timer)
      timer = null; pending = false
      held = true
      return true
    },
    /** She stays: that goodbye is over. */
    answered() { held = false; if (!pending) plan = null },
    /** Nothing said that she stays: the goodbye stands, with a new wait. */
    resume(ms) {
      if (!held) return false
      return this.begin(ms, plan)
    },
    /** Leave right now if a goodbye is on its way. */
    now: leave,
  }
}

/** The small call that decides whether her goodbye stands. */
export function goodbyeQuestion({ game, lines }) {
  const tool = (name, description) => ({ name, description, input_schema: { type: 'object', properties: {}, additionalProperties: false } })
  return {
    systemBlocks: [{ type: 'text', text: `You are the companion ("you") in the conversation below. You are in ${game} with the player. You said goodbye and were about to leave the game, and then more was said. Read what the player means now and call one of the two tools. You are not speaking to anyone here, so write no text.` }],
    tools: [
      tool('leave_game', 'The goodbye stands. The player is going, and what came after it only rounds it off.'),
      tool('stay_in_game', 'The player wants you to stay after all, or they are not leaving yet: they want to go on or have something more for you.'),
    ],
    messages: [{ role: 'user', content: `The last lines, oldest first:\n${lines.join('\n')}\n\nDo you leave or stay?` }],
  }
}

/**
 * What that call picked, or null. Some models write the tool's name as text
 * instead of calling it; that is a pick too when it names only one of them.
 * @returns {'leave_game' | 'stay_in_game' | null}
 */
export function goodbyeChoice(resp) {
  const picked = (has) => {
    const names = ['leave_game', 'stay_in_game'].filter(has)
    return names.length === 1 ? names[0] : null
  }
  const uses = resp?.toolUses ?? []
  return uses.length ? picked((n) => uses.some((u) => u.name === n)) : picked((n) => String(resp?.text ?? '').includes(n))
}
