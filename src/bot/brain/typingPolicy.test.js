import { describe, it, expect } from 'vitest'
import { BUSY_REASONS, TYPING_SENT, typingSent, TYPING_POLICY, SHORTER_MAX_MS, typingDelayMs, readingDelayMs, typingLeadMs, releasesWhenBusy } from './typingPolicy.js'

const heard = 'can you see any iron around here'
const line = 'just the two of us and a cow so far, i will keep looking'
const full = readingDelayMs(heard) + typingDelayMs(line)
const lead = (o) => typingLeadMs({ realistic: true, busy: false, heard, line, ...o })

describe('typingLeadMs', () => {
  it('ships as: at once when busy, the full wait when calm', () => {
    expect(TYPING_POLICY).toBe('when_calm')
    expect(lead({ busy: true })).toBe(0)
    expect(lead({ busy: false })).toBe(full)
    expect(full).toBeGreaterThan(3000)
    expect(releasesWhenBusy()).toBe(true)
  })

  it('"shorter" waits a third as long, 1.5 s at most, busy or not', () => {
    for (const busy of [true, false]) {
      expect(lead({ policy: 'shorter', busy, heard: '', line: 'yep, on my way over' })).toBe(Math.round(typingDelayMs('yep, on my way over') / 3))
      expect(lead({ policy: 'shorter', busy, line: line.repeat(3) })).toBe(SHORTER_MAX_MS)
    }
    expect(releasesWhenBusy('shorter')).toBe(false)
  })

  it('"never" does not wait', () => {
    expect(lead({ policy: 'never' })).toBe(0)
  })

  it('names how a line was sent, in a closed set', () => {
    const s = (o) => typingSent({ realistic: true, leadMs: 0, busy: null, released: null, ...o })
    expect(s({ realistic: false, busy: 'action' })).toEqual({ typing_sent: 'off' })
    expect(s({ busy: 'action' })).toEqual({ typing_sent: 'at_once', typing_reason: 'action' })
    expect(s({})).toEqual({ typing_sent: 'at_once' })
    expect(s({ leadMs: 4000 })).toEqual({ typing_sent: 'waited' })
    expect(s({ leadMs: 4000, released: 'player_line' })).toEqual({ typing_sent: 'released', typing_reason: 'player_line' })
    // An adapter's own word never leaves the bot.
    expect(s({ busy: 'near bob' })).toEqual({ typing_sent: 'at_once', typing_reason: 'unknown' })
    expect([...TYPING_SENT, ...BUSY_REASONS].every((x) => /^[a-z_]+$/.test(x))).toBe(true)
  })

  it('does not wait under any policy with the realistic typing switch off', () => {
    for (const policy of ['when_calm', 'shorter', 'never']) expect(lead({ policy, realistic: false })).toBe(0)
  })
})
