// 261227 (T840): a walk that has to jump and put a block under itself.
//
// On a real server the pathfinder sent the block while her feet were still
// inside the cell it goes in. The server refused it, and mineflayer waited
// 5 s for a change that never came: every step up out of a hole cost more
// than 5 s. Both are fixed in the libraries (patches/), so these tests run
// the real plugins against a small world that refuses the way the server
// does: by the position it got LAST tick.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'module'
import { EventEmitter } from 'events'
import { Vec3 } from 'vec3'
import { goTo } from './pathfind.js'
import { startFollow, stopFollow, setFollowTarget, getFollowStuckInfo } from './follow.js'

const require = createRequire(import.meta.url)
const VERSION = '1.21.1'
const mcData = require('minecraft-data')(VERSION)
const Block = require('prismarine-block')(VERSION)
const { Physics, PlayerState } = require('prismarine-physics')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const injectPlace = require('mineflayer/lib/plugins/place_block.js')
const { performance: nodeClock } = require('perf_hooks')

const AIR = mcData.blocksByName.air.defaultState
const DIRT = mcData.blocksByName.dirt.defaultState
const STONE = mcData.blocksByName.stone.defaultState
const PLANKS = mcData.blocksByName.oak_planks.defaultState
const BEDROCK = mcData.blocksByName.bedrock.defaultState
const TABLE = mcData.blocksByName.crafting_table.defaultState
const dirtItem = { type: mcData.itemsByName.dirt.id, name: 'dirt', count: 32, slot: 36 }

/**
 * A bot with the real walk and place code in a hole `depth` deep.
 * `terrain(x, y, z)` gives other ground (null: the default), `nodeMs` is what
 * looking at one spot costs the planner: a slow computer, the same every run.
 */
