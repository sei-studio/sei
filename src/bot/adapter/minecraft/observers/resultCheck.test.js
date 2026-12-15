// 261216 (T701): place/craft/give success claims checked against her bag.
import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { claimedResult, claimMismatch, bagCounts, checkActionResult } from './resultCheck.js'

function fakeBot(items, { mode = 'survival' } = {}) {
  const inv = new EventEmitter()
  inv.items = () => items.map(([name, count]) => ({ name, count }))
  const bot = { inventory: inv, game: { gameMode: mode } }
  bot.set = (next) => { items = next; inv.emit('updateSlot') }
  return bot
}
const stats = () => ({ calls: [], noteResultCheck(kind, m) { this.calls.push([kind, m]) } })
const bag = (o) => new Map(Object.entries(o))

describe('claimedResult', () => {
  it('reads the success claims and nothing else', () => {
    expect(claimedResult('place', 'placed crafting_table on grass_block')).toEqual({ kind: 'place', item: 'crafting_table' })
    expect(claimedResult('place', 'placed dirt on stone (stepped to 1,2,3 first: no open spot right beside you)')).toEqual({ kind: 'place', item: 'dirt' })
    expect(claimedResult('place', "couldn't place dirt: no open spot in reach.")).toBeNull()
    expect(claimedResult('craft', 'crafted 4 oak_planks')).toEqual({ kind: 'craft', item: 'oak_planks', n: 4 })
    expect(claimedResult('craft', 'crafted 0 stick')).toBeNull()
    expect(claimedResult('give', 'gave 3 coal to Alex, tossed at their feet; you have 2 coal left')).toEqual({ kind: 'give', item: 'coal', n: 3, left: 2 })
    expect(claimedResult('give', 'could not give coal: timeout dropping coal')).toBeNull()
    expect(claimedResult('give', { ok: true })).toBeNull()
    expect(claimedResult('dig', 'dug stone')).toBeNull()
  })
})

describe('claimMismatch', () => {
  it('place: the item must leave the bag; unknown when none was there at the start', () => {
    const c = { kind: 'place', item: 'crafting_table' }
    expect(claimMismatch(c, bag({ crafting_table: 1 }), bag({}))).toBe(false)
    // 12-15: the held block went down, the table stayed in the bag.
    expect(claimMismatch(c, bag({ crafting_table: 1, dirt: 5 }), bag({ crafting_table: 1, dirt: 4 }))).toBe(true)
    expect(claimMismatch(c, bag({}), bag({}))).toBeNull()
  })
  it('craft: at least N more of the item', () => {
    const c = { kind: 'craft', item: 'oak_planks', n: 4 }
    expect(claimMismatch(c, bag({ oak_planks: 2 }), bag({ oak_planks: 6 }))).toBe(false)
    expect(claimMismatch(c, bag({ oak_planks: 2 }), bag({ oak_planks: 2 }))).toBe(true)
  })
  it('give: no more left than it said', () => {
    const c = { kind: 'give', item: 'coal', n: 3, left: 2 }
    expect(claimMismatch(c, bag({ coal: 5 }), bag({ coal: 2 }))).toBe(false)
    expect(claimMismatch(c, bag({ coal: 5 }), bag({ coal: 5 }))).toBe(true)
  })
})

describe('checkActionResult', () => {
  it('place and craft are checked at once; failures and other actions are not', () => {
    const bot = fakeBot([['crafting_table', 1]])
    const s = stats()
    checkActionResult({ bot, name: 'placeBlock', result: 'placed crafting_table on grass_block', before: bagCounts(bot), stats: s })
    checkActionResult({ bot, name: 'placeBlock', result: 'no crafting_table in inventory', before: bagCounts(bot), stats: s })
    checkActionResult({ bot, name: 'dig', result: 'dug stone', before: bagCounts(bot), stats: s })
    expect(s.calls).toEqual([['place', true]])
    bot.set([['crafting_table', 1], ['stick', 4]])
    checkActionResult({ bot, name: 'craft', result: 'crafted 4 stick', before: bag({ crafting_table: 1 }), stats: s })
    expect(s.calls[1]).toEqual(['craft', false])
  })

  it('skips creative places, fakes without a live inventory, and a throwing sink', () => {
    const s = stats()
    const creative = fakeBot([['dirt', 64]], { mode: 'creative' })
    checkActionResult({ bot: creative, name: 'placeBlock', result: 'placed dirt on stone', before: bagCounts(creative), stats: s })
    const fake = { inventory: { items: () => [] } }
    checkActionResult({ bot: fake, name: 'placeBlock', result: 'placed dirt on stone', before: bag({ dirt: 1 }), stats: s })
    expect(s.calls).toEqual([])
    const bot = fakeBot([['dirt', 1]])
    expect(() => checkActionResult({ bot, name: 'placeBlock', result: 'placed dirt on stone', before: bag({ dirt: 2 }), stats: { noteResultCheck() { throw new Error('x') } } })).not.toThrow()
  })

  it('give waits for the slots to settle: a toss the server undid is a mismatch', async () => {
    vi.useFakeTimers()
    try {
      const bot = fakeBot([['coal', 2]])
      const s = stats()
      checkActionResult({ bot, name: 'give', result: 'gave 3 coal to Alex, tossed at their feet; you have 2 coal left', before: bag({ coal: 5 }), stats: s })
      expect(s.calls).toEqual([])
      await vi.advanceTimersByTimeAsync(100)
      bot.set([['coal', 5]]) // the server's correction
      await vi.advanceTimersByTimeAsync(2000)
      expect(s.calls).toEqual([['give', true]])
    } finally { vi.useRealTimers() }
  })

  it('give is not judged when another action started before the slots settled', async () => {
    vi.useFakeTimers()
    try {
      const bot = fakeBot([['coal', 2]])
      const s = stats()
      let current = true
      checkActionResult({ bot, name: 'give', result: 'gave 3 coal to Alex, tossed at their feet; you have 2 coal left', before: bag({ coal: 5 }), stats: s, stillCurrent: () => current })
      current = false
      await vi.advanceTimersByTimeAsync(2000)
      expect(s.calls).toEqual([])
    } finally { vi.useRealTimers() }
  })
})
