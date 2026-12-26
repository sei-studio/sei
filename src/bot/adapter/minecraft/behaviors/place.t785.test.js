// 261224 (T785): "put another slab on top of that one" (12-23 held-out camp
// night: slab on slab failed 7 of 9, and she said "two slabs stacked").
//  - A slab placed on a single slab of its kind merges into the clicked cell.
//    mineflayer's placeBlock only watches the cell beyond the face, so it
//    timed out on a merge that had happened, and the fallback put a second
//    slab on the grass with "placed oak_slab on grass_block". The fake here
//    behaves like mineflayer (placeBlock waits on the cell beyond the face,
//    _genericPlace only sends) and like the server (a same-kind slab merges).
//  - A block that went down somewhere other than her aim says so.
//  - A block that lands near one of its own kind says it is not on top of it.

import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'module'
import { Vec3 } from 'vec3'
import { placeBlockAction, mergesInto } from './place.js'
import { checkPlaceCell } from './placeSpots.js'

const require = createRequire(import.meta.url)
const mcData = require('minecraft-data')('1.21.1')

const key = (p) => `${p.x},${p.y},${p.z}`
const OPEN = new Set(['air', 'cave_air', 'void_air', 'water', 'short_grass'])
const SHORT = new Set(['torch', 'wall_torch'])
let nextState = 1000

function liveInv(counts) {
  const inv = new EventEmitter()
  inv.counts = new Map(Object.entries(counts))
  inv.items = () => [...inv.counts].filter(([, c]) => c > 0)
    .map(([name, count]) => ({ type: mcData.itemsByName[name].id, count, name }))
  inv.add = (name, d) => { inv.counts.set(name, (inv.counts.get(name) ?? 0) + d); inv.emit('updateSlot', 0) }
  return inv
}

// Flat grass at y=63, she stands at (0.5, 64, 0.5). `cells` holds overrides
// { name, type? }. `refuse` makes the server ignore every place.
function world({ item, count = 4, cells = {}, refuse = false, mfWaitMs = 1500 } = {}) {
  const inv = liveInv({ [item]: count, dirt: 8 })
  const map = new Map(Object.entries(cells).map(([k, c]) => [k, { stateId: nextState++, ...c }]))
  const cellAt = (p) => map.get(key(p)) ?? { name: p.y <= 63 && Math.abs(p.x) <= 12 && Math.abs(p.z) <= 12 ? 'grass_block' : 'air', stateId: p.y <= 63 ? 9 : 0 }
  const blockAt = (p) => {
    const c = cellAt(p)
    return {
      name: c.name,
      stateId: c.stateId,
      position: new Vec3(p.x, p.y, p.z),
      boundingBox: OPEN.has(c.name) || SHORT.has(c.name) ? 'empty' : 'block',
      getProperties: () => (c.type ? { type: c.type } : {}),
    }
  }
  const bot = new EventEmitter()
  const set = (p, c) => {
    const old = blockAt(p)
    map.set(key(p), { stateId: nextState++, ...c })
    setTimeout(() => bot.emit(`blockUpdate:${new Vec3(p.x, p.y, p.z)}`, old, blockAt(p)), 20)
  }
  Object.assign(bot, {
    version: '1.21.1',
    registry: mcData,
    game: { gameMode: 'survival' },
    entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
    entities: {},
    inventory: inv,
    heldItem: { name: item },
    blockAt,
    pathfinder: { goal: null, setMovements: () => {}, setGoal: () => {}, stop: () => {}, goto: async () => {} },
    equip: vi.fn(async (it) => { bot.heldItem = { name: it.name } }),
    // The server: a same-kind single slab clicked on its open face turns
    // double; otherwise the block goes into the cell beyond the face.
    _genericPlace: vi.fn(async (ref, face) => {
      if (refuse) return
      const held = bot.heldItem?.name
      const was = cellAt(ref.position)
      const dest = ref.position.plus(face)
      if (/_slab$/.test(held) && was.name === held && ((was.type === 'bottom' && face.y === 1) || (was.type === 'top' && face.y === -1))) {
        set(ref.position, { name: held, type: 'double' })
      } else if (OPEN.has(cellAt(dest).name)) {
        set(dest, /_slab$/.test(held) ? { name: held, type: 'bottom' } : { name: held })
      } else return
      setTimeout(() => inv.add(held, -1), 30)
    }),
  })
  // mineflayer 4.38 placeBlock: send, then wait for the cell BEYOND the face
  // to change type, else throw.
  bot.placeBlock = vi.fn(async (ref, face) => {
    const dest = ref.position.plus(face)
    const before = blockAt(dest).name
    await bot._genericPlace(ref, face, { swingArm: 'right' })
    await new Promise((resolve, reject) => {
      const ev = `blockUpdate:${dest}`
      const on = (o, n) => { if (o?.name !== n?.name) { clearTimeout(t); bot.removeListener(ev, on); resolve() } }
      const t = setTimeout(() => { bot.removeListener(ev, on); reject(new Error(`No block has been placed : the block is still ${before}`)) }, mfWaitMs)
      bot.on(ev, on)
    })
  })
  return { bot, inv, map, cellAt }
}

