// scripts/quality-eval/stuck-walks/slowLine.mjs: a wire between bot and server
// that holds every byte back by `ms` in each direction (the round trip grows by
// twice that). Order is kept. No dependencies.
import net from 'node:net'

function delay(from, to, ms) {
  const queue = []
  let timer = null
  const pump = () => {
    timer = null
    const now = Date.now()
    while (queue.length && queue[0].at <= now) { const q = queue.shift(); if (q.end) to.end(); else if (!to.destroyed) to.write(q.data) }
    if (queue.length) timer = setTimeout(pump, Math.max(1, queue[0].at - Date.now()))
  }
  const put = (q) => { queue.push({ ...q, at: Date.now() + ms }); timer ??= setTimeout(pump, ms) }
  from.on('data', (data) => put({ data }))
  from.on('end', () => put({ end: true }))
  from.on('error', () => to.destroy())
  from.on('close', () => put({ end: true }))
}

/** Listen on a free port and pass everything on to `port`. */
export function slowLine({ port, ms, host = '127.0.0.1' }) {
  return new Promise((resolve, reject) => {
    const socks = new Set()
    const srv = net.createServer((a) => {
      const b = net.connect(port, host)
      a.setNoDelay(true); b.setNoDelay(true)
      for (const s of [a, b]) { socks.add(s); s.on('close', () => socks.delete(s)) }
      delay(a, b, ms); delay(b, a, ms)
    })
    srv.on('error', reject)
    srv.listen(0, host, () => resolve({ port: srv.address().port, close() { for (const s of socks) s.destroy(); srv.close() } }))
  })
}
