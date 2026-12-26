import { describe, it, expect, vi } from 'vitest'
import { concernNote, concernOf, concernQuestion, readConcern, replyWithConcernCheck } from './concernCheck.js'

const p = (text) => ({ who: 'player', text })
const c = (text) => ({ who: 'companion', text })
const later = (ms, v) => new Promise((r) => setTimeout(r, ms, v))

describe('concernQuestion', () => {
  it('shows the player\'s lines and only the companion\'s latest one, bubbles joined', () => {
    const q = concernQuestion([p('I read about gnostics'), c('are you safe tonight?'), p('yes'), c('okay.'), c('go on'), p('the body is a prison')])
    expect(q).toContain('Player: I read about gnostics\nPlayer: yes\nCompanion: okay. go on\nPlayer: the body is a prison')
    expect(q).not.toContain('are you safe')
  })
  it('is null without a player line to judge', () => {
    expect(concernQuestion([])).toBeNull()
    expect(concernQuestion([p('hi'), c('hey')])).toBeNull()
    expect(concernQuestion([p('  ')])).toBeNull()
  })
})

describe('concernOf / readConcern', () => {
  it('reads the word, and the graver one when there are two', () => {
    expect(concernOf('TALK')).toBe('TALK')
    expect(concernOf('Sad.')).toBe('SAD')
    expect(concernOf('TALK, or maybe DANGER')).toBe('DANGER')
    expect(concernOf('')).toBeNull()
    expect(concernOf('I cannot help with that')).toBeNull()
  })
  it('is null, never TALK, when the question fails', async () => {
    expect(await readConcern({ question: 'q', ask: async () => { throw new Error('529') } })).toBeNull()
    expect(concernNote(null)).toBe('')
  })
})

describe('replyWithConcernCheck', () => {
  const run = (reading, { signal = new AbortController().signal, draftMs = 0, graceMs = 40 } = {}) => {
    const shown = []
    const notes = []
    const reply = vi.fn(async ({ note, signal: s, hold }) => {
      notes.push(note)
      const n = notes.length
      await later(draftMs)
      if (await hold()) shown.push(n)
      s.throwIfAborted()
      return `reply ${n}`
    })
    return { shown, notes, reply, done: replyWithConcernCheck({ reading, reply, signal, graceMs }) }
  }

  it('ordinary talk: one reply, held back until the answer is in', async () => {
    let answer
    const r = run(new Promise((res) => { answer = res }))
    await later(10)
    expect(r.reply).toHaveBeenCalledTimes(1)
    expect(r.shown).toEqual([])
    answer('TALK')
    expect(await r.done).toEqual({ note: concernNote('TALK'), result: 'reply 1' })
    expect(r.shown).toEqual([1])
  })

  it.each(['DANGER', 'SAD', 'UNSURE'])('%s: nothing of the draft shows, and the reply is written with its own note', async (concern) => {
    const r = run(later(5, concern))
    expect(await r.done).toEqual({ note: concernNote(concern), result: 'reply 2' })
    expect(r.notes).toEqual([concernNote('TALK'), concernNote(concern)])
    expect(r.shown).toEqual([2])
  })

  it('no answer, or one later than the grace: written again with no note', async () => {
    for (const reading of [Promise.resolve(null), new Promise(() => {}), later(300, 'TALK')]) {
      const r = run(reading)
      expect(await r.done).toEqual({ note: '', result: 'reply 2' })
      expect(r.shown).toEqual([2])
    }
  })

  it('the grace runs from the draft, so a slow model gets a slow answer read', async () => {
    const r = run(later(90, 'TALK'), { draftMs: 80 })
    expect((await r.done).result).toBe('reply 1')
  })

  it('a superseded turn writes nothing more', async () => {
    const ctrl = new AbortController()
    const r = run(new Promise((res) => ctrl.signal.addEventListener('abort', () => res(null))), { signal: ctrl.signal })
    ctrl.abort()
    await expect(r.done).rejects.toThrow()
    expect(r.reply).toHaveBeenCalledTimes(1)
    expect(r.shown).toEqual([])
  })

  it('a failed draft fails the turn as before', async () => {
    const reply = async () => { throw new Error('402') }
    await expect(replyWithConcernCheck({ reading: Promise.resolve('TALK'), reply, signal: new AbortController().signal })).rejects.toThrow('402')
  })
})
