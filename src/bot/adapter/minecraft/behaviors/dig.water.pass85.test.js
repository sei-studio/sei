// 261215 (quality pass 85): digging under water. Neutral QA 12-14: iron
// under 2-3 blocks of water was dug while floating (25x slower) and cut by
// the air stop every time.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Vec3 } from 'vec3'

const goToMock = vi.fn(async () => 'reached')
const estMs = { v: 5600 }
vi.mock('./pathfind.js', async (orig) => ({ ...(await orig()), goTo: (...a) => goToMock(...a) }))
vi.mock('./toolSelect.js', async (orig) => ({
  ...(await orig()),
  equipBestTool: vi.fn(async () => ({ ms: estMs.v, harvest: true })),
}))
const settleMock = vi.fn(async (bot) => { bot.entity.onGround = true; return 'landed' })
vi.mock('./waterDig.js', async (orig) => ({ ...(await orig()), settleForWaterDig: (...a) => settleMock(...a) }))
const surfaceMock = vi.fn(async (bot) => { bot.oxygenLevel = 20; return 'ok' })
vi.mock('./air.js', async (orig) => ({ ...(await orig()), surfaceForAir: (...a) => surfaceMock(...a) }))

const { digAction } = await import('./dig.js')

/** A pool: water x 0..4, y 66..70 over a stone bed at y 65 (the ore at 2,65,0). */
function poolBot({ pos = new Vec3(2.5, 66, 0.5), onGround = true, oxy = 20 } = {}) {
  const dug = new Set()
  const name = (x, y, z) => {
    if (dug.has(`${x},${y},${z}`)) return 'water'
    if (x === 2 && y === 65 && z === 0) return 'iron_ore'
    if (y <= 65) return 'stone'
    if (x >= 0 && x <= 4 && z >= -2 && z <= 2 && y <= 70) return 'water'
    return y <= 70 ? 'grass_block' : 'air'
  }
  const bot = {
    entity: { position: pos, onGround, isInWater: true, eyeHeight: 1.62 },
    oxygenLevel: oxy,
    blockAt: (p) => {
      const n = name(p.x, p.y, p.z)
      return { name: n, position: new Vec3(p.x, p.y, p.z), boundingBox: n === 'water' || n === 'air' ? 'empty' : 'block' }
    },
    targetDigBlock: null,
    stopDigging: vi.fn(),
    setControlState: vi.fn(),
    dig: vi.fn(async (b) => { bot._commitDuringSwing = bot._seiAirCommit; dug.add(`${b.position.x},${b.position.y},${b.position.z}`) }),
  }
  return bot
}

describe('digAction under water (pass 85)', () => {
  beforeEach(() => { goToMock.mockClear(); settleMock.mockClear(); surfaceMock.mockClear(); estMs.v = 5600 })

  it('sinks onto the bottom before the swing when floating', async () => {
    const bot = poolBot({ pos: new Vec3(2.5, 68.4, 0.5), onGround: false })
    const r = await digAction({ x: 2, y: 65, z: 0 }, bot, {})
    expect(settleMock).toHaveBeenCalledTimes(1)
    expect(bot.dig).toHaveBeenCalledTimes(1)
    expect(r).toMatch(/^dug iron_ore/)
  })

  it('commits to a lower air level for the swing under open water, and lets go after', async () => {
    const bot = poolBot()
    await digAction({ x: 2, y: 65, z: 0 }, bot, {})
    expect(bot._commitDuringSwing?.floor).toBeGreaterThanOrEqual(5)
    expect(bot._commitDuringSwing?.floor).toBeLessThan(12)
    expect(bot._seiAirCommit ?? null).toBeNull()
  })

  it('does not walk the pathfinder after the drop with her head under water', async () => {
    const bot = poolBot()
    await digAction({ x: 2, y: 65, z: 0 }, bot, {})
    expect(goToMock).not.toHaveBeenCalled()
  })

  it('takes a breath first when the air left is not enough but a full breath is', async () => {
    const bot = poolBot({ oxy: 13 })
    const r = await digAction({ x: 2, y: 65, z: 0 }, bot, {})
    expect(surfaceMock).toHaveBeenCalledTimes(1)
    expect(settleMock).toHaveBeenCalledTimes(1) // back down
    expect(bot.dig).toHaveBeenCalledTimes(1)
    expect(r).toMatch(/^dug iron_ore/)
  })

  it('refuses a dig one breath cannot cover, without swinging', async () => {
    estMs.v = 37500 // stone by hand under water
    const bot = poolBot()
    const r = await digAction({ x: 2, y: 65, z: 0 }, bot, {})
    expect(bot.dig).not.toHaveBeenCalled()
    expect(surfaceMock).not.toHaveBeenCalled()
    expect(r).toMatch(/^did not dig iron_ore @2,65,0: under water it takes about 38s to break with what you hold/)
  })

  it('changes nothing on dry land', async () => {
    estMs.v = 37500
    const bot = poolBot({ pos: new Vec3(-1.5, 71, 0.5) })
    bot.entity.isInWater = false
    // a dry block next to her
    const r = await digAction({ x: -1, y: 70, z: 0 }, bot, {})
    expect(settleMock).not.toHaveBeenCalled()
    expect(bot.dig).toHaveBeenCalledTimes(1)
    expect(r).toMatch(/^dug grass_block/)
  })
})
