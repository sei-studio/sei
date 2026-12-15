// 261214 (quality pass 83): the walk to a crafting table climbs out of a hole
// she dug first, as goTo does. 12-13 compare gather_craft-02-B: craft furnace
// from 202,64,9, two blocks down a stone hole, said "the walk to the one at
// 197,66,12 did not get there (timeout)"; the pathfinder towers up a shaft at
// one block per 5s (climbOut.js).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createRequire } from 'module'

const order = []
vi.mock('./pathfind.js', () => ({ goTo: vi.fn(async () => { order.push('goTo'); return 'reached' }) }))
vi.mock('./place.js', () => ({ placeBlockAction: vi.fn(async () => 'placed crafting_table') }))
vi.mock('./climbOut.js', () => ({
  MIN_PIT_DEPTH: 2,
  climbOut: vi.fn(async () => { order.push('climbOut'); return { status: 'climbed', depth: 2, how: 'pillar', exit: true } }),
  escapeUp: vi.fn(async () => { order.push('escapeUp'); return { status: 'not_in_pit' } }),
}))

const { craftAction } = await import('./craft.js')
const { goTo } = await import('./pathfind.js')
const { climbOut } = await import('./climbOut.js')
const { __resetCraftableCache, maxRepetitions } = await import('../observers/craftable.js')

const require = createRequire(import.meta.url)
const VERSION = '1.21.1'
const mcData = require('minecraft-data')(VERSION)
const Recipe = require('prismarine-recipe')(VERSION).Recipe
const id = (name) => mcData.itemsByName[name].id

function makeBot() {
  const inv = new Map([[id('cobblestone'), 8]])
  const table = { name: 'crafting_table', position: { x: 197, y: 66, z: 12 } }
  let walked = false
  return {
    version: VERSION,
    entity: { position: { x: 202.5, y: 64, z: 9.5 } },
    inventory: { items: () => [...inv].map(([type, count]) => ({ name: mcData.items[type].name, type, count })) },
    findBlock: ({ maxDistance }) => (walked || maxDistance >= 16 ? table : null),
    recipesFor: (itemId, meta, n, craftingTable) => Recipe.find(itemId, meta).filter((r) => (!r.requiresTable || craftingTable) && maxRepetitions(r, inv) >= 1),
    recipesAll: (itemId, meta, craftingTable) => Recipe.find(itemId, meta).filter((r) => !r.requiresTable || craftingTable),
    craft: vi.fn(async (recipe, reps) => { for (const d of recipe.delta ?? []) inv.set(d.id, (inv.get(d.id) ?? 0) + d.count * reps) }),
    _walked: () => { walked = true },
  }
}

beforeEach(() => { __resetCraftableCache(); order.length = 0; goTo.mockClear(); climbOut.mockClear() })

describe('craft walks to the table out of a hole (pass 83)', () => {
  it('climbs out before the walk to the table', async () => {
    const bot = makeBot()
    goTo.mockImplementationOnce(async () => { order.push('goTo'); bot._walked(); return 'reached' })
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(order).toEqual(['climbOut', 'goTo'])
    expect(climbOut).toHaveBeenCalledWith(bot, { x: 197, y: 66, z: 12 }, expect.anything())
    // The pillar up must not spend the furnace's cobblestone (the live repro
    // climbed on 3 of the 8 and then could not craft).
    expect(climbOut.mock.calls[0][2].keepItems).toContain('cobblestone')
    expect(res).toMatch(/^crafted 1 furnace/)
  })

  it('says why when the climb failed, without a walk that cannot work', async () => {
    const bot = makeBot()
    climbOut.mockImplementationOnce(async () => ({ status: 'failed', line: 'stuck in a hole at 202,64,9: could not climb out of the 2-deep shaft' }))
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(goTo).not.toHaveBeenCalled()
    expect(res).toBe("can't craft furnace: it needs a crafting table, and the walk to the one at 197,66,12 did not get there (stuck in a hole at 202,64,9: could not climb out of the 2-deep shaft)")
  })
})
