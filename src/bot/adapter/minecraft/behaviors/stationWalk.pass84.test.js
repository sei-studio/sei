// 261214 (quality pass 84): craft and openFurnace from the floor of a pit
// wider than 1x1. Neutral QA 12-14: wide pits (2x1, 2x2, 3x3, 5-8 deep) failed
// the first craft 23/37 (climbOut only counts a 1x1 shaft, the table walk had
// 8 s and no escapeUp fallback), and openFurnace from the pit floor said
// "target out of reach (6.1m)" without walking.
//
// The world is a voxel stone field with the real climbOut / escapeUp /
// findOpenColumn; only the pillar (build.js scaffoldUp) and the pathfinder
// walk are stubbed. The walk fails while she is down in the pit (as the
// pathfinder's slow tower did in the QA runs) and succeeds from the rim.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Vec3 } from 'vec3'
import { createRequire } from 'module'

const scaffoldUp = vi.fn()
vi.mock('./build.js', () => ({ scaffoldUp: (...a) => scaffoldUp(...a) }))
const goTo = vi.fn()
vi.mock('./pathfind.js', async (importOriginal) => ({ ...(await importOriginal()), goTo: (...a) => goTo(...a) }))
vi.mock('./place.js', () => ({ placeBlockAction: vi.fn(async () => 'placed crafting_table') }))

const { craftAction } = await import('./craft.js')
const { openFurnaceAction, closeFurnaceSession } = await import('./furnace.js')
const { pitInfo, findOpenColumn } = await import('./climbOut.js')
const { __resetCraftableCache, maxRepetitions } = await import('../observers/craftable.js')

const require = createRequire(import.meta.url)
const VERSION = '1.21.1'
const mcData = require('minecraft-data')(VERSION)
const Recipe = require('prismarine-recipe')(VERSION).Recipe
const itemId = (name) => mcData.itemsByName[name].id

const GROUND = 70 // top solid level; the surface she walks on is y=71

// A pit `w` x `l` (x by z) from (0,0), `depth` deep, the floor she stands on
// at GROUND-depth. `ramp`: a 1-wide staircase cut up the +x side.
function pitWorld({ w, l, depth, ramp = false, extra = {} }) {
  const air = new Set()
  for (let x = 0; x < w; x++) for (let z = 0; z < l; z++) for (let y = GROUND; y > GROUND - depth; y--) air.add(`${x},${y},${z}`)
  if (ramp) {
    // Steps up the +x side: floor GROUND-depth, one up per block east.
    for (let i = 1; i <= depth; i++) for (let y = GROUND - depth + i; y <= GROUND; y++) air.add(`${w - 1 + i},${y},0`)
  }
  return (p) => {
    const k = `${p.x},${p.y},${p.z}`
    if (extra[k]) return { ...extra[k], position: p }
    return !air.has(k) && p.y <= GROUND
      ? { name: 'stone', boundingBox: 'block', position: p }
      : { name: 'air', boundingBox: 'empty', position: p }
  }
}

