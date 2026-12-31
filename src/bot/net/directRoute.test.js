/**
 * The second way to Sei's cloud (261231, T906), with Node's real fetch against
 * a local stand-in server. Both addresses are TCP relays in front of ONE
 * server, as in production, and a relay can be broken the way a player's line
 * is: refuse, never answer, or go quiet after 16 KB of a connection (both
 * directions added up). `charged` counts what the real server would bill: a
 * request it has read whole, and one with an id it has seen (x-sei-request-id)
 * only once, the second getting the first one's answer.
 */
import http from 'node:http'
import net from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CHECK_BYTES, DIRECT_ORIGIN, DirectRoute, MAIN_ORIGIN, readRouteState, ROUTE_TIMING } from './directRoute.js'
import { DirectRouteDispatcher, installDirectRoute, makeProbe } from './directRouteDispatcher.js'
import { SystemProxyDispatcher } from './proxyDispatcher.js'
import { currentDispatcher, freshDispatcher, freshLike, setGlobalDispatcher } from './systemProxy.js'

/** The real timings, 20 times faster. */
const FAST = {
  suspectMs: 200, suspectAgainMs: 500, otherStartMs: 50, minDeadlineMs: 150, maxCheckMs: 400,
  okPauseMs: 6_000, okPauseMaxMs: 90_000, unusablePauseMs: 30_000, hardPauseMs: 300, hardUnusablePauseMs: 1_000,
  quietMs: 300, holdMs: 400,
}
const BIG = JSON.stringify({ prompt: 'x'.repeat(100_000) })
const SMALL = JSON.stringify({ prompt: 'hi' })

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)))

let backend, relays, seen, charged, answers, door, status, slowMs

async function startBackend() {
  seen = []
  charged = []
  answers = new Map()
  door = 'open'
  status = 200
  slowMs = 0
  backend = http.createServer((req, res) => {
    const way = req.headers.host === `127.0.0.1:${relays.direct.port}` ? 'direct' : 'main'
    const entry = {
      way, path: req.url, auth: req.headers.authorization, whole: false,
      id: req.headers['x-sei-request-id'], repeat: req.headers['x-sei-request-repeat'],
      length: req.headers['content-length'], left: false,
    }
    res.on('close', () => (entry.left = !res.writableFinished))
    seen.push(entry)
    const locked = way === 'direct' && (door === 'locked' || door === 'missing') && req.url !== '/health'
    if (locked) {
      const missing = door === 'missing' && req.url === '/route-check'
      res.writeHead(missing ? 404 : 403, { 'content-type': 'application/json', ...(missing ? {} : { 'content-encoding': 'gzip' }) })
      return res.end(missing ? '{"error":"not_found"}' : gzipSync('{"error":"forbidden_origin"}'))
    }
    let n = 0
    req.on('data', (c) => (n += c.length))
    req.on('end', async () => {
      entry.whole = true
      if (req.url === '/route-check') {
        res.writeHead(200, { 'x-sei-route': 'open' })
        return res.end(Buffer.alloc(32 * 1024, 'b'))
      }
      if (door === 'draw shut' && way === 'direct' && req.url === '/draw') {
        res.writeHead(403, { 'content-type': 'application/json' })
        return res.end('{"error":"forbidden_origin","scope":"path"}')
      }
      if (entry.id && answers.has(entry.id)) return res.end(await answers.get(entry.id))
      charged.push({ way, path: req.url, bytes: n })
      const answer = wait(slowMs).then(() => `answer via ${way}`)
      if (entry.id) answers.set(entry.id, answer)
      if (slowMs) await answer
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: status === 403 ? 'not_yours' : `s${status}` }))
      }
      if (req.url === '/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (let i = 0; i < 40; i++) {
          res.write(`data: ${i} ${'y'.repeat(1000)}\n\n`)
          await wait(2)
        }
        return res.end()
      }
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`answer via ${way}`)
    })
  })
  return listen(backend)
}