function makeWorld({ depth = 3, refuse = null, answerMs = 20, terrain = null, nodeMs = 0 } = {}) {
  const cells = new Map()
  const seen = new Map()
  const k = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  const stateAt = (p) => {
    const set = cells.get(k(p.x, p.y, p.z))
    if (set != null) return set
    const own = terrain?.(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    if (own != null) return own
    if (p.y >= 64) return AIR
    const inHole = p.x >= 0 && p.x < 2 && p.z >= 0 && p.z < 2 && p.y >= 64 - depth
    return inHole ? AIR : STONE
  }
  const bot = new EventEmitter()
  bot.setMaxListeners(100)
  bot.registry = mcData
  bot.version = VERSION
  bot.supportFeature = mcData.supportFeature
  bot.game = { minY: 0, height: 128, gameMode: 'survival' }
  bot.entities = {}
  bot.heldItem = null
  bot.inventory = { items: () => [dirtItem], slots: [] }
  bot.blockAt = (p) => {
    const f = p.floored()
    const id = stateAt(f)
    const key = k(f.x, f.y, f.z)
    let b = seen.get(key)
    if (b?.stateId !== id) {
      b = Block.fromStateId(id, 1)
      b.position = f
      seen.set(key, b)
    }
    return b
  }
  bot.world = { getBlock: bot.blockAt }
  bot.entity = {
    position: new Vec3(0.5, 64 - depth, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0,
    isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: true,
    height: 1.8, width: 0.6, eyeHeight: 1.62, effects: {}, attributes: {},
  }
  bot.jumpTicks = 0
  bot.jumpQueued = false
  const control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
  bot.controlState = control
  bot.setControlState = (c, v) => { control[c] = v; if (c === 'jump' && v) bot.jumpQueued = true }
  bot.clearControlStates = () => { for (const c in control) control[c] = false }
  bot.getControlState = (c) => control[c]
  bot.look = vi.fn(async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch })
  bot.lookAt = vi.fn(async (pt) => {
    const p = bot.entity.position
    bot.entity.yaw = Math.atan2(-(pt.x - p.x), -(pt.z - p.z))
  })
  bot.equip = vi.fn(async (item) => { bot.heldItem = item.type ? item : dirtItem })
  bot.stopDigging = () => {}
  bot.dig = vi.fn(async () => { throw new Error('no digging here') })

  // The server: it judges a block by the last position it was sent, and
  // answers with the state of the cell either way.
  let serverPos = bot.entity.position.clone()
  const sent = []
  bot._genericPlace = async (ref, face) => {
    const d = ref.position.plus(face)
    const inBody = serverPos.y < d.y + 1 && serverPos.y + 1.8 > d.y &&
      serverPos.x + 0.3 > d.x && serverPos.x - 0.3 < d.x + 1 && serverPos.z + 0.3 > d.z && serverPos.z - 0.3 < d.z + 1
    const ok = !inBody && !(refuse && refuse(d))
    sent.push({ cell: k(d.x, d.y, d.z), ok, inBody })
    setTimeout(() => {
      const old = bot.blockAt(d)
      if (ok) cells.set(k(d.x, d.y, d.z), DIRT)
      bot.emit('blockUpdate', old, bot.blockAt(d))
      bot.emit(`blockUpdate:${d}`, old, bot.blockAt(d))
    }, answerMs)
  }
  bot.physics = Physics(mcData, bot.world)
  injectPlace(bot)
  pathfinder(bot)
  let thought = 0
  if (nodeMs) {
    vi.spyOn(nodeClock, 'now').mockImplementation(() => Date.now() + Math.min(thought, 49))
    const set = bot.pathfinder.setMovements
    bot.pathfinder.setMovements = (m) => {
      const look = m.getNeighbors.bind(m)
      m.getNeighbors = (n) => { thought += nodeMs; return look(n) }
      set(m)
    }
  }
  const tick = () => {
    thought = 0
    const state = new PlayerState(bot, control)
    bot.physics.simulatePlayer(state, bot.world).apply(bot)
    bot.emit('physicsTick')
    serverPos = bot.entity.position.clone()
  }
  const m = new Movements(bot)
  m.canDig = false
  m.allowSprinting = false
  bot.pathfinder.setMovements(m)
  return { bot, tick, sent, cells, control }
}

async function run(w, ms, until = () => false) {
  for (let t = 0; t < ms; t += 50) {
    w.tick()
    await vi.advanceTimersByTimeAsync(50)
    if (until()) return t + 50
  }
  return null
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
// Each test plays a minute or more of world time: slow on a loaded computer.
const LONG = 120_000

describe('stepping up on her own blocks (T840)', () => {
  it('is out of a hole three deep in a few seconds, with no block refused', async () => {
    const w = makeWorld({ depth: 3 })
    w.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1))
    const took = await run(w, 15000, () => w.bot.entity.position.y >= 64 && w.bot.entity.position.x > 2.5)
    expect(took).not.toBe(null)
    expect(took).toBeLessThan(6000)
    expect(w.sent.length).toBeGreaterThan(0)
    expect(w.sent.filter((s) => !s.ok)).toEqual([])
  }, LONG)

  it('goes up in the column she stands in, wherever in the hole she starts', async () => {
    for (const depth of [2, 4]) {
      for (const [x, z] of [[0.5, 0.5], [1.5, 1.5], [0.95, 0.5], [1.1, 0.7], [1.69, 0.31]]) {
        const w = makeWorld({ depth })
        w.bot.entity.position.x = x
        w.bot.entity.position.z = z
        w.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1))
        const took = await run(w, 15000, () => w.bot.entity.position.y >= 64 && w.bot.entity.position.x > 2.5)
        expect(took, `from ${x},${z}, ${depth} deep`).not.toBe(null)
        expect(took).toBeLessThan(7000)
        expect(w.sent.filter((s) => !s.ok)).toEqual([])
      }
    }
  }, LONG)

  it('sends nothing more once the walk is called off in the middle of a jump', async () => {
    const w = makeWorld({ depth: 5 })
    w.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1))
    await run(w, 5000, () => w.sent.length === 1)
    await run(w, 5000, () => w.bot.entity.onGround === false && w.bot.entity.velocity.y > 0.2)
    const before = w.sent.length
    w.bot.pathfinder.setGoal(null)
    await run(w, 3000)
    expect(w.sent.length).toBe(before)
    expect(w.bot.controlState.jump).toBe(false)
  }, LONG)

  it('stops trying a cell the server keeps refusing', async () => {
    const w = makeWorld({ depth: 3, refuse: () => true })
    w.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1))
    await run(w, 30000)
    const per = {}
    for (const s of w.sent) per[s.cell] = (per[s.cell] ?? 0) + 1
    expect(w.sent.length).toBeGreaterThan(0)
    expect(Math.max(...Object.values(per))).toBeLessThanOrEqual(3)
  }, LONG)
})