function makeBot({ w, l, depth, ramp = false, items = [], station = null }) {
  const inv = new Map(items.map(([n, c]) => [itemId(n), c]))
  const extra = station ? { [`${station.x},${station.y},${station.z}`]: { name: station.name, boundingBox: 'block' } } : {}
  const world = pitWorld({ w, l, depth, ramp, extra })
  const bot = {
    version: VERSION,
    entity: { position: new Vec3(0.5, GROUND - depth + 1, 0.5), onGround: true, isInWater: false },
    blockAt: (p) => world(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    inventory: { items: () => [...inv].filter(([, c]) => c > 0).map(([type, count]) => ({ name: mcData.items[type].name, type, count })) },
    findBlock: ({ maxDistance = 16 } = {}) => {
      if (!station) return null
      const d = bot.entity.position.distanceTo(new Vec3(station.x + 0.5, station.y + 0.5, station.z + 0.5))
      return d <= maxDistance ? bot.blockAt(new Vec3(station.x, station.y, station.z)) : null
    },
    recipesFor: (id, meta, n, table) => Recipe.find(id, meta).filter((r) => (!r.requiresTable || table) && maxRepetitions(r, inv) >= 1),
    recipesAll: (id, meta, table) => Recipe.find(id, meta).filter((r) => !r.requiresTable || table),
    craft: vi.fn(async (recipe, reps) => { for (const d of recipe.delta ?? []) inv.set(d.id, (inv.get(d.id) ?? 0) + d.count * reps) }),
    openFurnace: vi.fn(async () => ({ inputItem: () => null, fuelItem: () => null, outputItem: () => null, close: async () => {} })),
    setControlState: vi.fn(),
    _inv: inv,
  }
  return bot
}

const feet = (bot) => Math.floor(bot.entity.position.y + 0.01)

// Pillar: each call rises to the requested level, spending one junk block per
// level from the bag (like scaffoldUp does).
function pillarStub(bot) {
  scaffoldUp.mockImplementation(async (b, name, toY) => {
    const id = itemId(name)
    while (feet(b) < toY - 1) {
      if (!(b._inv.get(id) > 0)) return `no ${name}`
      b._inv.set(id, b._inv.get(id) - 1)
      b.entity.position = b.entity.position.offset(0, 1, 0)
    }
    return 'ok'
  })
}

// The pathfinder: from the pit floor the walk times out (QA: the tower climb
// at ~5 s a block never made the rim inside the budget); from the surface it
// arrives next to the station. Steps inside the pit (escapeUp's stepTo, no
// digging, same level) just move her.
function walkStub(bot) {
  goTo.mockImplementation(async (b, x, y, z, range, timeoutMs, signal, opts) => {
    if (opts?.canDig === false && y === feet(b)) {
      b.entity.position = new Vec3(x + 0.5, y, z + 0.5)
      return 'reached'
    }
    if (feet(b) <= GROUND - 2) return `timeout — unreachable — try build to Y=${y}`
    b.entity.position = new Vec3(x + 0.5, y, z + 1.5)
    return 'reached'
  })
}

beforeEach(async () => {
  __resetCraftableCache()
  scaffoldUp.mockReset()
  goTo.mockReset()
  await closeFurnaceSession()
})

// Three blocks back from the pit's east edge: out of reach from every cell of
// the floor, so she has to get out.
const rimTable = (w) => ({ name: 'crafting_table', x: w + 2, y: GROUND + 1, z: 0 })
const PITS = [
  { w: 2, l: 1, depth: 5 },
  { w: 2, l: 1, depth: 8 },
  { w: 2, l: 2, depth: 6 },
  { w: 3, l: 3, depth: 5 },
  { w: 3, l: 3, depth: 8 },
]

describe('wide pits are not 1x1 shafts (why climbOut alone missed them)', () => {
  it.each(PITS)('a $w x $l pit $depth deep: no 1x1 pit, but a closed hole with a column out', (pit) => {
    const bot = makeBot(pit)
    expect(pitInfo(bot)).toBeNull()
    const found = findOpenColumn(bot, GROUND + 1)
    expect(found.open).toBe(false)
    expect(found.column).not.toBeNull()
  })
})

describe('craft from the floor of a wide pit (pass 84)', () => {
  it.each(PITS)('crafts at a table on the rim from a $w x $l pit $depth deep on the first call', async (pit) => {
    const bot = makeBot({ ...pit, items: [['cobblestone', 8], ['dirt', 12]], station: rimTable(pit.w) })
    pillarStub(bot)
    walkStub(bot)
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(res).toMatch(/^crafted 1 furnace/)
    // Pillared with the dirt, not the furnace's cobblestone.
    expect(bot._inv.get(itemId('dirt'))).toBe(12 - (pit.depth - 1))
  })

  it('says why when there is nothing to climb with and no way to dig', async () => {
    const bot = makeBot({ w: 3, l: 3, depth: 5, items: [['cobblestone', 8]], station: rimTable(3) })
    pillarStub(bot)
    walkStub(bot)
    bot.canDigBlock = () => false
    bot.digTime = () => 99999
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(res).toMatch(/^can't craft furnace: it needs a crafting table, and the walk to the one at 5,71,0 did not get there \(stuck in a hole at 0,66,0/)
    // The furnace's cobblestone was not spent on a pillar.
    expect(bot._inv.get(itemId('cobblestone'))).toBe(8)
  })
})

describe('openFurnace from the floor of a pit under the furnace (pass 84)', () => {
  const FURNACE_ON_RIM = { name: 'furnace', x: 3, y: GROUND + 1, z: 0 }

  it('climbs out and walks to it instead of "out of reach"', async () => {
    const bot = makeBot({ w: 2, l: 2, depth: 5, items: [['dirt', 12]], station: FURNACE_ON_RIM })
    pillarStub(bot)
    walkStub(bot)
    const res = await openFurnaceAction({ x: 3, y: GROUND + 1, z: 0 }, bot, {})
    expect(res).toMatch(/^opened furnace/)
    expect(bot.openFurnace).toHaveBeenCalled()
  })

  it('still says out of reach, with why, when she cannot get up', async () => {
    const bot = makeBot({ w: 2, l: 2, depth: 5, items: [], station: FURNACE_ON_RIM })
    walkStub(bot)
    bot.canDigBlock = () => false
    bot.digTime = () => 99999
    const res = await openFurnaceAction({ x: 3, y: GROUND + 1, z: 0 }, bot, {})
    expect(res).toMatch(/^target out of reach \(\d+\.\dm, need ≤4\); the walk up to it did not get there \(stuck in a hole/)
    expect(bot.openFurnace).not.toHaveBeenCalled()
  })
})

describe('controls: no climbing when it is not needed', () => {
  it('a furnace across flat ground is not walked to (unchanged)', async () => {
    const bot = makeBot({ w: 1, l: 1, depth: 0, station: { name: 'furnace', x: 9, y: GROUND + 1, z: 0 } })
    bot.entity.position = new Vec3(0.5, GROUND + 1, 0.5)
    const res = await openFurnaceAction({ x: 9, y: GROUND + 1, z: 0 }, bot, {})
    expect(res).toMatch(/^target out of reach/)
    expect(goTo).not.toHaveBeenCalled()
    expect(scaffoldUp).not.toHaveBeenCalled()
  })

  it('a table at her own level in the pit is crafted at without leaving', async () => {
    const table = { name: 'crafting_table', x: 2, y: GROUND - 4, z: 2 }
    const bot = makeBot({ w: 3, l: 3, depth: 5, items: [['cobblestone', 8], ['dirt', 12]], station: table })
    pillarStub(bot)
    goTo.mockImplementation(async (b, x, y, z) => { b.entity.position = new Vec3(x + 0.5, y, z - 0.5); return 'reached' })
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(res).toMatch(/^crafted 1 furnace/)
    expect(scaffoldUp).not.toHaveBeenCalled()
    expect(bot._inv.get(itemId('dirt'))).toBe(12)
  })

  it('a pit with stairs out: the walk takes them, no blocks spent', async () => {
    const bot = makeBot({ w: 2, l: 2, depth: 5, ramp: true, items: [['cobblestone', 8], ['dirt', 12]], station: { name: 'crafting_table', x: 9, y: GROUND + 1, z: 1 } })
    pillarStub(bot)
    goTo.mockImplementation(async (b, x, y, z) => { b.entity.position = new Vec3(x + 0.5, y, z + 1.5); return 'reached' })
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(res).toMatch(/^crafted 1 furnace/)
    expect(scaffoldUp).not.toHaveBeenCalled()
    expect(bot._inv.get(itemId('dirt'))).toBe(12)
    expect(goTo).toHaveBeenCalledTimes(1)
  })

  it('a table in reach from the far side of the pit floor: a step across, no pillar (live c2x_d5w2_bare_retry)', async () => {
    // 2-wide 5-deep pit at x 0..1, table two blocks back at x=3: from the
    // cell at x=1 her eyes are 4.37 m from it.
    const bot = makeBot({ w: 2, l: 1, depth: 5, items: [['cobblestone', 8], ['dirt', 12]], station: { name: 'crafting_table', x: 3, y: GROUND + 1, z: 0 } })
    pillarStub(bot)
    walkStub(bot)
    const res = await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(res).toMatch(/^crafted 1 furnace/)
    expect(scaffoldUp).not.toHaveBeenCalled()
    expect(bot._inv.get(itemId('dirt'))).toBe(12)
    expect(goTo).toHaveBeenCalledTimes(1)
    expect(goTo.mock.calls[0].slice(1, 5)).toEqual([1, GROUND - 4, 0, 0])
  })

  it('a table one step up within reach of the pit floor: no climb', async () => {
    const bot = makeBot({ w: 2, l: 2, depth: 2, items: [['cobblestone', 8], ['dirt', 12]], station: { name: 'crafting_table', x: 2, y: GROUND + 1, z: 0 } })
    pillarStub(bot)
    goTo.mockImplementation(async () => 'reached')
    await craftAction({ item: 'furnace', count: 1 }, bot, {})
    expect(scaffoldUp).not.toHaveBeenCalled()
  })
})
