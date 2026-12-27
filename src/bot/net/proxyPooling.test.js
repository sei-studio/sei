// connection pooling per proxy type (261227, T825)
import { describe, it, expect, afterEach, beforeAll, afterAll, beforeEach } from 'vitest'
import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { Agent, WebSocket } from 'undici'
import { SystemProxyDispatcher, snapshotResolver, socks5Host } from './proxyDispatcher.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HOSTS = ['first.invalid', 'second.invalid']
/** 2001:db8::1 as the 16 bytes a SOCKS5 request carries. */
const V6 = '20010db8000000000000000000000001'

/** A throwaway self-signed certificate for a host name, or an IPv6 address in hex. */
function selfSigned(host) {
  const der = (tag, ...parts) => {
    const body = Buffer.concat(parts)
    const n = body.length
    const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
    return Buffer.concat([Buffer.from([tag, ...len]), body])
  }
  const seq = (...p) => der(0x30, ...p)
  const oid = (hex) => der(0x06, Buffer.from(hex, 'hex'))
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const ecdsaSha256 = seq(oid('2a8648ce3d040302'))
  const name = seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from(host)))))
  const san = seq(oid('551d11'), der(0x04, seq(host === V6 ? der(0x87, Buffer.from(host, 'hex')) : der(0x82, Buffer.from(host)))))
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])),
    ecdsaSha256,
    name,
    seq(der(0x17, Buffer.from('250101000000Z')), der(0x17, Buffer.from('491231000000Z'))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(san)),
  )
  const sig = der(0x03, Buffer.from([0]), crypto.sign('sha256', tbs, privateKey))
  const b64 = seq(tbs, ecdsaSha256, sig).toString('base64').match(/.{1,64}/g).join('\n')
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

/** @type {Record<string, { cert: string, key: string }>} */
const certs = {}
let defaultCAs
beforeAll(() => {
  for (const h of [...HOSTS, V6, 'localhost']) certs[h] = selfSigned(h)
  // Certificate checks stay on.
  defaultCAs = tls.getCACertificates('default')
  tls.setDefaultCACertificates([...defaultCAs, ...Object.values(certs).map((c) => c.cert)])
})
afterAll(() => tls.setDefaultCACertificates(defaultCAs))

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)))

/**
 * One http and one https server per host, and one proxy in front that opens a
 * tunnel to the host it is asked for, over SOCKS5 or CONNECT.
 */
