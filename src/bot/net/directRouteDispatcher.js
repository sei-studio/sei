// Applies the route directRoute.js decides to every request Node's fetch sends
// to api.sei.gg (261231, T906), and tells it when one looks stuck.
//
// It is undici's global dispatcher, in front of whatever was there (the
// system-proxy dispatcher in main, Node's own Agent in most bots), so every
// caller is covered without a change: chat, voice, portraits, skins, billing,
// and the SDKs. It swaps the ORIGIN of a request to the one address for the
// other, and only that one address: a request to any other host, and
// Cloudflare's own /cdn-cgi/ pages, pass through untouched. The system proxy
// is then looked up for the address actually used.
//
// SENDING AGAIN. A request is sent to the other address, once, only when
//   - nothing of it had been sent (no connection yet), or
//   - it reads (GET), or
//   - it is a paid reply (PAID_WITH_ID): both tries carry one id, by which the
//     server answers and charges it once, even if the first try had arrived
//     and is only slow (sei-proxy anthropic/sharedTurn.ts), or
//   - the direct address refused it at the door (403 forbidden_origin).
// Anything else might have been done already, so it is left alone and ends the
// way it always did. Once an answer has begun nothing is repeated.

import { randomUUID } from 'node:crypto'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
// The class undici's own Dispatcher export is, without the package (see
// proxyDispatcher.js).
import DispatcherBase from 'undici/lib/dispatcher/dispatcher.js'
import { CHECK_BYTES, CHECK_PATH, DIRECT_ORIGIN, DirectRoute, MAIN_ORIGIN, OPEN_HEADER } from './directRoute.js'
import { currentDispatcher, freshLike, setGlobalDispatcher } from './systemProxy.js'

const Dispatcher = /** @type {typeof import('undici').Dispatcher} */ (DispatcherBase)

/** Replies that cost playtime. The server knows a repeat of these by its id
 * (nothing else may be repeated once it was sent). */
const PAID_WITH_ID = new Set(['/v1/messages', '/vision/v1/messages'])
export const REQUEST_ID_HEADER = 'x-sei-request-id'
/** On the second try: the server then also asks its other machine. */
export const REPEAT_HEADER = 'x-sei-request-repeat'

/** A certificate that does not fit is not a blocked line: never go around it. */
const CERT_RE = /^(CERT_|SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_|ERR_TLS_CERT)/

/** @param {unknown} err */
function isCertError(err) {
  let e = /** @type {any} */ (err)
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++, e = e.cause) {
    if (typeof e.code === 'string' && CERT_RE.test(e.code)) return true
  }
  return false
}

const later = (/** @type {() => void} */ fn, /** @type {number} */ ms) => {
  const t = setTimeout(fn, Math.max(0, ms))
  t.unref?.()
  return t
}

/** @param {any[] | undefined} raw @param {string} name */
function rawHeader(raw, name) {
  for (let i = 0; raw && i + 1 < raw.length; i += 2) {
    if (String(raw[i]).toLowerCase() === name) return String(raw[i + 1])
  }
  return ''
}

/** A request body that can be read a second time from the start. */
class ReplayBody {
  /** @param {AsyncIterable<any> | Iterable<any>} source */
  constructor(source) {
    const s = /** @type {any} */ (source)
    this.it = s[Symbol.asyncIterator] ? s[Symbol.asyncIterator]() : s[Symbol.iterator]()
    /** @type {any[]} */
    this.chunks = []
    /** Index of chunks[0] in the whole body (grows once `released`). */
    this.base = 0
    this.released = false
    this.done = false
    /** @type {{ err: unknown } | null} */
    this.failed = null
    /** @type {Promise<void> | null} */
    this.pulling = null
  }

  pull() {
    this.pulling ??= Promise.resolve(this.it.next())
      .then(
        (r) => {
          if (r.done) this.done = true
          else this.chunks.push(r.value)
        },
        (err) => {
          this.failed = { err }
        },
      )
      .finally(() => {
        this.pulling = null
      })
    return this.pulling
  }

