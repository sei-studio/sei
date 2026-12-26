// 261221 (T757, o4 class-2 report M2): placeBlock's `near`. "Put the table
// down here" from afar was goTo, then placeBlock on the walk's arrival turn,
// and she placed it on 4 of 8 arrivals. placeBlock now walks to the player
// and places beside them in one call, the way give walks and hands over.
// Pinned here: the walk, where the block goes (beside them, never their own
// column), the fallback beside her when nothing beside them is open, and the
// honest failures (player not seen, walk that did not get there).
import { describe, it, expect, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { findSpotsNearPlayer, NEAR_PLAYER_MAX, bodyInCell } from './placeSpots.js'
import { placeBlockAction, NEAR_WALK_FROM } from './place.js'
import { getInFlightLineForSnapshot } from '../../../brain/inflight.js'

const SOLID = new Set(['grass_block', 'dirt', 'stone', 'crafting_table', 'sand'])
const key = (x, y, z) => `${x},${y},${z}`

function makeWorld() {
  const cells = new Map()
  const w = {
    cells,
    set(x, y, z, name) { cells.set(key(x, y, z), name); return w },
    fill(x0, y0, z0, x1, y1, z1, name) {
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) w.set(x, y, z, name)
      return w
    },
    blockAt(p) {
      const name = cells.get(key(p.x, p.y, p.z)) ?? 'air'
      return { name, position: new Vec3(p.x, p.y, p.z), boundingBox: SOLID.has(name) ? 'block' : 'empty' }
    },
  }
  return w
}
// Ground at y=63, standing level y=64, over a 41x41 patch.
const flat = () => makeWorld().fill(-20, 62, -20, 20, 63, 20, 'grass_block')

function makeBot(world, { pos = { x: 0.5, y: 64, z: 0.5 }, player = { x: 8.5, y: 64, z: 0.5 }, inEntities = true, item = 'crafting_table' } = {}) {
  const playerEnt = player ? { type: 'player', username: 'Alex', position: new Vec3(player.x, player.y, player.z), width: 0.6, height: 1.8 } : null
  const bot = {
    entity: { position: new Vec3(pos.x, pos.y, pos.z), eyeHeight: 1.62 },
    entities: playerEnt && inEntities ? { 7: playerEnt } : {},
    players: playerEnt ? { Alex: { username: 'Alex', entity: playerEnt } } : {},
    blockAt: (p) => world.blockAt(p),
    inventory: { items: () => [{ name: item, count: 1 }] },
    equip: vi.fn(async () => {}),
  }
  bot.placeBlock = vi.fn(async (ref, face) => {
    const d = ref.position.plus(face)
    if (bodyInCell(bot, d)) throw new Error('No block has been placed : the block is still air')
    world.set(d.x, d.y, d.z, item)
  })
  return { bot, playerEnt }
}

// A walk that ends `stopShort` blocks before the player along x.
function walkTo(bot, { stopShort = 1.5, result = 'reached' } = {}) {
  return vi.fn(async (b, x, y, z) => {
    b.entity.position = new Vec3(x + 0.5 - stopShort, y, z + 0.5)
    return result
  })
}
const placedCells = (world) => [...world.cells.entries()].filter(([, n]) => n === 'crafting_table').map(([k]) => k.split(',').map(Number))

describe('findSpotsNearPlayer', () => {
  it('ranks cells right beside the player first and never their own column', () => {
    const { bot } = makeBot(flat(), { pos: { x: 6.5, y: 64, z: 0.5 } })
    const p = { x: 8.5, y: 64, z: 0.5 }
    const spots = findSpotsNearPlayer(bot, p)
    expect(spots.length).toBeGreaterThan(0)
    for (const s of spots) {
      expect(s.cell.x === 8 && s.cell.z === 0).toBe(false)
      expect(Math.hypot(s.cell.x + 0.5 - p.x, s.cell.z + 0.5 - p.z)).toBeLessThanOrEqual(NEAR_PLAYER_MAX)
      expect(Math.abs(s.cell.y - 64)).toBeLessThanOrEqual(1)
    }
    const best = spots[0].cell
    expect(Math.hypot(best.x + 0.5 - p.x, best.z + 0.5 - p.z)).toBeLessThan(2)
    expect(best.y).toBe(64)
  })

  it('is empty when nothing beside the player is open', () => {
    // The player in a 1x1 shaft two deep; she stands 3 blocks off on the surface.
    const w = flat().fill(-20, 60, -20, 20, 61, 20, 'stone').fill(8, 62, 0, 8, 63, 0, 'air')
    const { bot } = makeBot(w, { pos: { x: 5.5, y: 64, z: 0.5 } })
    expect(findSpotsNearPlayer(bot, { x: 8.5, y: 62, z: 0.5 })).toEqual([])
  })

  it('is empty with no player position', () => {
    const { bot } = makeBot(flat())
    expect(findSpotsNearPlayer(bot, null)).toEqual([])
  })
})

