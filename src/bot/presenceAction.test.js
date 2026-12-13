import { describe, it, expect, vi } from 'vitest'
import { createPresenceAction } from './presenceAction.js'

describe('createPresenceAction (261213)', () => {
  it('forwards loop actions when no world is held', () => {
    const emit = vi.fn()
    const p = createPresenceAction(emit)
    p.action('chop', { n: 1 })
    p.action(null)
    expect(emit.mock.calls).toEqual([['chop', { n: 1 }], [null, undefined]])
  })

  it('the hold line wins while held; release restores the surviving action', () => {
    const emit = vi.fn()
    const p = createPresenceAction(emit)
    p.action('goTo', { x: 1 })
    p.hold(true)
    p.action('chop')   // a loop in flight posts its own action
    p.action(null)     // ...and drains
    p.action('goTo', { x: 2 })
    expect(emit.mock.calls.slice(1)).toEqual([['world_paused', undefined]])
    p.hold(false)
    expect(emit.mock.calls.at(-1)).toEqual(['goTo', { x: 2 }])
  })

  it('release after the loop drained clears the line; repeated holds do not re-emit', () => {
    const emit = vi.fn()
    const p = createPresenceAction(emit)
    p.hold(true)
    p.hold(true)
    p.hold(false)
    p.hold(false)
    expect(emit.mock.calls).toEqual([['world_paused', undefined], [null, undefined]])
  })
})