  async *open() {
    for (let i = 0; ; ) {
      if (i - this.base < this.chunks.length) {
        const chunk = this.chunks[i - this.base]
        i++
        if (this.released) {
          this.chunks.splice(0, i - this.base)
          this.base = i
        }
        yield chunk
      } else if (this.failed) throw this.failed.err
      else if (this.done) return
      else await this.pull()
    }
  }

  /** No second reading any more: stop keeping what was read. */
  release() {
    this.released = true
  }

  close() {
    this.release()
    this.chunks = []
    if (!this.done && !this.failed) {
      try {
        void Promise.resolve(this.it.return?.()).catch(() => {})
      } catch {
        /* the source's problem */
      }
    }
  }
}

/** @param {any} body */
function isStream(body) {
  return (
    body !== null && typeof body === 'object' && !(body instanceof Uint8Array) &&
    (typeof body[Symbol.asyncIterator] === 'function' || typeof body[Symbol.iterator] === 'function')
  )
}

/** Declared body size, from the headers fetch computed. @param {any} opts */
function bodySize(opts) {
  if (typeof opts.body === 'string') return Buffer.byteLength(opts.body)
  if (opts.body instanceof Uint8Array) return opts.body.byteLength
  const flat = withHeaders(opts.headers, {})
  const pairs = Array.isArray(flat) ? flat.flatMap((_, i) => (i % 2 ? [] : [[flat[i], flat[i + 1]]])) : Object.entries(flat)
  for (const [k, v] of pairs) {
    if (String(k).toLowerCase() === 'content-length') return Number(v) || 0
  }
  return 0
}

/** @param {number} size @param {import('./directRoute.js').RouteTiming} t */
export function patienceFor(size, t) {
  const extra = (size / t.uploadBytesPerSecond) * 1000
  if (extra <= t.uploadExtraMaxMs) return t.suspectMs + extra
  return Math.min(t.bigUploadMaxMs, t.suspectMs + (size / t.bigUploadBytesPerSecond) * 1000)
}

/** @param {any} h  headers in any form undici takes @param {Record<string, string>} more */
function withHeaders(h, more) {
  const extra = Object.entries(more)
  if (Array.isArray(h)) return [...h, ...extra.flat()]
  if (h && typeof h[Symbol.iterator] === 'function') return [...h, ...extra].flat()
  return { ...h, ...more }
}

/**
 * One try of a request on one address.
 * @typedef {object} Attempt
 * @property {string} origin
 * @property {number} at
 * @property {boolean} live
 * @property {boolean} connected  undici is writing it (before that nothing was sent)
 * @property {((reason?: any) => void) | null} abort
 * @property {boolean} answered
 * @property {boolean} paused     the caller is not reading right now
 * @property {number} lastDataAt
 * @property {boolean} quiet      a gap was reported and nothing came since
 * @property {{ args: any[], chunks: Buffer[], size: number } | null} held  a 403 that may be the closed door
 */

/** One request of a caller, over at most a few attempts. */
class Flight {
  /**
   * @param {DirectRouteDispatcher} owner
   * @param {any} opts
   * @param {any} handler
   */
  constructor(owner, opts, handler) {
    this.owner = owner
    this.route = owner.route
    this.opts = opts
    this.handler = handler
    this.body = isStream(opts.body) ? new ReplayBody(opts.body) : null
    this.method = String(opts.method ?? 'GET').toUpperCase()
    this.path = String(opts.path).split('?')[0]
    this.id = this.method === 'POST' && PAID_WITH_ID.has(this.path) ? randomUUID() : ''
    /** The direct address does not take this one: it stays on the normal one. */
    this.mainOnly = false
    /** @type {Attempt[]} earlier tries kept open until a later one is answered */
    this.earlier = []
    /** How long this one may go without an answer before that is odd. */
    this.patience = patienceFor(bodySize(opts), this.route.timing)
    this.startedAt = this.route.mono()
    this.over = false
    this.announced = false
    this.repeats = 0
    this.aborted = false
    this.status = 0
    /** @type {{ err: any } | null} */
    this.holding = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.timer = null
    /** @type {Attempt} */
    this.cur = this.newAttempt(this.route.pick())
  }