describe('placeBlockAction near a player', () => {
  it('walks over to a far player and puts it down beside them in one call', async () => {
    const w = flat()
    const { bot } = makeBot(w)
    const goTo = walkTo(bot)
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo })
    expect(goTo).toHaveBeenCalledTimes(1)
    expect(goTo.mock.calls[0].slice(1, 5)).toEqual([8, 64, 0, 2])
    expect(r).toBe('placed crafting_table on grass_block, next to where Alex was standing')
    const [cell] = placedCells(w)
    expect(cell).toBeTruthy()
    expect(cell[0] === 8 && cell[2] === 0).toBe(false) // not their feet or head
    expect(Math.hypot(cell[0] + 0.5 - 8.5, cell[2] + 0.5 - 0.5)).toBeLessThan(2)
  })

  it('does not walk when the player is already close', async () => {
    const w = flat()
    const { bot } = makeBot(w, { player: { x: 2.5, y: 64, z: 0.5 } })
    const goTo = vi.fn()
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo })
    expect(NEAR_WALK_FROM).toBeGreaterThanOrEqual(2)
    expect(goTo).not.toHaveBeenCalled()
    expect(r).toMatch(/^placed crafting_table .*next to where Alex was standing$/)
  })

  it('never uses the player\'s column, even when the game does not list their body', async () => {
    const w = flat()
    // Not in bot.entities: bodyInCell cannot see them, the column rule still holds.
    const { bot } = makeBot(w, { player: { x: 2.5, y: 64, z: 0.5 }, inEntities: false })
    for (let i = 0; i < 6; i++) {
      w.cells.delete(key(...(placedCells(w)[0] ?? [99, 99, 99])))
      await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo: vi.fn() })
      const [cell] = placedCells(w)
      expect(cell[0] === 2 && cell[2] === 0).toBe(false)
    }
  })

  it('finds the player by the name she calls them (resolver from the registry)', async () => {
    const w = flat()
    const { bot, playerEnt } = makeBot(w)
    const resolvePlayer = vi.fn((b, who) => (who === 'Lex' ? { username: 'Alex', player: { entity: playerEnt } } : null))
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Lex' }, bot, {}, { goTo: walkTo(bot), resolvePlayer })
    expect(resolvePlayer).toHaveBeenCalled()
    expect(r).toMatch(/next to where Lex was standing$/)
  })

  it('a player she cannot see: nothing placed, no walk, the table stays in her bag', async () => {
    const w = flat()
    const { bot } = makeBot(w, { player: null })
    const goTo = vi.fn()
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo })
    expect(r).toBe('cannot see Alex nearby, so nothing was placed; the crafting_table is still in your inventory. Walk to them first')
    expect(goTo).not.toHaveBeenCalled()
    expect(bot.placeBlock).not.toHaveBeenCalled()
  })

  it('a walk that did not get there places nothing and says so', async () => {
    const w = flat()
    const { bot } = makeBot(w, { player: { x: 15.5, y: 64, z: 0.5 } })
    const goTo = walkTo(bot, { stopShort: 9, result: 'cant_reach (stopped 9.0m short)' })
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo })
    expect(r).toMatch(/^could not get to Alex \(9\.0m away\), so nothing was placed; the crafting_table is still in your inventory\. The walk ended: cant_reach/)
    expect(bot.placeBlock).not.toHaveBeenCalled()
  })

  it('an aborted walk is aborted', async () => {
    const w = flat()
    const { bot } = makeBot(w)
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo: vi.fn(async () => 'aborted') })
    expect(r).toBe('aborted')
    expect(bot.placeBlock).not.toHaveBeenCalled()
  })

  it('nothing open beside them: it goes beside her, and the result says it is not beside them', async () => {
    // The player down a 1x1 shaft; she is 3 blocks off on the surface (no walk).
    const w = flat().fill(-20, 60, -20, 20, 61, 20, 'stone').fill(8, 62, 0, 8, 63, 0, 'air')
    const { bot } = makeBot(w, { pos: { x: 5.5, y: 64, z: 0.5 }, player: { x: 8.5, y: 62, z: 0.5 } })
    const r = await placeBlockAction({ block: 'crafting_table', near: 'Alex' }, bot, {}, { goTo: vi.fn() })
    expect(r).toBe('placed crafting_table on grass_block, not right beside Alex: there was no open spot next to them')
    const [cell] = placedCells(w)
    expect(cell[0] === 8 && cell[2] === 0).toBe(false) // never down their shaft
  })

  it('without near it reads as before', async () => {
    const w = flat()
    const { bot } = makeBot(w)
    expect(await placeBlockAction({ block: 'crafting_table' }, bot, {})).toBe('placed crafting_table on grass_block')
  })
})

describe('in_flight line for placeBlock near', () => {
  it('says the block is not down yet while she walks', () => {
    const line = getInFlightLineForSnapshot({ name: 'placeBlock', args: { block: 'crafting_table', near: 'Alex' }, startedAt: 0 }, 2000)
    expect(line).toBe('in_flight: placeBlock(crafting_table) started=2.0s ago, putting crafting_table down next to Alex (walking over first when they are more than a few blocks away). It is not placed until the result says placed')
    expect(getInFlightLineForSnapshot({ name: 'placeBlock', args: { block: 'crafting_table' }, startedAt: 0 }, 2000)).toBe('in_flight: placeBlock(crafting_table) started=2.0s ago')
  })
})
