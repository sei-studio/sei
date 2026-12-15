// 261215 (quality pass 85): digging under water (waterDig.js).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Vec3 } from 'vec3'
import { settleForWaterDig, commitFloor, waterDigPlan, airCommit, waterDigTooLongText, bedBelow, floatingInWater } from './waterDig.js'
import { lowOnAir, airCommitFloor, AIR_LOW } from './air.js'

/** A pool: water x 0..4, z -2..2, y 66..70 over a stone bed (y<=65); grass
 * elsewhere up to y=70. `roof` puts stone over the pool at y=71. */
function pool({ roof = false } = {}) {
  return (x, y, z) => {
    if (y <= 65) return 'stone'
    const inPool = x >= 0 && x <= 4 && z >= -2 && z <= 2
    if (inPool && y <= 70) return 'water'
    if (roof && y === 71 && x >= -1 && x <= 5 && z >= -3 && z <= 3) return 'stone'
    if (y <= 70) return 'grass_block'
    return 'air'
  }
}

function makeBot(name, pos, { oxy = 20, onGround = false } = {}) {
  const bot = {
    entity: { position: pos, onGround, isInWater: true, yaw: 0 },
    oxygenLevel: oxy,
    controls: {},
    blockAt(p) {
      const n = name(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
      return { name: n, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: n === 'water' || n === 'air' ? 'empty' : 'block' }
    },
    look: vi.fn((yaw) => { bot.entity.yaw = yaw }),
    setControlState: vi.fn((c, v) => { bot.controls[c] = v }),
  }
  return bot
}

afterEach(() => { vi.restoreAllMocks() })

describe('settleForWaterDig', () => {
  it('sinks straight onto the bed when the block is in reach from there', async () => {
    const name = pool()
    const bot = makeBot(name, new Vec3(2.5, 69.5, 0.5))
    // sinks 0.5 a poll while jump is released
    const sleep = async () => {
      const p = bot.entity.position
      if (!bot.controls.jump) p.y = Math.max(66, p.y - 0.5)
      if (p.y <= 66) bot.entity.onGround = true
    }
    const r = await settleForWaterDig(bot, { x: 3, y: 65, z: 0 }, undefined, { sleep })
    expect(r).toBe('landed')
    expect(bot.entity.position.y).toBe(66)
    expect(bot.setControlState).not.toHaveBeenCalledWith('forward', true)
  })

  it('drifts toward the block when straight down would leave it out of reach', async () => {
    const name = pool()
    const bot = makeBot(name, new Vec3(0.5, 70.2, 0.5))
    const sleep = async () => {
      const p = bot.entity.position
      if (bot.controls.forward) {
        const nx = p.x - Math.sin(bot.entity.yaw) * 0.3
        p.x = nx
      }
      p.y = Math.max(66, p.y - 0.2)
      if (p.y <= 66) bot.entity.onGround = true
    }
    // a block on the bed 4 over, beyond reach from the bed straight below
    const r = await settleForWaterDig(bot, { x: 4, y: 65, z: 0 }, undefined, { sleep, reach: 3 })
    expect(r).toBe('landed')
    expect(bot.setControlState).toHaveBeenCalledWith('forward', true)
    expect(bot.entity.position.x).toBeGreaterThan(1.5)
  })

  it('leaves her be on the ground, out of the water, or with the block above her head', async () => {
    const name = pool()
    const standing = makeBot(name, new Vec3(2.5, 66, 0.5), { onGround: true })
    expect(await settleForWaterDig(standing, { x: 3, y: 65, z: 0 })).toBe('skip')
    const dry = makeBot(name, new Vec3(-3.5, 71.4, 0.5))
    dry.entity.isInWater = false
    expect(await settleForWaterDig(dry, { x: -3, y: 70, z: 0 })).toBe('skip')
    const high = makeBot(name, new Vec3(2.5, 67, 0.5))
    expect(await settleForWaterDig(high, { x: 5, y: 69, z: 0 })).toBe('skip')
  })

  it('gives the body up to a survival takeover', async () => {
    const bot = makeBot(pool(), new Vec3(2.5, 69.5, 0.5))
    bot._seiDrowning = true
    expect(await settleForWaterDig(bot, { x: 3, y: 65, z: 0 })).toBe('yield')
  })

  it('is bounded', async () => {
    const bot = makeBot(pool(), new Vec3(2.5, 69.5, 0.5))
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const r = await settleForWaterDig(bot, { x: 3, y: 65, z: 0 }, undefined, { sleep: async () => { now += 50 } })
    expect(r).toBe('timeout')
    expect(now).toBeLessThanOrEqual(3100)
  })

  it('bedBelow finds the feet y on the bottom', () => {
    const bot = makeBot(pool(), new Vec3(2.5, 69.5, 0.5))
    expect(bedBelow(bot, 2.5, 69.5, 0.5)).toBe(66)
    expect(floatingInWater(bot)).toBe(true)
  })
})

describe('commitFloor and waterDigPlan', () => {
  it('commits lower with open water straight up, not under a ceiling', () => {
    const open = makeBot(pool(), new Vec3(2.5, 66, 0.5), { onGround: true })
    const f = commitFloor(open)
    expect(f).toBeGreaterThanOrEqual(5)
    expect(f).toBeLessThan(AIR_LOW)
    const roofed = makeBot(pool({ roof: true }), new Vec3(2.5, 66, 0.5), { onGround: true })
    expect(commitFloor(roofed)).toBeNull()
  })

  it('a 5.6s dig fits a fresh breath 4 down; a 37s one never does', () => {
    const bot = makeBot(pool(), new Vec3(2.5, 66, 0.5), { onGround: true, oxy: 18 })
    const p = waterDigPlan(bot, 5600)
    expect(p.under).toBe(true)
    expect(p.ok).toBe(true)
    const slow = waterDigPlan(bot, 37500)
    expect(slow.ok).toBe(false)
    expect(slow.fullOk).toBe(false)
    expect(waterDigTooLongText('stone', 3, 65, 0, 37500, slow)).toMatch(/^did not dig stone @3,65,0: under water it takes about 38s/)
  })

  it('low air but a breath would do: not ok, fullOk', () => {
    const bot = makeBot(pool(), new Vec3(2.5, 66, 0.5), { onGround: true, oxy: 9 })
    const p = waterDigPlan(bot, 5600)
    expect(p.ok).toBe(false)
    expect(p.fullOk).toBe(true)
  })

  it('no limit with the head out of the water', () => {
    const bot = makeBot(pool(), new Vec3(-3.5, 71, 0.5), { onGround: true, oxy: 20 })
    expect(waterDigPlan(bot, 60000)).toEqual({ under: false, ok: true })
  })
})

describe('airCommit', () => {
  it('lowers the low-air level for the swing only, and lets go', () => {
    const bot = makeBot(pool(), new Vec3(2.5, 66, 0.5), { onGround: true, oxy: 10 })
    expect(lowOnAir(bot)).toBe(true)
    const release = airCommit(bot, 6, 10000)
    expect(airCommitFloor(bot)).toBe(6)
    expect(lowOnAir(bot)).toBe(false)
    bot.oxygenLevel = 6
    expect(lowOnAir(bot)).toBe(true)
    release()
    bot.oxygenLevel = 10
    expect(lowOnAir(bot)).toBe(true)
  })

  it('expires on its own', () => {
    const bot = makeBot(pool(), new Vec3(2.5, 66, 0.5), { onGround: true, oxy: 10 })
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    airCommit(bot, 6, 5000)
    expect(lowOnAir(bot)).toBe(false)
    now = 7000
    expect(lowOnAir(bot)).toBe(true)
  })
})

describe('under a ceiling (pass 85 review)', () => {
  it('keeps the usual, higher stop level and sets no commit', () => {
    const bot = makeBot(pool({ roof: true }), new Vec3(2.5, 66, 0.5), { onGround: true, oxy: 20 })
    const p = waterDigPlan(bot, 3000)
    expect(p.commit).toBeNull()
    expect(p.floor).toBeGreaterThanOrEqual(AIR_LOW)
  })
})