async function world() {
  /** Requests as the target servers saw them. */
  const seen = []
  const asked = []
  const servers = []
  const ports = {}
  const sockets = new Set()
  const handler = (at) => (req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({
        at,
        path: req.url,
        host: req.headers.host,
        servername: req.socket.servername,
        auth: req.headers.authorization,
        body,
      })
      if (req.url.startsWith('/redirect?')) return void res.writeHead(302, { location: decodeURIComponent(req.url.slice(10)) }).end()
      if (req.url === '/stream') {
        let n = 0
        const t = setInterval(() => {
          res.write(`${n++}\n`)
          if (n === 25) {
            clearInterval(t)
            res.end()
          }
        }, 100)
        return
      }
      res.end(at)
    })
  }
  const upgrade = (at) => (req, socket) => {
    seen.push({ at, path: req.url, host: req.headers.host, servername: req.socket.servername })
    socket.destroy()
  }
  const add = async (key, srv) => {
    // Node tells the client this in Keep-Alive; undici then drops an idle
    // connection two seconds earlier.
    srv.keepAliveTimeout = 3_000
    srv.on('upgrade', upgrade(key))
    ports[key] = await listen(srv)
    servers.push(srv)
  }
  for (const h of HOSTS) {
    await add(`http ${h}`, http.createServer(handler(`http ${h}`)))
    await add(`https ${h}`, https.createServer(certs[h], handler(`https ${h}`)))
  }
  await add(`https ${V6}`, https.createServer(certs[V6], handler(`https ${V6}`)))
  await add('http any', http.createServer(handler('http any')))

  /** Virtual ports: 443x is the host's https server, anything else its http one. */
  const tunnel = (host, port, socket, opened) => {
    asked.push(`${host}:${port}`)
    const scheme = String(port).startsWith('443') ? 'https' : 'http'
    const server = host === 'mismatch.invalid' ? 'https first.invalid' : `${scheme} ${host}`
    const up = net.connect(ports[server] ?? ports['http any'], '127.0.0.1', () => {
      socket.write(opened)
      socket.pipe(up).pipe(socket)
    })
    up.on('error', () => socket.destroy())
    socket.on('close', () => up.destroy())
  }
  const onSocket = (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    socket.once('data', (first) => {
      if (first[0] !== 5) {
        const [, host, port] = /^CONNECT ([^:]+):(\d+)/.exec(first.toString())
        return tunnel(host, port, socket, 'HTTP/1.1 200 OK\r\n\r\n')
      }
      socket.write(Buffer.from([5, 0]))
      socket.once('data', (b) => {
        const v6 = b[3] === 4
        const host = v6 ? b.subarray(4, 20).toString('hex') : b.subarray(5, 5 + b[4]).toString()
        tunnel(host, b.readUInt16BE(v6 ? 20 : 5 + b[4]), socket, Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
      })
    })
  }
  const plain = net.createServer(onSocket)
  const secure = tls.createServer(certs.localhost, onSocket)
  servers.push(plain, secure)
  const plainPort = await listen(plain)
  const securePort = await listen(secure)
  return {
    seen,
    asked,
    sockets,
    pac: (kind) => (kind === 'HTTPS' ? `HTTPS localhost:${securePort}` : `${kind} 127.0.0.1:${plainPort}`),
    close: async () => {
      for (const s of sockets) s.destroy()
      for (const s of servers) s.closeAllConnections?.()
      await Promise.all(servers.map((s) => new Promise((r) => s.close(r))))
    },
  }
}

