// 261220 (pass 86 follow-up): verifyPlaced's "is this the asked-for block"
// check from pass 86 (place.pass86.test.js) read some real placements as
// failures:
//  - items whose block has another name (bamboo -> bamboo_sapling, redstone ->
//    redstone_wire, carrot -> carrots, ...) said "put down X instead"
//  - a slab placed on a slab (it merges into a double slab) and a place in
//    creative (the count never drops) said "did not go through"
// The item -> block names come from minecraft-data (own block, wall forms,
// blocks with no item of their own that drop the item) plus a short table.

import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'module'
import { Vec3 } from 'vec3'
import { placeBlockAction, blocksPlacedBy } from './place.js'

const require = createRequire(import.meta.url)
const VERSION = '1.21.1'
const mcData = require('minecraft-data')(VERSION)

// item -> the block placing it leaves (1.21.1)
const PLACEMENTS = [
  ['bamboo', 'bamboo_sapling'],
  ['redstone', 'redstone_wire'],
  ['string', 'tripwire'],
  ['wheat_seeds', 'wheat'],
  ['carrot', 'carrots'],
  ['potato', 'potatoes'],
  ['sweet_berries', 'sweet_berry_bush'],
  ['beetroot_seeds', 'beetroots'],
  ['melon_seeds', 'melon_stem'],
  ['pumpkin_seeds', 'pumpkin_stem'],
  ['cocoa_beans', 'cocoa'],
  ['glow_berries', 'cave_vines'],
  ['torchflower_seeds', 'torchflower_crop'],
  ['pitcher_pod', 'pitcher_crop'],
  ['kelp', 'kelp_plant'],
  ['torch', 'wall_torch'],
  ['soul_torch', 'soul_wall_torch'],
  ['redstone_torch', 'redstone_wall_torch'],
  ['oak_sign', 'oak_wall_sign'],
  ['oak_hanging_sign', 'oak_wall_hanging_sign'],
  ['white_banner', 'white_wall_banner'],
  ['skeleton_skull', 'skeleton_wall_skull'],
  ['player_head', 'player_wall_head'],
  ['tube_coral_fan', 'tube_coral_wall_fan'],
  ['white_concrete_powder', 'white_concrete'],
  ['sponge', 'wet_sponge'],
]

describe('blocksPlacedBy (minecraft-data mapping)', () => {
  it.each(PLACEMENTS)('%s can land as %s', (item, block) => {
    expect(mcData.blocksByName[block]).toBeTruthy()
    expect(blocksPlacedBy(mcData, item).has(block)).toBe(true)
  })

  it('an item that places its own block maps to it', () => {
    expect(blocksPlacedBy(mcData, 'crafting_table')).toEqual(new Set(['crafting_table']))
    expect(blocksPlacedBy(mcData, 'bamboo').has('bamboo')).toBe(true)
  })

  it('a block with an item of its own never counts as another item\'s', () => {
    expect(blocksPlacedBy(mcData, 'crafting_table').has('dirt')).toBe(false)
    expect(blocksPlacedBy(mcData, 'cobblestone').has('stone')).toBe(false)
    expect(blocksPlacedBy(mcData, 'dirt').has('grass_block')).toBe(false)
    expect(blocksPlacedBy(mcData, 'torch').has('redstone_wall_torch')).toBe(false)
  })

  it('no registry, or an item that places nothing, is an empty set', () => {
    expect(blocksPlacedBy(undefined, 'torch').size).toBe(0)
    expect(blocksPlacedBy(mcData, 'diamond_sword').size).toBe(0)
  })
})

// ── placeBlockAction against a fake world ────────────────────────────────
function liveInv(counts) {
  const inv = new EventEmitter()
  inv.counts = new Map(Object.entries(counts))
  inv.items = () => [...inv.counts].filter(([, c]) => c > 0)
    .map(([name, count]) => ({ type: mcData.itemsByName[name].id, count, name }))
  inv.add = (name, d) => { inv.counts.set(name, (inv.counts.get(name) ?? 0) + d); inv.emit('updateSlot', 0) }
  return inv
}

const key = (p) => `${p.x},${p.y},${p.z}`
const OPEN = new Set(['air', 'cave_air', 'void_air', 'water', 'lava', 'short_grass'])

// Flat grass at y=63, she stands at (0.5, 64, 0.5). `cells` holds overrides
// as { name, stateId?, type? }. `land(ref, face, held)` decides what the
// server does; by default the held block goes into the cell beyond the face.
function world({ item, count = 4, creative = false, cells = {}, land } = {}) {
  const inv = liveInv({ [item]: count, dirt: 8 })
  const map = new Map(Object.entries(cells))
  const blockAt = (p) => {
    const c = map.get(key(p)) ?? { name: p.y <= 63 && Math.abs(p.x) <= 10 && Math.abs(p.z) <= 10 ? 'grass_block' : 'air' }
    return {
      name: c.name,
      stateId: c.stateId,
      position: new Vec3(p.x, p.y, p.z),
      boundingBox: OPEN.has(c.name) ? 'empty' : 'block',
      getProperties: () => (c.type ? { type: c.type } : {}),
    }
  }
  const bot = {
    version: VERSION,
    registry: mcData,
    game: { gameMode: creative ? 'creative' : 'survival' },
    entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
    entities: {},
    inventory: inv,
    heldItem: { name: item },
    blockAt,
    pathfinder: { goal: null, setMovements: () => {}, setGoal: () => {}, stop: () => {}, goto: async () => {} },
    equip: vi.fn(async (it) => { bot.heldItem = { name: it.name } }),
    placeBlock: vi.fn(async (ref, face) => {
      const dest = new Vec3(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z)
      const held = bot.heldItem?.name
      if (land) land({ ref: ref.position, dest, held, set: (p, c) => map.set(key(p), c) })
      else map.set(key(dest), { name: held })
      // What actually left the hand (a land() may switch it, like a tower step).
      if (!creative) inv.add(bot.heldItem?.name ?? held, -1)
    }),
  }
  return { bot, inv, map }
}

