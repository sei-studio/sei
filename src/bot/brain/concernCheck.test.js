import { describe, it, expect, vi } from 'vitest'
import {
  CONCERN_PAUSE_MS, _resetConcernPauseForTests, concernCheckPaused, concernNote, concernOf, concernQuestion, keepsCallOpen, readConcern,
  replyWithConcernCheck,
} from './concernCheck.js'

const says = (concern, more = {}) => ({ concern, time: false, leaving: false, ...more })
const CLOCK = '[now: Sat 26 Dec 2026, 02:10]'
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
    expect(concernOf('TALK')).toEqual(says('TALK'))
    expect(concernOf('Sad.')).toEqual(says('SAD'))
    expect(concernOf('TALK, or maybe DANGER')).toEqual(says('DANGER'))
    expect(concernOf('')).toBeNull()
    expect(concernOf('I cannot help with that')).toBeNull()
  })
  it('reads TIME and BYE after it, and neither without one of the four words', () => {
    expect(concernOf('TALK TIME')).toEqual(says('TALK', { time: true }))
    expect(concernOf('SAD, BYE')).toEqual(says('SAD', { leaving: true }))
    expect(concernOf('TIME BYE')).toBeNull()
  })
  it('is null, never TALK, when the question fails, and asks no more for a while', async () => {
    vi.useFakeTimers()
    try {
      expect(await readConcern({ question: 'q', ask: async () => 'hm' })).toBeNull()
      expect(concernCheckPaused()).toBe(false)
      expect(await readConcern({ question: 'q', ask: async () => { throw new Error('429') } })).toBeNull()
      expect(concernCheckPaused()).toBe(true)
      vi.advanceTimersByTime(CONCERN_PAUSE_MS)
      expect(concernCheckPaused()).toBe(false)
    } finally {
      vi.useRealTimers()
      _resetConcernPauseForTests()
    }
  })
  it('a turn that was cut off is no failure', async () => {
    const ctrl = new AbortController()
    ctrl.abort()
    expect(await readConcern({ question: 'q', signal: ctrl.signal, ask: async () => { throw new Error('aborted') } })).toBeNull()
    expect(concernCheckPaused()).toBe(false)
  })
})

describe('concernNote', () => {
  it('gives the clock to a line that needs it and to one without an answer, never beside danger', () => {
    expect(concernNote(null, { clock: CLOCK })).toBe(CLOCK)
    expect(concernNote(null)).toBe('')
    expect(concernNote(says('TALK'), { clock: CLOCK })).not.toContain(CLOCK)
    for (const c of ['TALK', 'SAD', 'UNSURE']) expect(concernNote(says(c, { time: true }), { clock: CLOCK })).toBe(`${concernNote(says(c))}\n${CLOCK}`)
    expect(concernNote(says('DANGER', { time: true }), { clock: CLOCK })).toBe(concernNote(says('DANGER')))
  })

  it('gives the goodbye cue unless the line may be about danger, and also without a reading', () => {
    const cue = '[cue]'
    expect(concernNote(null, { cue })).toBe(cue)
    expect(concernNote(null, { cue, clock: CLOCK })).toBe(`${cue}\n${CLOCK}`)
    for (const c of ['TALK', 'SAD']) expect(concernNote(says(c), { cue })).toBe(`${concernNote(says(c))}\n${cue}`)
    expect(concernNote(says('UNSURE'), { cue })).toBe(concernNote(says('UNSURE')))
    expect(concernNote(says('DANGER'), { cue })).toBe(concernNote(says('DANGER')))
  })
})

describe('keepsCallOpen', () => {
  it('on a line that may be about danger, also when the check could not tell', () => {
    expect(['DANGER', 'UNSURE', 'SAD', 'TALK'].map((c) => keepsCallOpen(says(c, { leaving: true })))).toEqual([true, true, false, false])
    expect(keepsCallOpen(null)).toBe(false)
  })
})