  /** @param {string} origin @returns {Attempt} */
  newAttempt(origin) {
    return {
      origin, at: this.route.mono(), live: true, connected: false, abort: null,
      answered: false, paused: false, lastDataAt: 0, quiet: false, held: null,
    }
  }

  start() {
    this.route.flights.add(this)
    return this.send()
  }

  send() {
    const a = this.cur
    this.timer = later(() => this.noAnswer(a, false), this.patience)
    const opts = { ...this.opts, origin: a.origin, ...(this.body ? { body: this.body.open() } : {}) }
    if (this.id) {
      opts.headers = withHeaders(opts.headers, { [REQUEST_ID_HEADER]: this.id, ...(this.repeats ? { [REPEAT_HEADER]: '1' } : {}) })
    }
    return this.owner.inner.dispatch(opts, this.handlerFor(a))
  }

  /** @param {Attempt} a @param {boolean} long */
  noAnswer(a, long) {
    if (!a.live || this.over || a.answered || this.holding) return
    if (this.mainOnly || this.tryMove()) return
    if (!long) {
      const t = this.route.timing
      this.timer = later(() => this.noAnswer(a, true), Math.max(t.suspectAgainMs - this.patience, t.suspectMs / 2))
    }
    void this.route.suspect('no_answer', { weight: long ? 'long' : 'late', startedAt: this.startedAt })
  }

  /** The route changed (a check of ours, of another request, of another process). */
  onSwitch() {
    const a = this.cur
    if (this.over || a.answered || this.holding) return
    // Its line is known to be bad now: no more time for the upload.
    const left = this.route.timing.suspectMs - (this.route.mono() - a.at)
    if (!a.connected || left <= 0) return void this.tryMove()
    this.stopTimer()
    this.timer = later(() => this.noAnswer(a, false), left)
  }

  /** Send it again on the address in use now, if that is another one and safe. */
  tryMove() {
    const a = this.cur
    if (this.over || this.mainOnly || a.answered || a.origin === this.route.origin || !this.mayRepeat(a)) return false
    this.repeat()
    return true
  }

  /** @param {Attempt} a */
  mayRepeat(a) {
    if (this.repeats >= 2 || this.body?.failed) return false
    return !a.connected || this.safeToRepeat()
  }

  safeToRepeat() {
    return this.id !== '' || this.method === 'GET' || this.method === 'HEAD'
  }

  repeat(origin = this.route.origin) {
    const a = this.cur
    // With an id the first try stays open until the second is answered: if it
    // did arrive, the server goes on with it and answers both. Hanging up
    // would stop it, and the player would wait for a new reply.
    if (this.id && a.live && a.connected) {
      a.live = false
      this.stopTimer()
      this.earlier.push(a)
    } else this.drop(a)
    this.holding = null
    this.repeats++
    this.cur = this.newAttempt(origin)
    try {
      this.send()
    } catch (err) {
      this.fail(err)
    }
  }

  /** @param {Attempt} a */
  drop(a) {
    a.live = false
    this.stopTimer()
    a.abort?.(new Error('moved to the other address'))
  }

  dropEarlier() {
    for (const a of this.earlier.splice(0)) this.drop(a)
  }

  stopTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  end() {
    this.over = true
    this.stopTimer()
    this.dropEarlier()
    this.route.flights.delete(this)
    this.body?.close()
  }

  /** @param {any} err */
  fail(err) {
    if (this.over) return
    this.end()
    this.cur.live = false
    this.handler.onError?.(err)
  }