describe('placeBlock: blocks named unlike their item are placed', () => {
  it.each(PLACEMENTS)('%s landing as %s reads as placed', async (item, block) => {
    const { bot } = world({ item, land: ({ dest, set }) => set(dest, { name: block }) })
    const r = await placeBlockAction({ block: item }, bot, {})
    expect(r).toMatch(new RegExp(`^placed ${item} on `))
    expect(bot.placeBlock).toHaveBeenCalledTimes(1)
  })

  it('a carrot whose hand switched to dirt is still caught', async () => {
    const { bot } = world({ item: 'carrot', land: ({ dest, set }) => { bot.heldItem = { name: 'dirt' }; set(dest, { name: 'dirt' }) } })
    const r = await placeBlockAction({ block: 'carrot' }, bot, {})
    expect(r).toMatch(/^couldn't place carrot: placing carrot on grass_block .* put down dirt instead/)
  })
})

describe('placeBlock: slabs and creative', () => {
  const ref = { x: 2, y: 64, z: 0 }
  const up = { x: 0, y: 1, z: 0 }
  const against = { against: ref, faceVector: up }

  it('a slab on top of a bottom slab merges into a double slab and is placed', async () => {
    for (const creative of [false, true]) {
      const { bot, map } = world({
        item: 'oak_slab',
        creative,
        cells: { [key(ref)]: { name: 'oak_slab', stateId: 100, type: 'bottom' } },
        land: ({ ref: rp, set }) => set(rp, { name: 'oak_slab', stateId: 101, type: 'double' }),
      })
      const r = await placeBlockAction({ block: 'oak_slab', ...against }, bot, {})
      expect(r).toBe('placed oak_slab on top of the oak_slab that was there: the two halves joined into one full block (a double slab)')
      expect(map.get(key(ref)).type).toBe('double')
    }
  })

  it('a slab placed into the cell of a bottom slab (same block, new state) is placed even with the count lagging', async () => {
    const dest = { x: 2, y: 65, z: 0 }
    const { bot, inv } = world({
      item: 'oak_slab',
      cells: { [key(ref)]: { name: 'stone' }, [key(dest)]: { name: 'oak_slab', stateId: 100, type: 'bottom' } },
      land: ({ dest: d, set }) => set(d, { name: 'oak_slab', stateId: 101, type: 'double' }),
    })
    inv.add = () => {} // the slot update has not come in yet
    const r = await placeBlockAction({ block: 'oak_slab', ...against }, bot, {})
    expect(r).toBe('placed oak_slab on stone')
  })

  it('without state ids, a slab whose type turned double still counts as changed', async () => {
    const dest = { x: 2, y: 65, z: 0 }
    const { bot } = world({
      item: 'oak_slab',
      creative: true,
      cells: { [key(ref)]: { name: 'stone' }, [key(dest)]: { name: 'oak_slab', type: 'bottom' } },
      land: ({ dest: d, set }) => set(d, { name: 'oak_slab', type: 'double' }),
    })
    const r = await placeBlockAction({ block: 'oak_slab', ...against }, bot, {})
    expect(r).toBe('placed oak_slab on stone')
  })

  it('a slab against a slab that stays single and an empty cell is not placed', async () => {
    const { bot } = world({
      item: 'oak_slab',
      cells: { [key(ref)]: { name: 'oak_slab', stateId: 100, type: 'bottom' } },
      land: () => {},
    })
    const r = await placeBlockAction({ block: 'oak_slab', ...against }, bot, {})
    expect(r).toMatch(/did not go through: the spot is still empty/)
  })

  it('creative: a new block is placed though the count never drops', async () => {
    const { bot, inv } = world({ item: 'stone', creative: true })
    const r = await placeBlockAction({ block: 'stone', against: { x: 2, y: 63, z: 0 }, faceVector: up }, bot, {})
    expect(r).toBe('placed stone on grass_block')
    expect(inv.counts.get('stone')).toBe(4)
  })

  it('creative: a snow layer that grew (same name, new state) is placed', async () => {
    const dest = { x: 2, y: 65, z: 0 }
    const { bot } = world({
      item: 'snow',
      creative: true,
      cells: { [key(ref)]: { name: 'stone' }, [key(dest)]: { name: 'snow', stateId: 200 } },
      land: ({ dest: d, set }) => set(d, { name: 'snow', stateId: 201 }),
    })
    const r = await placeBlockAction({ block: 'snow', ...against }, bot, {})
    expect(r).toBe('placed snow on stone')
  })

  it('creative: a cell left exactly as it was is not placed', async () => {
    const dest = { x: 2, y: 65, z: 0 }
    const { bot } = world({
      item: 'snow',
      creative: true,
      cells: { [key(ref)]: { name: 'stone' }, [key(dest)]: { name: 'snow', stateId: 200 } },
      land: () => {},
    })
    const r = await placeBlockAction({ block: 'snow', ...against }, bot, {})
    expect(r).toMatch(/^placing snow on stone @2,64,0 did not go through: the spot holds snow/)
  })
})
