import { describe, it, expect } from 'vitest'
import { weaponFacts } from './danger.js'

const item = (prefab, qty = 1, flags = []) => ({ guid: Math.random(), prefab, qty, flags })

describe('weaponFacts (T767)', () => {
  it('null without a self block', () => {
    expect(weaponFacts(null)).toBeNull()
    expect(weaponFacts({ self: null })).toBeNull()
  })
  it('a weapon anywhere she carries it counts as armed', () => {
    expect(weaponFacts({ self: { inv: [item('spear', 1, ['equip', 'weapon'])], equip: {} } })).toEqual({ armed: true, axeMakings: false })
    expect(weaponFacts({ self: { inv: [], pack: [], equip: { hands: item('axe', 1, ['equip', 'tool', 'weapon']) } } })).toEqual({ armed: true, axeMakings: false })
  })
  it('unarmed with a twig and a flint (bag or backpack) has the axe makings', () => {
    expect(weaponFacts({ self: { inv: [item('twigs', 3)], pack: [item('flint', 1)], equip: {} } })).toEqual({ armed: false, axeMakings: true })
    expect(weaponFacts({ self: { inv: [item('twigs', 3)], equip: {} } })).toEqual({ armed: false, axeMakings: false })
  })
})

describe('lightFacts (T767)', () => {
  it('a carried or worn light, torch makings, or what is short', async () => {
    const { lightFacts } = await import('./danger.js')
    expect(lightFacts({ self: { inv: [item('torch')], equip: {} } })).toMatchObject({ hasLight: true })
    expect(lightFacts({ self: { inv: [], equip: { head: item('minerhat') } } })).toMatchObject({ hasLight: true })
    expect(lightFacts({ self: { inv: [item('cutgrass', 3), item('twigs', 2)], equip: {} } })).toEqual({ hasLight: false, torchMakings: true, needGrass: 0, needTwigs: 0 })
    expect(lightFacts({ self: { inv: [item('twigs', 1)], equip: {} } })).toEqual({ hasLight: false, torchMakings: false, needGrass: 2, needTwigs: 1 })
    expect(lightFacts(null)).toBeNull()
  })
})