/** A TCP relay whose line can break. mode: 'ok' | 'silent' | { cut: bytes } | { reset: bytes } */
async function relay(target) {
  const r = { mode: 'ok', port: 0, conns: 0, sockets: new Set(), server: null }
  r.server = net.createServer((a) => {
    r.conns++
    r.sockets.add(a)
    a.on('error', () => {})
    if (r.mode === 'silent') return void a.resume()
    const mode = r.mode
    const b = net.connect(target, '127.0.0.1')
    r.sockets.add(b)
    let bytes = 0
    const pass = (to) => (chunk) => {
      const limit = mode.cut ?? mode.reset
      if (limit !== undefined && bytes + chunk.length > limit) {
        const rest = Math.max(0, limit - bytes)
        bytes = Infinity
        if (rest) to.write(chunk.subarray(0, rest))
        if (mode.reset !== undefined) a.resetAndDestroy()
        return
      }
      bytes += chunk.length
      to.write(chunk)
    }
    a.on('data', pass(b))
    b.on('data', pass(a))
    a.on('close', () => (mode.cut === undefined ? b.destroy() : undefined))
    b.on('close', () => (mode.cut === undefined ? a.destroy() : undefined))
    b.on('error', () => {})
  })
  r.port = await listen(r.server)
  r.stop = async () => {
    for (const s of r.sockets) s.destroy()
    if (r.server.listening) await new Promise((d) => r.server.close(d))
  }
  return r
}

/** One process of the app: its route, events and a fetch that uses it. */
async function app(over = {}) {
  const inner = over.inner ?? freshLike(await currentDispatcher())
  const main = `http://127.0.0.1:${relays.main.port}`
  const direct = `http://127.0.0.1:${relays.direct.port}`
  const p = { events: [], changes: [], main, direct }
  p.route = new DirectRoute({
    main, direct,
    probe: makeProbe(direct, () => freshLike(inner) ?? inner),
    timing: FAST,
    onEvent: (name, props) => p.events.push({ name, ...props }),
    onChange: (s) => p.changes.push(s),
    ...over.route,
  })
  p.dispatcher = new DirectRouteDispatcher(p.route, inner)
  p.fetch = (path, init = {}) => fetch(`${main}${path}`, { ...init, dispatcher: p.dispatcher })
  p.post = (path, body, init = {}) =>
    p.fetch(path, { method: 'POST', body, headers: { authorization: 'Bearer token', 'content-type': 'application/json' }, ...init })
  p.checks = () => p.events.filter((e) => e.name === 'cloud_route_check')
  return p
}

beforeEach(async () => {
  relays = {}
  const port = await startBackend()
  relays.main = await relay(port)
  relays.direct = await relay(port)
})
afterEach(async () => {
  await relays.main.stop()
  await relays.direct.stop()
  backend.closeAllConnections()
  await new Promise((r) => backend.close(r))
})

describe('a line that works', () => {
  it('changes nothing: no check, no second address', async () => {
    const p = await app()
    for (let i = 0; i < 3; i++) expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via main')
    expect(relays.direct.conns).toBe(0)
    expect(p.events).toEqual([])
    expect(charged).toHaveLength(3)
  })

  it('a slow turn is checked once and goes on: one answer, one charge', async () => {
    slowMs = 700
    const p = await app()
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via main')
    expect(p.route.state.route).toBe('main')
    expect(charged).toHaveLength(1)
    expect(p.checks().every((e) => e.result === 'fine')).toBe(true)
    expect(p.changes).toEqual([])
  })

  it.each([402, 429, 500, 403, 401])('HTTP %i reaches the caller and never moves the route', async (code) => {
    status = code
    const p = await app()
    for (let i = 0; i < 3; i++) expect((await p.post('/v1/messages', BIG)).status).toBe(code)
    expect(p.route.state.route).toBe('main')
    expect(p.events).toEqual([])
    expect(relays.direct.conns).toBe(0)
    expect(charged).toHaveLength(3)
  })

  it('other hosts and Cloudflare pages are never rerouted', async () => {
    const p = await app({ route: { state: { route: 'direct', since: Date.now(), until: Date.now() + 1000 } } })
    await (await p.fetch('/cdn-cgi/trace')).text()
    await (await fetch(`http://localhost:${relays.main.port}/x`, { dispatcher: p.dispatcher })).text()
    expect(seen.map((s) => s.way)).toEqual(['main', 'main'])
  })
})