describe('placeBlock hears a refusal (T840)', () => {
  const ref = (w) => w.bot.blockAt(new Vec3(5, 63, 5))
  const UP = new Vec3(0, 1, 0)

  it('rejects soon after the server says the cell is unchanged', async () => {
    const w = makeWorld({ refuse: () => true })
    let err = null
    w.bot.placeBlock(ref(w), UP).catch((e) => { err = e })
    await vi.advanceTimersByTimeAsync(500)
    expect(err?.placeRefused).toBe(true)
    expect(err.message).toMatch(/refused it, the block is still air/)
  }, LONG)

  it('still takes a block that lands right after an unchanged answer', async () => {
    const w = makeWorld({ answerMs: 60 })
    let res = null
    w.bot.placeBlock(ref(w), UP).then(() => { res = 'ok' }, (e) => { res = e.message })
    await vi.advanceTimersByTimeAsync(10)
    // the answer to an earlier try at the same cell
    const air = w.bot.blockAt(new Vec3(5, 64, 5))
    w.bot.emit(`blockUpdate:${air.position}`, air, air)
    await vi.advanceTimersByTimeAsync(200)
    expect(res).toBe('ok')
  }, LONG)

  it('waits longer for the real answer on a slow connection', async () => {
    const w = makeWorld({ answerMs: 300 })
    w.bot.player = { ping: 300 }
    let res = null
    w.bot.placeBlock(ref(w), UP).then(() => { res = 'ok' }, (e) => { res = e.message })
    await vi.advanceTimersByTimeAsync(10)
    // she just dug this cell: the server's word on that comes in only now
    const air = w.bot.blockAt(new Vec3(5, 64, 5))
    w.bot.emit(`blockUpdate:${air.position}`, air, air)
    await vi.advanceTimersByTimeAsync(600)
    expect(res).toBe('ok')
  })
})

