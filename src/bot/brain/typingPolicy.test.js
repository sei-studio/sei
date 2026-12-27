import { describe, it, expect } from 'vitest'
import { TYPING_POLICY, SHORTER_MAX_MS, typingDelayMs, readingDelayMs, typingLeadMs, releasesWhenBusy } from './typingPolicy.js'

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

  it('does not wait under any policy with the realistic typing switch off', () => {
    for (const policy of ['when_calm', 'shorter', 'never']) expect(lead({ policy, realistic: false })).toBe(0)
  })
})