describe('the normal address is broken', () => {
  it('connection refused: moves and answers', async () => {
    const p = await app()
    await relays.main.stop()
    expect(await (await p.post('/v1/messages', SMALL)).text()).toBe('answer via direct')
    expect(p.route.state).toMatchObject({ route: 'direct' })
    expect(p.route.state.until - Date.now()).toBeGreaterThan(ROUTE_TIMING.rememberMs - 5_000)
    expect(p.events.map((e) => e.name)).toEqual(['cloud_route_check', 'cloud_route_switched', 'cloud_route_result'])
    expect(p.events[1]).toMatchObject({ route: 'direct', reason: 'connect_failed' })
    expect(p.events[2]).toMatchObject({ ok: true, repeated: true })
    expect(charged).toHaveLength(1)
  })

  it('upload stalls after 16 KB: a chat-sized request is sent again, charged once', async () => {
    relays.main.mode = { cut: 16_384 }
    const p = await app()
    const t0 = Date.now()
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via direct')
    expect(Date.now() - t0).toBeLessThan(FAST.suspectMs + FAST.maxCheckMs + 300)
    expect(charged).toEqual([{ way: 'direct', path: '/v1/messages', bytes: BIG.length }])
    expect(p.events[1]).toMatchObject({ reason: 'no_answer' })
    expect(p.events[1].lost_ms).toBeGreaterThanOrEqual(FAST.suspectMs)
    // The next one goes there at once.
    const t1 = Date.now()
    await (await p.post('/v1/messages', BIG)).text()
    expect(Date.now() - t1).toBeLessThan(150)
    // The check carried no login.
    expect(seen.filter((s) => s.path === '/route-check').every((s) => s.auth === undefined)).toBe(true)
  })

  it('no answer ever, a small paid reply: sent again under the same id', async () => {
    relays.main.mode = 'silent'
    const p = await app()
    expect(await (await p.post('/vision/v1/messages', SMALL)).text()).toBe('answer via direct')
    expect(charged).toHaveLength(1)
    expect(seen.find((s) => s.path === '/vision/v1/messages')).toMatchObject({ way: 'direct', repeat: '1' })
    // The first try is let go of once the second is answered.
    await wait(50)
    expect([...relays.main.sockets].every((x) => x.destroyed)).toBe(true)
  })

  it.each([SMALL, BIG])('no answer ever, a request that does something and has no id: not sent twice', async (body) => {
    relays.main.mode = 'silent'
    const p = await app()
    const r = await p.post('/billing/change-plan', body, { signal: AbortSignal.timeout(900) }).catch((e) => e)
    expect(r.name).toBe('TimeoutError')
    expect(p.route.state.route).toBe('direct')
    expect(charged).toEqual([])
    // The caller's next try works.
    expect(await (await p.post('/v1/messages', SMALL)).text()).toBe('answer via direct')
  })

  it('no answer ever: a read and a voice clip are asked again', async () => {
    relays.main.mode = 'silent'
    const p = await app()
    const [a, b] = await Promise.all([p.fetch('/supabase/rest/v1/x'), p.post('/stt/transcribe?language=ru', SMALL)])
    expect(await a.text()).toBe('answer via direct')
    expect(await b.text()).toBe('answer via direct')
    expect(p.checks()).toHaveLength(1)
  })

  it('reset after 16 KB: a chat-sized request is sent again', async () => {
    relays.main.mode = { reset: 16_384 }
    const p = await app()
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via direct')
    expect(charged).toHaveLength(1)
  })

  it('an answer that stops after 16 KB is not asked for twice; the next one is whole', async () => {
    relays.main.mode = { cut: 16_384 }
    const p = await app()
    const res = await p.post('/stream', SMALL, { signal: AbortSignal.timeout(900) })
    const got = await res.text().catch((e) => e)
    expect(got.name).toBe('TimeoutError')
    expect(charged).toHaveLength(1)
    expect(p.route.state.route).toBe('direct')
    expect(p.checks()[0].reason).toBe('answer_quiet')
    const whole = await (await p.post('/stream', SMALL)).text()
    expect(whole).toContain('data: 39 ')
    expect(charged).toHaveLength(2)
  })

  it('answers that keep stopping count even when the check gets through', async () => {
    const p = await app({ route: { probe: undefined } })
    p.route.probe = () => ({ done: Promise.resolve({ ok: true, kind: 'open', ms: 1 }), cancel: () => {} })
    relays.main.mode = { reset: 16_384 }
    for (let i = 0; i < 2; i++) {
      expect(p.route.state.route).toBe('main')
      await expect((await p.post('/stream', SMALL)).text()).rejects.toThrow()
    }
    await wait(20)
    expect(p.route.state.route).toBe('direct')
    expect(p.events.find((e) => e.name === 'cloud_route_switched').reason).toBe('answer_stopped')
  })

  it.each([['big', BIG], ['small', SMALL]])('only new connections stall, the slow request had arrived: %s, both tries carry one id, charged once', async (_n, body) => {
    slowMs = 1_000
    const p = await app()
    const done = p.post('/v1/messages', body)
    while (!charged.length) await wait(5)
    relays.main.mode = { cut: 16_384 }
    while (seen.filter((s) => s.path === '/v1/messages').length < 2) await wait(5)
    const [first, second] = seen.filter((s) => s.path === '/v1/messages')
    // Not hung up on: the server goes on with it, and the second gets its answer.
    expect(first.left).toBe(false)
    expect(await (await done).text()).toBe('answer via main')
    expect([first.way, second.way]).toEqual(['main', 'direct'])
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.id).toBe(first.id)
    expect([first.repeat, second.repeat]).toEqual([undefined, '1'])
    expect(charged).toEqual([{ way: 'main', path: '/v1/messages', bytes: body.length }])
  })

  it('every paid reply has an id of its own; nothing else has one; the size is always said', async () => {
    const p = await app()
    for (const path of ['/v1/messages', '/v1/messages', '/vision/v1/messages', '/feedback', '/stt/transcribe']) await (await p.post(path, BIG)).text()
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(60_000)]), 'a.wav')
    await (await p.fetch('/stt/transcribe', { method: 'POST', body: form })).text()
    await (await p.fetch('/v1/messages')).text()
    expect(new Set(seen.slice(0, 3).map((s) => s.id)).size).toBe(3)
    expect(seen.slice(0, 3).every((s) => s.id && s.repeat === undefined)).toBe(true)
    expect(seen.slice(3).map((s) => s.id)).toEqual([undefined, undefined, undefined, undefined])
    // The direct address refuses an upload that does not say its size.
    expect(seen.slice(0, 6).every((s) => Number(s.length) > 0)).toBe(true)
  })

  it('early: the first request already starts the check', async () => {
    relays.main.mode = { cut: 16_384 }
    const p = await app({ route: { early: true } })
    await (await p.fetch('/health')).text()
    await wait(FAST.minDeadlineMs + 150)
    expect(p.route.state.route).toBe('direct')
    const t0 = Date.now()
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via direct')
    expect(Date.now() - t0).toBeLessThan(150)
  })
})