describe('connection pooling per proxy type', () => {
  let w
  let d
  beforeEach(async () => {
    w = await world()
  })
  afterEach(async () => {
    await d?.destroy()
    await w.close()
    d = undefined
  })

  const port = (scheme) => (scheme === 'https' ? 4430 : 8080)
  const send = (scheme, host, path = '/v1') =>
    fetch(`${scheme}://${host}:${port(scheme)}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer test-${host}` },
      body: `for ${host}`,
      dispatcher: d,
      signal: AbortSignal.timeout(4_000),
    }).then((r) => r.text())

  function expectServed(scheme) {
    for (const s of w.seen) {
      const host = s.at.split(' ')[1]
      expect(s).toMatchObject({
        at: `${scheme} ${host}`,
        host: `${host}:${port(scheme)}`,
        auth: `Bearer test-${host}`,
        body: `for ${host}`,
      })
      if (scheme === 'https') expect(s.servername).toBe(host)
    }
    expect(new Set(w.asked)).toEqual(new Set(HOSTS.map((h) => `${h}:${port(scheme)}`)))
  }

  // SOCKS is the form a bare Windows "socks=host:port" setting takes.
  for (const kind of ['SOCKS5', 'SOCKS', 'PROXY', 'HTTPS']) {
    for (const scheme of ['http', 'https']) {
      it(`${kind}: two ${scheme} hosts, one after the other`, async () => {
        d = new SystemProxyDispatcher({ resolve: () => w.pac(kind), direct: new Agent() })
        for (const h of [...HOSTS, ...HOSTS]) expect(await send(scheme, h)).toBe(`${scheme} ${h}`)
        expect(w.seen).toHaveLength(4)
        expectServed(scheme)
        // One connection each, reused.
        expect(w.asked).toHaveLength(2)
      })

      it(`${kind}: two ${scheme} hosts at the same time`, async () => {
        d = new SystemProxyDispatcher({ resolve: () => w.pac(kind), direct: new Agent() })
        const order = [...HOSTS, ...HOSTS, ...HOSTS, ...HOSTS]
        const got = await Promise.all(order.map((h) => send(scheme, h)))
        expect(got).toEqual(order.map((h) => `${scheme} ${h}`))
        expectServed(scheme)
      })
    }
  }

  it('SOCKS5: pools per scheme, host and port', async () => {
    d = new SystemProxyDispatcher({ resolve: () => w.pac('SOCKS5'), direct: new Agent() })
    const get = async (u) => (await fetch(u, { dispatcher: d, signal: AbortSignal.timeout(4_000) })).text()
    expect(await get('http://first.invalid:8080/')).toBe('http first.invalid')
    expect(await get('http://first.invalid:8081/')).toBe('http first.invalid')
    expect(await get('https://first.invalid:4430/')).toBe('https first.invalid')
    expect(await get('http://first.invalid/')).toBe('http first.invalid')
    expect(w.asked).toEqual(['first.invalid:8080', 'first.invalid:8081', 'first.invalid:4430', 'first.invalid:80'])
    expect(w.seen.map((s) => s.host)).toEqual(['first.invalid:8080', 'first.invalid:8081', 'first.invalid:4430', 'first.invalid'])
  })

  it('SOCKS5: follows a redirect to another host', async () => {
    d = new SystemProxyDispatcher({ resolve: () => w.pac('SOCKS5'), direct: new Agent() })
    const to = encodeURIComponent('https://second.invalid:4430/landed')
    const res = await fetch(`https://first.invalid:4430/redirect?${to}`, {
      headers: { authorization: 'Bearer test-first.invalid' },
      dispatcher: d,
      signal: AbortSignal.timeout(4_000),
    })
    expect(await res.text()).toBe('https second.invalid')
    expect(w.seen[1]).toMatchObject({ at: 'https second.invalid', path: '/landed', servername: 'second.invalid', auth: undefined })
  })

  for (const kind of ['SOCKS5', 'PROXY']) {
    it(`${kind}: WebSockets to two hosts`, async () => {
      d = new SystemProxyDispatcher({ resolve: () => w.pac(kind), direct: new Agent() })
      for (const h of HOSTS) {
        const ws = new WebSocket(`wss://${h}:4430/ws`, { dispatcher: d })
        await new Promise((r) => ws.addEventListener('close', r))
      }
      expect(w.seen.map((s) => [s.at, s.host, s.servername])).toEqual(
        HOSTS.map((h) => [`https ${h}`, `${h}:4430`, h]),
      )
    })
  }

  it("SOCKS: two hosts with the bot's fork-time proxy snapshot", async () => {
    const resolve = snapshotResolver(
      JSON.stringify({ default: w.pac('SOCKS'), origins: { 'https://second.invalid:4430': w.pac('SOCKS') } }),
    )
    d = new SystemProxyDispatcher({ resolve, direct: new Agent() })
    for (const h of HOSTS) expect(await send('https', h)).toBe(`https ${h}`)
    expectServed('https')
  })

  it('SOCKS5: checks the certificate name inside the tunnel', async () => {
    d = new SystemProxyDispatcher({ resolve: () => w.pac('SOCKS5'), direct: new Agent() })
    // The stand-in answers for this name with first.invalid's certificate.
    const err = await send('https', 'mismatch.invalid').catch((e) => e)
    expect(err.cause?.code).toBe('ERR_TLS_CERT_ALTNAME_INVALID')
    expect(w.seen).toEqual([])
  })

  it('SOCKS5: drops idle pools, and keeps a reply that is still streaming', async () => {
    d = new SystemProxyDispatcher({ resolve: () => w.pac('SOCKS5'), direct: new Agent() })
    const streaming = fetch('http://first.invalid:8080/stream', { dispatcher: d }).then((r) => r.text())
    const many = Array.from({ length: 30 }, (_, i) => `site-${i}.invalid`)
    await Promise.all(many.map((h) => send('http', h)))
    const agent = [...d.agents.values()][0]
    expect(d.agents.size).toBe(1)
    expect(Object.keys(agent.stats)).toHaveLength(31)
    await sleep(1_800)
    // Only the stream is left, untouched.
    expect(Object.keys(agent.stats)).toEqual(['http://first.invalid:8080'])
    expect(w.sockets.size).toBe(1)
    expect((await streaming).trim().split('\n')).toHaveLength(25)
    // A dropped pool opens again.
    expect(await send('http', many[0])).toBe('http any')
  })

  it('SOCKS5: a refusing proxy is marked dead once, for every host', async () => {
    const closed = net.createServer()
    const closedPort = await listen(closed)
    await new Promise((r) => closed.close(r))
    const lines = []
    d = new SystemProxyDispatcher({
      resolve: () => `SOCKS5 127.0.0.1:${closedPort}; ${w.pac('SOCKS5')}`,
      direct: new Agent(),
      log: (m) => lines.push(m),
    })
    for (const h of HOSTS) expect(await send('https', h)).toBe(`https ${h}`)
    expect(d.isDead(`socks5://127.0.0.1:${closedPort}`)).toBe(true)
    expect(lines.filter((l) => l.includes('unreachable (ECONNREFUSED)'))).toHaveLength(1)
    expectServed('https')
  })

  it('SOCKS5: writes IPv6 targets in full', async () => {
    d = new SystemProxyDispatcher({ resolve: () => w.pac('SOCKS5'), direct: new Agent() })
    const get = async (u) => (await fetch(u, { dispatcher: d, signal: AbortSignal.timeout(4_000) })).text()
    for (const [host, bytes] of [
      ['[2001:db8::1]', V6],
      ['[2001:db8:0:0:0:0:0:2]', '20010db8000000000000000000000002'],
      ['[2001:db8:1::]', '20010db8000100000000000000000000'],
      ['[2001:db8::7:0:0:9]', '20010db8000000000007000000000009'],
      ['[64:ff9b::8.8.8.8]', '0064ff9b000000000000000008080808'],
      ['[::ffff:8.8.8.8]', '00000000000000000000ffff08080808'],
    ]) {
      expect(await get(`http://${host}:8080/`), host).toBe('http any')
      expect(w.asked.at(-1), host).toBe(`${bytes}:8080`)
    }
    // Certificate for the address itself, https inside the tunnel.
    expect(await get('https://[2001:db8::1]:4430/')).toBe(`https ${V6}`)
    expect(w.asked.at(-1)).toBe(`${V6}:4430`)
  })
})

