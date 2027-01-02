// The second way to Sei's cloud (261231, T906).
//
// api.sei.gg runs through Cloudflare. Some internet providers let a connection
// to Cloudflare open and then stop it after a small amount of data (public
// reports say 14 to 34 KB, both directions added up), so a chat turn, whose
// request alone is far bigger, never gets an answer. The same server also has
// an address that does not go through Cloudflare. This file decides which of
// the two a request uses; directRouteDispatcher.js applies it to every request
// Node's fetch sends to api.sei.gg, in main and in each bot.
//
// The rule: the normal address is used until there is evidence that it is
// broken AND the other one works. A request that is slow, or whose connection
// failed, only starts a CHECK: the same 40 KB upload, without any login, to
// both addresses. Only its outcome moves the route. An HTTP answer of any
// status is never a reason.
//
// The direct address counts as working only when POST /route-check answers 200
// with `x-sei-route: open`. A server that keeps that address shut (it answers
// 404 or 403 there) therefore leaves the app on the normal address, whatever
// happens; opening and closing it is the server's decision.

/** The only two hosts a request (and the login token on it) may go to, and the
 * only place either is written for the routing. */
export const MAIN_ORIGIN = 'https://api.sei.gg'
export const DIRECT_ORIGIN = 'https://sei-proxy.fly.dev'

export const CHECK_PATH = '/route-check'
export const OPEN_HEADER = 'x-sei-route'

/** Bytes the check uploads. Above every size reported for the cut (34 KB at
 * most), so it cannot slip through under it. */
export const CHECK_BYTES = 40 * 1024

export const ROUTE_TIMING = Object.freeze({
  /** No answer for this long: worth a check. The first token usually takes
   * 1.4 to 2.3 s, one in ten turns 3 to 7 s. A check does not touch the
   * request, so a slow turn on a good line just goes on. */
  suspectMs: 4_000,
  /** An upload gets longer, as if the line sent 50 KB/s: on a slow line the
   * check would take its share of it. */
  uploadBytesPerSecond: 50 * 1024,
  uploadExtraMaxMs: 4_000,
  /** Where that is more than `uploadExtraMaxMs` (200 KB), a check could not
   * save a turn within the bot's 12 s any more, only slow it down. Then as if
   * the line sent 25 KB/s, 20 s at most; a caller who gives up before that
   * starts the check. */
  bigUploadBytesPerSecond: 25 * 1024,
  bigUploadMaxMs: 20_000,
  /** Still nothing: a check is worth more now, so its pause is shorter. Under
   * the bot's 12 s limit for a turn. */
  suspectAgainMs: 10_000,
  /** The other address is asked this much later, so a good line (which
   * answers the check in well under a second) never needs it. */
  otherStartMs: 1_000,
  /** The current address counts as stalled when the other one is through and
   * this one is not after 3 s and twice the time the other one took. */
  minDeadlineMs: 3_000,
  /** A check never takes longer than this. */
  maxCheckMs: 8_000,
  /** A normal address that refuses or drops the check is asked once more this
   * long after that, before the route moves: a short hiccup is not a block. */
  confirmMs: 500,
  /** How long the direct address is used after a move. Then the normal one is
   * checked again. */
  firstRememberMs: 20 * 60_000,
  /** And how long when that check finds it still broken; also over a restart. */
  rememberMs: 24 * 60 * 60_000,
  /** Pause after a check that found the normal address fine, when an answer
   * is only late: 2 min, doubled each time up to 30 min. */
  okPauseMs: 2 * 60_000,
  okPauseMaxMs: 30 * 60_000,
  /** The same after 10 s without an answer. */
  longPauseMs: 60_000,
  longPauseMaxMs: 5 * 60_000,
  /** Pause after a check that found the other address unusable. */
  unusablePauseMs: 10 * 60_000,
  /** The same pauses when a connection really failed. */
  hardPauseMs: 20_000,
  hardUnusablePauseMs: 60_000,
  /** Answers that stopped half way: this many within the window count as
   * evidence even when the check itself gets through. */
  strikes: 2,
  strikeWindowMs: 10 * 60_000,
  /** Answers cut within this long of each other are one: a server restart or
   * another Wi-Fi cuts all of them at once. */
  strikeGapMs: 10_000,
  /** An answer that had begun counts as stopped after this much silence. */
  quietMs: 8_000,
  /** An error before anything was sent is held back at most this long for the
   * check; not at all once the caller has waited for `suspectAgainMs`. */
  holdMs: 5_000,
  /** The same when the connection broke later. */
  brokeHoldMs: 1_000,
})

