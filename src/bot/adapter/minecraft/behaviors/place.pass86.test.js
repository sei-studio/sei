// 261215 (quality pass 86): placeBlock put down the held DIRT and said
// "placed crafting_table" (12-15 pass85 compare gather_craft-01-B). A goTo
// that ended cant_reach left mineflayer-pathfinder walking its partial path,
// a dirt tower that switched her hand between placeBlock's equip and the
// place. Pinned here:
//  - goTo clears its own goal when it does not reach it (and only its own)
//  - placeBlock holds the asked-for item right before each try, fails
//    honestly when the hand will not take it, and checks the block that
//    landed is that item's block
//  - craft's carried-table path says where the table went and walks to it
//  - an identical refused craft says it is a repeat

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'module'
import { Vec3 } from 'vec3'

vi.mock('./stationWalk.js', () => ({ walkToStation: vi.fn(async () => 'timeout') }))
import { walkToStation } from './stationWalk.js'
import { goTo, releaseOwnGoal } from './pathfind.js'
import { placeBlockAction, isBlockOf, holdForPlace } from './place.js'
import { reachPlacedTable, noteRepeatedCraftFail, CRAFT_REPEAT_WINDOW_MS } from './craft.js'

const require = createRequire(import.meta.url)
const VERSION = '1.21.1'
const mcData = require('minecraft-data')(VERSION)
const id = (name) => mcData.itemsByName[name].id

// ── goTo leaves no goal behind ───────────────────────────────────────────
describe('goTo releases a goal it did not reach', () => {
  function pathBot({ partialPath = true } = {}) {
    const bot = new EventEmitter()
    bot.entity = { position: { x: 0, y: 64, z: 0 } }
    bot.registry = mcData
    let goal = null
    bot.pathfinder = {
      setMovements: () => {},
      get goal() { return goal },
      setGoal: vi.fn((g) => { goal = g }),
      stop: vi.fn(),
      // mineflayer-pathfinder: goto() sets the goal and, on a "noPath" plan
      // that still has a partial path, rejects but keeps the goal set.
      goto: vi.fn(async (g) => {
        goal = g
        if (partialPath) { const e = new Error('No path to the goal!'); e.name = 'NoPath'; throw e }
      }),
    }
    return bot
  }

  it('a cant_reach walk leaves the pathfinder without its goal', async () => {
    const bot = pathBot()
    const r = await goTo(bot, 20, 64, 0, 1, 2000)
    expect(r).toMatch(/^cant_reach/)
    expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null)
    expect(bot.pathfinder.goal).toBe(null)
  })

  it('a walk that "reached" short of the goal releases it too', async () => {
    const bot = pathBot({ partialPath: false })
    const r = await goTo(bot, 20, 64, 0, 1, 2000)
    expect(r).toMatch(/^cant_reach/)
    expect(bot.pathfinder.goal).toBe(null)
  })

  it('leaves a goal someone else installed alone', () => {
    const bot = pathBot()
    const mine = { mine: true }
    const theirs = { follow: true }
    bot.pathfinder.setGoal(theirs)
    bot.pathfinder.setGoal.mockClear()
    releaseOwnGoal(bot, mine)
    expect(bot.pathfinder.setGoal).not.toHaveBeenCalled()
    expect(bot.pathfinder.goal).toBe(theirs)
  })

  it('a flee that saved our goal to restore forgets it', () => {
    const bot = pathBot()
    const mine = { mine: true }
    bot._seiSavedGoal = mine
    bot.pathfinder.setGoal({ flee: true })
    releaseOwnGoal(bot, mine)
    expect(bot._seiSavedGoal).toBe(null)
  })
})

// ── placeBlock: hold, place, check ───────────────────────────────────────
// An inventory that emits updateSlot like prismarine-windows, with a hand.
function liveInv(counts) {
  const inv = new EventEmitter()
  inv.counts = new Map(Object.entries(counts))
  inv.items = () => [...inv.counts].filter(([, c]) => c > 0).map(([name, count]) => ({ type: id(name), count, name }))
  inv.add = (name, d) => { inv.counts.set(name, (inv.counts.get(name) ?? 0) + d); inv.emit('updateSlot', 0) }
  return inv
}

const SOLID = new Set(['grass_block', 'dirt', 'stone', 'crafting_table'])
const key = (p) => `${p.x},${p.y},${p.z}`