  /** The caller gave up (interrupt, its own time limit). @param {any} [reason] */
  abortByCaller(reason) {
    if (this.over) return
    const a = this.cur
    if (this.holding || !a.abort) {
      const err = reason ?? Object.assign(new Error('Request aborted'), { name: 'AbortError', code: 'UND_ERR_ABORTED' })
      this.drop(a)
      this.fail(err)
      return
    }
    this.aborted = true
    a.abort(reason)
  }

  /**
   * A connection error before any answer. Held back while the check runs only
   * when the request could go to the other address afterwards.
   * @param {Attempt} a
   * @param {any} err
   */
  broke(a, err) {
    this.stopTimer()
    if (this.aborted) {
      // Waited long and gave up: no answer here either.
      const waited = this.route.mono() - a.at
      if (waited >= this.route.timing.quietMs) this.report(a, false)
      if (waited >= this.route.timing.suspectAgainMs && !this.mainOnly) void this.route.suspect('no_answer', { weight: 'long', startedAt: this.startedAt })
      return this.fail(err)
    }
    if (this.mainOnly || this.body?.failed || isCertError(err)) return this.fail(err)
    if (this.tryMove()) return
    const checked = this.route.suspect(a.connected ? 'connection_broke' : 'connect_failed', { weight: 'hard', startedAt: this.startedAt })
    const couldRepeat = this.repeats < 2 && (!a.connected || this.safeToRepeat())
    if (!couldRepeat) return this.fail(err)
    const holding = { err }
    this.holding = holding
    /** @param {import('./directRoute.js').Verdict | null} verdict */
    const settle = (verdict) => {
      if (this.over || this.holding !== holding) return
      this.holding = null
      if (this.tryMove()) return
      // A hiccup: nothing was sent and the address answers again.
      if (verdict === 'fine' && !a.connected) return this.repeat(a.origin)
      this.fail(err)
    }
    const t = this.route.timing
    const waited = this.route.mono() - this.startedAt
    this.timer = later(() => settle(null), a.connected ? t.brokeHoldMs : waited >= t.suspectAgainMs ? 0 : t.holdMs)
    void checked.then(settle)
  }

  /** For "did the next reply work" after a switch: requests a player waits
   * for, not sign-in, library or keep-warm traffic. @param {Attempt} a @param {boolean} ok */
  report(a, ok) {
    if (this.mainOnly || /^\/(supabase|health)\b/.test(this.path)) return
    this.route.noteResult(a.origin, { ok, ms: this.route.mono() - a.at, repeated: this.repeats > 0 })
  }

  /** @param {Attempt} a */
  watchAnswer(a) {
    this.timer = later(() => {
      if (!a.live || this.over) return
      const gap = this.route.mono() - a.lastDataAt
      if (!a.paused && !a.quiet && gap >= this.route.timing.suspectMs) {
        a.quiet = true
        void this.route.suspect('answer_quiet', { startedAt: a.lastDataAt })
      }
      this.watchAnswer(a)
    }, a.quiet || a.paused ? this.route.timing.suspectMs : this.route.timing.suspectMs - (this.route.mono() - a.lastDataAt))
  }

  /** @param {Attempt} a @param {number} status @param {any[]} args */
  answer(a, status, args) {
    a.answered = true
    a.lastDataAt = this.route.mono()
    this.status = status
    this.stopTimer()
    this.dropEarlier()
    this.body?.release()
    this.watchAnswer(a)
    const [s, raw, resume, text] = args
    const go = () => {
      a.paused = false
      a.lastDataAt = this.route.mono()
      resume()
    }
    return this.handler.onHeaders(s, raw, go, text)
  }

  /** Hand a held 403 on after all. @param {Attempt} a */
  unhold(a) {
    const h = a.held
    if (!h) return true
    a.held = null
    let more = this.answer(a, 403, h.args)
    for (const c of h.chunks) more = this.handler.onData(c)
    return more
  }

