// 261231 (T891): when the player is told that the model is still at their line.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createUnfinishedLine, UNFINISHED_MS, TELL_AGAIN_MS } from './unfinishedLine.js'

let told, counts, u
beforeEach(() => {
  vi.useFakeTimers()
  told = 0
  counts = []
  u = createUnfinishedLine({ onUnfinished: () => { told += 1 }, count: (k) => counts.push(k) })
})
afterEach(() => vi.useRealTimers())
const later = (ms) => vi.advanceTimersByTime(ms)

describe('unfinished line', () => {
  it('told when the model is still running after 45 s', () => {
    u.line(); u.callStarted(); later(UNFINISHED_MS + 1)
    expect([told, counts]).toEqual([1, ['unfinished']])
  })
  it('told when newer lines kept cutting the calls, counted from the first line', () => {
    u.line()
    for (let i = 0; i < 5; i++) { u.callStarted(); later(9000); u.callEnded('cut'); u.line() }
    u.callStarted(); later(100)
    expect(told).toBe(1)
  })
  it('an answer after 24 s is counted as late, nothing is told', () => {
    u.line(); u.callStarted(); later(24_000); u.callEnded('ok'); u.said(); later(60_000)
    expect([told, counts]).toEqual([0, ['late_replies']])
  })
  it('a quick answer is neither', () => {
    u.line(); u.callStarted(); later(4000); u.callEnded('ok'); u.said(); later(60_000)
    expect([told, counts]).toEqual([0, []])
  })
  it('she read it and said nothing: not told', () => {
    u.line(); u.callStarted(); later(4000); u.callEnded('ok'); later(60_000)
    expect(told).toBe(0)
  })
  it('Ollama failed: not told, that has its own message', () => {
    u.line(); u.callStarted(); later(4000); u.callEnded('failed'); later(60_000)
    expect(told).toBe(0)
  })
  it('what she says on her own later is not a late answer', () => {
    u.line(); u.callStarted(); later(4000); u.callEnded('ok'); later(30_000); u.said()
    expect(counts).toEqual([])
  })
  it('told again only ten minutes later', () => {
    const miss = () => { u.line(); u.callStarted(); later(UNFINISHED_MS + 1); u.callEnded('cut'); u.said() }
    miss(); miss()
    expect(told).toBe(1)
    later(TELL_AGAIN_MS); miss()
    expect(told).toBe(2)
    expect(counts.filter((k) => k === 'unfinished')).toHaveLength(3)
  })
  it('stopped: nothing more', () => {
    u.line(); u.callStarted(); u.stop(); later(60_000)
    expect(told).toBe(0)
  })
})