// A platform on one post: the planner has to look at a lot of spots before it
// finds the way up around the overhang, so planning takes several ticks.
describe('a player on a platform over her head (T840)', () => {
  const platform = (up) => (x, y, z) => {
    if (Math.abs(x - 9) <= 3 && Math.abs(z) <= 3 && y === 63 + up) return PLANKS
    if (x === 9 && z === 0 && y >= 64 && y < 63 + up) return PLANKS
    return null
  }
  // A closed bedrock box: there is no way in, and open land all around to look at.
  const box = (x, y, z) => {
    const d = Math.max(Math.abs(x - 20), Math.abs(y - 65), Math.abs(z))
    return d === 5 ? BEDROCK : d < 5 ? AIR : null
  }
  const at = (w, up) => w.bot.entity.position.y >= 64 + up - 0.01 && w.bot.entity.onGround
  function follow(w, pos) {
    w.bot.hasPlugin = () => true
    w.bot.players = { Alex: { username: 'Alex', entity: { position: new Vec3(...pos), height: 1.8 } } }
    startFollow(w.bot, { follow_range: 3 })
    setFollowTarget({ kind: 'player', username: 'Alex' })
  }
  afterEach(() => stopFollow())

  for (const up of [5, 7]) {
    it(`goTo gets up there, ${up} up`, async () => {
      const w = makeWorld({ depth: 0, terrain: platform(up), nodeMs: 0.6 })
      let result = null
      goTo(w.bot, 9, 64 + up, 0, 1, 25000).then((r) => { result = r })
      await run(w, 26000, () => result != null)
      expect(result).toBe('reached')
      expect(w.bot.entity.position.y).toBeCloseTo(64 + up, 1)
      expect(w.sent.filter((s) => s.ok).length).toBeLessThanOrEqual(up + 1)
    }, LONG)

    it(`follow gets up there, ${up} up`, async () => {
      const w = makeWorld({ depth: 0, terrain: platform(up), nodeMs: 0.6 })
      follow(w, [9.5, 64 + up, 0.5])
      const took = await run(w, 25000, () => at(w, up))
      expect(took).not.toBe(null)
      expect(w.sent.filter((s) => s.ok).length).toBeLessThanOrEqual(up + 1)
    }, LONG)
  }

  it('plans the way up once, not again for each of her own blocks', async () => {
    const w = makeWorld({ depth: 0, terrain: platform(7), nodeMs: 0.6 })
    const resets = []
    w.bot.on('path_reset', (why) => resets.push(why))
    let result = null
    goTo(w.bot, 9, 71, 0, 1, 25000).then((r) => { result = r })
    await run(w, 26000, () => result != null)
    expect(result).toBe('reached')
    expect(resets).toEqual([])
  }, LONG)

  it('plans again when someone else changes a block on her way', async () => {
    const w = makeWorld({ depth: 0, terrain: platform(7), nodeMs: 0.1 })
    const resets = []
    w.bot.on('path_reset', (why) => resets.push(why))
    let result = null
    goTo(w.bot, 9, 71, 0, 1, 25000).then((r) => { result = r })
    await run(w, 10000, () => w.sent.length === 3)
    const [x, y, z] = w.sent[2].cell.split(',').map(Number)
    const over = new Vec3(x, y + 3, z)
    const old = w.bot.blockAt(over)
    w.cells.set(`${over}`.replace(/[() ]/g, ''), STONE)
    w.bot.emit('blockUpdate', old, w.bot.blockAt(over))
    w.bot.emit(`blockUpdate:${over}`, old, w.bot.blockAt(over))
    expect(resets).toContain('block_updated')
    await run(w, 26000, () => result != null)
    expect(result).toBe('reached')
  }, LONG)

  it('goTo says it cannot get there when planning never finds a way', async () => {
    const w = makeWorld({ depth: 0, terrain: box, nodeMs: 0.6 })
    let result = null
    goTo(w.bot, 20, 65, 0, 1, 25000).then((r) => { result = r })
    const took = await run(w, 26000, () => result != null)
    expect(took).not.toBe(null)
    expect(result).toMatch(/^(cant_reach|timeout|stuck)/)
  }, LONG)

  it('follow says it is stuck when planning never finds a way', async () => {
    const w = makeWorld({ depth: 0, terrain: box, nodeMs: 0.6 })
    follow(w, [20.5, 64, 0.5])
    await run(w, 25000, () => getFollowStuckInfo() != null)
    expect(getFollowStuckInfo()?.dist).toBeGreaterThan(3)
  }, LONG)
})

describe('crouching at an edge (T840)', () => {
  it('stands up again when the refusal comes after the player has turned round', async () => {
    const ditch = (x, y, z) => (y === 63 && x === 2 && z === 0 ? TABLE : x >= 3 && x <= 5 && y >= 40 && y < 64 ? AIR : null)
    const w = makeWorld({ depth: 0, terrain: ditch, refuse: () => true, answerMs: 200 })
    const player = { position: new Vec3(12, 64, 0.5) }
    w.bot.pathfinder.setGoal(new goals.GoalFollow(player, 3), true)
    expect(await run(w, 15000, () => w.sent.length === 1)).not.toBe(null)
    expect(w.control.sneak).toBe(true)
    player.position = new Vec3(-40, 64, 0.5)
    await run(w, 2000)
    expect(w.control.sneak).toBe(false)
    await run(w, 10000)
    expect(w.bot.entity.position.x).toBeLessThan(-20)
  }, LONG)
})
