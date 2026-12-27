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

const require = createRequire(import.meta.url)
const VERSION = '1.21.1'
const mcData = require('minecraft-data')(VERSION)
const Block = require('prismarine-block')(VERSION)
const { Physics, PlayerState } = require('prismarine-physics')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const injectPlace = require('mineflayer/lib/plugins/place_block.js')

const AIR = mcData.blocksByName.air.defaultState
const DIRT = mcData.blocksByName.dirt.defaultState
const STONE = mcData.blocksByName.stone.defaultState
const dirtItem = { type: mcData.itemsByName.dirt.id, name: 'dirt', count: 32, slot: 36 }

/** A bot with the real walk and place code in a hole `depth` deep. */
function makeWorld({ depth = 3, refuse = null, answerMs = 20 } = {}) {
  const cells = new Map()
  const k = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  const stateAt = (p) => {
    const set = cells.get(k(p.x, p.y, p.z))
    if (set != null) return set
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
    const b = Block.fromStateId(stateAt(f), 1)
    b.position = f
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
  bot.lookAt = vi.fn(async () => {})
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
  const tick = () => {
    const state = new PlayerState(bot, control)
    bot.physics.simulatePlayer(state, bot.world).apply(bot)
    bot.emit('physicsTick')
    serverPos = bot.entity.position.clone()
  }
  const m = new Movements(bot)
  m.canDig = false
  m.allowSprinting = false
  bot.pathfinder.setMovements(m)
  return { bot, tick, sent, cells }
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
afterEach(() => { vi.useRealTimers() })

describe('stepping up on her own blocks (T840)', () => {
  it('is out of a hole three deep in a few seconds, with no block refused', async () => {
    const w = makeWorld({ depth: 3 })
    w.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1))
    const took = await run(w, 15000, () => w.bot.entity.position.y >= 64 && w.bot.entity.position.x > 2.5)
    expect(took).not.toBe(null)
    expect(took).toBeLessThan(6000)
    expect(w.sent.length).toBeGreaterThan(0)
    expect(w.sent.filter((s) => !s.ok)).toEqual([])
  })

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
  })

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
  })

  it('stops trying a cell the server keeps refusing', async () => {
    const w = makeWorld({ depth: 3, refuse: () => true })
    w.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1))
    await run(w, 30000)
    const per = {}
    for (const s of w.sent) per[s.cell] = (per[s.cell] ?? 0) + 1
    expect(w.sent.length).toBeGreaterThan(0)
    expect(Math.max(...Object.values(per))).toBeLessThanOrEqual(3)
  })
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
  })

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
  })
})
