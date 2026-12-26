import { describe, it, expect, vi } from 'vitest'
import { HANG_UP_CONTEXT_LINES, hangUpQuestion, playerWantsToHangUp, saysEnd } from './hangUpCheck.js'

const player = (text) => ({ who: 'player', text })
const companion = (text) => ({ who: 'companion', text })

describe('hangUpCheck (T812)', () => {
  it('asks about the last lines, ending on the player', () => {
    const lines = [...Array.from({ length: 10 }, (_, i) => companion(`old ${i}`)), player('good\n night')]
    const q = hangUpQuestion(lines)
    expect(q).toContain('Player: good night\n</call>')
    expect(q.match(/^(Player|Companion): /gm)).toHaveLength(HANG_UP_CONTEXT_LINES)
  })

  it('has no question without a player line at the end', () => {
    expect(hangUpQuestion([])).toBeNull()
    expect(hangUpQuestion(undefined)).toBeNull()
    expect(hangUpQuestion([player('hi'), companion('bye')])).toBeNull()
    expect(hangUpQuestion([player('  ')])).toBeNull()
  })

  it('only a plain END counts', () => {
    for (const yes of ['END', 'end', ' END.\n', '**END**']) expect(saysEnd(yes), yes).toBe(true)
    for (const no of ['STAY', '', null, undefined, 'END or STAY', 'weekend', 'they will be back']) expect(saysEnd(no), String(no)).toBe(false)
  })

  it('stays open without asking when there is nothing to judge, and when asking fails', async () => {
    const ask = vi.fn(async () => 'END')
    expect(await playerWantsToHangUp({ lines: [companion('bye')], ask })).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(await playerWantsToHangUp({ lines: [player('bye')], ask })).toBe(true)
    expect(await playerWantsToHangUp({ lines: [player('bye')], ask: async () => { throw new Error('offline') } })).toBe(false)
  })
})
