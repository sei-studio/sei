import { it, expect } from 'vitest'
import net from 'node:net'
import { slowLine } from './slowLine.mjs'

it('holds bytes back by ms each way and keeps their order', async () => {
  const echo = net.createServer((s) => s.pipe(s))
  await new Promise((r) => echo.listen(0, '127.0.0.1', r))
  const line = await slowLine({ port: echo.address().port, ms: 60 })
  const c = net.connect(line.port, '127.0.0.1')
  const t0 = Date.now()
  const got = await new Promise((r) => { let s = ''; c.on('data', (d) => { s += d; if (s.length === 6) r(s) }); c.write('abc'); setTimeout(() => c.write('def'), 10) })
  expect(got).toBe('abcdef')
  expect(Date.now() - t0).toBeGreaterThanOrEqual(120)
  c.destroy(); line.close(); echo.close()
})