describe('no second way', () => {
  it('both addresses dead: the honest error, soon, and no loop', async () => {
    const p = await app()
    await relays.main.stop()
    await relays.direct.stop()
    for (let i = 0; i < 3; i++) {
      const err = await p.post('/v1/messages', BIG).catch((e) => e)
      expect(err.message).toBe('fetch failed')
      expect(err.cause.code).toBe('ECONNREFUSED')
    }
    expect(p.checks()).toHaveLength(1)
    expect(p.checks()[0].result).toBe('other_dead')
    expect(p.route.state.route).toBe('main')
  })

  it('both stall: the caller waits for its own limit, nothing is sent twice', async () => {
    relays.main.mode = { cut: 16_384 }
    relays.direct.mode = { cut: 16_384 }
    const p = await app()
    const err = await p.post('/v1/messages', BIG, { signal: AbortSignal.timeout(1_200) }).catch((e) => e)
    expect(err.name).toBe('TimeoutError')
    expect(p.route.state.route).toBe('main')
    expect(charged).toEqual([])
    expect(seen.filter((s) => s.path === '/v1/messages')).toHaveLength(1)
  })

  it.each(['locked', 'missing'])('the server keeps the direct address %s: never used', async (how) => {
    door = how
    relays.main.mode = { cut: 16_384 }
    const p = await app()
    await p.post('/v1/messages', BIG, { signal: AbortSignal.timeout(900) }).catch(() => {})
    expect(p.route.state.route).toBe('main')
    expect(p.checks()[0]).toMatchObject({ result: 'other_closed', current: 'stalled', other: 'closed' })
    expect(seen.filter((s) => s.way === 'direct').map((s) => s.path)).toEqual(['/route-check'])
  })

  it('the server shuts the direct address later: back to the normal one, same request answered', async () => {
    const p = await app({ route: { state: { route: 'direct', since: Date.now(), until: Date.now() + 60_000 } } })
    door = 'locked'
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via main')
    expect(p.route.state.route).toBe('main')
    expect(charged).toHaveLength(1)
    expect(p.events.find((e) => e.name === 'cloud_route_switched')).toMatchObject({ route: 'main', reason: 'direct_closed' })
  })

  it('one path is shut on the direct address: that request goes to the normal one, the rest stays', async () => {
    const p = await app({ route: { state: { route: 'direct', since: Date.now(), until: Date.now() + 60_000 } } })
    door = 'draw shut'
    expect(await (await p.post('/draw', SMALL)).text()).toBe('answer via main')
    expect(await (await p.post('/v1/messages', SMALL)).text()).toBe('answer via direct')
    expect(p.route.state.route).toBe('direct')
    expect(p.events.filter((e) => e.name === 'cloud_route_switched')).toEqual([])
    expect(charged.map((c) => c.way)).toEqual(['main', 'direct'])
  })

  it('an ordinary 403 on the direct address is passed on', async () => {
    const p = await app({ route: { state: { route: 'direct', since: Date.now(), until: Date.now() + 60_000 } } })
    status = 403
    const res = await p.post('/v1/messages', BIG)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'not_yours' })
    expect(p.route.state.route).toBe('direct')
  })
})

