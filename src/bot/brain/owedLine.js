/**
 * 261227 (T820): the player's line that is still waiting for an answer.
 *
 * Before this, a line lived only in the turn that was handed it. When that
 * turn's model call failed (two timeouts, a 5xx, the local call limit) or a
 * hit cut it, the turn ended and nothing asked for the line again: the player
 * got silence unless a later check-in happened to notice it in the chat
 * history. One record per session now holds the newest unanswered line. A turn
 * that ends without answering it re-queues it as an ordinary player line, so
 * the next try is a normal turn: a fresh snapshot, the running action left
 * alone, the check for lines written before the action ended.
 *
 * The orchestrator says what happened (opened / answered / declined / failed);
 * this file only decides whether and when to try again. A closed record is
 * never reopened, and only one is open at a time, so newer lines replace older
 * ones instead of building a backlog.
 */
import { byokQuotaVerdict } from './llm/quotaRefusal.js'
import { TERMINAL_CHATGPT_CODES } from './llm/responsesWire.js'
import { isModelUnavailableError } from './llm/modelRefusal.js'
import { idsIn, linesIn } from './lineTags.js'

/** Wait before each new try. Its length is the most extra tries a line gets (a hit can cut several in a row). */
export const OWED_WAITS_MS = Object.freeze([1_000, 4_000, 8_000])
/**
 * After a call that FAILED (an error or a timeout, not a hit) the waits grow
 * faster and there are fewer of them: the first call plus one per entry here,
 * so three failed calls end it. Each wait is spread (spreadWait), so sessions
 * that failed together do not all come back together.
 */
export const OWED_FAILED_WAITS_MS = Object.freeze([1_000, 8_000])
/**
 * No try starts, and no call gets its longer limit, past this age: the talk
 * has moved on. With the normal 12 s call limit a line takes at most 57 s,
 * and 37 s when every call is simply stuck.
 */
export const OWED_MAX_AGE_MS = 45_000
/**
 * The same after a 429. The server says when it takes calls again, up to 30 s
 * at a time, and a full minute's window takes two or three such waits. These
 * waits are the only thing that gets longer: they end it after three extra
 * tries, however few or many of the calls failed.
 */
export const OWED_LIMITED_MAX_AGE_MS = 120_000
/** Look again this soon when a try cannot start yet (no call left in the local limit, a loop between actions). */
export const OWED_RECHECK_MS = 1_000
/** Gemini words a per-minute limit like a used-up quota. One more try, this much later. */
export const OWED_SOFT_QUOTA_WAIT_MS = 10_000

/** A refused call (llm/refusedAnswer.js) is tried once more and no further: some of it is meant. */
export const OWED_REFUSED_TRIES = 1

/** At most this many lines wait to be asked on their own. */
const HELD_MAX = 3

/** 75% to 125% of the wait. */
export const spreadWait = (ms, random = Math.random) => Math.round(ms * (0.75 + random() * 0.5))

/** Can the same request work a few seconds later? A bad key, no credit or a rejected request cannot. */
export function canRecover(err) {
  if (!err) return true // cut by a hit, a timeout, the local call limit
  if (err.isTimeout === true || err.name === 'AbortError') return true
  if (err.code === 'OLLAMA_PROMPT_TOO_LONG') return false // the same prompt again (T891); the player was told
  if (TERMINAL_CHATGPT_CODES.includes(err.code) || isModelUnavailableError(err)) return false
  const status = Number(err.status ?? err.httpStatus)
  if (!Number.isFinite(status)) return true // no answer at all: a dropped connection
  // An expired Sei login is refreshed on the first 401 (maybeRecoverExpiredJwt).
  if (status === 401) return /jwt/i.test(String(err.message ?? ''))
  return status === 408 || status === 429 || status >= 500
}

/**
 * @param {object} o
 * @param {(rec: object) => void} o.send  queue the line again
 * @param {() => boolean} o.canCall  is a model call left in the local limit
 * @param {(err: any) => number} o.rateLimitWaitMs  the server's wait on a 429
 * @param {() => string} [o.llmKind]
 * @param {(what: {failed?: true, end?: string, older?: boolean}) => void} [o.note]  telemetry
 * @param {(ids: string[]) => void} [o.refusedLines]  the provider refuses these lines, alone and without the talk before them (llm/refusedTalk.js)
 * @param {{info?: Function}} [o.logger]
 * @param {() => number} [o.random]
 */
