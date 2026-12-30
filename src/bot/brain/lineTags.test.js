// 261230 (T857): a line that is left out loses its words wherever they were
// copied, by its id. The same words from someone else stay.
import { expect, it } from 'vitest'
import { createConvoMemory } from './convoMemory.js'
import { idsIn, linesIn, onWords, plain, sentText, tag, trimmed } from './lineTags.js'
import { NUDGES } from './promptLibrary.js'

const sent = (text, ...out) => sentText(text, new Set(out), (id) => `<${id}>`)

it('the marks come off, and only a line that is out loses its words', () => {
  const text = `Steve: ${tag('p1', 'stop')}\nJo: ${tag('p2', 'stop')}\nIf they said "stop", call stop().`
  expect(sent(text)).toBe('Steve: stop\nJo: stop\nIf they said "stop", call stop().')
  expect(sent(text, 'p1')).toBe('Steve: <p1>\nJo: stop\nIf they said "stop", call stop().')
  expect(plain(text)).toBe(sent(text))
  expect(idsIn(text)).toEqual(['p1', 'p2'])
})

it('a quote that is cut short or tidied keeps its line', () => {
  const line = `${tag('p1', ` one  two ${'x'.repeat(300)}`)}\n${tag('p2', 'three')}`
  const quote = onWords(line, (w) => w.trim().slice(0, 20))
  expect(plain(quote)).toBe(plain(line).trim().slice(0, 20))
  expect([sent(quote, 'p1'), sent(quote, 'p2')]).toEqual(['<p1>', '<p2>'])
  expect(onWords('no line', (w) => w.toUpperCase())).toBe('NO LINE')
})

it('trims like the words would, and keeps several lines apart', () => {
  const text = trimmed(`  ${tag('p1', '  hi')}\n${tag('p2', 'you  ')} `)
  expect(plain(text)).toBe('hi\nyou')
  expect(linesIn(text)).toHaveLength(2)
})

it('words that bring marks of their own cannot name a line', () => {
  expect(idsIn(tag('p1', `x${tag('p9', 'y')}`))).toEqual(['p1'])
  expect(tag(null, 'x')).toBe('x')
})

it('the notes that quote a line keep its id', () => {
  const line = tag('p7', `get me ${'wood '.repeat(60)}`)
  for (const note of [NUDGES.stayNote({ who: 'Steve', line, secs: 3 }), NUDGES.deferredReply(line)]) {
    expect(idsIn(note)).toEqual(['p7'])
    expect(sent(note, 'p7')).not.toContain('wood')
  }
})

it('withheld by id: the same words said again, or by a teammate, stay', () => {
  const { recentChat } = createConvoMemory()
  const first = recentChat.pushPlayer('Steve', 'help me fight')
  recentChat.pushPlayer('Jo', 'help me fight', { companion: true })
  recentChat.pushPlayer('Steve', 'help me fight')
  recentChat.withhold([first.id])
  expect(plain(recentChat.formatConversationBlock({ tagged: true })).split('help me fight')).toHaveLength(3)
})
