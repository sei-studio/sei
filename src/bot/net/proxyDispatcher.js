// Route Node's built-in fetch through the OS proxy, the way Chromium does
// (261103, T303).
//
// Node's fetch (undici) ignores the system proxy and PAC settings. A user who
// runs a VPN client in "system proxy" mode (Clash, v2rayN and the like, the
// usual setup in mainland China) had the browser and every Chromium request
// going through the VPN while main and the bot went DIRECT: the Google
// sign-in reached Supabase's /callback in the browser, then the PKCE code
// exchange from main never completed, ChatGPT's token exchange went to
// auth.openai.com from a China IP, and BYOK OpenAI calls were refused.
//
// The dispatcher half; systemProxy.js installs it. Only systemProxy.js may
// import it, and only after Node's built-in fetch has made its Agent: the
// undici package claims undici's global dispatcher slot with its own Agent
// when it loads into an empty slot.
//
// 261207 (T652, launch speed): importing this module no longer loads the
// undici package. It takes only undici's Dispatcher base class (3 small
// files); the package itself (110 files, ~1 MB, many hundreds of ms of
// synchronous loading on a cold Windows start, in front of the window's
// first page) loads on the first request that a proxy serves. A DIRECT-only
// user never loads it, and the dispatcher goes into the slot sooner than
// before, so no request can pass it by.
//
// One undici global dispatcher asks a resolver
// (main: Chromium's session.resolveProxy; bot: a snapshot main took at fork)
// which proxies serve each ORIGIN and hands the request to a ProxyAgent /
// Socks5ProxyAgent for that proxy, or for DIRECT to the dispatcher Node's own
// fetch had installed (its built-in Agent, so a DIRECT request takes exactly
// the path it took before). Every caller of the global fetch is covered
// without touching it, including SDKs (supabase-js, Anthropic) that look fetch
// up themselves. Timeouts and aborts stay with the callers: their
// AbortSignals reach the request exactly as before.
//
// A request that fails before it started (nothing was sent, so nothing is
// sent twice) moves to the next entry of the PAC answer. Only a proxy whose
// socket could not be opened at all (refused, host unresolvable or
// unreachable: a VPN that was switched off, the bot's fork-time snapshot gone
// stale) is also marked dead for PROXY_DEAD_MS. A proxy that answered but
// would not tunnel (407 auth, 403, 502, SOCKS5 auth or reply errors), a TLS
// failure to an HTTPS proxy, and a reset or timeout inside the tunnel move
// only that one request on (261120 release review: a reset inside a VPN
// tunnel used to mark the VPN dead and send a China user DIRECT into a
// region 403). DIRECT is tried only when the answer names it, or when the
// answer's proxies are all loopback and all dead (the local VPN client is
// gone, so there is nothing to protect).
//
// Loopback and private-network hosts never consult the resolver. Chromium
// bypasses loopback on its own, and LAN targets (an Ollama box, a Stardew
// client) worked direct before this change, so they keep doing that.

// The same class as the package's `Dispatcher` export (the package index
// re-exports this file, and both resolve to one cached module), without the
// rest of the package. undici has no `exports` map, so the path is public.
import DispatcherBase from 'undici/lib/dispatcher/dispatcher.js'
import { hasSocks4Entry, isLocalHost, originOf, proxyChainFromPac } from './proxyPac.js'

const Dispatcher = /** @type {typeof import('undici').Dispatcher} */ (DispatcherBase)

/** undici's global dispatcher slot, shared with Node's built-in fetch. */
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1')

/** What undici's getGlobalDispatcher returns, without loading the package. */
function getGlobalDispatcher() {
  return /** @type {any} */ (globalThis)[GLOBAL_DISPATCHER]
}

/** @type {Promise<typeof import('undici')> | null} */
let undiciLoading = null
/** @type {typeof import('undici') | null} */
let undiciLoaded = null

/**
 * The undici package, for its proxy agents. Loaded once, on the first request
 * a proxy serves. The slot is filled by then, so loading it leaves the slot
 * alone.
 * @returns {Promise<typeof import('undici')>}
 */
export function loadUndici() {
  undiciLoading ??= import('undici').then((m) => (undiciLoaded = m))
  return undiciLoading
}