describe('interrupts', () => {
  it('interrupted while the check runs: rejects at once, nothing is sent again', async () => {
    relays.main.mode = { cut: 16_384 }
    const p = await app()
    const ctrl = new AbortController()
    const done = p.post('/v1/messages', BIG, { signal: ctrl.signal }).catch((e) => e)
    await wait(FAST.suspectMs + 60)
    expect(p.route.checking).not.toBeNull()
    ctrl.abort()
    expect((await done).name).toBe('AbortError')
    await p.route.checking
    await wait(100)
    expect(charged).toEqual([])
    expect(p.route.flights.size).toBe(0)
    expect(p.route.state.route).toBe('direct')
  })

  it('interrupted while a failed connection waits for the check', async () => {
    const p = await app()
    await relays.main.stop()
    relays.direct.mode = 'silent'
    const ctrl = new AbortController()
    const done = p.post('/v1/messages', BIG, { signal: ctrl.signal }).catch((e) => e)
    await wait(80)
    ctrl.abort()
    expect((await done).name).toBe('AbortError')
    relays.direct.mode = 'ok'
    await wait(400)
    expect(charged).toEqual([])
  })

  it('interrupted after the move: the second try stops too', async () => {
    relays.main.mode = { cut: 16_384 }
    slowMs = 600
    const p = await app()
    const ctrl = new AbortController()
    const done = p.post('/v1/messages', BIG, { signal: ctrl.signal }).catch((e) => e)
    while (!charged.length) await wait(10)
    ctrl.abort()
    expect((await done).name).toBe('AbortError')
    await wait(50)
    expect(charged).toHaveLength(1)
    expect(p.route.flights.size).toBe(0)
  })
})

describe('two companions and main', () => {
  it('one finds out, the others move with their waiting requests; each is charged once', async () => {
    relays.main.mode = { cut: 16_384 }
    const bots = [await app(), await app()]
    const main = await app()
    // As botSupervisor.ts and directRoute.ts wire it.
    main.route.onChange = (s) => bots.forEach((b) => b.route.adopt(structuredClone(s)))
    for (const b of bots) {
      b.route.onChange = (s) => {
        if (main.route.adopt(structuredClone(s))) main.route.onChange(main.route.state)
      }
    }
    const answers = await Promise.all(bots.map(async (b) => (await b.post('/v1/messages', BIG)).text()))
    expect(answers).toEqual(['answer via direct', 'answer via direct'])
    expect(charged).toHaveLength(2)
    expect([main, ...bots].map((x) => x.route.state.route)).toEqual(['direct', 'direct', 'direct'])
    // An idle process was told, and starts there.
    expect(await (await main.post('/v1/messages', BIG)).text()).toBe('answer via direct')
  })

  it('an old message does not undo a newer decision', async () => {
    const p = await app()
    const now = Date.now()
    p.route.adopt({ route: 'direct', since: now, until: now + 1000 })
    expect(p.route.adopt({ route: 'main', since: now - 5_000, until: 0 })).toBe(false)
    expect(p.route.state.route).toBe('direct')
    expect(p.route.adopt({ route: 'main', since: now + 1, until: 0 })).toBe(true)
  })
})