/**
 * @typedef {'main' | 'direct'} Route
 * @typedef {{ route: Route, since: number, until: number }} RouteState
 *   `since` / `until`: epoch ms. `until` is 0 on main.
 * @typedef {'early' | 'no_answer' | 'answer_quiet' | 'connect_failed' | 'connection_broke' | 'answer_stopped' | 'expired'} Reason
 * @typedef {{ ok: boolean, kind: 'open' | 'answer' | 'closed' | 'connect' | 'cert' | 'stalled' | 'broke', ms: number }} ProbeResult
 * @typedef {'fine' | 'switched' | 'other_closed' | 'other_dead' | 'bad_cert'} Verdict
 * @typedef {'late' | 'long' | 'hard'} Weight  an answer is late; is missing after 10 s; a connection failed
 * @typedef {typeof ROUTE_TIMING} RouteTiming
 *
 * @typedef {object} RouteOptions
 * @property {string} [main]
 * @property {string} [direct]
 * @property {(origin: string, onConnected: () => void) => { done: Promise<ProbeResult>, cancel: () => void }} probe
 * @property {unknown} [state]  a remembered state (parsed, not trusted)
 * @property {boolean} [early]  check at the first request instead of waiting for trouble
 * @property {Partial<RouteTiming>} [timing]
 * @property {() => number} [now]   epoch ms, for what is remembered
 * @property {() => number} [mono]  ms that no clock change moves, for every wait
 * @property {(line: string) => void} [log]
 * @property {(state: RouteState) => void} [onChange]  this process changed the route
 * @property {(name: 'cloud_route_check' | 'cloud_route_switched' | 'cloud_route_result', props: Record<string, unknown>) => void} [onEvent]
 */

/** A remembered direct address whose time ran out is still where the first
 * requests go while the normal one is checked, unless it is older than this. */
const STALE_MS = 6 * 24 * 60 * 60_000

/** @type {RouteState} */
const ON_MAIN = Object.freeze({ route: 'main', since: 0, until: 0 })

/**
 * A remembered or received state, or null when it is junk, long over, or
 * further ahead than it can be (a clock that was changed).
 * @param {unknown} raw
 * @param {number} now
 * @param {number} [rememberMs]
 * @returns {RouteState | null}
 */
export function readRouteState(raw, now, rememberMs = ROUTE_TIMING.rememberMs) {
  const s = /** @type {Partial<RouteState> | null} */ (raw && typeof raw === 'object' ? raw : null)
  if (!s) return null
  if (s.route === 'main') return { ...ON_MAIN, since: Number(s.since) || 0 }
  if (s.route !== 'direct') return null
  const until = Number(s.until)
  if (!Number.isFinite(until) || until <= now - STALE_MS || until > now + rememberMs) return null
  return { route: 'direct', since: Number(s.since) || now, until }
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => /** @type {any} */ (setTimeout(r, Math.max(0, ms))).unref?.())

/**
 * Tells whether the computer slept: then every time limit of a check is over
 * at once and its connections are gone, which says nothing about the line.
 * @param {() => number} now
 */
function watchSleep(now) {
  let last = now()
  let slept = false
  const look = () => {
    const t = now()
    if (Math.abs(t - last) > 3_000) slept = true
    last = t
  }
  const timer = setInterval(look, 500)
  timer.unref?.()
  return {
    yes: () => {
      look()
      return slept
    },
    stop: () => clearInterval(timer),
  }
}