export { proxyChainFromPac, proxyUriFromPac, hasSocks4Entry, isLocalHost, snapshotResolver } from './proxyPac.js'

/** How long one origin's resolved proxy list is reused before asking again. */
export const PROXY_CACHE_TTL_MS = 60_000

/** How long a failed or timed-out lookup is remembered as DIRECT, so a slow
 * WPAD / PAC fetch costs one wait, not one per request. */
export const PROXY_FAILED_LOOKUP_TTL_MS = 30_000

/** Upper bound on one proxy lookup (a PAC script download can hang). */
export const PROXY_RESOLVE_TIMEOUT_MS = 3_000

/** How long a proxy that refused a connection is skipped. */
export const PROXY_DEAD_MS = 60_000

/** Pauses before asking again when a proxy closed the connection instead of
 * answering CONNECT (a VPN client restarting does that for a moment). One
 * attempt more than there are pauses, then the request fails or moves on. */
export const PROXY_CLOSED_RETRY_MS = [250, 1_000]

/** Connect errors after which undici's Client connects again at once, with no
 * limit and no pause, instead of failing the request (client.js onError). */
const UNDICI_RECONNECT_CODES = new Set(['UND_ERR_SOCKET', 'UND_ERR_INFO'])

/** Errors that mean the proxy's own socket could not be opened: the request
 * moves on and the proxy is skipped for PROXY_DEAD_MS. In tunnel mode the
 * target is resolved and dialled by the proxy, so these codes on our side are
 * about the proxy host. */
const PROXY_DEAD_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

/** Errors that move one request on without marking the proxy dead: they can
 * come from inside a working tunnel (a reset, a slow TLS handshake to the
 * target) or from a proxy that is up but refuses this request. */
const PROXY_NEXT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  // TLS to an HTTPS proxy failed. undici wraps only the altname mismatch;
  // the others arrive as Node's own codes (see TLS_ERROR_RE).
  'UND_ERR_PRX_TLS',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
])

/** Node TLS / OpenSSL error codes (a TLS failure before the request started,
 * to the proxy or to the target through it). */
const TLS_ERROR_RE = /^ERR_(TLS|SSL)_/

/** undici's ProxyAgent reports a CONNECT answered with anything but 200 (407
 * proxy auth, 403, 502) as a RequestAbortedError (UND_ERR_ABORTED, the code a
 * caller abort also has), so it is told apart by its message. */
const TUNNEL_STATUS_RE = /^Proxy response \(\d+\) !== 200 when HTTP Tunneling/

/** undici's Socks5ProxyAgent gives up after 5 s on a proxy that closed or went
 * quiet during the handshake, with a plain Error that has no code. */
const SOCKS5_TIMEOUT_RE = /^SOCKS5 (authentication|connection) timeout$/

/**
 * How a proxy failure that landed before the request started is handled:
 * 'dead' = move on and skip the proxy for a while, 'next' = move this request
 * on only, null = not a proxy failure (the caller gets the error).
 * @param {unknown} err
 * @returns {'dead' | 'next' | null}
 */
export function proxyFailureKind(err) {
  let cur = err
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
    const code = /** @type {{ code?: unknown }} */ (cur).code
    if (typeof code === 'string') {
      if (PROXY_DEAD_ERROR_CODES.has(code)) return 'dead'
      if (PROXY_NEXT_ERROR_CODES.has(code) || TLS_ERROR_RE.test(code) || code.startsWith('UND_ERR_SOCKS5_')) return 'next'
      if (code === 'UND_ERR_ABORTED' && TUNNEL_STATUS_RE.test(String(/** @type {{ message?: unknown }} */ (cur).message))) {
        return 'next'
      }
    } else if (SOCKS5_TIMEOUT_RE.test(String(/** @type {{ message?: unknown }} */ (cur).message))) {
      return 'next'
    }
    cur = /** @type {{ cause?: unknown }} */ (cur).cause
  }
  return null
}

/** @param {unknown} err */
export function isProxyConnectError(err) {
  return proxyFailureKind(err) !== null
}

/** @param {string} proxyUri */
function isLoopbackProxy(proxyUri) {
  let host
  try {
    host = new URL(proxyUri).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host)
}

