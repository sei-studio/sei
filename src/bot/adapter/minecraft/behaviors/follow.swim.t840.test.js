// 261227 (T840): the trail swims out of deep water the way goTo does.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { Vec3 } from 'vec3'

const swimToShore = vi.fn()
let deep = true
let wetTarget = false
let targetWet = null
vi.mock('./swimOut.js', () => ({
  swimToShore: (...a) => swimToShore(...a),
  inDeepWater: () => deep,
  targetInWater: (b, pos) => wetTarget || !!targetWet?.(pos),
}))
vi.mock('./climbOut.js', () => ({
  climbOut: vi.fn(async () => ({ status: 'not_in_pit' })),
  escapeUp: vi.fn(async () => ({ status: 'not_in_pit' })),
  pitInfo: () => null,
  MIN_PIT_DEPTH: 2,
}))

const { startFollow, stopFollow, setFollowTarget } = await import('./follow.js')
const { default: pkg } = await import('mineflayer-pathfinder')
const mcData = (await import('minecraft-data')).default('1.21.1')

function makeBot() {
  const player = { position: new Vec3(14, 64, 0) }
  const bot = {
    registry: mcData,
    entity: { position: new Vec3(0.5, 60, 0.5), onGround: false, isInWater: true },
    players: { Alex: { entity: player } },
    hasPlugin: () => true,
    blockAt: () => null,
    pathfinder: { goal: null, setMovements: vi.fn(), setGoal: vi.fn((g) => { bot.pathfinder.goal = g }), isMoving: () => bot.pathfinder.goal != null, movements: null },
  }
  return bot
}
const follow = (bot) => { startFollow(bot, {}); setFollowTarget({ kind: 'player', username: 'Alex' }) }

beforeEach(() => { vi.useFakeTimers(); deep = true; wetTarget = false; targetWet = null; swimToShore.mockReset().mockResolvedValue({ status: 'no_shore' }) })
afterEach(() => { stopFollow(); vi.useRealTimers() })