const CFG = { place_timeout_ms: 800 }

describe('slab on a slab (merge into the clicked cell)', () => {
  it('aimed at a bottom slab of the same kind: one slab spent, the slab turns double, the result says so', async () => {
    const ref = { x: 2, y: 64, z: 0 }
    const { bot, inv, cellAt } = world({ item: 'oak_slab', cells: { [key(ref)]: { name: 'oak_slab', type: 'bottom' } } })
    const r = await placeBlockAction({ block: 'oak_slab', against: { ...ref, block: 'oak_slab' } }, bot, CFG)
    expect(r).toBe('placed oak_slab on top of the oak_slab that was there: the two halves joined into one full block (a double slab)')
    expect(cellAt(ref).type).toBe('double')
    expect(inv.counts.get('oak_slab')).toBe(3)
    expect(bot._genericPlace).toHaveBeenCalledTimes(1)
    expect(bot.placeBlock).not.toHaveBeenCalled()
  })

  it('a top slab clicked from below merges too and says under', async () => {
    const ref = { x: 2, y: 65, z: 0 }
    const { bot, cellAt } = world({ item: 'oak_slab', cells: { [key(ref)]: { name: 'oak_slab', type: 'top' } } })
    const r = await placeBlockAction({ block: 'oak_slab', against: ref, faceVector: { x: 0, y: -1, z: 0 } }, bot, CFG)
    expect(r).toMatch(/^placed oak_slab under the oak_slab that was there/)
    expect(cellAt(ref).type).toBe('double')
  })

  it('a different slab on a bottom slab goes into the cell above, through placeBlock', async () => {
    const ref = { x: 2, y: 64, z: 0 }
    const { bot, cellAt } = world({ item: 'stone_slab', cells: { [key(ref)]: { name: 'oak_slab', type: 'bottom' } } })
    const r = await placeBlockAction({ block: 'stone_slab', against: ref }, bot, CFG)
    expect(r).toBe('placed stone_slab on oak_slab')
    expect(cellAt({ x: 2, y: 65, z: 0 }).name).toBe('stone_slab')
    expect(bot.placeBlock).toHaveBeenCalledTimes(1)
  })

  it('a merge the server refuses is not placed, and the block that lands elsewhere says it is not where she aimed', async () => {
    const ref = { x: 2, y: 64, z: 0 }
    const { bot } = world({ item: 'oak_slab', cells: { [key(ref)]: { name: 'oak_slab', type: 'bottom' } } })
    let first = true
    const send = bot._genericPlace.getMockImplementation()
    bot._genericPlace.mockImplementation(async (r, f, o) => { if (first) { first = false; return } return send(r, f, o) })
    const r = await placeBlockAction({ block: 'oak_slab', against: ref }, bot, CFG)
    expect(r).toMatch(/^placed oak_slab on grass_block, \d blocks? from the oak_slab that was already there, not on top of it\. That is not where you aimed it: the spot on top of the oak_slab at 2,64,0 did not take it$/)
  })
})

