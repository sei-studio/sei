// src/bot/brain/cutOrders.js
//
// 261230 (T856): the player's orders whose running action was cut off before
// it finished. An order written down with setGoal has its own hold
// (orchestrator taskHolds), but most orders are answered with the action
// alone. "make yourself a wooden pickaxe" got gather(oak_log), then "build a
// small wall here" replaced the gather, and when the wall was up her turn read
// "built 6/6 dirt" and a snapshot: that the logs were for the pickaxe, and
// that the wall had cut them off, was in no line of it. In 12 recorded runs
// she went back to the order twice.
//
// The code only keeps facts it knows without reading the lines: which line
// started which action, what finished for it, and which line (or fight) cut
// it off. Whether the later line was a detour, a replacement or a call-off is
// hers to judge from the words, so the note quotes them. An entry ends when
// she takes the work up again, when a goal is set for it, when she stops on a
// player's line and starts nothing (the orchestrator calls clear), after
// MAX_AGE_MS, or after it has been in front of her on MAX_SHOWN loops.

export const CUT_ORDER_MAX = 3
export const CUT_ORDER_MS = 300_000
export const CUT_ORDER_SHOWN_MAX = 3
const DID_MAX = 3

// What an action is aimed at: its args without amounts, so the same dig with
// a new count is the same work and a wall somewhere else is not.
function aimOf(input) {
  const a = input && typeof input === 'object' ? input : {}
  return JSON.stringify(Object.keys(a).sort()
    .filter((k) => typeof a[k] !== 'number' || k === 'x' || k === 'y' || k === 'z')
    .map((k) => [k, a[k]]))
}

/**
 * @param {object} deps
 * @param {(name: string, args: any) => string[]} deps.workItemsOf  items an action brings in ([] when unknown)
 * @param {(line: string, items: string[]) => string[]} [deps.namedItemsOf]  the items a line names; leave out for a game without item words
 * @param {(name: string, args: any) => string} deps.label
 * @param {number} [deps.maxAgeMs]
 */
export function createCutOrders({ workItemsOf, namedItemsOf = null, label, maxAgeMs = CUT_ORDER_MS }) {
  /** @type {Array<{ order: any, name: string, input: any, at: number, by: any, shown: number, shownIn: any }>} */
  let cuts = []

  const names = (line, items) => (namedItemsOf && items.length ? namedItemsOf(line, items).length > 0 : false)
  function sameWork(a, name, input) {
    const x = workItemsOf(a.name, a.input)
    const y = workItemsOf(name, input)
    if (x.length && y.length) return x.some((i) => y.includes(i))
    return a.name === name && aimOf(a.input) === aimOf(input)
  }
  // Looser, for a turn no player line started: she may take the order up by
  // another step of it (the craft the logs were for).
  function takesUp(cut, name, input) {
    if (sameWork(cut, name, input)) return true
    const items = workItemsOf(name, input)
    if (names(cut.order.line, items)) return true
    return cut.name === name && !(items.length && workItemsOf(cut.name, cut.input).length)
  }

  return {
    /** An order a player's line just started. */
    begin: ({ line, who = null, at = Date.now() }) => ({ line, who, at, did: [], last: null }),
    sameWork,
    /**
     * `running` ({ name, input, order }) was cut off. by: { line, who } |
     * { fight: true } | null. walk: only to come over to the player, who then
     * wants something there, so it waits for a later loop than `turn`. along:
     * to follow them, so it waits until she does something else (walkOver).
     */
    cut(running, by = null, { walk = false, along = false, turn = null } = {}) {
      const order = running?.order
      if (!order) return false
      cuts = [...cuts.filter((c) => c.order !== order && !(c.order.line === order.line && c.order.who === order.who)),
        { order, name: running.name, input: running.input, at: Date.now(), by, walk, along, turn, shown: 0, shownIn: null }].slice(-CUT_ORDER_MAX)
      return true
    },
    clear() { const n = cuts.length; cuts = []; return n },
    /** She does something other than follow them. */
    walkOver() { for (const c of cuts) c.along = false },
    /** Drop the orders a goal now carries. */
    drop(covers) { cuts = cuts.filter((c) => !covers(c)) },
    /**
     * She starts an action: the order it works for. A turn a player line
     * started works for that line's order (`order`); on any other turn a cut
     * order's work takes that order up again.
     */
    starting(order, name, input, { playerTurn = false } = {}) {
      let out = order ?? null
      if (!playerTurn && !(out?.last && sameWork(out.last, name, input))) {
        const hit = [...cuts].reverse().find((c) => takesUp(c, name, input))
        if (hit) { cuts = cuts.filter((c) => c !== hit); out = hit.order }
      }
      if (out) out.last = { name, input }
      return out
    },
    /** An action ran to its end. `text`: its result, when it did real work. */
    finished(order, name, input, text) {
      if (!text) return
      if (order) order.did = [...order.did, text].slice(-DID_MAX)
      // The same work done under a later line ("ok back to the logs"): the
      // cut order is done when that work was what its line asked for, and
      // one step further when it was not (the logs of a pickaxe).
      for (const c of [...cuts]) {
        if (c.order === order || !sameWork(c, name, input)) continue
        const items = workItemsOf(name, input)
        if (!items.length || !namedItemsOf || names(c.order.line, items)) cuts = cuts.filter((x) => x !== c)
        else c.order.did = [...c.order.did, text].slice(-DID_MAX)
      }
    },
    /**
     * The orders to put in front of her now, oldest first, with what was said
     * since. `turn` counts showings: several snapshots of one loop are one.
     * @param {{ turn?: any, heard?: Array<{ text: string, who?: string, at: number }>, stayLine?: string|null, sinceMax?: number }} opts
     */
    toShow({ turn = null, heard = [], stayLine = null, sinceMax = 2 } = {}) {
      const now = Date.now()
      cuts = cuts.filter((c) => now - c.at < maxAgeMs && (c.shown < CUT_ORDER_SHOWN_MAX || (turn != null && c.shownIn === turn)))
      const out = []
      for (const c of cuts) {
        if (c.along || (c.walk && turn != null && c.turn === turn)) continue
        // While she holds on the player's word, only an order that same line
        // cut off for something other than coming over ("eat something"
        // answered with stop and the bread).
        if (stayLine != null && (c.walk || c.by?.line !== stayLine)) continue
        if (turn == null || c.shownIn !== turn) { c.shown += 1; c.shownIn = turn }
        const since = heard.filter((l) => l.at > c.order.at && l.text !== c.order.line && l.text !== c.by?.line)
        out.push({
          who: c.order.who, line: c.order.line, doing: label(c.name, c.input), did: c.order.did,
          secs: Math.max(1, Math.round((now - c.at) / 1000)), by: c.by,
          since: since.slice(-sinceMax).map((l) => ({ who: l.who ?? null, line: l.text })),
        })
      }
      return out
    },
    get size() { return cuts.length },
  }
}
