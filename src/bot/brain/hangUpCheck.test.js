import { describe, it, expect, vi } from 'vitest'
import { HANG_UP_CONTEXT_LINES, HANG_UP_TIMEOUT_MS, callStaysOpenNote, checkHangUp, hangUpQuestion, readVerdict } from './hangUpCheck.js'

const player = (text) => ({ who: 'player', text })
const companion = (text) => ({ who: 'companion', text })

describe('hangUpCheck (T812)', () => {
  it('asks about the last lines, ending on the player', () => {
    const lines = [...Array.from({ length: 10 }, (_, i) => companion(`old ${i}`)), player('good\n night')]
    const q = hangUpQuestion(lines)
    expect(q).toContain('Player: good night\n</call>')
    expect(q.match(/^(Player|Companion): /gm)).toHaveLength(HANG_UP_CONTEXT_LINES)
  })

  it('a goodbye she only said: her answer is shown, and has to be a goodbye too', async () => {
    const lines = [companion('hello you'), player('I am so sleepy')]
    const q = hangUpQuestion(lines, 'then go to bed.\n when did you last sleep properly?')
    expect(q).toContain('Player: I am so sleepy\nCompanion: then go to bed. when did you last sleep properly?\n</call>')
    expect(q).toContain('END when both are so')
    expect(hangUpQuestion(lines)).not.toContain('both')
    expect(hangUpQuestion(lines, '  ')).toBe(hangUpQuestion(lines))
    const ask = vi.fn(async () => 'STAY')
    expect(await checkHangUp({ lines, reply: 'then go to bed', ask })).toBe('stay')
    expect(ask.mock.calls[0][0].question).toContain('Companion: then go to bed')
  })

  it('has no question without a player line at the end', () => {
    expect(hangUpQuestion([])).toBeNull()
    expect(hangUpQuestion(undefined)).toBeNull()
    expect(hangUpQuestion([player('hi'), companion('bye')])).toBeNull()
    expect(hangUpQuestion([player('  ')])).toBeNull()
  })

  it('reads one plain word; anything else is no answer', () => {
    for (const yes of ['END', 'end', ' END.\n', '**END**']) expect(readVerdict(yes), yes).toBe('end')
    for (const no of ['STAY', 'stay.', '**STAY**']) expect(readVerdict(no), no).toBe('stay')
    for (const odd of ['', null, undefined, 'END or STAY', 'weekend', 'they will be back']) expect(readVerdict(odd), String(odd)).toBe('unanswered')
  })

  it('stays without asking when the player said nothing', async () => {
    const ask = vi.fn(async () => 'END')
    expect(await checkHangUp({ lines: [companion('bye')], ask })).toBe('stay')
    expect(ask).not.toHaveBeenCalled()
    expect(await checkHangUp({ lines: [player('bye')], ask })).toBe('end')
  })

  it('a failed, late or cancelled question is no answer, and the call behind it is stopped', async () => {
    expect(await checkHangUp({ lines: [player('bye')], ask: async () => { throw new Error('offline') } })).toBe('unanswered')
    vi.useFakeTimers()
    try {
      let seen
      const never = ({ signal }) => { seen = signal; return new Promise(() => {}) }
      const late = checkHangUp({ lines: [player('bye')], ask: never })
      await vi.advanceTimersByTimeAsync(HANG_UP_TIMEOUT_MS)
      expect(await late).toBe('unanswered')
      expect(seen.aborted).toBe(true)
      const turn = new AbortController()
      const cancelled = checkHangUp({ lines: [player('bye')], ask: never, signal: turn.signal })
      turn.abort()
      expect(await cancelled).toBe('unanswered')
      expect(seen.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('only a goodbye that was heard is taken back', () => {
    expect(callStaysOpenNote({ saidGoodbye: true })).toContain('take it back')
    expect(callStaysOpenNote()).not.toContain('goodbye')
  })
})