/** Which address this process uses, and the checks that decide it. */
export class DirectRoute {
  /** @param {RouteOptions} opts */
  constructor(opts) {
    this.main = opts.main ?? MAIN_ORIGIN
    this.direct = opts.direct ?? DIRECT_ORIGIN
    this.probe = opts.probe
    this.timing = { ...ROUTE_TIMING, ...(opts.timing ?? {}) }
    this.now = opts.now ?? Date.now
    this.mono = opts.mono ?? (() => performance.now())
    this.log = opts.log ?? (() => {})
    this.onChange = opts.onChange ?? (() => {})
    this.onEvent = opts.onEvent ?? (() => {})
    this.early = opts.early === true
    /** @type {RouteState} */
    this.state = readRouteState(opts.state, this.now(), this.timing.rememberMs) ?? ON_MAIN
    /** @type {Promise<Verdict | null> | null} */
    this.checking = null
    this.checks = 0
    this.lastCheckAt = -Infinity
    /** @type {Verdict} */
    this.lastVerdict = 'fine'
    this.finesInARow = 0
    /** @type {number[]} */
    this.strikeTimes = []
    /** Requests under way, told when the route changes.
     * @type {Set<{ onSwitch: () => void }>} */
    this.flights = new Set()
    /** The first finished request after a switch is reported once.
     * @type {{ route: Route } | null} */
    this.awaitingResult = null
  }

  /** @param {Route} route */
  originOf(route) {
    return route === 'direct' ? this.direct : this.main
  }

  get origin() {
    return this.originOf(this.state.route)
  }

  /** The address for a new request. Also where a remembered address that ran
   * out is looked at again: it stays in use until the check is through. */
  pick() {
    // Further ahead than it can be: the clock was set back.
    const left = this.state.until - this.now()
    if (this.state.route === 'direct' && (left <= 0 || left > this.timing.rememberMs)) void this.suspect('expired')
    else if (this.early && this.checks === 0 && this.state.route === 'main') void this.suspect('early')
    return this.origin
  }

  /**
   * Something looks wrong with the current address: check it, unless a check
   * runs already or a recent one answered the question. Resolves when the
   * route is settled, with the outcome or null when nothing was checked; the
   * caller then reads `origin`. Never rejects.
   * @param {Reason} reason
   * @param {{ weight?: Weight, startedAt?: number }} [o]  startedAt: on `mono`
   * @returns {Promise<Verdict | null>}
   */
  suspect(reason, o = {}) {
    if (this.checking) return this.checking
    if (this.mono() - this.lastCheckAt < this.pauseMs(o.weight ?? 'late')) return Promise.resolve(null)
    this.checks++
    const run = this.check(reason, o.startedAt ?? this.mono())
      .catch((err) => {
        this.log(`[route] check failed: ${err?.message ?? err}`)
        return null
      })
      .then((verdict) => {
        // Nothing learned (the computer slept): the next doubt may ask again.
        this.lastCheckAt = verdict ? this.mono() : -Infinity
        this.checking = null
        return verdict
      })
    this.checking = run
    return run
  }

  /** @param {Weight} weight */
  pauseMs(weight) {
    const t = this.timing
    if (this.lastVerdict !== 'fine' && this.lastVerdict !== 'switched') {
      return weight === 'hard' ? t.hardUnusablePauseMs : t.unusablePauseMs
    }
    if (weight === 'hard' || this.finesInARow === 0) return t.hardPauseMs
    const grown = 2 ** (this.finesInARow - 1)
    return weight === 'long' ? Math.min(t.longPauseMaxMs, t.longPauseMs * grown) : Math.min(t.okPauseMaxMs, t.okPauseMs * grown)
  }