describe('restart and expiry', () => {
  it('a remembered address is used from the first request', async () => {
    relays.main.mode = { cut: 16_384 }
    const first = await app()
    await (await first.post('/v1/messages', BIG)).text()
    const saved = JSON.parse(JSON.stringify(first.changes.at(-1)))
    const again = await app({ route: { state: saved } })
    const t0 = Date.now()
    expect(await (await again.post('/v1/messages', BIG)).text()).toBe('answer via direct')
    expect(Date.now() - t0).toBeLessThan(150)
    expect(again.checks()).toEqual([])
  })

  it('time is up and the normal address works again: back to it, without a wait', async () => {
    const p = await app({ route: { state: { route: 'direct', since: 1, until: Date.now() - 1 } } })
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via direct')
    await p.route.checking
    expect(p.route.state).toMatchObject({ route: 'main', until: 0 })
    expect(p.changes.at(-1).route).toBe('main')
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via main')
  })

  it('time is up and it still stalls: another day on the direct one', async () => {
    relays.main.mode = { cut: 16_384 }
    const p = await app({ route: { state: { route: 'direct', since: 1, until: Date.now() - 1 } } })
    await (await p.post('/v1/messages', BIG)).text()
    await p.route.checking
    expect(p.route.state.route).toBe('direct')
    expect(p.route.state.until - Date.now()).toBeGreaterThan(ROUTE_TIMING.rememberMs - 5_000)
    expect(p.changes).toHaveLength(1)
  })

  it('the direct address fails while the normal one works again: back at once', async () => {
    const p = await app({ route: { state: { route: 'direct', since: Date.now(), until: Date.now() + 60_000 } } })
    await relays.direct.stop()
    expect(await (await p.post('/v1/messages', BIG)).text()).toBe('answer via main')
    expect(p.route.state.route).toBe('main')
    expect(charged).toHaveLength(1)
  })

  it('junk, far-future and long-gone states are ignored', () => {
    const now = 1_000_000_000_000
    const day = 86_400_000
    for (const bad of [null, 'direct', {}, { route: 'evil', until: now + 1 }, { route: 'direct' }, { route: 'direct', until: now + 2 * day }, { route: 'direct', until: now - 7 * day }]) {
      expect(readRouteState(bad, now)).toBeNull()
    }
    expect(readRouteState({ route: 'direct', since: now - 5, until: now + 5, extra: 'x' }, now)).toEqual({ route: 'direct', since: now - 5, until: now + 5 })
  })
})

describe('the system proxy and fresh connections stay', () => {
  it('asks the system proxy for the address actually used', async () => {
    const asked = []
    const inner = freshLike(await currentDispatcher())
    const proxy = new SystemProxyDispatcher({ resolve: (u) => (asked.push(u), 'DIRECT'), direct: inner })
    const route = new DirectRoute({
      main: 'http://main.invalid', direct: 'http://direct.invalid', timing: FAST,
      probe: () => ({ done: new Promise(() => {}), cancel: () => {} }),
      state: { route: 'direct', since: Date.now(), until: Date.now() + 1000 },
    })
    await fetch('http://main.invalid/x', { dispatcher: new DirectRouteDispatcher(route, proxy), signal: AbortSignal.timeout(300) }).catch(() => {})
    expect(asked).toEqual(['http://direct.invalid/'])
  })

  it('freshDispatcher keeps the route on new connections', async () => {
    const before = await currentDispatcher()
    const p = await app({ route: { state: { route: 'direct', since: Date.now(), until: Date.now() + 60_000 } } })
    try {
      setGlobalDispatcher(p.dispatcher)
      const fresh = freshDispatcher()
      expect(fresh).toBeInstanceOf(DirectRouteDispatcher)
      expect(fresh.inner).not.toBe(p.dispatcher.inner)
      expect(await (await fetch(`${p.main}/x`, { dispatcher: fresh })).text()).toBe('answer via direct')
    } finally {
      setGlobalDispatcher(before)
    }
  })
})

describe('install', () => {
  it('only the two https hosts, and not with another server configured', async () => {
    expect([MAIN_ORIGIN, DIRECT_ORIGIN]).toEqual(['https://api.sei.gg', 'https://sei-proxy.fly.dev'])
    expect(CHECK_BYTES).toBeGreaterThan(34_000)
    const before = await currentDispatcher()
    try {
      process.env.SEI_PROXY_URL = 'http://127.0.0.1:1'
      expect(await installDirectRoute({})).toBeNull()
      expect(await currentDispatcher()).toBe(before)
      delete process.env.SEI_PROXY_URL
      const route = await installDirectRoute({})
      expect(route).toMatchObject({ main: MAIN_ORIGIN, direct: DIRECT_ORIGIN })
      expect(await installDirectRoute({})).toBe(route)
      expect((await currentDispatcher()).inner).toBe(before)
    } finally {
      delete process.env.SEI_PROXY_URL
      setGlobalDispatcher(before)
    }
  })
})