const START_METHODS = new Set(['onConnect', 'onRequestStart', 'onHeaders', 'onResponseStart', 'onUpgrade', 'onRequestUpgrade'])

/**
 * Wrap an undici handler so a proxy connect error that lands BEFORE the
 * request started is handed to `onFail` (with its proxyFailureKind) instead
 * of the caller. Methods the
 * handler does not have stay absent (undici picks the handler API by which
 * methods exist).
 * @param {any} handler
 * @param {(err: Error, kind: 'dead' | 'next') => void} onFail
 */
function failoverHandler(handler, onFail) {
  let started = false
  let failedOver = false
  return new Proxy(handler, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if (typeof value !== 'function') return value
      if (typeof prop === 'string' && START_METHODS.has(prop)) {
        return (...args) => {
          started = true
          return value.apply(target, args)
        }
      }
      if (prop === 'onError' || prop === 'onResponseError') {
        return (...args) => {
          const err = prop === 'onError' ? args[0] : args[1]
          const kind = !started && !failedOver ? proxyFailureKind(err) : null
          if (kind) {
            failedOver = true
            onFail(/** @type {Error} */ (err), kind)
            return undefined
          }
          return value.apply(target, args)
        }
      }
      return value.bind(target)
    },
  })
}

/**
 * Hand an error to an undici handler, old or new callback style.
 * @param {any} handler
 * @param {Error} err
 */
function failHandler(handler, err) {
  if (typeof handler.onResponseError === 'function') handler.onResponseError(null, err)
  else if (typeof handler.onError === 'function') handler.onError(err)
}

/**
 * @typedef {object} SystemProxyOptions
 * @property {(url: string) => Promise<string> | string} resolve
 *   Chromium-style answer for a URL ("PROXY h:p; DIRECT", "DIRECT", ...).
 * @property {import('undici').Dispatcher} [direct]  Dispatcher for DIRECT (default: the current global one).
 * @property {number} [ttlMs]
 * @property {number} [failedTtlMs]
 * @property {number} [deadMs]
 * @property {number} [resolveTimeoutMs]
 * @property {() => number} [now]
 * @property {(uri: string) => import('undici').Dispatcher} [makeAgent]  Test seam.
 * @property {(line: string) => void} [log]
 */

/** @typedef {{ chain: Array<string | null>, expires: number, failed: boolean }} CacheEntry */

export class SystemProxyDispatcher extends Dispatcher {
  /** @param {SystemProxyOptions} opts */
  constructor(opts) {
    super()
    this.resolveFn = opts.resolve
    this.direct = opts.direct ?? getGlobalDispatcher()
    this.ttlMs = opts.ttlMs ?? PROXY_CACHE_TTL_MS
    this.failedTtlMs = opts.failedTtlMs ?? PROXY_FAILED_LOOKUP_TTL_MS
    this.deadMs = opts.deadMs ?? PROXY_DEAD_MS
    this.resolveTimeoutMs = opts.resolveTimeoutMs ?? PROXY_RESOLVE_TIMEOUT_MS
    this.now = opts.now ?? Date.now
    this.makeAgent = opts.makeAgent ?? defaultMakeAgent
    this.log = opts.log ?? (() => {})
    /** @type {Map<string, CacheEntry>} */
    this.cache = new Map()
    /** @type {Map<string, Promise<Array<string | null>>>} */
    this.inflight = new Map()
    /** @type {Map<string, import('undici').Dispatcher>} */
    this.agents = new Map()
    /** @type {Map<string, number>} proxy URI -> dead until (epoch ms) */
    this.deadUntil = new Map()
    /** Last route logged per origin, so the log says when routing CHANGES. */
    this.logged = new Map()
    this.loggedSocks4 = false
    /** proxy|code pairs already logged as a one-request fall-through. */
    this.loggedNext = new Set()
    this.loggedLoadFailure = false
  }