describe('socks5Host', () => {
  it('writes an IPv6 address as eight groups and leaves names and IPv4 alone', () => {
    expect(socks5Host('2001:db8::1')).toBe('2001:db8:0:0:0:0:0:1')
    expect(socks5Host('[2001:DB8::1]')).toBe('2001:db8:0:0:0:0:0:1')
    expect(socks5Host('::')).toBe('0:0:0:0:0:0:0:0')
    expect(socks5Host('::1')).toBe('0:0:0:0:0:0:0:1')
    expect(socks5Host('1::')).toBe('1:0:0:0:0:0:0:0')
    expect(socks5Host('1:2:3:4:5:6:7::')).toBe('1:2:3:4:5:6:7:0')
    expect(socks5Host('::ffff:1.2.3.4')).toBe('0:0:0:0:0:ffff:102:304')
    expect(socks5Host('1:2:3:4:5:6:7:8')).toBe('1:2:3:4:5:6:7:8')
    expect(socks5Host('api.example.com')).toBe('api.example.com')
    expect(socks5Host('8.8.8.8')).toBe('8.8.8.8')
  })

  it('refuses an address SOCKS5 cannot carry', () => {
    for (const h of ['fe80::1%eth0', '[fe80::1%25eth0]', '1::2::3', '1:2:3', ':::']) {
      expect(() => socks5Host(h), h).toThrow('cannot be sent to a SOCKS5 proxy')
    }
  })
})