describe('a block that is not where she aimed it says so', () => {
  it('aim out of reach: placed beside her, with the reason', async () => {
    const ref = { x: 8, y: 64, z: 0 }
    const { bot } = world({ item: 'oak_slab', cells: { [key(ref)]: { name: 'oak_slab', type: 'bottom' } } })
    const r = await placeBlockAction({ block: 'oak_slab', against: ref }, bot, CFG)
    expect(r).toMatch(/^placed oak_slab on grass_block\. That is not where you aimed it: the spot on top of the oak_slab at 8,64,0 was not tried, it was \d+\.\d blocks from you, out of reach$/)
  })

  it('aim at a spot that already holds a block: says what is there', async () => {
    const ref = { x: 2, y: 63, z: 0 }
    const { bot } = world({ item: 'cobblestone', cells: { '2,64,0': { name: 'stone' } } })
    const r = await placeBlockAction({ block: 'cobblestone', against: ref }, bot, CFG)
    expect(r).toMatch(/That is not where you aimed it: the spot on top of the grass_block at 2,63,0 was not tried, that spot already held stone$/)
  })

  it('a used aim adds nothing', async () => {
    const { bot } = world({ item: 'cobblestone', cells: { '2,64,0': { name: 'cobblestone' } } })
    const r = await placeBlockAction({ block: 'cobblestone', against: { x: 2, y: 64, z: 0 } }, bot, CFG)
    expect(r).toBe('placed cobblestone on cobblestone')
  })
})

describe('a block that lands near one of its kind says it is not on top of it', () => {
  it('no aim, a slab already beside the spot she picks', async () => {
    const { bot } = world({ item: 'oak_slab', cells: { '2,64,0': { name: 'oak_slab', type: 'bottom' } } })
    const r = await placeBlockAction({ block: 'oak_slab' }, bot, CFG)
    expect(r).toMatch(/^placed oak_slab on grass_block, (right beside|\d blocks from) the oak_slab that was already there, not on top of it$/)
    expect(r).not.toMatch(/That is not where/)
  })

  it('nothing of its kind near: the plain result', async () => {
    const { bot } = world({ item: 'oak_slab' })
    expect(await placeBlockAction({ block: 'oak_slab' }, bot, CFG)).toBe('placed oak_slab on grass_block')
  })

  it('a bed (two cells of one block) and a torch never get the note', async () => {
    const bed = world({ item: 'red_bed', cells: { '2,64,0': { name: 'red_bed' } } })
    expect(await placeBlockAction({ block: 'red_bed' }, bed.bot, CFG)).toBe('placed red_bed on grass_block')
    const torch = world({ item: 'torch', cells: { '2,64,0': { name: 'torch' } } })
    expect(await placeBlockAction({ block: 'torch' }, torch.bot, CFG)).toBe('placed torch on grass_block')
  })

  it('an exact-face place (build) does not look around', async () => {
    const { bot } = world({ item: 'cobblestone', cells: { '3,64,0': { name: 'cobblestone' } } })
    const r = await placeBlockAction({ block: 'cobblestone', against: { x: 2, y: 63, z: 0 }, faceVector: { x: 0, y: 1, z: 0 } }, bot, CFG)
    expect(r).toBe('placed cobblestone on grass_block')
  })
})

