// T875: text on either side of a web search, a tool call or a second message
// is joined with a space, and nowhere else.
import { describe, it, expect } from 'vitest'
import { createTextJoiner, joinTextBlocks, textGap } from './textJoin.js'
import { geminiResponseToAnthropic } from './messageMappers.js'
import { replyTextOf } from '../../web/webTools.js'

const search = { type: 'server_tool_use', id: 's', name: 'web_search', input: {} }
const result = { type: 'web_search_tool_result', tool_use_id: 's', content: [] }
const t = (text) => ({ type: 'text', text })

describe('textGap', () => {
  it.each([
    ['for you.', 'The results', ' '],
    ['one sec', 'it is free', ' '],
    ['ready?', '¿Listo?', ' '],
    ['для тебя.', 'Вот что', ' '],
    ['찾아볼게.', '결과는', ' '],
    ['you.', '...so it says', ' '],
    ['done 👍', 'The', ' '],
    ['for you. ', 'The results', ''],
    ['for you.', '\nThe results', ''],
    ['claim it', '. They are free', ''],
    ['claim it', ', so grab one', ''],
    ['is it', '?', ''],
    ['the song (', 'live)', ''],
    ['', 'The', ''],
    ['查一下。', '结果是', ''],
    ['查一下', '结果是', ''],
    ['調べるね', 'リスボンは', ''],
    ['查一下。', 'Minecraft 1.21', ''],
    ['Minecraft', '的更新', ''],
  ])('%j then %j', (a, b, gap) => expect(textGap(a, b)).toBe(gap))

  it('keeps a line break in every script, but not before punctuation', () => {
    expect(textGap('查一下。', '结果是', '\n')).toBe('\n')
    expect(textGap('claim it', ', so', '\n')).toBe('')
  })
})

describe('joinTextBlocks', () => {
  it('puts a space where the search was and leaves the cited pieces as written', () => {
    const content = [t("I'll look that up for you."), search, result, t('The results say it is 15'), t(' degrees'), t('. Sun'), t('ny')]
    expect(joinTextBlocks(content)).toBe("I'll look that up for you. The results say it is 15 degrees. Sunny")
  })

  it('adds nothing for one block, a leading search or an empty block', () => {
    expect(joinTextBlocks([t('hi')])).toBe('hi')
    expect(joinTextBlocks([search, result, t('hi')])).toBe('hi')
    expect(joinTextBlocks([t('hi'), search, result, t(''), t('there')])).toBe('hi there')
    expect(joinTextBlocks(undefined)).toBe('')
  })
})

it('createTextJoiner: the space goes in front of the first delta after the search only', () => {
  const j = createTextJoiner()
  const out = [j.push('for '), j.push('you.')]
  j.cut()
  j.cut()
  out.push(j.push('The'), j.push(' results'))
  expect(out).toEqual(['for ', 'you.', ' The', ' results'])
})

it('replyTextOf: no space in Chinese or before punctuation', () => {
  expect(replyTextOf([t('我查一下。'), search, result, t('里斯本今天晴。')], ' ')).toBe('我查一下。里斯本今天晴。')
  expect(replyTextOf([t('claim it'), search, result, t(', then go')], ' ')).toBe('claim it, then go')
})

it('Gemini: text on either side of a function call', () => {
  const parts = [{ text: 'On my way.' }, { functionCall: { name: 'goTo', args: {} } }, { text: 'Almost there' }, { text: '!' }]
  expect(geminiResponseToAnthropic({ candidates: [{ content: { parts } }] }).text).toBe('On my way. Almost there!')
})
