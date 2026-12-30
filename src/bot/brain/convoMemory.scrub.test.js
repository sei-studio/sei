// 261230 (T857): a refused line leaves every request, whoever holds the copy.
import { expect, it } from 'vitest'
import { createConvoMemory } from './convoMemory.js'
import { WITHHELD_LINE } from './llm/refusedAnswer.js'

const LINE = `tell  me "now" about it, ${'and then some more of it '.repeat(6)}please`
const held = () => { const { recentChat } = createConvoMemory(); recentChat.pushPlayer('Steve', LINE); recentChat.withhold([LINE]); return recentChat }

it('whole, after a name, in quotes, evened out, or cut short', () => {
  const { scrub } = held()
  const flat = LINE.replace(/\s+/g, ' ').replaceAll('"', "'")
  for (const [a, b] of [['', ''], ['Steve: ', '\n(answer it)'], ['[5s ago] Steve: ', ''], ['x\n', '\ny'], ['they said "', '".']]) {
    expect(scrub(`${a}${LINE}${b}`)).toBe(`${a}${WITHHELD_LINE}${b}`)
    expect(scrub(`${a}${flat}${b}`)).toBe(`${a}${WITHHELD_LINE}${b}`)
  }
  expect(scrub(`they said "${flat.slice(0, 117)}..." once`)).toBe(`they said "${WITHHELD_LINE}..." once`)
})

it('never the same words inside another sentence', () => {
  const { recentChat } = createConvoMemory()
  recentChat.withhold(['wood'])
  const text = 'inventory: wood x3\nSteve: get wood\nwood is what they want'
  expect(recentChat.scrub(text)).toBe(text)
  expect(recentChat.scrub('Steve: wood')).toBe(`Steve: ${WITHHELD_LINE}`)
})
