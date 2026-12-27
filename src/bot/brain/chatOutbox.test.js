import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createChatOutbox, MESSAGE_GAP_MS, BUSY_CHECK_MS } from './chatOutbox.js'

describe('chatOutbox', () => {
  let sent, busy, box, t0
  const line = (...texts) => texts.map((text) => ({ text }))
  const run = (ms) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => {
    vi.useFakeTimers()
    t0 = Date.now()
    sent = []
    busy = false
    box = createChatOutbox({ send: (text) => sent.push([text, Date.now() - t0]), isBusy: () => busy })
  })
  afterEach(() => vi.useRealTimers())

  it('sends a line without a wait in the same tick, its messages 550 ms apart', async () => {
    box.push(line('a1', 'a2', 'a3'))
    expect(sent).toEqual([['a1', 0]])
    await run(5000)
    expect(sent).toEqual([['a1', 0], ['a2', MESSAGE_GAP_MS], ['a3', 2 * MESSAGE_GAP_MS]])
  })

  it('never lets a short line overtake a long one', async () => {
    box.push(line('long1', 'long2'), 4000)
    await run(500)
    box.push(line('short'), 600)
    box.push(line('now'), 0)
    await run(10_000)
    expect(sent.map((s) => s[0])).toEqual(['long1', 'long2', 'short', 'now'])
    expect(sent.map((s) => s[1])).toEqual([4000, 4550, 5100, 5650])
  })

  it('release sends the first message now and the rest at the normal distance, in order', async () => {
    box.push(line('a1', 'a2'), 4000)
    box.push(line('b'), 2000)
    await run(1000)
    box.release()
    expect(sent).toEqual([['a1', 1000]])
    await run(10_000)
    expect(sent.slice(1)).toEqual([['a2', 1550], ['b', 2100]])
  })

  it('release in the middle of a line keeps the distance to what was just sent', async () => {
    box.push(line('a1', 'a2'), 1000)
    await run(1100)
    box.release()
    await run(5000)
    expect(sent).toEqual([['a1', 1000], ['a2', 1550]])
  })

  it('a line right behind a released one does not land in the same instant', async () => {
    box.push(line('old'), 4000)
    await run(1000)
    box.release()
    box.push(line('new'), 0)
    await run(5000)
    expect(sent).toEqual([['old', 1000], ['new', 1550]])
  })

  it('notices by itself that things got busy, and sends when it cannot tell', async () => {
    box.push(line('a'), 4000)
    await run(1000)
    busy = true
    await run(BUSY_CHECK_MS)
    expect(sent.length).toBe(1)

    const broken = createChatOutbox({ send: (text) => sent.push([text]), isBusy: () => { throw new Error('x') } })
    broken.push(line('b'), 4000)
    await run(BUSY_CHECK_MS)
    expect(sent.length).toBe(2)
  })

  it('tells when each message is really shown, and keeps the deadline right', async () => {
    const shown = {}
    const told = (text) => ({ text, onDue: (at) => { shown[text] = at - t0 } })
    expect(box.deadline()).toBe(0)
    box.push([told('a1'), told('a2')], 4000)
    box.push([told('b')], 100)
    expect(shown).toEqual({ a1: 4000, a2: 4550, b: 5100 })
    expect(box.deadline() - t0).toBe(5100)
    await run(1000)
    box.release()
    expect(shown).toEqual({ a1: 1000, a2: 1550, b: 2100 })
    expect(box.deadline() - t0).toBe(2100)
    await run(5000)
    expect(sent).toEqual([['a1', 1000], ['a2', 1550], ['b', 2100]])
  })

  it('goes on after a send that throws', async () => {
    const got = []
    const b = createChatOutbox({ send: (t) => { if (t === 'a') throw new Error('closed'); got.push(t) } })
    b.push(line('a', 'b'))
    await run(1000)
    expect(got).toEqual(['b'])
    expect(b.size).toBe(0)
  })
})