// Flat grass at y=63 around her (she stands at y=64). `switchHand(n)` says
// whether the n-th place (0-based) goes through with the hand switched to dirt.
function placeBot({ held = 'dirt', item = 'crafting_table', equipThrows = false, equipSticks = true, switchHand = () => false } = {}) {
  const inv = liveInv({ [item]: 1, dirt: 8 })
  const cells = new Map()
  const blockAt = (p) => {
    const name = cells.get(key(p)) ?? (p.y <= 63 && Math.abs(p.x) <= 10 && Math.abs(p.z) <= 10 ? 'grass_block' : 'air')
    return { name, position: new Vec3(p.x, p.y, p.z), boundingBox: SOLID.has(name) ? 'block' : 'empty' }
  }
  let places = 0
  const bot = {
    version: VERSION,
    registry: mcData,
    entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
    entities: {},
    inventory: inv,
    heldItem: { name: held },
    blockAt,
    // The one step to a more open spot (placeBlock's fallback) goes nowhere.
    pathfinder: { goal: null, setMovements: () => {}, setGoal: () => {}, stop: () => {}, goto: async () => {} },
    equip: vi.fn(async (it) => {
      if (equipThrows) throw new Error('window click refused')
      if (equipSticks) bot.heldItem = { name: it.name }
    }),
    placeBlock: vi.fn(async (ref, face) => {
      const dest = { x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z }
      // A walk's tower step switches the hand under the place.
      if (switchHand(places++)) bot.heldItem = { name: 'dirt' }
      const put = bot.heldItem?.name
      cells.set(key(dest), put)
      inv.add(put, -1)
    }),
  }
  return { bot, inv, cells }
}

