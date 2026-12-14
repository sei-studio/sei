// 261214 (quality pass 83): mineflayer fixes a dig's length when it starts,
// and a body in the air digs 5x slower. A walk that dug the block under her
// ended while she was still falling, and the iron dig right after it was timed
// for the air (22.5s with a stone pickaxe instead of 4.5s; the 12-13 compare's
// gather_craft-01-B A30 dig took 34s). The dig now waits for her to land.
import { describe, it, expect, vi } from 'vitest'
import { Vec3 } from 'vec3'

vi.mock('./pathfind.js', async (orig) => ({ ...(await orig()), goTo: vi.fn(async () => 'reached') }))
vi.mock('./toolSelect.js', async (orig) => ({
  ...(await orig()),
  equipBestTool: vi.fn(async () => ({ ms: 500, harvest: true })),
}))

const { digAction, landBeforeDig } = await import('./dig.js')

function makeBot({ onGround, feet = 'air' }) {
  const bot = {
    entity: { position: new Vec3(0.5, 65, 0.5), onGround },
    entities: {},
    blockAt: (p) => {
      if (p.x === 2 && p.y === 64 && p.z === 0) return { name: bot._mined ? 'air' : 'iron_ore', position: new Vec3(p.x, p.y, p.z) }
      if (p.x === 0 && p.y === 65 && p.z === 0) return { name: feet, position: new Vec3(p.x, p.y, p.z) }
      return { name: p.y < 64 ? 'stone' : 'air', position: new Vec3(p.x, p.y, p.z) }
    },
    targetDigBlock: null,
    stopDigging: vi.fn(),
    canDigBlock: () => true,
    inventory: { items: () => [] },
    _mined: false,
  }
  bot.dig = vi.fn(async () => { bot._digStartedOnGround = bot.entity.onGround; bot._mined = true })
  return bot
}

describe('dig waits for her to land (pass 83)', () => {
  it('starts the swing only once she is on the ground', async () => {
    const bot = makeBot({ onGround: false })
    setTimeout(() => { bot.entity.onGround = true }, 200)
    const r = await digAction({ x: 2, y: 64, z: 0 }, bot, { noDropWalk: true })
    expect(r).toMatch(/^dug iron_ore/)
    expect(bot.dig).toHaveBeenCalledTimes(1)
    expect(bot._digStartedOnGround).toBe(true)
  })

  it('does not wait when she already stands, and gives up waiting after the cap', async () => {
    expect(await landBeforeDig(makeBot({ onGround: true }), undefined)).toBe('skip')
    const t0 = Date.now()
    expect(await landBeforeDig(makeBot({ onGround: false }), undefined, 150)).toBe('timeout')
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  it('does not wait in water or on a ladder, where she never lands', async () => {
    expect(await landBeforeDig(makeBot({ onGround: false, feet: 'water' }), undefined)).toBe('skip')
    expect(await landBeforeDig(makeBot({ onGround: false, feet: 'ladder' }), undefined)).toBe('skip')
  })

  it('stops waiting on abort', async () => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 50)
    expect(await landBeforeDig(makeBot({ onGround: false }), ac.signal)).toBe('aborted')
  })
})