  /**
   * The same routing with no pooled connections (systemProxy.js
   * freshDispatcher): proxy answers and dead proxies are shared, agents are not.
   * @param {(d: any) => any} freshLike
   * @returns {SystemProxyDispatcher}
   */
  fresh(freshLike) {
    const d = new SystemProxyDispatcher({
      resolve: this.resolveFn,
      direct: freshLike(this.direct) ?? this.direct,
      ttlMs: this.ttlMs,
      failedTtlMs: this.failedTtlMs,
      deadMs: this.deadMs,
      resolveTimeoutMs: this.resolveTimeoutMs,
      now: this.now,
      makeAgent: this.makeAgent,
      log: this.log,
    })
    d.cache = this.cache
    d.inflight = this.inflight
    d.deadUntil = this.deadUntil
    d.logged = this.logged
    d.loggedNext = this.loggedNext
    return d
  }

  /** @param {string} origin @param {Array<string | null>} chain @param {boolean} failed */
  remember(origin, chain, failed) {
    this.cache.set(origin, { chain, failed, expires: this.now() + (failed ? this.failedTtlMs : this.ttlMs) })
    const shown = chain[0] ?? null
    const key = `${shown}${failed ? '!' : ''}`
    if (this.logged.get(origin) !== key) {
      this.logged.set(origin, key)
      this.log(`[net] ${origin} -> ${shown ?? 'DIRECT'}${failed ? ' (proxy lookup failed)' : ''}`)
    }
  }

  /** @param {string} origin @returns {Array<string | null> | null} */
  cached(origin) {
    const hit = this.cache.get(origin)
    return hit && hit.expires > this.now() ? hit.chain : null
  }

