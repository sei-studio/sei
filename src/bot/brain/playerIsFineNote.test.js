import { describe, it, expect } from 'vitest'
import { playerIsFineNote } from './promptLibrary.js'

describe('playerIsFineNote (T812)', () => {
  it('speaks of being awake only at night, and of end_call only on a call', () => {
    for (const hour of [22, 0, 2, 5]) expect(playerIsFineNote({ hour })).toContain('awake because they like it')
    for (const hour of [6, 14, 21]) expect(playerIsFineNote({ hour })).not.toContain('awake')
    expect(playerIsFineNote({ hour: 2 })).not.toContain('end_call')
    expect(playerIsFineNote({ hour: 2, onCall: true })).toContain('call end_call()')
  })

  it('always keeps the exception for real danger, in the same sentence', () => {
    for (const hour of [2, 14]) expect(playerIsFineNote({ hour })).toMatch(/enjoying the talk, .*unless .*want to die or hurt themselves, are being hurt or are in danger, .*local crisis line/)
  })
})
