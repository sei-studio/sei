// 261227 (T820): when a player line without an answer is tried again, and
// when it is given up. The whole path is in lateAnswer.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { plain, tag } from './lineTags.js'
import { createOwedLine, canRecover, OWED_WAITS_MS, OWED_FAILED_WAITS_MS, OWED_MAX_AGE_MS, spreadWait, OWED_SOFT_QUOTA_WAIT_MS } from './owedLine.js'

const err = (status, message = `${status}`, extra = {}) => Object.assign(new Error(message), { status, ...extra })

function make(over = {}) {
  const sent = []
  const notes = []
  const owed = createOwedLine({
    send: (rec) => sent.push(plain(owed.text(rec))), canCall: () => true, rateLimitWaitMs: () => 15_500,
    note: (n) => notes.push(n), random: () => 0.5, ...over,
  })
  return { owed, sent, notes, ends: () => notes.filter((n) => n.end).map((n) => n.end) }
}
const open = (owed, text = 'how is it going') => owed.openLine({ text, data: { username: 'newb' } })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('owedLine', () => {
  for (const [what, waits, e] of [['failed', OWED_FAILED_WAITS_MS, err(503)], ['cut by a hit', OWED_WAITS_MS, null]]) it(`${what}: tries again with growing waits, then gives up`, () => {
    const { owed, sent, ends } = make()
    const rec = open(owed)
    for (const [i, ms] of waits.entries()) {
      owed.failed(e)
      expect(owed.waiting).toBe(true)
      vi.advanceTimersByTime(ms - 1)
      expect(sent).toHaveLength(i)
      vi.advanceTimersByTime(1)
      expect(sent).toHaveLength(i + 1)
      owed.taken(rec)
    }
    owed.failed(e)
    expect(owed.current).toBeNull()
    expect(ends()).toEqual(['attempts'])
  })

  it('spreads the waits after a failure, and a server wait only upwards', () => {
    expect([0, 0.5, 1].map((r) => spreadWait(8000, () => r))).toEqual([6000, 8000, 10_000])
    const due = (e, random) => {
      const { owed, sent } = make({ random: () => random })
      open(owed)
      owed.failed(e)
      let ms = 0
      while (!sent.length) { vi.advanceTimersByTime(10); ms += 10 }
      return ms
    }
    expect([0, 0.99].map((r) => due(err(503), r))).toEqual([750, 1250])
    expect(due(err(429), 0)).toBe(15_500)
    expect(due(err(429), 0.99)).toBeGreaterThan(19_000)
  })

  it('a timed-out call and its retry in the same turn count as two failures', () => {
    const { owed, sent, ends } = make()
    const rec = open(owed)
    owed.noteFailed()
    owed.failed(Object.assign(new Error('t'), { isTimeout: true }))
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(1)
    owed.taken(rec)
    owed.failed(Object.assign(new Error('t'), { isTimeout: true }))
    expect(ends()).toEqual(['attempts'])
  })

  it('a line she acted on is not handed over again, alone or with a newer one', () => {
    const { owed, sent, ends } = make()
    open(owed, 'give me the iron').acted = true
    owed.failed(err(503))
    expect(ends()).toEqual(['acted'])
    open(owed, 'give me the iron').acted = true
    expect(owed.text(open(owed, 'thanks'))).toBe('thanks')
    vi.advanceTimersByTime(60_000)
    expect(sent).toEqual([])
  })

  it('a line the death hold sends again keeps its age and its tries', () => {
    const { owed } = make()
    open(owed)
    owed.failed(err(503))
    vi.advanceTimersByTime(500)
    const carry = owed.release()
    expect(owed.current).toBeNull()
    vi.advanceTimersByTime(5000)
    const rec = owed.openLine({ text: 'how is it going', data: {}, carry })
    expect(rec).toMatchObject({ retries: 1, failures: 1, at: Date.now() - 5500 })
    expect(owed.expired(rec)).toBe(false)
    vi.advanceTimersByTime(OWED_MAX_AGE_MS)
    expect(owed.expired(rec)).toBe(true)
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
    const lines = [tag('p1', 'where are you'), tag('p2', 'hello')]
    open(owed, lines[0])
    owed.failed()
    const rec = open(owed, lines[1])
    expect(rec.retries).toBe(0)
    expect(owed.waiting).toBe(false)
    owed.failed()
    vi.advanceTimersByTime(1000)
    expect(sent).toEqual(['where are you\nhello'])
    expect(notes).toContainEqual({ end: 'replaced', older: true })
    // The same lines handed over once more are not doubled; the same words said again are a new line.
    owed.taken(rec)
    expect(owed.text(open(owed, lines.join('\n')))).toBe(lines.join('\n'))
    expect(plain(owed.text(open(owed, tag('p3', 'hello'))))).toBe('where are you\nhello\nhello')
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
    const { owed, sent } = make({ random: () => 0 })
    open(owed)
    owed.failed(err(429))
    vi.advanceTimersByTime(15_400)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)
  })

  it('only a 429 gets the third extra try and the longer age', () => {
    const play = (...errs) => {
      const { owed, sent, ends } = make({ random: () => 0, rateLimitWaitMs: () => 30_000 })
      const rec = open(owed)
      for (const e of errs) {
        owed.failed(e)
        vi.advanceTimersByTime(31_000)
        if (owed.current) owed.taken(rec)
      }
      return [sent.length, ends()]
    }
    expect(play(err(429), err(429), err(429), err(429))).toEqual([3, ['attempts']])
    expect(play(err(429), err(503), err(503))).toEqual([2, ['attempts']])
    // 62 s old by then.
    expect(play(err(429), err(429), Object.assign(new Error('t'), { isTimeout: true }))[0]).toBe(2)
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
    for (const e of [err(400), err(401, 'invalid x-api-key'), err(402), err(403), err(404), err(429, 'usage limit', { code: 'CHATGPT_USAGE_LIMIT' }), Object.assign(new Error('too long'), { code: 'OLLAMA_PROMPT_TOO_LONG' })]) expect(canRecover(e), e.message).toBe(false)
    for (const e of [null, err(408), err(429), err(500), err(503), err(529), err(401, '401 {"error":"expired_jwt"}'), new Error('fetch failed'), Object.assign(new Error('t'), { name: 'AbortError', isTimeout: true })]) expect(canRecover(e), e?.message).toBe(true)
  })
})