describe('placeBlock holds what it was asked to place', () => {
  it('switches the hand from dirt to the table before placing', async () => {
    const { bot, inv } = placeBot()
    const r = await placeBlockAction({ block: 'crafting_table' }, bot, {})
    expect(r).toBe('placed crafting_table on grass_block')
    expect(inv.counts.get('crafting_table')).toBe(0)
    expect(inv.counts.get('dirt')).toBe(8)
  })

  it('an equip that throws is an honest failure and nothing is placed', async () => {
    const { bot } = placeBot({ equipThrows: true })
    const r = await placeBlockAction({ block: 'crafting_table' }, bot, {})
    expect(r).toBe('cannot hold crafting_table to place: window click refused')
    expect(bot.placeBlock).not.toHaveBeenCalled()
  })

  it('a hand that stays on dirt after the equip places nothing', async () => {
    const { bot } = placeBot()
    bot.equip = vi.fn(async () => {}) // resolves, hand unchanged
    const r = await holdForPlace(bot, 'crafting_table')
    expect(r).toBe('cannot hold crafting_table to place: your hand still holds dirt')
    // placeBlockAction's own first equip does not check; the per-try hold does.
    const r2 = await placeBlockAction({ block: 'crafting_table' }, bot, {})
    expect(r2).toBe('cannot hold crafting_table to place: your hand still holds dirt')
    expect(bot.placeBlock).not.toHaveBeenCalled()
  })

  it('dirt that landed instead of the table is not "placed", and the next try holds the table again', async () => {
    const { bot, inv, cells } = placeBot({ switchHand: (n) => n === 0 })
    const r = await placeBlockAction({ block: 'crafting_table' }, bot, {})
    expect(r).toBe('placed crafting_table on grass_block')
    expect(bot.placeBlock).toHaveBeenCalledTimes(2)
    expect([...cells.values()].sort()).toEqual(['crafting_table', 'dirt'])
    expect(inv.counts.get('crafting_table')).toBe(0)
  })

  it('a hand that switches on every try ends in an honest failure naming the dirt', async () => {
    const { bot, inv } = placeBot({ switchHand: () => true })
    const r = await placeBlockAction({ block: 'crafting_table' }, bot, {})
    expect(r).toMatch(/^couldn't place crafting_table: placing crafting_table on grass_block @-?\d+,-?\d+,-?\d+ put down dirt instead/)
    expect(r).toMatch(/put down dirt instead \(your hand switched to dirt as it went through\); the crafting_table is still in your inventory/)
    expect(inv.counts.get('crafting_table')).toBe(1)
  })

  it('a torch that lands as wall_torch is still placed', async () => {
    const { bot } = placeBot({ held: 'torch', item: 'torch' })
    bot.placeBlock = vi.fn(async (ref, face) => {
      const dest = { x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z }
      bot.blockAt = ((orig) => (p) => key(p) === key(dest) ? { name: 'wall_torch', position: new Vec3(p.x, p.y, p.z), boundingBox: 'empty' } : orig(p))(bot.blockAt)
      bot.inventory.add('torch', -1)
    })
    const r = await placeBlockAction({ block: 'torch' }, bot, {})
    expect(r).toMatch(/^placed torch on/)
  })

  it('isBlockOf knows the wall forms', () => {
    expect(isBlockOf('crafting_table', 'crafting_table')).toBe(true)
    expect(isBlockOf('crafting_table', 'dirt')).toBe(false)
    expect(isBlockOf('torch', 'wall_torch')).toBe(true)
    expect(isBlockOf('soul_torch', 'soul_wall_torch')).toBe(true)
    expect(isBlockOf('oak_sign', 'oak_wall_sign')).toBe(true)
    expect(isBlockOf('cobblestone_wall', 'cobblestone_wall')).toBe(true)
    expect(isBlockOf('torch', 'redstone_wall_torch')).toBe(false)
  })
})

// ── craft: the carried table that is not in reach ────────────────────────
describe('craft says where the table it put down is', () => {
  beforeEach(() => walkToStation.mockClear())

  function tableBot({ at, name = 'crafting_table', left = 0, pos = new Vec3(0.5, 64, 0.5) }) {
    const inv = liveInv({ crafting_table: left })
    return {
      version: VERSION,
      entity: { position: pos, eyeHeight: 1.62 },
      inventory: inv,
      findBlock: () => null,
      blockAt: (p) => (at && p.x === at.x && p.y === at.y && p.z === at.z ? { name, position: new Vec3(p.x, p.y, p.z) } : { name: 'air', position: p }),
    }
  }

  it('a table in reach from the eyes is used', async () => {
    const at = { x: 2, y: 64, z: 0 }
    const r = await reachPlacedTable(tableBot({ at }), at, {})
    expect(r?.name).toBe('crafting_table')
    expect(walkToStation).not.toHaveBeenCalled()
  })

  it('a spot that holds dirt is named, with what is left in the bag', async () => {
    const at = { x: 2, y: 64, z: 0 }
    const r = await reachPlacedTable(tableBot({ at, name: 'dirt', left: 1 }), at, {})
    expect(r).toBe('the crafting_table you put down is not at 2,64,0 any more (the spot holds dirt) and you still have 1 crafting_table in your inventory. Put one down with placeBlock and check that it says placed, then craft again')
  })

  it('a table out of reach is walked to, and a failed walk says where to go', async () => {
    const at = { x: 9, y: 64, z: 0 }
    const r = await reachPlacedTable(tableBot({ at }), at, {})
    expect(walkToStation).toHaveBeenCalledTimes(1)
    expect(r).toBe('your crafting_table went down at 9,64,0 but is out of reach to craft at, and the walk to it did not get there (timeout). goTo 9,64,0 with range 2, then craft again')
  })

  it('a walk that gets there hands back the table', async () => {
    const at = { x: 9, y: 64, z: 0 }
    const bot = tableBot({ at })
    walkToStation.mockImplementationOnce(async (b) => { b.entity.position = new Vec3(8.5, 64, 0.5); return 'reached' })
    const r = await reachPlacedTable(bot, at, {})
    expect(r?.name).toBe('crafting_table')
  })

  it('no recorded spot: says so instead of a bare "not in reach"', async () => {
    const r = await reachPlacedTable(tableBot({ at: null, left: 1 }), null, {})
    expect(r).toMatch(/^placeBlock said the crafting_table went down, but no crafting_table is in reach to craft at and you still have 1 crafting_table/)
  })
})

describe('an identical refused craft says it is a repeat', () => {
  const fail = "can't craft furnace: it needs a crafting table and putting down the one in your inventory failed (x)"

  it('notes the second and third identical refusal, not the first', () => {
    const bot = {}
    expect(noteRepeatedCraftFail(bot, 'furnace', fail, 1000)).toBe(fail)
    expect(noteRepeatedCraftFail(bot, 'furnace', fail, 2000)).toBe(`${fail} (the same answer as your last try at craft furnace: calling it again unchanged gets this again, so do what it says first)`)
    expect(noteRepeatedCraftFail(bot, 'furnace', fail, 3000)).toMatch(/\(the same answer as your last 2 tries at craft furnace/)
  })

  it('a different item, a different answer, a success or a long gap starts over', () => {
    const bot = {}
    noteRepeatedCraftFail(bot, 'furnace', fail, 1000)
    expect(noteRepeatedCraftFail(bot, 'chest', fail, 1500)).toBe(fail)
    expect(noteRepeatedCraftFail(bot, 'chest', `${fail}!`, 1600)).toBe(`${fail}!`)
    expect(noteRepeatedCraftFail(bot, 'chest', 'crafted 1 chest', 1700)).toBe('crafted 1 chest')
    expect(noteRepeatedCraftFail(bot, 'chest', fail, 1800)).toBe(fail)
    expect(noteRepeatedCraftFail(bot, 'chest', fail, 1800 + CRAFT_REPEAT_WINDOW_MS + 1)).toBe(fail)
    expect(noteRepeatedCraftFail(bot, 'chest', 'aborted', 1900)).toBe('aborted')
  })
})