  /** Whether a held 403 is the shut door: of the whole direct address, or only
   * of this path (`scope: 'path'`, the rest of it is open).
   * @param {Attempt} a @returns {'' | 'all' | 'path'} */
  closedDoor(a) {
    const h = /** @type {NonNullable<Attempt['held']>} */ (a.held)
    try {
      const raw = Buffer.concat(h.chunks)
      const enc = rawHeader(h.args[1], 'content-encoding')
      const text = (enc === 'br' ? brotliDecompressSync(raw) : enc === 'gzip' ? gunzipSync(raw) : raw).toString('utf8')
      const body = JSON.parse(text)
      if (body?.error !== 'forbidden_origin') return ''
      return body.scope === 'path' ? 'path' : 'all'
    } catch {
      return ''
    }
  }

  /** @param {Attempt} a */
  handlerFor(a) {
    const h = this.handler
    return {
      onConnect: (/** @type {any} */ abort, /** @type {any} */ context) => {
        if (!a.live) return abort(new Error('moved to the other address'))
        a.abort = abort
        a.connected = true
        // The caller hears of a connection once, and gets an abort that
        // always reaches the attempt in use. If it already gave up it aborts
        // here, before a byte is written.
        if (!this.announced) {
          this.announced = true
          h.onConnect?.((/** @type {any} */ reason) => this.abortByCaller(reason), context)
        }
      },
      onResponseStarted: () => {
        if (a.live) h.onResponseStarted?.()
      },
      onBodySent: (/** @type {any} */ chunk) => {
        if (a.live) h.onBodySent?.(chunk)
      },
      onRequestSent: () => {
        if (a.live) h.onRequestSent?.()
      },
      onHeaders: (/** @type {number} */ status, /** @type {any} */ raw, /** @type {any} */ resume, /** @type {any} */ text) => {
        if (!a.live) return false
        if (status < 200) return h.onHeaders(status, raw, resume, text)
        if (status === 403 && a.origin === this.route.direct && this.repeats < 2) {
          this.stopTimer()
          a.held = { args: [status, raw, resume, text], chunks: [], size: 0 }
          return true
        }
        return this.answer(a, status, [status, raw, resume, text])
      },
      onData: (/** @type {Buffer} */ chunk) => {
        if (!a.live) return false
        if (a.held) {
          a.held.chunks.push(Buffer.from(chunk))
          a.held.size += chunk.length
          return a.held.size > 1024 ? this.unhold(a) : true
        }
        a.lastDataAt = this.route.mono()
        a.quiet = false
        const more = h.onData(chunk)
        a.paused = more === false
        return more
      },
      onComplete: (/** @type {any} */ trailers) => {
        if (!a.live) return
        if (a.held) {
          const closed = this.closedDoor(a)
          if (closed) {
            a.live = false
            if (closed === 'all') this.route.directClosed()
            else this.mainOnly = true
            this.repeat(closed === 'all' ? undefined : this.route.main)
            return
          }
          this.unhold(a)
        }
        a.live = false
        this.end()
        this.report(a, this.status < 500)
        h.onComplete(trailers)
      },
      onError: (/** @type {any} */ err) => {
        if (!a.live) return
        if (!a.answered && !a.held) return this.broke(a, err)
        a.live = false
        // An answer that began and stopped: gave up on by the caller after a
        // long silence, or cut. Not a caller that simply no longer wants it.
        const gap = this.route.mono() - a.lastDataAt
        if (a.answered && !a.paused && (this.aborted ? gap >= this.route.timing.quietMs : true)) this.route.strike(a.origin)
        if (!this.aborted) this.report(a, false)
        this.fail(err)
      },
    }
  }
}

export class DirectRouteDispatcher extends Dispatcher {
  /**
   * @param {DirectRoute} route
   * @param {any} inner  the dispatcher that sends the requests
   */
  constructor(route, inner) {
    super()
    this.route = route
    this.inner = inner
  }

  /** The same routing with no pooled connections (systemProxy.js
   * freshDispatcher). @param {(d: any) => any} like */
  fresh(like) {
    return new DirectRouteDispatcher(this.route, like(this.inner) ?? this.inner)
  }

