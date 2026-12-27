import { describe, it, expect } from 'vitest'
import { resample, stuckStretches, falls, climb, blockWork, wilson, signTest } from './score.mjs'
import { diffBox, indexIn, sizeOf } from './worldMap.mjs'
import { putBack, stateText } from './restore.mjs'
import { createRequire } from 'node:module'

const line = (n, at) => Array.from({ length: n }, (_, i) => ({ t: i * 250, wants: true, ...at(i) }))

describe('stuckStretches', () => {
  it('standing 12 s on the way is one stretch of 12 s', () => {
    const r = stuckStretches(line(49, () => ({ x: 0, y: 64, z: 0 })))
    expect(r).toHaveLength(1)
    expect(r[0].to - r[0].from).toBe(12000)
  })
  it('9 s is not', () => expect(stuckStretches(line(37, () => ({ x: 0, y: 64, z: 0 })))).toHaveLength(0))
  it('walking is not', () => expect(stuckStretches(line(120, (i) => ({ x: i, y: 64, z: 0 })))).toHaveLength(0))
  it('a climb of 1 block every 5 s is stuck, 2 blocks a second is not', () => {
    expect(stuckStretches(line(120, (i) => ({ x: 0, y: 50 + Math.floor(i / 20), z: 0 })))).toHaveLength(1)
    expect(stuckStretches(line(40, (i) => ({ x: 0, y: 50 + i / 2, z: 0 })))).toHaveLength(0)
  })
  it('standing next to the goal is not stuck, and breaks a stretch', () => {
    expect(stuckStretches(line(60, () => ({ x: 0, y: 64, z: 0, wants: false })))).toHaveLength(0)
    expect(stuckStretches(line(60, (i) => ({ x: 0, y: 64, z: 0, wants: i !== 30 })))).toHaveLength(0)
  })
  it('jumping back and forth inside 2 blocks is stuck', () => {
    expect(stuckStretches(line(60, (i) => ({ x: i % 2, y: 64 + (i % 3) / 3, z: 0 })))).toHaveLength(1)
  })
})

describe('the rest', () => {
  it('resample holds the last state', () => {
    expect(resample([{ t: 0, x: 1 }, { t: 600, x: 2 }], 0, 1000).map((r) => r.x)).toEqual([1, 1, 1, 2, 2])
  })
  it('falls counts a 5 block drop once and steps down not at all', () => {
    expect(falls([70, 70, 68, 65, 65, 65].map((y) => ({ y })))).toBe(1)
    expect(falls([70, 69, 69, 68, 68, 67, 67, 66, 66].map((y) => ({ y })))).toBe(0)
  })
  it('climb speed to the rim, and what was gained when she never got out', () => {
    expect(climb(line(41, (i) => ({ y: 60 + i / 4 })), 70)).toMatchObject({ out: true, s: 9.75, blocks: 10 })
    expect(climb(line(41, (i) => ({ y: 60 + Math.min(2, i) })), 70)).toMatchObject({ out: false, blocks: 2, perS: 0.2 })
  })
  it('blockWork: litter above ground, junk pillar, the player\'s blocks', () => {
    const w = blockWork([
      { x: 0, y: 71, z: 0, from: 'air', to: 'dirt' }, { x: 0, y: 72, z: 0, from: 'air', to: 'cobblestone' },
      { x: 1, y: 65, z: 0, from: 'water', to: 'cobblestone' }, { x: 2, y: 70, z: 0, from: 'oak_planks', to: 'air' },
      { x: 3, y: 70, z: 0, from: 'air', to: 'water' }, { x: 4, y: 70, z: 0, from: 'grass_block', to: 'dirt' },
    ], { groundY: () => 70, owned: new Set(['2,70,0']) })
    expect(w).toEqual({ broken: 1, placed: 3, litter: 2, pillars: 1, ownedHurt: 1 })
  })
  it('ranges and the paired test', () => {
    const [lo, hi] = wilson(8, 20)
    expect(lo).toBeCloseTo(0.219, 2); expect(hi).toBeCloseTo(0.613, 2)
    expect(signTest(0, 6)).toBeCloseTo(0.03125, 5)
    expect(signTest(3, 3)).toBe(1)
  })
  it('one changed cell in a box is found', () => {
    const b = { x0: -2, x1: 2, y0: 60, y1: 62, z0: 5, z1: 7 }, a = new Uint16Array(sizeOf(b)), c = a.slice()
    c[indexIn(b, 1, 61, 6)] = 9
    const at = (s) => (x, y, z) => s[indexIn(b, x, y, z)]
    expect(diffBox(b, at(a), at(c))).toEqual([{ x: 1, y: 61, z: 6, from: 0, to: 9 }])
  })
})

describe('putting the ground back', () => {
  const reg = createRequire(import.meta.url)('prismarine-registry')('1.21.11')
  it('names a state with its properties', () => {
    const b = reg.blocksByName.oak_door, text = stateText(reg)
    expect(text(reg.blocksByName.stone.defaultState)).toBe('stone')
for (const part of [/^oak_door\[/, /facing=\w+/, /half=(upper|lower)/, /\]$/]) expect(text(b.minStateId)).toMatch(part)
    expect(text(reg.blocksByName.grass_block.defaultState)).toBe('grass_block[snowy=false]')
  })
  it('one fill for each run of the same block', () => {
    const c = (x, y, z, from) => ({ x, y, z, from })
    expect(putBack([c(2, 60, 0, 'a'), c(1, 60, 0, 'a'), c(3, 60, 0, 'b'), c(5, 60, 0, 'b'), c(1, 61, 0, 'a')], (s) => s)).toEqual([
      'fill 1 60 0 2 60 0 a strict', 'fill 3 60 0 3 60 0 b strict', 'fill 5 60 0 5 60 0 b strict', 'fill 1 61 0 1 61 0 a strict'])
  })
})
