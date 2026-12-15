// 261215 (quality pass 85): drops in deep water. Neutral QA 12-14: a drop
// below the surface of deep water was picked up 0/19 times; she gave up at
// the edge after one pathfinder walk.
import { describe, it, expect, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { dropInWater, findSwimPath, swimToDrop, swimFailText } from './swimPickup.js'
import { pickupAction, climbToDrop, pillarBlocksFor } from './pickup.js'

/**
 * A pool: water fills x 4..10, z -3..3, y 66..70 (5 deep) in a stone floor
 * at y <= 65 and grass ground at y=70 elsewhere (stand at y=71).
 * `extra` overrides cells ("x,y,z" -> name).
 */
function world(extra = new Map()) {
  return (x, y, z) => {
    const k = `${x},${y},${z}`
    if (extra.has(k)) return extra.get(k)
    if (y <= 65) return 'stone'
    if (x >= 4 && x <= 10 && z >= -3 && z <= 3 && y <= 70) return 'water'
    if (y <= 70) return 'grass_block'
    return 'air'
  }
}

function makeBot(name, pos, { inv = [] } = {}) {
  const bot = {
    entity: { id: 0, position: pos, yaw: 0, isInWater: false, onGround: true },
    entities: {},
    health: 20,
    oxygenLevel: 20,
    controls: {},
    inventory: { items: () => inv },
    blockAt(p) {
      const n = name(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
      return { name: n, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: n === 'water' || n === 'air' ? 'empty' : 'block' }
    },
    look: vi.fn((yaw) => { bot.entity.yaw = yaw }),
    setControlState: vi.fn((c, v) => { bot.controls[c] = v }),
    pathfinder: { setGoal: vi.fn() },
  }
  return bot
}

function drop(id, item, x, y, z) {
  return { id, name: 'item', position: new Vec3(x, y, z), isValid: true, getDroppedItem: () => ({ name: item, count: 1 }) }
}

/** Crude swim physics per poll: forward moves 0.25 along the yaw through
 * water or air, jump rises 0.3 in water, no jump sinks 0.3 in water; the
 * drop is collected inside the pickup box (1.3 flat, feet-0.5..feet+2.3). */
function physics(bot, name, d, inv, { driftZ = 0 } = {}) {
  return async () => {
    const p = bot.entity.position
    const cell = (x, y, z) => name(Math.floor(x), Math.floor(y), Math.floor(z))
    const wet = cell(p.x, p.y, p.z) === 'water'
    bot.entity.isInWater = wet
    if (bot.controls.forward) {
      const nx = p.x - Math.sin(bot.entity.yaw) * 0.25, nz = p.z - Math.cos(bot.entity.yaw) * 0.25
      const c = cell(nx, p.y, nz)
      if (c === 'water' || c === 'air') { p.x = nx; p.z = nz }
    }
    if (wet) {
      if (bot.controls.jump) p.y = Math.min(p.y + 0.3, 70.4)
      else if (cell(p.x, p.y - 0.3, p.z) === 'water') p.y -= 0.3
    } else if (cell(p.x, p.y - 0.1, p.z) === 'water' || cell(p.x, p.y - 0.1, p.z) === 'air') {
      p.y -= 0.3
    }
    if (driftZ) d.position = d.position.offset(0, 0, driftZ)
    if (bot.entities[d.id] && Math.hypot(d.position.x - p.x, d.position.z - p.z) <= 1.3 &&
        d.position.y >= p.y - 0.5 && d.position.y <= p.y + 2.3) {
      delete bot.entities[d.id]
      inv.push({ name: d.getDroppedItem().name, count: 1 })
    }
  }
}

describe('dropInWater', () => {
  it('is true in a water cell or floating at the top of one, false on the bank', () => {
    const bot = makeBot(world(), new Vec3(1.5, 71, 0.5))
    expect(dropInWater(bot, { x: 7.5, y: 66.1, z: 0.5 })).toBe(true)
    expect(dropInWater(bot, { x: 7.5, y: 70.9, z: 0.5 })).toBe(true)
    expect(dropInWater(bot, { x: 7.5, y: 71.1, z: 0.5 })).toBe(true)
    expect(dropInWater(bot, { x: 2.5, y: 71.0, z: 0.5 })).toBe(false)
    expect(dropInWater({}, { x: 7.5, y: 66.1, z: 0.5 })).toBe(false)
  })
})

describe('findSwimPath', () => {
  it('finds a way from the bank down to a drop on the bed', () => {
    const bot = makeBot(world(), new Vec3(3.5, 71, 0.5))
    const path = findSwimPath(bot, { x: 7.5, y: 66.1, z: 0.5 })
    expect(path?.length).toBeGreaterThan(3)
    const last = path.at(-1)
    expect(Math.abs(last.x - 7) + Math.abs(last.z - 0)).toBeLessThanOrEqual(1)
    expect(last.y).toBeGreaterThanOrEqual(64)
    expect(last.y).toBeLessThanOrEqual(66)
  })

  it('finds no way to a drop walled off under water', () => {
    const extra = new Map()
    for (let x = 6; x <= 8; x++) for (let y = 66; y <= 68; y++) for (let z = -1; z <= 1; z++) {
      if (x === 7 && z === 0 && y < 68) continue
      extra.set(`${x},${y},${z}`, 'barrier')
    }
    const bot = makeBot(world(extra), new Vec3(3.5, 71, 0.5))
    expect(findSwimPath(bot, { x: 7.5, y: 66.1, z: 0.5 })).toBeNull()
  })
})

describe('swimToDrop', () => {
  it('swims out from the bank and dives to a sunk drop until it is collected', async () => {
    const name = world()
    const inv = []
    const bot = makeBot(name, new Vec3(3.5, 71, 0.5), { inv })
    const d = drop(1, 'stone_sword', 7.5, 66.1, 0.5)
    bot.entities[1] = d
    const r = await swimToDrop(bot, d, { sleep: physics(bot, name, d, inv) })
    expect(r.status).toBe('gone')
    expect(inv).toEqual([{ name: 'stone_sword', count: 1 }])
  })

  it('does not set off after a drop with no way through the water', async () => {
    const extra = new Map()
    for (let x = 6; x <= 8; x++) for (let y = 66; y <= 68; y++) for (let z = -1; z <= 1; z++) {
      if (x === 7 && z === 0 && y < 68) continue
      extra.set(`${x},${y},${z}`, 'barrier')
    }
    const name = world(extra)
    const bot = makeBot(name, new Vec3(3.5, 71, 0.5))
    const d = drop(1, 'stone_sword', 7.5, 66.1, 0.5)
    bot.entities[1] = d
    const r = await swimToDrop(bot, d, { sleep: async () => {} })
    expect(r.status).toBe('no_way')
    expect(bot.setControlState).not.toHaveBeenCalledWith('forward', true)
  })

  it('gives up on a drop drifting away faster than she swims', async () => {
    const name = world()
    const bot = makeBot(name, new Vec3(3.5, 71, 0.5))
    const d = drop(1, 'stone_sword', 7.5, 70.9, -2.5)
    bot.entities[1] = d
    let now = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      // The drop moves away 0.6 a poll along a long channel (the world is
      // water everywhere in that direction for this test).
      const open = (x, y, z) => (y <= 65 ? 'stone' : y <= 70 ? 'water' : 'air')
      bot.blockAt = (p) => {
        const n = open(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
        return { name: n, position: p, boundingBox: n === 'stone' ? 'block' : 'empty' }
      }
      const step = physics(bot, open, d, [], { driftZ: -0.6 })
      const r = await swimToDrop(bot, d, { sleep: async () => { now += 50; await step() } })
      expect(['stuck', 'timeout', 'no_way']).toContain(r.status)
      expect(now).toBeLessThan(30000)
    } finally { spy.mockRestore() }
  })

  it('swims up for air once, then gives up on the second low-air', async () => {
    const name = world()
    const bot = makeBot(name, new Vec3(7.5, 66, 2.5))
    bot.entity.isInWater = true
    bot.oxygenLevel = 5
    const d = drop(1, 'stone_sword', 7.5, 66.1, -2.5)
    bot.entities[1] = d
    const surface = vi.fn(async () => 'ok')
    const r = await swimToDrop(bot, d, { sleep: async () => {}, surface })
    expect(surface).toHaveBeenCalledTimes(1)
    expect(r.status).toBe('air')
    expect(swimFailText(r.status)).toMatch(/air/)
  })

  it('stops when she is getting hurt', async () => {
    const name = world()
    const bot = makeBot(name, new Vec3(3.5, 71, 0.5))
    const d = drop(1, 'stone_sword', 7.5, 66.1, 0.5)
    bot.entities[1] = d
    let n = 0
    const r = await swimToDrop(bot, d, { sleep: async () => { if (++n === 3) bot.health = 14 } })
    expect(r.status).toBe('hurt')
  })
})

describe('pickupAction with a drop in deep water (pass 85)', () => {
  it('swims for the drop when the walk ends at the edge, then swims back to the shore', async () => {
    const name = world()
    const inv = []
    const bot = makeBot(name, new Vec3(1.5, 71, 0.5), { inv })
    const d = drop(1, 'stone_sword', 7.5, 66.1, 0.5)
    bot.entities[1] = d
    const goTo = vi.fn(async () => { bot.entity.position = new Vec3(3.5, 71, 0.5); return 'cant_reach' })
    const swimToDrop = vi.fn(async (b, e) => { delete b.entities[e.id]; inv.push({ name: 'stone_sword', count: 1 }); b.entity.position = new Vec3(7.5, 67, 0.5); return { status: 'gone' } })
    const swimToShore = vi.fn(async () => ({ status: 'ashore' }))
    const res = await pickupAction({ item: 'stone_sword' }, bot, {}, { goTo, sleep: async () => {}, swimToDrop, swimToShore })
    expect(swimToDrop).toHaveBeenCalledTimes(1)
    expect(swimToShore).toHaveBeenCalledTimes(1)
    expect(res).toBe('picked up 1 stone_sword')
  })

  it('says why when the swim did not get it', async () => {
    const name = world()
    const bot = makeBot(name, new Vec3(1.5, 71, 0.5))
    const d = drop(1, 'stone_sword', 7.5, 66.1, 0.5)
    bot.entities[1] = d
    const goTo = vi.fn(async () => 'cant_reach')
    const swimToDrop = vi.fn(async () => ({ status: 'no_way' }))
    const res = await pickupAction({ item: 'stone_sword' }, bot, {}, { goTo, sleep: async () => {}, swimToDrop, swimToShore: async () => ({}) })
    expect(res).toBe('could not pick up the stone_sword: it is in the water at 7,66,0 and there is no way through the water to it from here')
  })

  it('does not swim for a drop on land; a failed land walk gets one sprint retry', async () => {
    const name = world()
    const bot = makeBot(name, new Vec3(1.5, 71, 0.5))
    const d = drop(1, 'stone_sword', 13.5, 71, 0.5)
    bot.entities[1] = d
    const opts = []
    const goTo = vi.fn(async (_b, _x, _y, _z, _r, _ms, _s, o) => { opts.push(o); return 'cant_reach' })
    const swimToDrop = vi.fn()
    await pickupAction({ item: 'stone_sword' }, bot, {}, { goTo, sleep: async () => {}, swimToDrop })
    expect(swimToDrop).not.toHaveBeenCalled()
    expect(opts).toEqual([{ canPlace: false, resume: true }, { canPlace: false, resume: true, sprint: true }])
  })

  it('a sprint retry may place blocks when she carries junk blocks (never the item she came for)', async () => {
    const name = world()
    const bot = makeBot(name, new Vec3(1.5, 71, 0.5), { inv: [{ name: 'cobblestone', count: 16 }] })
    const d = drop(1, 'cobblestone', 13.5, 71, 0.5)
    bot.entities[1] = d
    const opts = []
    const goTo = vi.fn(async (_b, _x, _y, _z, _r, _ms, _s, o) => { opts.push(o); return 'cant_reach' })
    await pickupAction({ item: 'cobblestone' }, bot, {}, { goTo, sleep: async () => {} })
    expect(opts[1]).toEqual({ canPlace: false, resume: true, sprint: true })
    const bot2 = makeBot(name, new Vec3(1.5, 71, 0.5), { inv: [{ name: 'dirt', count: 16 }] })
    bot2.entities[1] = drop(1, 'stone_sword', 13.5, 71, 0.5)
    const opts2 = []
    const goTo2 = vi.fn(async (_b, _x, _y, _z, _r, _ms, _s, o) => { opts2.push(o); return 'cant_reach' })
    await pickupAction({ item: 'stone_sword' }, bot2, {}, { goTo: goTo2, sleep: async () => {} })
    expect(opts2[1]).toEqual({ canPlace: true, resume: true, sprint: true, keepItems: ['stone_sword'] })
  })
})

describe('a drop high up (pass 85)', () => {
  // A 4-high cobblestone pillar at x=4,z=0 (y 71..74), the sword on top at y=75.
  const pillar = () => {
    const extra = new Map()
    for (let y = 71; y <= 74; y++) extra.set(`4,${y},0`, 'cobblestone')
    // dry ground everywhere (no pool)
    return (x, y, z) => extra.get(`${x},${y},${z}`) ?? (y <= 70 ? 'grass_block' : 'air')
  }

  it('counts the blocks to pillar up beside it', () => {
    expect(pillarBlocksFor(75.0, 71)).toBe(2)
    expect(pillarBlocksFor(73.0, 71)).toBe(0)
  })

  it('with no blocks: still refused, and says she has nothing to build with', async () => {
    const bot = makeBot(pillar(), new Vec3(0.5, 71, 0.5))
    bot.entities[1] = drop(1, 'stone_sword', 4.5, 75, 0.5)
    const goTo = vi.fn()
    const res = await pickupAction({ item: 'stone_sword' }, bot, {}, { goTo, sleep: async () => {} })
    expect(goTo).not.toHaveBeenCalled()
    expect(res).toMatch(/4 blocks above you at 4,75,0; get up there first \(you have no dirt, cobblestone or similar blocks to build up with\)$/)
  })

  it('with dirt: walks beside the pillar and pillars two blocks up', async () => {
    const inv = [{ name: 'dirt', count: 16 }]
    const bot = makeBot(pillar(), new Vec3(0.5, 71, 0.5), { inv })
    const d = drop(1, 'stone_sword', 4.5, 75, 0.5)
    bot.entities[1] = d
    // The pathfinder walk to the drop itself ends at the pillar's foot.
    const goTo = vi.fn(async (b, x, y, z) => { if (y > 71) return 'cant_reach'; b.entity.position = new Vec3(x + 0.5, y, z + 0.5); return 'reached' })
    const pillarTo = vi.fn(async (b, top) => {
      b.entity.position = new Vec3(b.entity.position.x, top, b.entity.position.z)
      inv[0].count -= 2
      delete b.entities[1]
      inv.push({ name: 'stone_sword', count: 1 })
      return 'ok'
    })
    const res = await pickupAction({ item: 'stone_sword' }, bot, {}, { goTo, sleep: async () => {}, pillarTo })
    // the first walk (pathfinder) and then the walk to the spot beside it
    const last = goTo.mock.calls.at(-1)
    expect(last.slice(1, 4)).toEqual([3, 71, 0])
    expect(pillarTo).toHaveBeenCalledWith(bot, 73, undefined, ['stone_sword'])
    expect(res).toBe('picked up 1 stone_sword')
  })

  it('climbToDrop says so when there are not enough blocks', async () => {
    const bot = makeBot(pillar(), new Vec3(3.5, 71, 0.5), { inv: [{ name: 'dirt', count: 1 }] })
    const d = drop(1, 'stone_sword', 4.5, 75, 0.5)
    bot.entities[1] = d
    const r = await climbToDrop(bot, d, { goTo: vi.fn(), sleep: async () => {} })
    expect(r).toBe('it takes 2 blocks to build up to it and you have 1')
  })
})

describe('the sprint retry stays away from lava (pass 85)', () => {
  it('does not retry a failed walk toward a drop past lava', async () => {
    const lava = (x, y, z) => (y === 70 && x >= 3 && x <= 5 ? 'lava' : y <= 70 ? 'grass_block' : 'air')
    const bot = makeBot(lava, new Vec3(1.5, 71, 0.5))
    bot.entities[1] = drop(1, 'stone_sword', 7.5, 71, 0.5)
    const goTo = vi.fn(async () => 'cant_reach')
    await pickupAction({ item: 'stone_sword' }, bot, {}, { goTo, sleep: async () => {} })
    expect(goTo).toHaveBeenCalledTimes(1)
  })
})