export function createOwedLine({ send, canCall, rateLimitWaitMs, llmKind = () => 'anthropic', note = () => {}, refusedLines = () => {}, logger = {}, random = Math.random }) {
  // retries: extra tries used. failures: calls that failed. acted: a turn on
  // the line started a game action (or stopped one) without a word.
  // limited: the last call for it was refused with a 429.
  // refusals: calls whose answer the provider refused. held: it waited in the
  // list below. shared: other lines were in the turn that was refused. A line's text carries its id (lineTags.js).
  /** @type {null | { lines: {text: string, at: number}[], data: object, at: number, retries: number, failures: number, acted: boolean, limited: boolean, refusals: number, held?: boolean, shared?: boolean, timer: any, queued: boolean }} */
  let open = null
  /**
   * 261230 (T857): lines that were in a refused turn without being the one it
   * was asked again for. Each is asked once on its own when the line before it
   * is through; until then no request holds them (heldIds), since any of them
   * may be the reason.
   * @type {{text: string, at: number, data: object}[]}
   */
  let held = []
  /** Lines that were refused for good. When it turns out that everything was refused then, they are held again (askAgain). */
  let refusedOnes = []

  const drop = () => {
    if (open?.timer) clearTimeout(open.timer)
    open = null
  }
  const hold = (lines, data) => { held = [...held, ...lines.map((l) => ({ ...l, data }))].slice(-HELD_MAX) }

  /** Nothing is open any more: the newest held line that is not too old. */
  function nextHeld() {
    held = held.filter((l) => Date.now() - l.at < OWED_MAX_AGE_MS)
    const next = open ? null : held.pop()
    if (!next) return
    const { data, ...line } = next
    open = { lines: [line], data, at: line.at, retries: 0, failures: 0, acted: false, limited: false, refusals: 1, held: true, shared: true, timer: null, queued: false }
    wait(open, OWED_WAITS_MS[0])
  }

  const tooOld = (rec, at) => at - rec.at > (rec.limited ? OWED_LIMITED_MAX_AGE_MS : OWED_MAX_AGE_MS)

  function giveUp(end, { older = false } = {}) {
    if (!open) return
    logger.info?.(`[sei/orch] player line given up: ${end} (extra tries: ${open.retries})`)
    const lines = end === 'refused' ? open.lines.flatMap((l) => idsIn(l.text)) : []
    if (lines.length) refusedOnes = [...refusedOnes, ...open.lines.map((l) => ({ ...l, data: open.data }))].slice(-HELD_MAX)
    drop()
    if (lines.length) { try { refusedLines(lines) } catch {} }
    try { note({ end, older }) } catch {}
    // The session is over, or no call can work.
    if (end === 'terminal' || end === 'stopped') held = refusedOnes = []
    else nextHeld()
  }

  function wait(rec, ms) {
    // What they asked for is done or under way. Handing the line over again
    // would present it as new, and she would do it twice.
    if (rec.acted) return giveUp('acted')
    if (tooOld(rec, Date.now() + ms)) return giveUp('expired')
    rec.queued = false
    rec.timer = setTimeout(() => {
      rec.timer = null
      if (rec !== open) return
      if (!canCall()) return wait(rec, OWED_RECHECK_MS)
      rec.queued = true
      send(rec)
    }, ms)
    rec.timer.unref?.()
  }

  return {
    get current() { return open },
    /** Is another try on its way? Then nothing else needs to look after the line. */
    get waiting() { return !!open && (open.timer !== null || open.queued) },
    /** The lines that wait to be asked on their own. @returns {string[]} */
    heldIds: () => held.flatMap((l) => idsIn(l.text)),
    /** Everything still unanswered, as it goes into the next try. */
    text: (rec) => rec.lines.map((l) => l.text).join('\n'),
    /** Too old to answer now? Asked again when a queued try really starts. */
    expired: (rec) => tooOld(rec, Date.now()),

    /**
     * A turn was handed a new player line. `carry`: not new after all, the
     * death hold sends it again (release), so its age and tries go on.
     */
    openLine({ text, data, carry = null }) {
      const now = Date.now()
      // An older line nobody answered goes with the new one, as it does when
      // two lines land during one call (pendingInterrupt).
      const has = idsIn(text)
      const rest = open && !open.acted ? open.lines.filter((l) => !idsIn(l.text).some((id) => has.includes(id)) && now - l.at < OWED_MAX_AGE_MS) : []
      // Not one that was just refused: it would take the new line down with
      // it. It is asked on its own later.
      const before = open?.refusals ? [] : rest
      if (open?.refusals) hold(rest, open.data)
      if (open) { try { note({ end: 'replaced', older: true }) } catch {} }
      drop()
      const at = carry?.at ?? now
      open = {
        lines: [...before, { text, at }], data, at,
        retries: carry?.retries ?? 0, failures: carry?.failures ?? 0, acted: carry?.acted ?? false, limited: carry?.limited ?? false, refusals: carry?.refusals ?? 0, held: carry?.held ?? false, shared: carry?.shared ?? false,
        timer: null, queued: false,
      }
      return open
    },
    /** Someone else sends the line again (the death hold). Returns what openLine needs to go on from here. */
    release() {
      const rec = open
      drop()
      return rec && { at: rec.at, retries: rec.retries, failures: rec.failures, acted: rec.acted, limited: rec.limited, refusals: rec.refusals, held: rec.held, shared: rec.shared }
    },
    /** A turn took the queued try. */
    taken(rec) { rec.queued = false },
    /** The try cannot start right now; look again shortly. Not counted. */
    later(rec) { wait(rec, OWED_RECHECK_MS) },
    /** A line of hers went out. */
    answered() { drop(); nextHeld() },
    giveUp,
    /**
     * Every request was refused when these lines were, and now one went
     * through (llm/refusedTalk.js): each is asked once more on its own, or a
     * "stop" from then would be lost.
     */
    askAgain(ids) {
      const back = refusedOnes.filter((l) => idsIn(l.text).some((id) => ids.includes(id)))
      if (!back.length) return
      refusedOnes = refusedOnes.filter((l) => !back.includes(l))
      held = [...back, ...held].slice(-HELD_MAX)
      nextHeld()
    },
    /** One call for it failed, and the same turn tries again. */
    noteFailed() {
      if (open) open.failures += 1
      try { note({ failed: true }) } catch {}
    },
    /** The turn ended and the line has no answer. */
    failed(err = null) {
      const rec = open
      if (!rec || rec.timer || rec.queued) return
      try { note({ failed: true }) } catch {}
      // No error: a hit cut the call, or it never left (the local limit).
      if (err) rec.failures += 1
      rec.limited = Number(err?.status) === 429
      if (!canRecover(err)) return giveUp('terminal')
      const softQuota = !!err && err.isTimeout !== true && byokQuotaVerdict(err, llmKind()) === 'soft'
      if (softQuota && rec.retries > 0) return giveUp('terminal')
      if (rec.acted) return giveUp('acted')
      if (err?.refused === true) {
        rec.refusals += 1
        if (rec.refusals > OWED_REFUSED_TRIES) return giveUp('refused')
        // Of several lines the newest is asked again first, alone.
        const all = rec.lines.flatMap((l) => { const own = linesIn(l.text); return own.length > 1 ? own.map((text) => ({ text, at: l.at })) : [l] })
        rec.lines = [all.pop()]
        rec.shared = all.length > 0
        hold(all, rec.data)
      }
      if (rec.retries >= OWED_WAITS_MS.length || (!rec.limited && rec.failures > OWED_FAILED_WAITS_MS.length)) return giveUp('attempts')
      let ms = err ? spreadWait(OWED_FAILED_WAITS_MS[Math.min(rec.retries, OWED_FAILED_WAITS_MS.length - 1)], random) : OWED_WAITS_MS[rec.retries]
      // The server's own wait is a floor, so it is only spread upwards.
      if (rec.limited) ms = Math.max(ms, Math.round(rateLimitWaitMs(err) * (1 + random() * 0.25)))
      if (softQuota) ms = Math.max(ms, OWED_SOFT_QUOTA_WAIT_MS)
      rec.retries += 1
      logger.info?.(`[sei/orch] player line not answered, trying again in ${ms}ms (try ${rec.retries}, failed calls ${rec.failures})`)
      wait(rec, ms)
    },
  }
}