  /**
   * The proxy list for an origin, ending DIRECT (null) only when the answer
   * names DIRECT (an answer with no usable entry is DIRECT). A lookup that fails or
   * takes longer than resolveTimeoutMs means DIRECT, remembered for
   * failedTtlMs; a late answer still lands in the cache when it arrives.
   * @param {string} origin  e.g. https://api.sei.gg
   * @returns {Promise<Array<string | null>>}
   */
  proxyFor(origin) {
    const hit = this.cached(origin)
    if (hit) return Promise.resolve(hit)
    const pending = this.inflight.get(origin)
    if (pending) return pending
    const lookup = Promise.resolve()
      .then(() => this.resolveFn(`${origin}/`))
      .then(
        (answer) => {
          if (hasSocks4Entry(answer) && !this.loggedSocks4) {
            this.loggedSocks4 = true
            this.log(`[net] SOCKS (v4) proxy entry for ${origin} is tried as SOCKS5`)
          }
          const chain = proxyChainFromPac(answer)
          return chain.length ? chain : [null]
        },
        () => null,
      )
    let timer
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), this.resolveTimeoutMs)
    })
    const p = Promise.race([lookup, timedOut])
      .then((chain) => {
        clearTimeout(timer)
        if (chain === undefined) {
          // Slow: go DIRECT now, and let the real answer replace the
          // failed entry when it lands.
          void lookup.then((late) => {
            if (late) this.remember(origin, late, false)
          })
          this.remember(origin, [null], true)
          return [null]
        }
        if (chain === null) {
          this.remember(origin, [null], true)
          return [null]
        }
        this.remember(origin, chain, false)
        return chain
      })
      .finally(() => this.inflight.delete(origin))
    this.inflight.set(origin, p)
    return p
  }

  /** @param {string | null} proxy */
  isDead(proxy) {
    if (proxy === null) return false
    const until = this.deadUntil.get(proxy)
    if (until === undefined) return false
    if (until > this.now()) return true
    this.deadUntil.delete(proxy)
    return false
  }

  /** @param {string} proxy @param {Error} err @param {string} origin */
  markDead(proxy, err, origin) {
    this.deadUntil.set(proxy, this.now() + this.deadMs)
    const code = errorCode(err)
    this.log(`[net] proxy ${proxy} unreachable (${code}) for ${origin}; skipping it for ${Math.round(this.deadMs / 1000)}s`)
  }

  /** @param {string} proxy */
  agentFor(proxy) {
    let agent = this.agents.get(proxy)
    if (!agent) {
      agent = this.makeAgent(proxy)
      this.agents.set(proxy, agent)
    }
    return agent
  }

  /** @param {string} proxy @param {Error} err @param {string} origin */
  noteFallthrough(proxy, err, origin) {
    const code = errorCode(err)
    const key = `${proxy}|${code}`
    if (this.loggedNext.has(key)) return
    this.loggedNext.add(key)
    this.log(`[net] proxy ${proxy} failed (${code}) for ${origin}; trying the next entry for this request`)
  }

  /**
   * True when every proxy of a chain with no DIRECT is a loopback proxy that
   * is dead: the local VPN client is gone, so DIRECT is the only way left.
   * @param {Array<string | null>} chain
   */
  localProxiesGone(chain) {
    return chain.length > 0 && chain.every((p) => p !== null && isLoopbackProxy(p) && this.isDead(p))
  }

  /**
   * Dispatch through the first live entry of `chain` at or after `from`; a
   * proxy failure before the request started moves it to the next entry.
   * When the entries run out without a DIRECT: a chain of gone loopback
   * proxies goes DIRECT, a request that already failed gets that error, and
   * a fresh request whose proxies are all dead tries them anyway (as
   * Chromium does), since there is nothing else it may use.
   * @param {Array<string | null>} chain
   * @param {string} origin
   * @param {any} opts
   * @param {any} handler
   * @param {number} [from]
   * @param {Error | null} [lastErr]
   * @param {boolean} [ignoreDead]
   */
  dispatchVia(chain, origin, opts, handler, from = 0, lastErr = null, ignoreDead = false) {
    let i = from
    while (i < chain.length && chain[i] !== null && !ignoreDead && this.isDead(chain[i])) i++
    if (i >= chain.length) {
      if (this.localProxiesGone(chain)) return this.direct.dispatch(opts, handler)
      if (lastErr) {
        failHandler(handler, lastErr)
        return true
      }
      return this.dispatchVia(chain, origin, opts, handler, 0, null, true)
    }
    const proxy = chain[i]
    if (proxy === null) return this.direct.dispatch(opts, handler)
    if (!undiciLoaded && this.makeAgent === defaultMakeAgent && !this.agents.has(proxy)) {
      // First proxied request: load the proxy agents, then carry on from here.
      // Nothing was sent yet. If undici cannot load, nothing can be proxied;
      // go DIRECT, as a failed install used to leave every request.
      loadUndici()
        .then(
          () => this.dispatchVia(chain, origin, opts, handler, i, lastErr, ignoreDead),
          (err) => {
            if (!this.loggedLoadFailure) {
              this.loggedLoadFailure = true
              this.log(`[net] proxy agents not loaded, going direct: ${err?.message ?? err}`)
            }
            return this.direct.dispatch(opts, handler)
          },
        )
        .catch((err) => failHandler(handler, /** @type {Error} */ (err)))
      return true
    }
    const wrapped = failoverHandler(handler, (err, kind) => {
      if (kind === 'dead') this.markDead(proxy, err, origin)
      else this.noteFallthrough(proxy, err, origin)
      try {
        this.dispatchVia(chain, origin, opts, handler, i + 1, err, ignoreDead)
      } catch (e) {
        failHandler(handler, /** @type {Error} */ (e))
      }
    })
    return this.agentFor(proxy).dispatch(opts, wrapped)
  }

  /**
   * @param {any} opts
   * @param {any} handler
   */
  dispatch(opts, handler) {
    const url = originOf(opts?.origin)
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || isLocalHost(url.hostname)) {
      return this.direct.dispatch(opts, handler)
    }
    const origin = url.origin
    const hit = this.cached(origin)
    if (hit) return this.dispatchVia(hit, origin, opts, handler)
    // undici's fetch tolerates an asynchronous start: an abort that lands
    // while the lookup runs is seen by its handler on connect and cancels
    // the request there.
    this.proxyFor(origin).then((chain) => {
      try {
        this.dispatchVia(chain, origin, opts, handler)
      } catch (err) {
        failHandler(handler, /** @type {Error} */ (err))
      }
    })
    return true
  }

  async close() {
    await Promise.all([...this.agents.values()].map((a) => a.close().catch(() => {})))
  }

  /** @param {Error | null} [err] */
  async destroy(err) {
    await Promise.all([...this.agents.values()].map((a) => a.destroy(err ?? null).catch(() => {})))
  }
}