  /**
   * @param {Reason} reason
   * @param {number} startedAt  when the request that raised it went out
   * @returns {Promise<Verdict | null>}  null = the computer slept meanwhile
   */
  async check(reason, startedAt) {
    const t = this.timing
    const slept = watchSleep(this.now)
    try {
      return await this.runCheck(reason, startedAt, t, slept)
    } finally {
      slept.stop()
    }
  }

  /**
   * @param {Reason} reason
   * @param {number} startedAt
   * @param {RouteTiming} t
   * @param {{ yes: () => boolean }} slept
   * @returns {Promise<Verdict | null>}
   */
  async runCheck(reason, startedAt, t, slept) {
    const from = this.state.route
    /** @type {Route} */
    const to = from === 'main' ? 'direct' : 'main'
    const t0 = this.mono()
    const left = () => t.maxCheckMs - (this.mono() - t0)
    let connected = false
    /** @type {ProbeResult | null} */
    let cur = null
    /** @type {ProbeResult | null} */
    let oth = null
    const curProbe = this.probe(this.originOf(from), () => (connected = true))
    const curDone = curProbe.done.then((r) => void (cur = r))
    // Two cases ask the other address in any case and let its answer decide:
    // answers that stopped half way (evidence of their own, even if the check
    // gets through), and a remembered direct address whose time is up (the
    // normal one is preferred as soon as it works).
    const both = reason === 'answer_stopped' || reason === 'expired'
    await Promise.race([curDone, sleep(both || reason === 'connect_failed' || reason === 'connection_broke' ? 0 : t.otherStartMs)])
    /** @type {{ done: Promise<ProbeResult>, cancel: () => void } | null} */
    let othProbe = null
    if (both || !(/** @type {ProbeResult | null} */ (cur)?.ok)) {
      othProbe = this.probe(this.originOf(to), () => {})
      const othDone = othProbe.done.then((r) => void (oth = r))
      const enough = both ? othDone : curDone.then(() => (cur?.ok ? undefined : othDone))
      await Promise.race([enough, othDone, sleep(left())])
      if (!cur) {
        const o = /** @type {ProbeResult | null} */ (oth)
        const until = o?.ok ? Math.min(t.maxCheckMs, Math.max(t.minDeadlineMs, 2 * o.ms)) : t.maxCheckMs
        await Promise.race([curDone, sleep(until - (this.mono() - t0))])
      }
    }
    // The normal address refused or dropped the check, and the direct one
    // works: ask the normal one once more.
    const [main, direct] = /** @type {(ProbeResult | null)[]} */ (from === 'main' ? [cur, oth] : [oth, cur])
    if (reason !== 'answer_stopped' && (main?.kind === 'connect' || main?.kind === 'broke') && direct?.ok) {
      await sleep(t.confirmMs)
      const again = this.probe(this.main, () => {})
      const r = await Promise.race([again.done, sleep(Math.min(t.minDeadlineMs, left())).then(() => null)])
      again.cancel()
      if (r?.ok) from === 'main' ? (cur = r) : (oth = r)
    }
    curProbe.cancel()
    othProbe?.cancel()
    if (slept.yes()) {
      this.log(`[route] check given up, the computer slept (${reason})`)
      return null
    }
    const c = /** @type {ProbeResult} */ (cur ?? { ok: false, kind: connected ? 'stalled' : 'connect', ms: this.mono() - t0 })
    const o = /** @type {ProbeResult | null} */ (oth) ?? (othProbe ? { ok: false, kind: 'stalled', ms: 0 } : null)
    /** @type {Verdict} */
    let verdict = 'fine'
    // Somebody in between shows a certificate of their own, or this computer's
    // clock is wrong. Not a block to go around.
    if (c.kind === 'cert') verdict = 'bad_cert'
    else if (!c.ok || both) {
      verdict = o?.ok ? 'switched' : c.ok ? 'fine' : o?.kind === 'closed' ? 'other_closed' : 'other_dead'
    }
    this.lastVerdict = verdict
    this.finesInARow = verdict === 'fine' ? this.finesInARow + 1 : 0
    this.onEvent('cloud_route_check', {
      route: from,
      reason,
      result: verdict,
      current: c.kind,
      ...(o ? { other: o.kind } : {}),
      check_ms: Math.round(this.mono() - t0),
    })
    if (verdict !== 'fine') this.log(`[route] ${from} ${c.kind}, ${to} ${o?.kind ?? 'not asked'} (${reason}): ${verdict}`)
    if (verdict === 'switched') this.moveTo(to, reason, { lostMs: this.mono() - startedAt })
    // Time is up and the normal address is still broken: keep the direct one.
    else if (reason === 'expired' && verdict === 'fine') this.keepDirect(o?.kind === 'cert' ? t.firstRememberMs : t.rememberMs)
    return verdict
  }

