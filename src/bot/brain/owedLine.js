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

/** Wait before each new try. Its length is the number of extra tries. */
export const OWED_WAITS_MS = Object.freeze([1_000, 4_000, 8_000])
/** A line this old is not tried again: the talk has moved on. */
export const OWED_MAX_AGE_MS = 60_000
/** Look again this soon when a try cannot start yet (no call left in the local limit, a loop between actions). */
export const OWED_RECHECK_MS = 1_000
/** Gemini words a per-minute limit like a used-up quota. One more try, this much later. */
export const OWED_SOFT_QUOTA_WAIT_MS = 10_000

/** Can the same request work a few seconds later? A bad key, no credit or a rejected request cannot. */
export function canRecover(err) {
  if (!err) return true // cut by a hit, a timeout, the local call limit
  if (err.isTimeout === true || err.name === 'AbortError') return true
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
 * @param {{info?: Function}} [o.logger]
 */
export function createOwedLine({ send, canCall, rateLimitWaitMs, llmKind = () => 'anthropic', note = () => {}, logger = {} }) {
  /** @type {null | { lines: {text: string, at: number}[], data: object, at: number, retries: number, timer: any, queued: boolean }} */
  let open = null

  const drop = () => {
    if (open?.timer) clearTimeout(open.timer)
    open = null
  }

  function giveUp(end, { older = false } = {}) {
    if (!open) return
    logger.info?.(`[sei/orch] player line given up: ${end} (extra tries: ${open.retries})`)
    drop()
    try { note({ end, older }) } catch {}
  }

  function wait(rec, ms) {
    if (Date.now() + ms - rec.at > OWED_MAX_AGE_MS) return giveUp('expired')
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
    /** Everything still unanswered, as it goes into the next try. */
    text: (rec) => rec.lines.map((l) => l.text).join('\n'),

    /** A turn was handed a new player line. */
    openLine({ text, data }) {
      const now = Date.now()
      // An older line nobody answered goes with the new one, as it does when
      // two lines land during one call (pendingInterrupt).
      const has = text.split('\n')
      const before = open ? open.lines.filter((l) => !has.includes(l.text) && now - l.at < OWED_MAX_AGE_MS) : []
      if (open) { try { note({ end: 'replaced', older: true }) } catch {} }
      drop()
      open = { lines: [...before, { text, at: now }], data, at: now, retries: 0, timer: null, queued: false }
      return open
    },
    /** A turn took the queued try. */
    taken(rec) { rec.queued = false },
    /** The try cannot start right now; look again shortly. Not counted. */
    later(rec) { wait(rec, OWED_RECHECK_MS) },
    /** A line of hers went out. */
    answered: drop,
    giveUp,
    /** One call for it failed. */
    noteFailed() { try { note({ failed: true }) } catch {} },
    /** The turn ended and the line has no answer. */
    failed(err = null) {
      const rec = open
      if (!rec || rec.timer || rec.queued) return
      try { note({ failed: true }) } catch {}
      if (!canRecover(err)) return giveUp('terminal')
      const softQuota = !!err && err.isTimeout !== true && byokQuotaVerdict(err, llmKind()) === 'soft'
      if (softQuota && rec.retries > 0) return giveUp('terminal')
      if (rec.retries >= OWED_WAITS_MS.length) return giveUp('attempts')
      let ms = OWED_WAITS_MS[rec.retries]
      if (Number(err?.status) === 429) ms = Math.max(ms, rateLimitWaitMs(err))
      if (softQuota) ms = Math.max(ms, OWED_SOFT_QUOTA_WAIT_MS)
      rec.retries += 1
      logger.info?.(`[sei/orch] player line not answered, trying again in ${ms}ms (${rec.retries}/${OWED_WAITS_MS.length})`)
      wait(rec, ms)
    },
  }
}
