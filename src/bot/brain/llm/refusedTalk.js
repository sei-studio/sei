// 261230 (T857): what the requests go without after a refusal. Shared by the
// bot and main; it knows ids, never words, and lives in memory only.
//
// Older talk. A refused request is made once more without the talk before the
// player's line. When that goes through, it may have been chance, so the next
// request has everything again. Refused once more with the same way out, that
// talk stays out from then on, all of it. Never look for the one line in it
// that is the cause: a refusal can come from two lines together (their age and
// what they ask for), and clearing one of them alone takes away her reason to
// say no.
//
// The line itself. Refused with and without the older talk, a line is left out
// but not yet hidden: when every request is refused, the line is not the cause.
// The next request, without it, decides. It goes through: hidden for good.
// Refused as well: that says nothing about the lines that wait. Once a request
// went through again they are read again, and hidden only if that is refused.

/** @typedef {{ older: string[], out: string[], back: string[], cut: boolean, asked: boolean, alone: boolean }} RefusedPlan */

export function createRefusedTalk() {
  /** Older talk that stays out. */
  const out = new Set()
  /** One refusal had that way out, and no full request went through since. */
  let once = false
  /** Lines refused with and without older talk. @type {string[]} */
  let waiting = []
  /** One line, and nothing was asked since it was refused. */
  let refusedLast = false
  /** A request without them went through. */
  let fineWithout = false
  /** Did the last request go without older talk? */
  let missing = false
  /** The last refused request had lines in it that wait. */
  let tried = false
  const decided = (ids) => {
    waiting = waiting.filter((id) => !ids.includes(id))
    refusedLast = false
    fineWithout = waiting.length > 0
  }

  return {
    /** Lines that are out until it is clear whether they are the cause. @returns {readonly string[]} */
    get waiting() { return waiting },
    /** Those of them that may be asked again: a request without them went through. @returns {readonly string[]} */
    get mayReturn() { return fineWithout ? waiting : [] },
    /** Is it older talk that stays out? */
    staysOut: (id) => out.has(id),
    /** Is anything left out for now? */
    get active() { return waiting.length > 0 || missing },
    /**
     * What a request goes without.
     * @param {string[]} talk  the talk before the line it answers, oldest first
     * @param {{ own?: string[], cut?: boolean, asked?: boolean, alone?: boolean, counts?: boolean }} [o]
     *   own: the lines it answers. cut: the second request for a refused line.
     *   asked: the player waits for it. alone: no other line shared the refused
     *   turn. counts: its end is reported here (passed, refused).
     * @returns {RefusedPlan}
     */
    plan(talk, { own = [], cut = false, asked = false, alone = true, counts = true } = {}) {
      const back = waiting.filter((id) => own.includes(id) || (counts && !cut && fineWithout && talk.includes(id)))
      const older = talk.filter((id) => !waiting.includes(id))
      const without = cut ? older : older.filter((id) => out.has(id))
      missing = without.length > 0
      return { older, out: [...without, ...waiting.filter((id) => !back.includes(id))], back, cut, asked, alone }
    },
    /** That request went through. @param {RefusedPlan} plan @returns {string[]} lines to hide for good */
    passed({ older, back, cut, asked, alone }) {
      if (asked && !cut) once = false
      else if (cut && alone && !tried && older.length) {
        if (once) for (const id of older) out.add(id)
        once = !once
      }
      tried = false
      const hide = refusedLast ? waiting : []
      if (back.length || hide.length) decided([...back, ...hide])
      else fineWithout = waiting.length > 0
      return hide
    },
    /** That request was refused. @param {RefusedPlan} plan @returns {string[]} lines to hide for good */
    refused({ back }) {
      tried = back.length > 0
      if (!tried) refusedLast = fineWithout = false
      const hide = tried && fineWithout ? back : []
      if (hide.length) decided(hide)
      return hide
    },
    /** These lines were refused with and without the talk before them. @param {string[]} ids */
    refusedAlone(ids) {
      if (!waiting.length) refusedLast = true
      waiting = [...waiting, ...ids.filter((id) => !waiting.includes(id))]
    },
  }
}