  /** @param {any} opts @param {any} handler */
  dispatch(opts, handler) {
    const { route } = this
    const origin = opts?.origin instanceof URL ? opts.origin.origin : opts?.origin
    if (origin !== route.main || String(opts.path).startsWith('/cdn-cgi/')) return this.inner.dispatch(opts, handler)
    // A handler API this file does not know, or an upgrade: only the address.
    if (opts.upgrade || typeof handler?.onHeaders !== 'function' || typeof handler.onRequestStart === 'function') {
      return this.inner.dispatch({ ...opts, origin: route.pick() }, handler)
    }
    return new Flight(this, opts, handler).start()
  }

  async close() {
    await this.inner.close?.()
  }

  /** @param {any} [err] */
  async destroy(err) {
    await this.inner.destroy?.(err ?? null)
  }
}

/**
 * The upload both addresses are checked with. On a connection of its own (the
 * cut counts per connection), without a login or anything about the player.
 * @param {string} direct  the direct origin, which has to say it is open
 * @param {() => any} freshInner
 * @returns {import('./directRoute.js').RouteOptions['probe']}
 */
export function makeProbe(direct, freshInner) {
  return (origin, onConnected) => {
    const t0 = Date.now()
    /** @type {((reason?: any) => void) | null} */
    let abort = null
    let cancelled = false
    let connected = false
    /** @type {Promise<import('./directRoute.js').ProbeResult>} */
    const done = new Promise((resolve) => {
      let status = 0
      let open = false
      const end = (/** @type {boolean} */ ok, /** @type {any} */ kind) => resolve({ ok, kind, ms: Date.now() - t0 })
      const failed = (/** @type {any} */ err) => end(false, isCertError(err) ? 'cert' : connected ? 'broke' : 'connect')
      try {
        freshInner().dispatch(
          {
            origin,
            path: CHECK_PATH,
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream', 'accept-encoding': 'identity' },
            body: Buffer.alloc(CHECK_BYTES, 'a'),
          },
          {
            onConnect: (/** @type {any} */ a) => {
              if (cancelled) return a()
              abort = a
              connected = true
              onConnected()
            },
            onHeaders: (/** @type {number} */ s, /** @type {any} */ raw) => {
              status = s
              open = s === 200 && rawHeader(raw, OPEN_HEADER) === 'open'
              return true
            },
            onData: () => true,
            onComplete: () => {
              if (origin !== direct) end(true, status === 200 && open ? 'open' : 'answer')
              else end(open, open ? 'open' : 'closed')
            },
            onError: failed,
          },
        )
      } catch (err) {
        failed(err)
      }
    })
    return {
      done,
      cancel: () => {
        cancelled = true
        abort?.()
      },
    }
  }
}

/**
 * Put the routing in front of the current global dispatcher. Call after the
 * system proxy is installed. Only for the two real addresses: with another
 * server configured (SEI_PROXY_URL) there is no second way, and null is
 * returned.
 * @param {Omit<import('./directRoute.js').RouteOptions, 'main' | 'direct' | 'probe'>} opts
 * @returns {Promise<DirectRoute | null>}
 */
export async function installDirectRoute(opts) {
  // Release builds have this set to the normal address (electron.vite.config).
  const server = process.env.SEI_PROXY_URL
  if (server && server.replace(/\/+$/, '') !== MAIN_ORIGIN) return null
  const inner = await currentDispatcher()
  if (!inner) return null
  if (inner instanceof DirectRouteDispatcher) return inner.route
  const route = new DirectRoute({
    ...opts,
    main: MAIN_ORIGIN,
    direct: DIRECT_ORIGIN,
    probe: makeProbe(DIRECT_ORIGIN, () => freshLike(inner) ?? inner),
  })
  setGlobalDispatcher(new DirectRouteDispatcher(route, inner))
  return route
}