describe('follow in deep water (T840)', () => {
  it('swims to the shore toward the player once the trail gets no closer', async () => {
    const bot = makeBot()
    swimToShore.mockImplementation(() => new Promise(() => {}))
    follow(bot)
    await vi.advanceTimersByTimeAsync(6000)
    expect(swimToShore).toHaveBeenCalledTimes(1)
    expect(swimToShore.mock.calls[0][1]).toMatchObject({ x: 14, y: 64, z: 0 })
  })

  it('leaves her alone while she swims along behind the player', async () => {
    const bot = makeBot()
    follow(bot)
    for (let i = 0; i < 8; i++) { await vi.advanceTimersByTimeAsync(1000); bot.entity.position.x += 1 }
    expect(swimToShore).not.toHaveBeenCalled()
  })

  it('does not swim ashore when the player is in the water too, or when another walk has the body', async () => {
    const bot = makeBot()
    wetTarget = true
    follow(bot)
    await vi.advanceTimersByTimeAsync(6000)
    expect(swimToShore).not.toHaveBeenCalled()
    wetTarget = false
    bot.pathfinder.goal = new pkg.goals.GoalNear(1, 60, 1, 1)
    await vi.advanceTimersByTimeAsync(6000)
    expect(swimToShore).not.toHaveBeenCalled()
  })

  it('stops for unfollow, for a pause, and for anything else that takes the body', async () => {
    for (const cut of [
      () => setFollowTarget(null),
      (bot) => { bot._seiPaused = true },
      (bot) => { bot._seiReflexActive = true },
      (bot) => { bot.pathfinder.goal = new pkg.goals.GoalNear(1, 60, 1, 1) },
      (bot) => { bot.targetDigBlock = { name: 'sand' } },
    ]) {
      const bot = makeBot()
      swimToShore.mockReset()
      let signal = null
      swimToShore.mockImplementation((b, t, o) => { signal = o.signal; return new Promise(() => {}) })
      follow(bot)
      await vi.advanceTimersByTimeAsync(5000)
      expect(signal?.aborted).toBe(false)
      cut(bot)
      await vi.advanceTimersByTimeAsync(1000)
      expect(signal.aborted).toBe(true)
      stopFollow()
    }
  })

  it('waits before it tries again when there was no shore, and trails on after one', async () => {
    const bot = makeBot()
    swimToShore.mockResolvedValueOnce({ status: 'no_shore' }).mockImplementation(async () => { deep = false; return { status: 'ashore' } })
    follow(bot)
    await vi.advanceTimersByTimeAsync(10000)
    expect(swimToShore).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(12000)
    expect(swimToShore).toHaveBeenCalledTimes(2)
    bot.pathfinder.goal = null
    await vi.advanceTimersByTimeAsync(1000)
    expect(bot.pathfinder.goal?.entity).toBe(bot.players.Alex.entity)
  })

  // What the review of the first version found.
  const hang = () => {
    const seen = { signal: null }
    swimToShore.mockImplementation((b, t, o) => { seen.signal = o.signal; return new Promise(() => {}) })
    return seen
  }

  it('stops when the player leaves her view, and again for a retreat', async () => {
    for (const cut of [
      (bot) => { bot.players.Alex.entity = null },
      (bot) => { bot._seiCriticalRetreat = true },
      (bot) => { bot._seiSurvivalActive = true },
    ]) {
      const bot = makeBot()
      Object.assign(bot, { game: { dimension: 'overworld' }, on: () => {}, off: () => {}, setControlState: vi.fn() })
      const seen = hang()
      follow(bot)
      await vi.advanceTimersByTimeAsync(5000)
      expect(seen.signal?.aborted).toBe(false)
      cut(bot)
      await vi.advanceTimersByTimeAsync(1000)
      expect(seen.signal.aborted).toBe(true)
      stopFollow()
    }
  })

  it('never starts while another swim steers her, and does not trail against it', async () => {
    const bot = makeBot()
    hang()
    follow(bot)
    await vi.advanceTimersByTimeAsync(1500)
    bot._seiSwim = {} // a swim to a drop
    bot.pathfinder.goal = null
    const goalsSet = bot.pathfinder.setGoal.mock.calls.length
    await vi.advanceTimersByTimeAsync(8000)
    expect(swimToShore).not.toHaveBeenCalled()
    expect(bot.pathfinder.setGoal.mock.calls.length).toBe(goalsSet)
    bot._seiSwim = null
    await vi.advanceTimersByTimeAsync(6000)
    expect(swimToShore).toHaveBeenCalledTimes(1)
  })

  it('does not go back and forth: a pause, then another bank, when she is stuck in the same water again', async () => {
    const bot = makeBot()
    const at = []
    swimToShore.mockImplementation(async () => { at.push(Date.now()); return { status: 'ashore', landing: { x: 4, y: 62, z: 0 } } })
    follow(bot)
    await vi.advanceTimersByTimeAsync(60000)
    expect(at.length).toBeGreaterThan(1)
    expect(at.length).toBeLessThanOrEqual(4)
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(15000)
    expect(swimToShore.mock.calls[0][2].avoid).toEqual([])
    expect(swimToShore.mock.calls[1][2].avoid).toMatchObject([{ x: 4, y: 62, z: 0 }])
  })

  it('swims at once in other water further on', async () => {
    const bot = makeBot()
    bot.players.Alex.entity.position = new Vec3(60, 64, 0)
    const at = []
    swimToShore.mockImplementation(async () => {
      at.push(Date.now())
      bot.entity.position.x += 20
      return { status: 'ashore', landing: { x: bot.entity.position.x, y: 62, z: 0 } }
    })
    follow(bot)
    await vi.advanceTimersByTimeAsync(12000)
    expect(at.length).toBeGreaterThan(1)
    expect(at[1] - at[0]).toBeLessThan(8000)
    expect(swimToShore.mock.calls[1][2].avoid).toEqual([])
  })

  it('stays in the water with a player in a boat', async () => {
    const bot = makeBot()
    targetWet = (pos) => pos.y < 64
    bot.players.Alex.entity.vehicle = { name: 'oak_boat' }
    follow(bot)
    await vi.advanceTimersByTimeAsync(6000)
    expect(swimToShore).not.toHaveBeenCalled()
    bot.players.Alex.entity.vehicle = null
    await vi.advanceTimersByTimeAsync(6000)
    expect(swimToShore).toHaveBeenCalled()
  })
})