/** @param {unknown} err */
function errorCode(err) {
  return /** @type {any} */ (err)?.code ?? /** @type {any} */ (err)?.cause?.code ?? 'error'
}

/**
 * Wrap a ProxyAgent tunnel connector so a proxy that closes the connection
 * without answering CONNECT ends the request (261227, T824). undici reports
 * that close as UND_ERR_SOCKET, and its Client takes any UND_ERR_SOCKET from
 * a connector as "connect again now": thousands of attempts a second at a
 * full core, and it went on after the caller had aborted, because an aborted
 * request leaves the queue only once a connection opens. Asking again is safe
 * (nothing of the request was sent), so it is asked a few times with pauses,
 * then fails as ECONNRESET, what a proxy that resets already gives.
 * @param {(opts: any, cb: (err: any, socket?: any) => void) => void} connect
 * @returns {(opts: any, cb: (err: any, socket?: any) => void) => void}
 */
function limitReconnects(connect) {
  return (opts, callback) => {
    let failures = 0
    const attempt = () =>
      connect(opts, (err, socket) => {
        if (!UNDICI_RECONNECT_CODES.has(err?.code)) return callback(err, socket)
        const pause = PROXY_CLOSED_RETRY_MS[failures++]
        if (pause !== undefined) return void setTimeout(attempt, pause)
        const gaveUp = new Error('proxy closed the connection before opening a tunnel', { cause: err })
        callback(Object.assign(gaveUp, { code: 'ECONNRESET' }))
      })
    attempt()
  }
}

/**
 * A target host as undici's SOCKS5 handshake can encode it: an IPv6 address
 * written as all eight groups (undici 7.25.0 misplaces the groups after a
 * "::" and reads no dotted IPv4 tail). Names and IPv4 pass through. Throws on
 * what a SOCKS5 request cannot carry, such as a zone id.
 * @param {string} hostname  IPv6 may be bracketed
 */
export function socks5Host(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '')
  if (!h.includes(':')) return h
  let short
  try {
    // The URL parser checks the address and turns a dotted tail into hex.
    short = new URL(`http://[${h}]/`).hostname.slice(1, -1)
  } catch {
    throw new Error(`address ${hostname} cannot be sent to a SOCKS5 proxy`)
  }
  const [head, tail] = short.split('::').map((part) => (part ? part.split(':') : []))
  if (!tail) return short
  return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].join(':')
}

/**
 * The agent for a SOCKS5 proxy (261227, T825). undici's Socks5ProxyAgent is
 * used for the SOCKS5 handshake and undici's Agent does the pooling, as on
 * the other routes. TLS runs inside the tunnel the way ProxyAgent does it.
 * @param {string} uri
 * @returns {import('undici').Dispatcher}
 */
function makeSocks5Agent(uri) {
  const { Agent, Socks5ProxyAgent, buildConnector } = /** @type {typeof import('undici')} */ (undiciLoaded)
  const socks = /** @type {any} */ (new Socks5ProxyAgent(uri))
  const connectTls = buildConnector({})
  return new Agent({
    connect: (opts, callback) => {
      const https = opts.protocol === 'https:'
      // A throw here reaches undici's Client, which fails the request with it.
      socks.createSocks5Connection(socks5Host(opts.hostname), Number(opts.port) || (https ? 443 : 80)).then(
        (/** @type {import('node:net').Socket} */ socket) => {
          if (https) connectTls({ ...opts, httpSocket: socket }, callback)
          else callback(null, socket)
        },
        (/** @type {Error} */ err) => callback(err, null),
      )
    },
  })
}

/** @param {string} uri */
function defaultMakeAgent(uri) {
  // dispatchVia loads undici before the first call.
  const { Pool, ProxyAgent } = /** @type {typeof import('undici')} */ (undiciLoaded)
  if (uri.startsWith('socks5://')) return makeSocks5Agent(uri)
  return new ProxyAgent({
    uri,
    // The pool ProxyAgent makes per target by default, with its connector limited.
    factory: (origin, /** @type {any} */ opts) => new Pool(origin, { ...opts, connect: limitReconnects(opts.connect) }),
  })
}
