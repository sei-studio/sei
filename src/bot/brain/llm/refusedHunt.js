// 261230 (T857): finds the older line that gets every request refused.
//
// A refused request is made once more without the talk before the player's
// line. When that goes through, the cause may be in that talk, or it was
// chance. So the next request is a full one again. Refused once more, with
// the same way out, the cause is taken to be there: that talk stays out of
// the requests from then on. Once such a request went through by itself, each
// new line of the player's brings part of it back. What goes through is
// cleared, what is refused is halved, until one line is left that was refused
// itself. Only that one is kept from her, and the rest comes back at once.
//
// Extra calls: the first two refusals, then at most HUNT_TESTS, one per
// player line. When it finds nothing that helps, the search may start over,
// but never past HUNT_EXTRA_CALLS in all; from then on that talk just stays
// out. Shared by the bot and main; it knows ids, never words.

/** Refused tries while halving. 6 finds one line among 64; from more, up to 3 lines go together. */
export const HUNT_TESTS = 6
/** All the extra calls of one chat or game session, over every search. A refusal that was chance is not counted. */
export const HUNT_EXTRA_CALLS = 16

/** The part to bring back: the lines that did get an answer first, else the newer half. */
function partOf(group, unanswered) {
  const answered = group.filter((id) => !unanswered.includes(id))
  if (answered.length && answered.length < group.length) return answered
  return group.slice(Math.floor(group.length / 2))
}

export function createHunt() {
  let refusedOnce = false
  /** Not cleared yet: the cause is one of these, or more. @type {string[] | null} */
  let group = null
  /** The part of it that was refused last. @type {string[]} */
  let part = []
  /** One was found: is it all right with the rest back? */
  let found = false
  /** A request without the group went through. */
  let proven = false
  let tests = 0
  let extra = 0
  let spent = false
  /** Are lines of the group in the talk of the last request? They can be too old for it. */
  let inTalk = false
  const end = () => { group = null; inTalk = false; part = []; found = false; proven = false; refusedOnce = false; tests = 0 }

  return {
    /** Lines are left out for now. */
    get active() { return inTalk },
    /** No more searching: the talk before stays out. */
    get spent() { return spent },
    /**
     * What a request goes without. `test`: the player waits for it, so it can
     * be made again when it is refused, and brings part of the group back.
     * @param {string[]} older  the talk before the line, oldest first
     * @param {{ test?: boolean, unanswered?: string[] }} [opts]
     * @returns {{ out: string[], back: string[] }}
     */
    plan(older, { test = false, unanswered = [] } = {}) {
      const inView = (group ?? []).filter((id) => older.includes(id))
      inTalk = inView.length > 0
      const suspects = part.filter((id) => inView.includes(id))
      const back = !test || !proven || spent || !inView.length ? [] : found ? inView : partOf(suspects.length ? suspects : inView, unanswered)
      return { out: inView.filter((id) => !back.includes(id)), back }
    },
    /** That request went through. */
    accepted({ back }) {
      if (!group) refusedOnce = false
      else if (!back.length) proven = true
      else {
        group = group.filter((id) => !back.includes(id))
        part = part.filter((id) => !back.includes(id))
        if (!group.length) end()
      }
    },
    /**
     * That request was refused, and the same one without `older` went through.
     * @param {{ back: string[] }} plan
     * @param {string[]} older
     * @returns {string[]} the lines to keep from her from now on
     */
    fineWithout({ back }, older) {
      if (!older.length) return []
      if (!group && !refusedOnce) {
        refusedOnce = true
        return []
      }
      extra += 1
      if (spent || extra >= HUNT_EXTRA_CALLS) {
        spent = true
        group = [...older]
        return []
      }
      if (!group) {
        group = [...older]
        if (group.length > 1) return []
        const only = group
        end()
        return only
      }
      // Refused with none of them in it: the cause is something else.
      if (!back.length) {
        end()
        return []
      }
      found = false
      part = back
      tests += 1
      if (part.length > 1 && tests < HUNT_TESTS) return []
      group = group.filter((id) => !back.includes(id))
      part = []
      tests = 0
      found = true
      if (!group.length) end()
      return back
    },
  }
}