  /** @param {number} ms */
  keepDirect(ms) {
    if (this.state.route !== 'direct') return
    this.state = { ...this.state, until: this.now() + ms }
    this.onChange(this.state)
  }

  /**
   * @param {Route} route
   * @param {string} reason
   * @param {{ lostMs?: number }} [o]
   */
  moveTo(route, reason, o = {}) {
    const now = this.now()
    this.state = {
      route,
      since: now,
      until: route === 'direct' ? now + this.timing.firstRememberMs : 0,
    }
    this.strikeTimes = []
    this.awaitingResult = { route }
    this.log(`[route] now using ${route} (${reason})`)
    this.onEvent('cloud_route_switched', { route, reason, ...(o.lostMs !== undefined ? { lost_ms: Math.round(o.lostMs) } : {}) })
    this.onChange(this.state)
    this.tellFlights()
  }

  /**
   * Take over what another process of the app (main, or a bot) found out.
   * Never reported back through onChange.
   * @param {unknown} raw
   * @returns {boolean} whether anything changed
   */
  adopt(raw) {
    const s = readRouteState(raw, this.now(), this.timing.rememberMs)
    if (!s) return false
    if (s.route === this.state.route) {
      if (s.until <= this.state.until) return false
      this.state = { ...this.state, until: s.until }
      return true
    }
    // An older message that crossed a newer decision of our own.
    if (s.since < this.state.since && this.state.since <= this.now()) return false
    this.state = s
    this.strikeTimes = []
    this.awaitingResult = null
    this.log(`[route] now using ${s.route} (told by another process)`)
    this.tellFlights()
    return true
  }

  tellFlights() {
    for (const f of [...this.flights]) f.onSwitch()
  }

  /** The server refused a request because it came in directly. It did so
   * before looking at the request, so nothing happened to it. */
  directClosed() {
    if (this.state.route !== 'direct') return
    this.lastVerdict = 'other_closed'
    this.lastCheckAt = this.mono()
    this.moveTo('main', 'direct_closed')
  }

  /** An answer from `origin` stopped half way and never went on. */
  strike(/** @type {string} */ origin) {
    if (origin !== this.origin) return
    const now = this.mono()
    if (now - (this.strikeTimes.at(-1) ?? -Infinity) < this.timing.strikeGapMs) return
    this.strikeTimes = [...this.strikeTimes.filter((at) => now - at < this.timing.strikeWindowMs), now]
    if (this.strikeTimes.length >= this.timing.strikes) {
      this.strikeTimes = []
      void this.suspect('answer_stopped', { weight: 'hard' })
    }
  }

  /**
   * A request ended on `origin`. Reports the first one after a switch.
   * @param {string} origin
   * @param {{ ok: boolean, ms: number, repeated: boolean }} r
   */
  noteResult(origin, r) {
    const w = this.awaitingResult
    if (!w || origin !== this.originOf(w.route)) return
    this.awaitingResult = null
    this.onEvent('cloud_route_result', { route: w.route, ok: r.ok, ms: Math.round(r.ms), repeated: r.repeated })
  }
}
