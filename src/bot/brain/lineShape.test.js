// 261216 (T701): line shape for reply telemetry, computed on the device.
import { describe, it, expect } from 'vitest'
import { lineShape, LINE_SHAPES } from './lineShape.js'

describe('lineShape', () => {
  const cases = [
    ['ok', 'short_ack'],
    ['okkkk', 'short_ack'],
    ['lol', 'short_ack'],
    ['LOLLL', 'short_ack'],
    ['hahahaha', 'short_ack'],
    ['thanks!', 'short_ack'],
    ['thank you', 'short_ack'],
    ['nice one', 'short_ack'],
    ['got it', 'short_ack'],
    ['ok cool thanks', 'short_ack'],
    ['😂😂', 'short_ack'],
    ['...', 'short_ack'],
    ['', 'short_ack'],
    ['yes', 'yes_no'],
    ['yesss', 'yes_no'],
    ['nah', 'yes_no'],
    ['sure go ahead', 'yes_no'],
    ['where are you', 'question'],
    ['can you get me some wood', 'question'],
    ['u ok', 'question'],
    ['how many logs do you have?', 'question'],
    ['wood?', 'question'],
    ['你在哪？', 'question'],
    ['get me 8 logs', 'other'],
    ['follow me', 'other'],
    ['yes and then build a house next to the river please', 'other'],
    ['ok now go mine some iron', 'other'],
    ['u', 'other'],
    ['你好', 'other'],
  ]
  for (const [text, want] of cases) {
    it(`${JSON.stringify(text)} -> ${want}`, () => expect(lineShape(text)).toBe(want))
  }

  it('always returns a member of the closed enum, never text', () => {
    for (const v of [null, undefined, 42, {}, 'x'.repeat(5000), 'what\u0000?']) {
      expect(LINE_SHAPES).toContain(lineShape(v))
    }
  })
})
