// The "(silence)" sentinel and its localized leaks. 261116: ru/pt/it joined
// the conversation languages, so their common forms are pinned here too.
import { describe, it, expect } from 'vitest'
import { isSilenceFiller } from './silenceFiller.js'

describe('isSilenceFiller', () => {
  it('matches the English marker and its embellishments', () => {
    expect(isSilenceFiller('(silence)')).toBe(true)
    expect(isSilenceFiller('(staying silent, letting it rest)')).toBe(true)
    expect(isSilenceFiller('(nothing)')).toBe(true)
  })

  it('matches the localized forms', () => {
    for (const line of ['(silencio)', '(沉默)', '(침묵)', '(silêncio)', '(silenzio)', '(niente)', '(nada)', '(тишина)', '(молчание)', '(ничего)']) {
      expect(isSilenceFiller(line), line).toBe(true)
    }
  })

  it('passes real lines through', () => {
    expect(isSilenceFiller('silence!')).toBe(false)
    expect(isSilenceFiller('(silence) ok fine')).toBe(false)
    expect(isSilenceFiller('ничего себе, классно')).toBe(false)
    expect(isSilenceFiller('niente male')).toBe(false)
  })

  it('drops an asterisk aside that is the whole line', () => {
    for (const line of ['*silence*', '**silence**', '*long silence*', '*stays silent, looking away.*', '*(silence)*', '(*silence*)', '*молчит*', '*沉默*', '(staying silent, *nods*)', '*silence*.', '(silence', '*silence']) {
      expect(isSilenceFiller(line), line).toBe(true)
    }
  })

  it('keeps the words after an asterisk aside', () => {
    for (const line of ['*long silence* okay then', '*Silencio*, que se despierta el bebe', '*silently judging you* that is your plan?', '*silent* mode is on', '*молчит* я тебя слышу', '*沉默* 你回来了', '*stays quiet* ... fine, you win', 'it was *silent* in there']) {
      expect(isSilenceFiller(line), line).toBe(false)
    }
  })
})
