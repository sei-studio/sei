// 261214 (quality pass 84): an unreachable note lapses when the situation
// changed. Neutral QA 12-14: a target that became reachable (cage removed,
// 24 cobblestone given, a ramp built, she 2.5-8 m away on open ground) was
// refused 14 of 14 times. A target that is still unreachable must still be
// refused at once.
import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'

vi.mock('./visualize.js', () => ({
  visualizeAction: vi.fn(async () => ({ text: 'x' })),
  __resetVisualizeDedupeCache: vi.fn(),
  CANT_SEE_COPY: "I can't see clearly right now",
  orientationToYawOffset: vi.fn(() => null),
  yawToUnit: vi.fn(() => [0, -1]),
  faceYaw: vi.fn(async () => {}),
  captureFrame: vi.fn(async () => ({ ok: true })),
}))
const goToMock = vi.fn(async () => 'reached')
vi.mock('./pathfind.js', async (orig) => ({ ...(await orig()), goTo: (...a) => goToMock(...a) }))

const { createDefaultRegistry } = await import('../registry.js')
const { noteUnreachable, isUnreachable, knownUnreachableLine } = await import('./unreachable.js')

// Voxel world: stone at y<=64, air above, plus named blocks.
function makeBot(list, at = new Vec3(0.5, 65, 0.5)) {
  const blocks = new Map(list.map(([x, y, z, n]) => [`${x},${y},${z}`, n]))
  const bot = new EventEmitter()
  const inv = []
  Object.assign(bot, {
    version: '1.21.1',
    game: { dimension: 'overworld' },
    entity: { position: at, onGround: true },
    entities: {}, players: {},
    inventory: { items: () => inv },
    blockAt(p) {
      const name = blocks.get(`${p.x},${p.y},${p.z}`) ?? (p.y <= 64 ? 'stone' : 'air')
      const empty = name === 'air' || name === 'water'
      return { name, position: p, boundingBox: empty ? 'empty' : 'block' }
    },
    findBlocks({ count }) {
      const hits = []
      for (const [k, name] of blocks) {
        if (name !== 'iron_ore') continue
        const [x, y, z] = k.split(',').map(Number)
        hits.push(new Vec3(x, y, z))
      }
      hits.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
      return hits.slice(0, count ?? 1)
    },
  })
  return { bot, blocks, inv }
}
// A barrier wall across x=5 (z -3..3, y 65..67) between her and the ore.
const WALL = []
for (let z = -3; z <= 3; z++) for (let y = 65; y <= 67; y++) WALL.push([5, y, z, 'barrier'])
const ORE = { x: 10, y: 65, z: 0 }
// Notes are checked once per synchronous run; the world changes between events.
const tick = () => new Promise((r) => setImmediate(r))

