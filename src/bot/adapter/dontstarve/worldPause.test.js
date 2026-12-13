// 261213 (T684): the pure paused-or-gone tracker behind the DST runtime's
// heartbeat watchdog (worldPause.js).
import { describe, it, expect } from 'vitest'
import { createWorldPause, WORLD_ANSWER_WAIT_MS, WORLD_PAUSE_MAX_MS } from './worldPause.js'

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

const LIMIT = 10_000

describe('createWorldPause', () => {
  it('does nothing while the link talks', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    expect(wp.tick({ gap: 500, limit: LIMIT })).toEqual({})
    expect(wp.paused).toBe(false)
    expect(wp.stats()).toEqual({ pausedMs: 0, pauses: 0 })
  })

  it('a silent link asks main, then ends when main never answers', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    expect(wp.tick({ gap: LIMIT + 1, limit: LIMIT })).toEqual({ ask: true })
    c.advance(WORLD_ANSWER_WAIT_MS)
    expect(wp.tick({ gap: LIMIT + 1 + WORLD_ANSWER_WAIT_MS, limit: LIMIT })).toEqual({ ask: true })
    c.advance(1_000)
    expect(wp.tick({ gap: LIMIT + 2_000 + WORLD_ANSWER_WAIT_MS, limit: LIMIT })).toEqual({ end: 'no_answer' })
  })

  it('a silent link with a closed world ends as closed', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    c.advance(10)
    wp.noteWorld({ type: 'dst-world', open: false })
    c.advance(990)
    expect(wp.tick({ gap: LIMIT + 1_001, limit: LIMIT })).toEqual({ end: 'closed' })
  })

  it('an answer from before the silence is not trusted', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.noteWorld({ open: true })
    c.advance(100)
    expect(wp.tick({ gap: LIMIT + 1, limit: LIMIT })).toEqual({ ask: true })
  })

  it('an open world holds once, counts the pause from when the link went quiet, and releases when the link is back', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    wp.noteWorld({ open: true })
    c.advance(1_000)
    expect(wp.tick({ gap: LIMIT + 1_001, limit: LIMIT })).toEqual({ ask: true, hold: true })
    expect(wp.paused).toBe(true)
    expect(wp.stats().pausedMs).toBe(LIMIT + 1_001)
    // Keeps asking while paused; one stale answer does not end it while fresh ones keep coming.
    for (let i = 0; i < 30; i++) {
      c.advance(1_000)
      wp.noteWorld({ open: true })
      expect(wp.tick({ gap: LIMIT + 2_001 + i * 1_000, limit: LIMIT })).toEqual({ ask: true })
    }
    c.advance(500)
    expect(wp.tick({ gap: 200, limit: LIMIT })).toEqual({ release: true })
    expect(wp.paused).toBe(false)
    const s = wp.stats()
    expect(s.pauses).toBe(1)
    expect(s.pausedMs).toBe(LIMIT + 1_001 + 30_500)
  })

  it('a pause that is open, then closes, ends as closed', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    wp.noteWorld({ open: true })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    c.advance(1_000)
    wp.noteWorld({ open: false })
    expect(wp.tick({ gap: LIMIT + 1_001, limit: LIMIT })).toEqual({ end: 'closed' })
  })

  it('main going quiet mid-pause ends the session after the answer wait', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    wp.noteWorld({ open: true })
    expect(wp.tick({ gap: LIMIT + 1, limit: LIMIT }).hold).toBe(true)
    c.advance(3_000) // the last answer is now stale
    expect(wp.tick({ gap: LIMIT + 3_001, limit: LIMIT })).toEqual({ ask: true })
    c.advance(WORLD_ANSWER_WAIT_MS)
    expect(wp.tick({ gap: LIMIT + 7_001, limit: LIMIT })).toEqual({ end: 'no_answer' })
  })

  it('one late answer mid-pause does not end a long pause', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    wp.noteWorld({ open: true })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    c.advance(60_000) // a minute of answered pause
    wp.noteWorld({ open: true })
    c.advance(3_000) // then main is slow once
    expect(wp.tick({ gap: LIMIT + 63_001, limit: LIMIT })).toEqual({ ask: true })
    wp.noteWorld({ open: true })
    expect(wp.tick({ gap: LIMIT + 63_001, limit: LIMIT })).toEqual({ ask: true })
    expect(wp.paused).toBe(true)
  })

  it('a pause past the cap ends as pause_cap', () => {
    const c = clock()
    const wp = createWorldPause({ now: c.now })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    wp.noteWorld({ open: true })
    wp.tick({ gap: LIMIT + 1, limit: LIMIT })
    c.advance(WORLD_PAUSE_MAX_MS)
    expect(wp.tick({ gap: 999_999, limit: LIMIT })).toEqual({ end: 'pause_cap' })
  })

  describe('helper 0.3.7+ wall-clock pings', () => {
    it('hold and release on the ping edges, counted as pauses', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now })
      expect(wp.notePing({ paused: false })).toBeNull()
      expect(wp.notePing({ paused: true })).toBe('hold')
      expect(wp.notePing({ paused: true })).toBeNull()
      c.advance(20_000)
      // The link is fresh (pings count as traffic): no release from the gap.
      expect(wp.tick({ gap: 1_000, limit: LIMIT })).toEqual({})
      expect(wp.notePing({ paused: false })).toBe('release')
      expect(wp.stats()).toEqual({ pausedMs: 20_000, pauses: 1 })
    })

    it('a silent link with a pinging helper means the body or world is gone, whatever main says', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now })
      wp.notePing({ paused: false })
      wp.noteWorld({ open: true })
      expect(wp.tick({ gap: LIMIT + 1, limit: LIMIT })).toEqual({ end: 'gone' })
    })

    it('a body that goes quiet while the pings say "not paused" is held as a stall, released when it talks', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now })
      wp.notePing({ paused: false })
      expect(wp.tick({ gap: 500, bodyGap: LIMIT, limit: LIMIT })).toEqual({})
      expect(wp.tick({ gap: 500, bodyGap: LIMIT + 1, limit: LIMIT })).toEqual({ hold: true })
      expect(wp.paused).toBe(true)
      // A "not paused" ping does not release a stall; the body talking does.
      expect(wp.notePing({ paused: false })).toBeNull()
      c.advance(5_000)
      expect(wp.tick({ gap: 500, bodyGap: LIMIT + 5_001, limit: LIMIT })).toEqual({})
      expect(wp.tick({ gap: 500, bodyGap: 200, limit: LIMIT })).toEqual({ release: true })
      expect(wp.stats()).toEqual({ pausedMs: LIMIT + 1 + 5_000, pauses: 1 })
    })

    it('the "running" ping landing before the body\'s first frame does not start a second, backdated pause (QA r2)', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now })
      expect(wp.notePing({ paused: true })).toBe('hold')
      c.advance(20_000)
      expect(wp.notePing({ paused: false })).toBe('release')
      c.advance(300)
      // The body is still 20.3 s quiet: no stall right after the release.
      expect(wp.tick({ gap: 300, bodyGap: 20_300, limit: LIMIT })).toEqual({})
      c.advance(200)
      expect(wp.tick({ gap: 200, bodyGap: 100, limit: LIMIT })).toEqual({})
      expect(wp.stats()).toEqual({ pausedMs: 20_000, pauses: 1 })
    })

    it('a body that stays quiet after a reported pause ends is held, counted from the release', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now })
      wp.notePing({ paused: true })
      c.advance(20_000)
      wp.notePing({ paused: false })
      c.advance(LIMIT + 1)
      expect(wp.tick({ gap: 500, bodyGap: 20_000 + LIMIT + 1, limit: LIMIT })).toEqual({ hold: true })
      expect(wp.stats()).toEqual({ pausedMs: 20_000 + LIMIT + 1, pauses: 2 })
    })

    it('a stall ends at the cap, and a ping that says paused turns it into one pause', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now, maxPausedMs: 30_000 })
      wp.notePing({ paused: false })
      wp.tick({ gap: 500, bodyGap: LIMIT + 1, limit: LIMIT })
      expect(wp.notePing({ paused: true })).toBeNull()
      expect(wp.notePing({ paused: false })).toBe('release')
      expect(wp.stats().pauses).toBe(1)
      c.advance(LIMIT + 1)
      expect(wp.tick({ gap: 500, bodyGap: LIMIT + 1, limit: LIMIT })).toEqual({ hold: true })
      c.advance(30_001 - LIMIT)
      expect(wp.tick({ gap: 500, bodyGap: 30_002, limit: LIMIT })).toEqual({ end: 'pause_cap' })
    })

    it('a mod-reported pause still ends at the cap', () => {
      const c = clock()
      const wp = createWorldPause({ now: c.now, maxPausedMs: 5_000 })
      wp.notePing({ paused: true })
      c.advance(5_001)
      expect(wp.tick({ gap: 100, limit: LIMIT })).toEqual({ end: 'pause_cap' })
    })
  })
})