// 261226 (T805): `near` (T757) and `against` (T785) in one call. An aim beside
// the player meets both; any other aim gives way to `near` and is told.
describe('near and against together', () => {
  const withPlayer = (w, x, z = 0.5) => {
    const ent = { type: 'player', username: 'Alex', position: new Vec3(x, 64, z), width: 0.6, height: 1.8 }
    w.bot.players = { Alex: { username: 'Alex', entity: ent } }
    w.bot.entities = { 7: ent }
    return w
  }
  const slabAt = (x, z = 0) => ({ [key({ x, y: 64, z })]: { name: 'oak_slab', type: 'bottom' } })
  const put = (w, args) => placeBlockAction({ block: 'oak_slab', near: 'Alex', ...args }, w.bot, CFG, { goTo: vi.fn() })

  it('a slab beside the player: the two halves join, one slab spent, both facts in the result', async () => {
    const ref = { x: 2, y: 64, z: 0 }
    const w = withPlayer(world({ item: 'oak_slab', cells: slabAt(2) }), 3.5)
    expect(await put(w, { against: ref })).toBe('placed oak_slab on top of the oak_slab that was there: the two halves joined into one full block (a double slab), next to where Alex was standing')
    expect(w.cellAt(ref).type).toBe('double')
    expect(w.inv.counts.get('oak_slab')).toBe(3)
  })

  it('an aim away from the player: it goes beside them, and says it is not where she aimed', async () => {
    const ref = { x: -3, y: 64, z: 0 }
    const w = withPlayer(world({ item: 'oak_slab', cells: slabAt(-3) }), 3.5)
    const r = await put(w, { against: ref })
    expect(r).toMatch(/^placed oak_slab on grass_block.*, next to where Alex was standing\. That is not where you aimed it: the spot on top of the oak_slab at -3,64,0 is not next to Alex$/)
    expect(w.cellAt(ref).type).toBe('bottom')
  })

  it('an aim under the player: never their own column', async () => {
    const ref = { x: 2, y: 63, z: 0 }
    const w = withPlayer(world({ item: 'oak_slab' }), 2.5)
    const r = await put(w, { against: ref })
    expect(r).toMatch(/, next to where Alex was standing\. That is not where you aimed it: the spot on top of the grass_block at 2,63,0 is where Alex was standing$/)
    expect(w.cellAt({ x: 2, y: 64, z: 0 }).name).toBe('air')
  })

  it('a merge the server refuses goes beside the player and is not called stacked', async () => {
    const ref = { x: 2, y: 64, z: 0 }
    const w = withPlayer(world({ item: 'oak_slab', cells: slabAt(2) }), 3.5)
    let first = true
    const send = w.bot._genericPlace.getMockImplementation()
    w.bot._genericPlace.mockImplementation(async (r, f, o) => { if (first) { first = false; return } return send(r, f, o) })
    const r = await put(w, { against: ref })
    expect(r).toMatch(/not on top of it, next to where Alex was standing\. That is not where you aimed it: the spot on top of the oak_slab at 2,64,0 did not take it$/)
    expect(w.cellAt(ref).type).toBe('bottom')
  })

  it('near without against, a slab already there: says it is not on top of it', async () => {
    const w = withPlayer(world({ item: 'oak_slab', cells: slabAt(2) }), 3.5)
    const r = await put(w, {})
    expect(r).toMatch(/the oak_slab that was already there, not on top of it, next to where Alex was standing$/)
    expect(r).not.toMatch(/That is not where/)
  })
})

describe('helpers', () => {
  it('mergesInto: same kind, open face only', () => {
    const up = { x: 0, y: 1, z: 0 }, down = { x: 0, y: -1, z: 0 }, side = { x: 1, y: 0, z: 0 }
    expect(mergesInto({ name: 'oak_slab', type: 'bottom' }, 'oak_slab', up)).toBe(true)
    expect(mergesInto({ name: 'oak_slab', type: 'top' }, 'oak_slab', down)).toBe(true)
    expect(mergesInto({ name: 'oak_slab', type: 'bottom' }, 'oak_slab', side)).toBe(false)
    expect(mergesInto({ name: 'oak_slab', type: 'top' }, 'oak_slab', up)).toBe(false)
    expect(mergesInto({ name: 'oak_slab', type: 'double' }, 'oak_slab', up)).toBe(false)
    expect(mergesInto({ name: 'oak_slab', type: 'bottom' }, 'stone_slab', up)).toBe(false)
    expect(mergesInto({ name: 'stone', type: null }, 'stone', up)).toBe(false)
    expect(mergesInto(null, 'oak_slab', up)).toBe(false)
  })

  it('checkPlaceCell names why a cell is no spot, and stays null without `why`', () => {
    const { bot } = world({ item: 'oak_slab', cells: { '2,64,0': { name: 'stone' } } })
    const why = {}
    expect(checkPlaceCell(bot, { x: 2, y: 64, z: 0 }, null, why)).toBe(null)
    expect(why.reason).toBe('that spot already held stone')
    expect(checkPlaceCell(bot, { x: 2, y: 64, z: 0 })).toBe(null)
    const self = {}
    expect(checkPlaceCell(bot, { x: 0, y: 64, z: 0 }, null, self)).toBe(null)
    expect(self.reason).toBe('you were standing in that spot')
    expect(checkPlaceCell(bot, { x: 1, y: 64, z: 1 }, null, {})).not.toBe(null)
  })
})