describe('unreachable notes lapse when the situation changed (pass 84)', () => {
  it('the wall comes down: the note lapses (it held while the wall stood)', async () => {
    const { bot, blocks } = makeBot([...WALL, [10, 65, 0, 'iron_ore']], new Vec3(3.5, 65, 0.5))
    noteUnreachable(bot, ORE, 'cant_reach')
    expect(isUnreachable(bot, ORE)).toBe(true)
    // Still walled: walking up to the wall changes nothing.
    bot.entity.position = new Vec3(4.5, 65, 0.5)
    await tick()
    expect(isUnreachable(bot, ORE)).toBe(true)
    for (const [x, y, z] of WALL) blocks.set(`${x},${y},${z}`, 'air')
    await tick()
    expect(isUnreachable(bot, ORE)).toBe(false)
  })

  it('a truly unreachable target stays refused, fast, try after try', async () => {
    const reg = createDefaultRegistry()
    const { bot } = makeBot([...WALL, [10, 65, 0, 'iron_ore']], new Vec3(3.5, 65, 0.5))
    goToMock.mockClear()
    goToMock.mockResolvedValueOnce('cant_reach (closest=6.5m to target 10,65,0)')
    expect(await reg.execute('goTo', { ...ORE, range: 1 }, bot, {})).toMatch(/^cant_reach/)
    for (let i = 0; i < 4; i++) {
      const t0 = Date.now()
      const r = await reg.execute('goTo', { ...ORE, range: 1 }, bot, {})
      expect(r).toMatch(/^not walking there: you already failed to reach/)
      expect(Date.now() - t0).toBeLessThan(200)
    }
    expect(goToMock).toHaveBeenCalledTimes(1)
  })

  it('goTo walks again once the cage is gone, and dig and find count the ore again', async () => {
    const reg = createDefaultRegistry()
    const { bot, blocks } = makeBot([...WALL, [10, 65, 0, 'iron_ore'], [10, 65, 2, 'iron_ore']], new Vec3(3.5, 65, 0.5))
    noteUnreachable(bot, ORE, 'cant_reach')
    const before = await reg.execute('find', { name: 'iron_ore' }, bot, {})
    expect(before.note).toMatch(/probably blocked the same way/)
    for (const [x, y, z] of WALL) blocks.set(`${x},${y},${z}`, 'air')
    await tick()
    goToMock.mockClear()
    goToMock.mockResolvedValueOnce('reached')
    expect(await reg.execute('goTo', { ...ORE, range: 1 }, bot, {})).toBe('reached')
    const after = await reg.execute('find', { name: 'iron_ore' }, bot, {})
    expect(after.pos).toEqual(ORE)
    expect(after.note).toBeUndefined()
    expect(knownUnreachableLine(bot, ORE, 'digging')).toBeNull()
  })

  it('she gets blocks to build with: the note lapses (a couple more do not)', async () => {
    const { bot, inv } = makeBot([[3, 72, 0, 'iron_ore']], new Vec3(0.5, 65, 0.5))
    const HIGH = { x: 3, y: 72, z: 0 }
    noteUnreachable(bot, HIGH, 'out of reach')
    inv.push({ name: 'cobblestone', count: 2 })
    await tick()
    expect(isUnreachable(bot, HIGH)).toBe(true)
    inv.push({ name: 'dirt', count: 22 })
    await tick()
    expect(isUnreachable(bot, HIGH)).toBe(false)
  })

  it('she now stands on open ground near it, away from where it failed: let through once', async () => {
    // It failed from down in a pit; now she stands on the open floor 5.5 m off.
    const pit = []
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (let y = 62; y <= 64; y++) pit.push([x, y, z, 'air'])
    const { bot } = makeBot([...pit, [10, 65, 0, 'iron_ore']], new Vec3(0.5, 62, 0.5))
    noteUnreachable(bot, ORE, 'cant_reach')
    expect(isUnreachable(bot, ORE)).toBe(true)
    bot.entity.position = new Vec3(4.5, 65, 0.5)
    await tick()
    expect(isUnreachable(bot, ORE)).toBe(false)
    // It failed again from there: it holds now.
    noteUnreachable(bot, ORE, 'cant_reach')
    await tick()
    expect(isUnreachable(bot, ORE)).toBe(true)
  })

  it('open ground right where it failed does not lapse it (that walk already failed)', () => {
    const { bot } = makeBot([[10, 65, 0, 'iron_ore']], new Vec3(4.5, 65, 0.5))
    noteUnreachable(bot, ORE, 'cant_reach')
    expect(isUnreachable(bot, ORE)).toBe(true)
  })

  it('her own digs and flowing water inside the box do not lapse it', async () => {
    const { bot, blocks } = makeBot([...WALL, [10, 65, 0, 'iron_ore'], [7, 64, 1, 'stone']], new Vec3(3.5, 65, 0.5))
    noteUnreachable(bot, ORE, 'cant_reach')
    // She digs a block in the box herself.
    blocks.set('3,64,1', 'air')
    bot.emit('diggingCompleted', { position: new Vec3(3, 64, 1), name: 'air' })
    // Water spreads over the floor.
    blocks.set('2,65,0', 'water')
    await tick()
    expect(isUnreachable(bot, ORE)).toBe(true)
  })
})
