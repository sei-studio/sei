// 261227 (T820): when a player line without an answer is tried again, and
// when it is given up. The whole path is in lateAnswer.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createOwedLine, canRecover, OWED_WAITS_MS, OWED_MAX_AGE_MS, OWED_SOFT_QUOTA_WAIT_MS } from './owedLine.js'

const err = (status, message = `${status}`, extra = {}) => Object.assign(new Error(message), { status, ...extra })

function make(over = {}) {
  const sent = []
  const notes = []
  const owed = createOwedLine({
    send: (rec) => sent.push(owed.text(rec)), canCall: () => true, rateLimitWaitMs: () => 15_500,
    note: (n) => notes.push(n), ...over,
  })
  return { owed, sent, notes, ends: () => notes.filter((n) => n.end).map((n) => n.end) }
}
const open = (owed, text = 'how is it going') => owed.openLine({ text, data: { username: 'newb' } })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('owedLine', () => {
  it('tries again with growing waits, then gives up', () => {
    const { owed, sent, ends } = make()
    const rec = open(owed)
    for (const [i, ms] of OWED_WAITS_MS.entries()) {
      owed.failed(err(503))
      expect(owed.waiting).toBe(true)
      vi.advanceTimersByTime(ms - 1)
      expect(sent).toHaveLength(i)
      vi.advanceTimersByTime(1)
      expect(sent).toHaveLength(i + 1)
      owed.taken(rec)
    }
    owed.failed(err(503))
    expect(owed.current).toBeNull()
    expect(ends()).toEqual(['attempts'])
  })

  it('an answer during the wait cancels the try', () => {
    const { owed, sent, ends } = make()
    open(owed)
    owed.failed()
    owed.answered()
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual([])
    expect(ends()).toEqual([])
  })

  it('a newer line takes an unanswered older one along, with a fresh count', () => {
    const { owed, sent, notes } = make()
    open(owed, 'where are you')
    owed.failed()
    const rec = open(owed, 'hello')
    expect(rec.retries).toBe(0)
    expect(owed.waiting).toBe(false)
    owed.failed()
    vi.advanceTimersByTime(1000)
    expect(sent).toEqual(['where are you\nhello'])
    expect(notes).toContainEqual({ end: 'replaced', older: true })
    // The same words handed over once more are not doubled.
    owed.taken(rec)
    expect(owed.text(open(owed, 'where are you\nhello'))).toBe('where are you\nhello')
  })

  it('a line too old is not tried again', () => {
    const { owed, sent, ends } = make()
    open(owed)
    vi.advanceTimersByTime(OWED_MAX_AGE_MS - 500)
    owed.failed()
    expect(ends()).toEqual(['expired'])
    vi.advanceTimersByTime(5000)
    expect(sent).toEqual([])
  })

  it('waits for the local call limit without using up tries', () => {
    let left = false
    const { owed, sent } = make({ canCall: () => left })
    const rec = open(owed)
    owed.failed()
    vi.advanceTimersByTime(20_000)
    expect(sent).toEqual([])
    left = true
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(1)
    expect(rec.retries).toBe(1)
  })

  it('a 429 waits as long as the server asks', () => {
    const { owed, sent } = make()
    open(owed)
    owed.failed(err(429))
    vi.advanceTimersByTime(15_400)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)
  })

  it('a quota answer that may be a short limit gets one more try', () => {
    const { owed, sent, ends } = make({ llmKind: () => 'gemini', rateLimitWaitMs: () => 2000 })
    const quota = err(429, 'gemini API 429: You exceeded your current quota, please check your plan and billing details.')
    const rec = open(owed)
    owed.failed(quota)
    vi.advanceTimersByTime(OWED_SOFT_QUOTA_WAIT_MS)
    expect(sent).toHaveLength(1)
    owed.taken(rec)
    owed.failed(quota)
    expect(ends()).toEqual(['terminal'])
  })

  it('knows which errors another try cannot change', () => {
    for (const e of [err(400), err(401, 'invalid x-api-key'), err(402), err(403), err(404), err(429, 'usage limit', { code: 'CHATGPT_USAGE_LIMIT' })]) expect(canRecover(e), e.message).toBe(false)
    for (const e of [null, err(408), err(429), err(500), err(503), err(529), err(401, '401 {"error":"expired_jwt"}'), new Error('fetch failed'), Object.assign(new Error('t'), { name: 'AbortError', isTimeout: true })]) expect(canRecover(e), e?.message).toBe(true)
  })
})
