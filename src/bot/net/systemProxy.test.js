import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import http from 'node:http'
import net from 'node:net'
import { Agent, ProxyAgent, Dispatcher, errors as undiciErrors } from 'undici'
import {
  proxyChainFromPac,
  proxyUriFromPac,
  isLocalHost,
  snapshotResolver,
  SystemProxyDispatcher,
  isProxyConnectError,
  proxyFailureKind,
  PROXY_CLOSED_RETRY_MS,
} from './proxyDispatcher.js'
import { freshDispatcher } from './systemProxy.js'

describe('proxyChainFromPac', () => {
  it('keeps every usable entry in order and stops at the first DIRECT', () => {
    expect(proxyChainFromPac('PROXY a:1; SOCKS5 b:2; DIRECT; PROXY c:3')).toEqual([
      'http://a:1',
      'socks5://b:2',
      null,
    ])
    expect(proxyChainFromPac('HTTPS a:443')).toEqual(['https://a:443'])
    expect(proxyChainFromPac('SOCKS w:1080')).toEqual(['socks5://w:1080'])
    expect(proxyChainFromPac('QUIC q:443; DIRECT')).toEqual([null])
    expect(proxyChainFromPac('')).toEqual([])
    expect(proxyChainFromPac(undefined)).toEqual([])
  })
})

describe('isProxyConnectError', () => {
  it('reads the code anywhere on the cause chain', () => {
    expect(isProxyConnectError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(true)
    const wrapped = new TypeError('fetch failed', { cause: Object.assign(new Error('y'), { code: 'ENOTFOUND' }) })
    expect(isProxyConnectError(wrapped)).toBe(true)
    expect(isProxyConnectError(new Error('aborted'))).toBe(false)
    expect(isProxyConnectError(null)).toBe(false)
  })
})

describe('proxyFailureKind', () => {
  const coded = (code, message = code) => Object.assign(new Error(message), { code })
  it('marks dead only when the proxy socket could not be opened', () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']) {
      expect(proxyFailureKind(coded(code))).toBe('dead')
    }
    for (const code of ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']) {
      expect(proxyFailureKind(coded(code))).toBe('next')
    }
  })

  it('moves on from a refused tunnel, a proxy TLS failure and SOCKS5 refusals', () => {
    const tunnel = new undiciErrors.RequestAbortedError('Proxy response (407) !== 200 when HTTP Tunneling')
    expect(tunnel.code).toBe('UND_ERR_ABORTED')
    expect(proxyFailureKind(tunnel)).toBe('next')
    expect(proxyFailureKind(new TypeError('fetch failed', { cause: tunnel }))).toBe('next')
    expect(proxyFailureKind(new undiciErrors.SecureProxyConnectionError(coded('ERR_TLS_CERT_ALTNAME_INVALID')))).toBe('next')
    expect(proxyFailureKind(coded('ERR_SSL_WRONG_VERSION_NUMBER'))).toBe('next')
    expect(proxyFailureKind(coded('DEPTH_ZERO_SELF_SIGNED_CERT'))).toBe('next')
    expect(proxyFailureKind(coded('UND_ERR_SOCKS5_AUTH_FAILED'))).toBe('next')
    // undici's Socks5ProxyAgent handshake timeouts carry no code.
    expect(proxyFailureKind(new Error('SOCKS5 authentication timeout'))).toBe('next')
    expect(proxyFailureKind(new TypeError('fetch failed', { cause: new Error('SOCKS5 connection timeout') }))).toBe('next')
  })

  it('leaves a caller abort and other errors with the caller', () => {
    expect(proxyFailureKind(new undiciErrors.RequestAbortedError())).toBe(null)
    expect(proxyFailureKind(coded('UND_ERR_ABORTED', 'caller gave up'))).toBe(null)
    expect(proxyFailureKind(new Error('boom'))).toBe(null)
  })
})