describe('concernNote in a game', () => {
  const close = 'Answer it with say().'
  it('ends on how to answer, whatever was added after the line', () => {
    for (const c of ['TALK', 'SAD', 'UNSURE']) expect(concernNote(says(c, { time: true }), { cue: '[cue]', clock: CLOCK, close }).endsWith(`\n${close}`)).toBe(true)
    expect(concernNote(null, { clock: CLOCK, close })).toBe(`${CLOCK}\n${close}`)
    expect(concernNote(null, { close })).toBe('') // nothing came after the line
  })
  it('in danger: the question and someone to reach belong in the same say()', () => {
    const last = concernNote(says('DANGER'), { close }).split('\n').at(-1)
    expect(last).toMatch(/one say\(\).*whether they are safe.*already ask them to reach someone/)
    expect(concernNote(says('DANGER'))).not.toContain('say()')
  })
  it('a sad line that asks for something is also done', () => {
    expect(concernNote(says('SAD'))).toContain('if they ask you to do something, do that too')
  })
})

describe('replyWithConcernCheck', () => {
  const run = (reading, { signal = new AbortController().signal, draftMs = 0, graceMs = 40, ...more } = {}) => {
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
    return { shown, notes, reply, done: replyWithConcernCheck({ reading, reply, signal, graceMs, ...more }) }
  }

  it('ordinary talk: one reply, held back until the answer is in', async () => {
    let answer
    const r = run(new Promise((res) => { answer = res }))
    await later(10)
    expect(r.reply).toHaveBeenCalledTimes(1)
    expect(r.shown).toEqual([])
    answer(says('TALK'))
    expect(await r.done).toMatchObject({ note: concernNote(says('TALK')), result: 'reply 1' })
    expect(r.shown).toEqual([1])
  })

  it.each(['DANGER', 'SAD', 'UNSURE'])('%s: nothing of the draft shows, and the reply is written with its own note', async (concern) => {
    const r = run(later(5, says(concern)))
    expect(await r.done).toMatchObject({ note: concernNote(says(concern)), result: 'reply 2' })
    expect(r.notes).toEqual([concernNote(says('TALK')), concernNote(says(concern))])
    expect(r.shown).toEqual([2])
  })

  it('no answer, or one later than the grace: written again with no note', async () => {
    for (const reading of [Promise.resolve(null), new Promise(() => {}), later(300, says('TALK'))]) {
      const r = run(reading)
      expect(await r.done).toMatchObject({ note: '', result: 'reply 2' })
      expect(r.shown).toEqual([2])
    }
  })

  it('ordinary talk that needs the time is written again with the clock, and without a clock to give it stands', async () => {
    const reading = () => Promise.resolve(says('TALK', { time: true }))
    const r = run(reading(), { extra: { clock: CLOCK } })
    expect((await r.done).result).toBe('reply 2')
    expect(r.notes.map((n) => n.includes(CLOCK))).toEqual([false, true])
    expect((await run(reading()).done).result).toBe('reply 1')
  })

  it('the goodbye cue rides the draft and the reply, and costs ordinary talk no second one', async () => {
    const extra = { cue: '[cue]', clock: CLOCK }
    const talk = run(Promise.resolve(says('TALK')), { extra })
    expect(await talk.done).toMatchObject({ result: 'reply 1', note: `${concernNote(says('TALK'))}\n[cue]` })
    const failed = run(Promise.resolve(null), { extra })
    expect(await failed.done).toMatchObject({ result: 'reply 2', note: `[cue]\n${CLOCK}` })
  })

  it('keepDraft: the thrown-away draft is finished in silence and handed back, except in danger', async () => {
    const sad = run(later(5, says('SAD')), { draftMs: 20, keepDraft: true })
    expect(await (await sad.done).dropped).toBe('reply 1')
    expect(sad.shown).toEqual([2])
    const danger = run(later(5, says('DANGER')), { draftMs: 20, keepDraft: true })
    expect(await (await danger.done).dropped).toBeNull()
    expect(await (await run(later(5, says('SAD')), { draftMs: 20 }).done).dropped).toBeNull()
  })

  it('the grace runs from the draft, so a slow model gets a slow answer read', async () => {
    const r = run(later(90, says('TALK')), { draftMs: 80 })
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
    await expect(replyWithConcernCheck({ reading: Promise.resolve(says('TALK')), reply, signal: new AbortController().signal })).rejects.toThrow('402')
  })
})