describe('proxyUriFromPac', () => {
  it('maps Chromium PAC answers to the first usable proxy URI', () => {
    expect(proxyUriFromPac('DIRECT')).toBeNull()
    expect(proxyUriFromPac('PROXY 127.0.0.1:7890')).toBe('http://127.0.0.1:7890')
    expect(proxyUriFromPac('PROXY 127.0.0.1:7890; DIRECT')).toBe('http://127.0.0.1:7890')
    expect(proxyUriFromPac('HTTPS proxy.example:443')).toBe('https://proxy.example:443')
    expect(proxyUriFromPac('SOCKS5 127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080')
    expect(proxyUriFromPac('SOCKS 127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080')
    expect(proxyUriFromPac('QUIC q.example:443; PROXY p.example:8080')).toBe('http://p.example:8080')
    expect(proxyUriFromPac('DIRECT; PROXY p.example:8080')).toBeNull()
    expect(proxyUriFromPac('')).toBeNull()
    expect(proxyUriFromPac(undefined)).toBeNull()
    expect(proxyUriFromPac('PROXY nonsense')).toBeNull()
  })
})

describe('isLocalHost', () => {
  it('keeps loopback, private and single-label hosts direct', () => {
    for (const h of ['localhost', 'a.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.5', '169.254.169.254', '100.64.0.1', '[::1]', 'fd12:3456::1', 'fe80::1', 'nas.local', 'ollama', '::ffff:192.168.0.2']) {
      expect(isLocalHost(h), h).toBe(true)
    }
    for (const h of ['api.sei.gg', 'api.openai.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1]']) {
      expect(isLocalHost(h), h).toBe(false)
    }
  })
})

describe('snapshotResolver', () => {
  it('is null when nothing needs a proxy or the JSON is junk', () => {
    expect(snapshotResolver(undefined)).toBeNull()
    expect(snapshotResolver('{nope')).toBeNull()
    expect(snapshotResolver(JSON.stringify({ default: 'DIRECT', origins: { 'https://api.sei.gg': 'DIRECT' } }))).toBeNull()
  })
  it('answers per origin and falls back to the default', () => {
    const r = snapshotResolver(
      JSON.stringify({ default: 'PROXY 127.0.0.1:7890', origins: { 'https://dashscope.aliyuncs.com': 'DIRECT' } }),
    )
    expect(r('https://dashscope.aliyuncs.com/compatible-mode/v1/chat')).toBe('DIRECT')
    expect(r('https://api.openai.com/v1/models')).toBe('PROXY 127.0.0.1:7890')
  })
})

/**
 * A target origin that is unreachable direct (its name does not resolve) but
 * reachable through a CONNECT proxy that maps it to a local server, the shape
 * of "api.sei.gg blocked direct, fine through the VPN's system proxy".
 */
async function harness() {
  const target = http.createServer((req, res) => {
    if (req.url === '/slow') return void setTimeout(() => res.end('late'), 2_000)
    res.end(`hello ${req.headers.host}`)
  })
  await new Promise((r) => target.listen(0, '127.0.0.1', r))
  const targetPort = target.address().port
  const connects = []
  const proxy = http.createServer((_req, res) => res.writeHead(405).end())
  proxy.on('connect', (req, socket, head) => {
    connects.push(req.url)
    const upstream = net.connect(targetPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  const proxyPort = proxy.address().port
  return {
    url: `http://blocked.invalid:${targetPort}`,
    proxyPac: `PROXY 127.0.0.1:${proxyPort}; DIRECT`,
    connects,
    targetPort,
    close: () => Promise.all([new Promise((r) => target.close(r)), new Promise((r) => proxy.close(r))]),
  }
}

/** A port nothing listens on. */
async function freePort() {
  const srv = net.createServer()
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const { port } = srv.address()
  await new Promise((r) => srv.close(r))
  return port
}

/** DIRECT that reaches the harness target under any hostname (a VPN user's
 * direct route that works once the dead proxy is out of the way). */
function mappedDirect(targetPort) {
  return new Agent({
    connect: (_opts, cb) => {
      const s = net.connect(targetPort, '127.0.0.1')
      s.once('connect', () => cb(null, s))
      s.once('error', (e) => cb(e, null))
    },
  })
}

/** A proxy agent that fails every request before it starts with `err`. */
class FailingAgent extends Dispatcher {
  constructor(uri, err, dispatched) {
    super()
    this.uri = uri
    this.err = err
    this.dispatched = dispatched
  }
  dispatch(_opts, handler) {
    this.dispatched.push(this.uri)
    queueMicrotask(() => {
      if (typeof handler.onResponseError === 'function') handler.onResponseError(null, this.err)
      else handler.onError(this.err)
    })
    return true
  }
  async close() {}
  async destroy() {}
}

/** An HTTP proxy that answers every CONNECT with `status`. */
async function refusingProxy(status) {
  const proxy = http.createServer((_req, res) => res.writeHead(status).end())
  proxy.on('connect', (_req, socket) => {
    socket.end(`HTTP/1.1 ${status} Nope\r\nProxy-Authenticate: Basic realm="corp"\r\nContent-Length: 0\r\n\r\n`)
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  return { port: proxy.address().port, close: () => new Promise((r) => proxy.close(r)) }
}

function countingProxyAgent(uri, dispatched) {
  const a = new ProxyAgent({ uri })
  const dispatch = a.dispatch.bind(a)
  a.dispatch = (o, hd) => {
    dispatched.push(uri)
    return dispatch(o, hd)
  }
  return a
}

describe('SystemProxyDispatcher with the built-in fetch', () => {
  let h
  let d
  afterEach(async () => {
    await d?.close()
    await h?.close()
    h = d = undefined
  })

  it('goes direct (and fails) without a proxy, through the proxy with one', async () => {
    h = await harness()
    d = new SystemProxyDispatcher({ resolve: () => 'DIRECT', direct: new Agent() })
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    await d.close()

    const asked = []
    d = new SystemProxyDispatcher({
      resolve: (u) => {
        asked.push(u)
        return h.proxyPac
      },
      direct: new Agent(),
    })
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(await res.text()).toMatch(/^hello blocked\.invalid/)
    // Cached per origin: a second request does not ask again.
    await (await fetch(`${h.url}/again`, { dispatcher: d })).text()
    expect(asked).toEqual([`${h.url}/`])
    expect(h.connects.length).toBeGreaterThan(0)
  })

  it('never asks the resolver about loopback hosts', async () => {
    h = await harness()
    const asked = []
    d = new SystemProxyDispatcher({ resolve: (u) => (asked.push(u), h.proxyPac), direct: new Agent() })
    const port = new URL(h.url).port
    const res = await fetch(`http://127.0.0.1:${port}/`, { dispatcher: d })
    expect(res.status).toBe(200)
    await res.text()
    expect(asked).toEqual([])
    expect(h.connects).toEqual([])
  })

  it('treats a hung lookup as DIRECT and remembers that for failedTtlMs', async () => {
    h = await harness()
    let calls = 0
    let clock = 1_000_000
    d = new SystemProxyDispatcher({
      resolve: () => {
        calls += 1
        return calls === 1 ? new Promise(() => {}) : h.proxyPac
      },
      direct: new Agent(),
      resolveTimeoutMs: 50,
      now: () => clock,
    })
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    // A slow WPAD must not cost resolveTimeoutMs on every request.
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    expect(calls).toBe(1)
    clock += 31_000
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(res.status).toBe(200)
    await res.text()
    expect(calls).toBe(2)
  })

  it('caches a failing lookup too, and lets a late answer replace the DIRECT stand-in', async () => {
    h = await harness()
    let calls = 0
    d = new SystemProxyDispatcher({
      resolve: () => {
        calls += 1
        return new Promise((r) => setTimeout(() => r(h.proxyPac), 100))
      },
      direct: new Agent(),
      resolveTimeoutMs: 20,
    })
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 200))
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(await res.text()).toMatch(/^hello/)
    expect(calls).toBe(1)

    await d.close()
    let failing = 0
    d = new SystemProxyDispatcher({
      resolve: () => {
        failing += 1
        throw new Error('pac broke')
      },
      direct: new Agent(),
    })
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    expect(failing).toBe(1)
  })

  it('keeps the caller abort working while the lookup is pending and mid-request', async () => {
    h = await harness()
    let release
    d = new SystemProxyDispatcher({
      resolve: () => new Promise((r) => (release = () => r(h.proxyPac))),
      direct: new Agent(),
    })
    const ac = new AbortController()
    const p = fetch(`${h.url}/`, { dispatcher: d, signal: ac.signal })
    ac.abort(new Error('caller gave up'))
    await expect(p).rejects.toThrow('caller gave up')
    release()
    await new Promise((r) => setTimeout(r, 50))

    const started = Date.now()
    await expect(fetch(`${h.url}/slow`, { dispatcher: d, signal: AbortSignal.timeout(200) })).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(1_500)
  })
  it('retries a request DIRECT when the proxy refuses the connection, and skips that proxy for deadMs', async () => {
    h = await harness()
    const closedPort = await freePort()
    const dead = `http://127.0.0.1:${closedPort}`
    const dispatched = []
    const lines = []
    let clock = 5_000_000
    d = new SystemProxyDispatcher({
      resolve: () => `PROXY 127.0.0.1:${closedPort}; DIRECT`,
      direct: mappedDirect(h.targetPort),
      makeAgent: (uri) => countingProxyAgent(uri, dispatched),
      now: () => clock,
      log: (m) => lines.push(m),
    })
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(await res.text()).toMatch(/^hello blocked\.invalid/)
    expect(dispatched).toEqual([dead])
    expect(lines.some((l) => l.includes(`proxy ${dead} unreachable (ECONNREFUSED)`))).toBe(true)

    // Dead: the next request goes straight to DIRECT.
    await (await fetch(`${h.url}/again`, { dispatcher: d })).text()
    expect(dispatched).toEqual([dead])

    // After deadMs the proxy is tried again (and fails over again).
    clock += 61_000
    await (await fetch(`${h.url}/later`, { dispatcher: d })).text()
    expect(dispatched).toEqual([dead, dead])
  })

  it('goes DIRECT with no DIRECT in the answer only when its loopback proxy is gone', async () => {
    h = await harness()
    const closedPort = await freePort()
    const dispatched = []
    d = new SystemProxyDispatcher({
      resolve: () => `PROXY 127.0.0.1:${closedPort}`,
      direct: mappedDirect(h.targetPort),
      makeAgent: (uri) => countingProxyAgent(uri, dispatched),
    })
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(res.status).toBe(200)
    await res.text()
    expect(dispatched).toHaveLength(1)
  })

  it('moves to the next proxy in the list before DIRECT', async () => {
    h = await harness()
    const closedPort = await freePort()
    const dispatched = []
    const livePac = h.proxyPac.replace('; DIRECT', '')
    d = new SystemProxyDispatcher({
      resolve: () => `PROXY 127.0.0.1:${closedPort}; ${livePac}; DIRECT`,
      direct: new Agent(),
      makeAgent: (uri) => countingProxyAgent(uri, dispatched),
    })
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(await res.text()).toMatch(/^hello/)
    expect(dispatched).toHaveLength(2)
    expect(h.connects.length).toBe(1)
  })

  it('logs once that a SOCKS (v4) entry is tried as SOCKS5', async () => {
    h = await harness()
    const lines = []
    const made = []
    d = new SystemProxyDispatcher({
      resolve: () => 'SOCKS 127.0.0.1:1; DIRECT',
      direct: mappedDirect(h.targetPort),
      makeAgent: (uri) => {
        made.push(uri)
        return countingProxyAgent(`http://127.0.0.1:${new URL(uri).port}`, [])
      },
      log: (m) => lines.push(m),
    })
    await (await fetch(`${h.url}/`, { dispatcher: d })).text()
    await (await fetch(`http://other.invalid:${h.targetPort}/`, { dispatcher: d })).text()
    expect(made).toEqual(['socks5://127.0.0.1:1'])
    expect(lines.filter((l) => l.includes('tried as SOCKS5'))).toHaveLength(1)
  })

  it('moves past a proxy that answers 407 without marking it dead (DIRECT allowed)', async () => {
    h = await harness()
    const auth = await refusingProxy(407)
    const dispatched = []
    const lines = []
    try {
      d = new SystemProxyDispatcher({
        resolve: () => `PROXY 127.0.0.1:${auth.port}; DIRECT`,
        direct: mappedDirect(h.targetPort),
        makeAgent: (uri) => countingProxyAgent(uri, dispatched),
        log: (m) => lines.push(m),
      })
      const res = await fetch(`${h.url}/`, { dispatcher: d })
      expect(await res.text()).toMatch(/^hello blocked\.invalid/)
      // Not dead: the next request asks the proxy again, then goes DIRECT.
      await (await fetch(`${h.url}/again`, { dispatcher: d })).text()
      expect(dispatched).toHaveLength(2)
      expect(lines.some((l) => l.includes('unreachable'))).toBe(false)
      expect(lines.filter((l) => l.includes('failed (UND_ERR_ABORTED)') && l.includes('trying the next entry'))).toHaveLength(1)
    } finally {
      await d.close()
      await auth.close()
    }
  })

  it('never goes DIRECT past a 407 when the answer names no DIRECT', async () => {
    h = await harness()
    const auth = await refusingProxy(407)
    try {
      d = new SystemProxyDispatcher({
        resolve: () => `PROXY 127.0.0.1:${auth.port}`,
        direct: mappedDirect(h.targetPort),
      })
      await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    } finally {
      await d.close()
      await auth.close()
    }
  })

  it('keeps a VPN proxy whose tunnel reset: no dead mark, no DIRECT the answer did not allow', async () => {
    h = await harness()
    const dispatched = []
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    for (const proxy of ['127.0.0.1:7890', '10.1.2.3:8080']) {
      dispatched.length = 0
      d = new SystemProxyDispatcher({
        resolve: () => `PROXY ${proxy}`,
        direct: mappedDirect(h.targetPort),
        makeAgent: (uri) => new FailingAgent(uri, reset, dispatched),
      })
      await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
      await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
      expect(dispatched).toEqual([`http://${proxy}`, `http://${proxy}`])
      expect(d.isDead(`http://${proxy}`)).toBe(false)
      await d.close()
    }
  })

  it('moves a reset request DIRECT when the answer allows it, without marking the proxy dead', async () => {
    h = await harness()
    const dispatched = []
    const timeout = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
    d = new SystemProxyDispatcher({
      resolve: () => 'PROXY 10.1.2.3:8080; DIRECT',
      direct: mappedDirect(h.targetPort),
      makeAgent: (uri) => new FailingAgent(uri, timeout, dispatched),
    })
    await (await fetch(`${h.url}/`, { dispatcher: d })).text()
    await (await fetch(`${h.url}/`, { dispatcher: d })).text()
    expect(dispatched).toEqual(['http://10.1.2.3:8080', 'http://10.1.2.3:8080'])
  })

  it('marks a refused remote proxy dead but, with nothing else allowed, keeps trying it instead of DIRECT', async () => {
    h = await harness()
    const dispatched = []
    const lines = []
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    d = new SystemProxyDispatcher({
      resolve: () => 'PROXY 10.1.2.3:8080',
      direct: mappedDirect(h.targetPort),
      makeAgent: (uri) => new FailingAgent(uri, refused, dispatched),
      log: (m) => lines.push(m),
    })
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    expect(d.isDead('http://10.1.2.3:8080')).toBe(true)
    expect(lines.some((l) => l.includes('unreachable (ECONNREFUSED)'))).toBe(true)
    await expect(fetch(`${h.url}/`, { dispatcher: d })).rejects.toThrow()
    expect(dispatched).toHaveLength(2)
  })

  it('treats an answer with no usable entry as DIRECT', async () => {
    h = await harness()
    d = new SystemProxyDispatcher({ resolve: () => 'QUIC 1.2.3.4:443', direct: mappedDirect(h.targetPort) })
    const res = await fetch(`${h.url}/`, { dispatcher: d })
    expect(res.status).toBe(200)
    await res.text()
  })
})

// 261227 (T824): undici's Client connects again at once, without limit, when a
// connector reports UND_ERR_SOCKET, which is what ProxyAgent reports for a
// proxy that closes the connection without answering CONNECT. One request made
// thousands of connections a second, and went on after its caller aborted.
// 261231 (T876): the second try of a voice line whose connection broke.
describe('freshDispatcher', () => {
  const slot = Symbol.for('undici.globalDispatcher.1')
  it('same route and proxy answers as the installed one, none of its connections', async () => {
    const h = await harness()
    const before = globalThis[slot]
    let asked = 0
    const d = new SystemProxyDispatcher({ resolve: () => (asked++, h.proxyPac), direct: new Agent() })
    globalThis[slot] = d
    let fresh
    try {
      await (await fetch(`${h.url}/`)).text()
      const tunnels = h.connects.length
      await new Promise((r) => setTimeout(r, 20))
      await (await fetch(`${h.url}/`)).text()
      expect(h.connects.length).toBe(tunnels) // pooled tunnel reused
      fresh = freshDispatcher()
      expect(fresh).toBeInstanceOf(SystemProxyDispatcher)
      expect(fresh.direct).not.toBe(d.direct)
      expect(await (await fetch(`${h.url}/`, { dispatcher: fresh })).text()).toMatch(/^hello blocked/)
      expect(h.connects.length).toBe(tunnels + 1)
      expect(asked).toBe(1)
    } finally {
      globalThis[slot] = before
      await fresh?.close()
      await d.close()
      await h.close()
    }
  })

  it('without one installed: a new built-in agent, or nothing to copy', () => {
    const before = globalThis[slot]
    try {
      globalThis[slot] = new Agent()
      expect(freshDispatcher()).toBeInstanceOf(Agent)
      expect(freshDispatcher()).not.toBe(globalThis[slot])
      globalThis[slot] = undefined
      expect(freshDispatcher()).toBeUndefined()
    } finally {
      globalThis[slot] = before
    }
  })
})

describe('a proxy that closes connections without answering', () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const GAVE_UP_MS = PROXY_CLOSED_RETRY_MS.reduce((a, b) => a + b, 0)
  const CAP = PROXY_CLOSED_RETRY_MS.length + 1
  let h
  let d
  let p
  let directCalls
  let direct

  beforeEach(async () => {
    h = await harness()
    directCalls = 0
    direct = mappedDirect(h.targetPort)
    const dispatch = direct.dispatch.bind(direct)
    direct.dispatch = (o, hd) => {
      directCalls++
      return dispatch(o, hd)
    }
  })
  afterEach(async () => {
    // destroy, not close: an endless reconnect never lets close() finish.
    await Promise.race([d?.destroy(), sleep(500)])
    await p?.close()
    await h.close()
    d = p = undefined
  })

  /**
   * A TCP server on loopback. `behave(socket, n)` gets every connection until
   * `up` is true; after that connections are piped to the working proxy.
   */
  async function flakyProxy(behave) {
    const sockets = new Set()
    const state = { attempts: 0, up: false, port: 0, close: async () => {} }
    const livePort = Number(/:(\d+);/.exec(h.proxyPac)[1])
    const srv = net.createServer((socket) => {
      state.attempts++
      sockets.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => sockets.delete(socket))
      if (!state.up) return void behave(socket, state.attempts)
      const upstream = net.connect(livePort, '127.0.0.1')
      upstream.on('error', () => socket.destroy())
      socket.on('close', () => upstream.destroy())
      socket.pipe(upstream).pipe(socket)
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    state.port = srv.address().port
    state.close = () => {
      for (const s of sockets) s.destroy()
      return new Promise((r) => srv.close(r))
    }
    return state
  }

  const closesOnConnect = (s) => s.end()
  const closesAfterConnectRequest = (s) => s.once('data', () => s.end())
  const codeOf = (err) => err?.cause?.code ?? err?.code ?? err?.name

  for (const [name, behave] of [
    ['at once', closesOnConnect],
    ['after CONNECT was sent', closesAfterConnectRequest],
    ['in the middle of its answer', (s) => s.once('data', () => s.end('HTTP/1.1 20'))],
  ]) {
    for (const scheme of ['http', 'https']) {
      it(`fails an ${scheme} request after a few attempts when it closes ${name}`, async () => {
        p = await flakyProxy(behave)
        d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}`, direct })
        const t0 = Date.now()
        const err = await fetch(`${scheme}://blocked.invalid:${h.targetPort}/`, {
          dispatcher: d,
          signal: AbortSignal.timeout(3_000),
        }).catch((e) => e)
        expect(codeOf(err)).toBe('ECONNRESET')
        expect(Date.now() - t0).toBeLessThan(2_500)
        expect(p.attempts).toBe(CAP)
        // A reset tunnel never sends the player DIRECT, nor marks the VPN dead.
        expect(directCalls).toBe(0)
        expect(d.isDead(`http://127.0.0.1:${p.port}`)).toBe(false)
      })
    }
  }

  it('stops connecting after the caller aborted', async () => {
    p = await flakyProxy(closesAfterConnectRequest)
    d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}`, direct })
    await expect(fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(100) })).rejects.toThrow()
    await sleep(GAVE_UP_MS + 300)
    const settled = p.attempts
    expect(settled).toBeLessThanOrEqual(CAP)
    await sleep(500)
    expect(p.attempts).toBe(settled)
  })

  it('moves the request to the next proxy, and to DIRECT when the answer names it', async () => {
    p = await flakyProxy(closesOnConnect)
    d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}; ${h.proxyPac}`, direct })
    const viaNext = await fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(3_000) })
    expect(await viaNext.text()).toMatch(/^hello/)
    expect(h.connects).toHaveLength(1)
    expect(directCalls).toBe(0)

    await d.destroy()
    d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}; DIRECT`, direct })
    const viaDirect = await fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(3_000) })
    expect(await viaDirect.text()).toMatch(/^hello/)
    expect(directCalls).toBe(1)
  })

  it('carries a request over a short outage, and works at once after a longer one', async () => {
    p = await flakyProxy(closesOnConnect)
    d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}`, direct })
    setTimeout(() => (p.up = true), 600)
    const res = await fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(3_000) })
    expect(await res.text()).toMatch(/^hello/)

    await d.destroy()
    p.up = false
    d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}`, direct })
    await expect(fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(3_000) })).rejects.toThrow()
    p.up = true
    const t0 = Date.now()
    const after = await fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(3_000) })
    expect(await after.text()).toMatch(/^hello/)
    expect(Date.now() - t0).toBeLessThan(500)
    expect(directCalls).toBe(0)
  })

  it('waits for a proxy that is slow to answer, on one connection', async () => {
    p = await flakyProxy((s) =>
      s.once('data', () =>
        setTimeout(() => {
          s.write('HTTP/1.1 200 OK\r\n\r\n')
          const up = net.connect(h.targetPort, '127.0.0.1')
          up.on('error', () => s.destroy())
          s.pipe(up).pipe(s)
        }, 2_000),
      ),
    )
    d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}`, direct })
    const res = await fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(4_000) })
    expect(await res.text()).toMatch(/^hello/)
    expect(p.attempts).toBe(1)
  })

  it('leaves a long streaming reply through the proxy alone', async () => {
    const streamer = http.createServer((_req, res) => {
      let n = 0
      const t = setInterval(() => {
        res.write(`data: ${n++}\n`)
        if (n === 25) {
          clearInterval(t)
          res.end()
        }
      }, 100)
    })
    await new Promise((r) => streamer.listen(0, '127.0.0.1', r))
    p = await flakyProxy((s) =>
      s.once('data', () => {
        s.write('HTTP/1.1 200 OK\r\n\r\n')
        const up = net.connect(streamer.address().port, '127.0.0.1')
        up.on('error', () => s.destroy())
        s.pipe(up).pipe(s)
      }),
    )
    try {
      d = new SystemProxyDispatcher({ resolve: () => `PROXY 127.0.0.1:${p.port}`, direct })
      const text = await (await fetch(`${h.url}/`, { dispatcher: d })).text()
      expect(text.trim().split('\n')).toEqual(Array.from({ length: 25 }, (_, i) => `data: ${i}`))
      expect(p.attempts).toBe(1)
    } finally {
      await d.destroy()
      await new Promise((r) => streamer.close(r))
    }
  })

  it('moves past a SOCKS5 proxy that closes during the handshake', async () => {
    p = await flakyProxy(closesOnConnect)
    d = new SystemProxyDispatcher({ resolve: () => `SOCKS5 127.0.0.1:${p.port}; ${h.proxyPac}`, direct })
    const res = await fetch(`${h.url}/`, { dispatcher: d, signal: AbortSignal.timeout(8_000) })
    expect(await res.text()).toMatch(/^hello/)
    expect(p.attempts).toBe(1)
    expect(directCalls).toBe(0)
  }, 10_000)
})
