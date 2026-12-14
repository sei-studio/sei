// 261214 (quality pass 83): the weapon line follows the dropped weapon when it
// moves. 12-13 compare combat_night-02-B: she died on the bank at 163,64,-14,
// her sword fell into the river and drifted to 154,53,-5 and then 152,62,-3,
// while the line kept saying @163,64,-14. She walked to the death spot, pickup
// found nothing in range, and she went back to the same spot four times.
import { describe, it, expect } from 'vitest'
import { noteLostWeapon, lostWeaponLine, lostWeaponDrop } from './weaponSelect.js'

const bot = (pos, entities = {}) => ({ entity: { position: pos }, entities, inventory: { items: () => [] } })
const drop = (id, name, x, y, z) => ({ id, name: 'item', position: { x, y, z }, getDroppedItem: () => ({ name, count: 1 }) })

describe('lostWeaponLine with a drop that moved (pass 83)', () => {
  it('says where the weapon lies now and how far that is', () => {
    const b = bot({ x: 176.5, y: 65, z: 0.5 }, { 7: drop(7, 'stone_sword', 154.3, 53.1, -4.6) })
    noteLostWeapon(b, [{ item: 'stone_sword', n: 1 }], 0, { x: 163, y: 64, z: -14 })
    const d = lostWeaponDrop(b, 30_000)
    expect(d.pos).toEqual({ x: 154, y: 53, z: -5 })
    expect(d.diedAt).toEqual({ x: 163, y: 64, z: -14 })
    expect(d.dist).toBe(Math.round(Math.hypot(176.5 - 154, 65 - 53, 0.5 + 5)))
    const line = lostWeaponLine(b, 30_000)
    expect(line).toContain('dropped where you died @163,64,-14 and has moved since')
    expect(line).toContain(`It lies at @154,53,-5 now (${d.dist} blocks from you), for about 5 more minutes.`)
    expect(line).not.toContain('—')
  })

  it('keeps the death spot when the drop is still there or out of sight', () => {
    const near = bot({ x: 0, y: 64, z: 0 }, { 7: drop(7, 'stone_sword', 12.4, 64, 5.6) })
    noteLostWeapon(near, [{ item: 'stone_sword', n: 1 }], 0, { x: 12, y: 64, z: 5 })
    expect(lostWeaponLine(near, 30_000)).toBe('weapon: none. Your stone_sword is on the ground where you died @12,64,5 (13 blocks from you) for about 5 more minutes. pickup with item "stone_sword" and maxDistance 32 walks onto it; if it is farther than that, goTo the spot first.')
    const unseen = bot({ x: 0, y: 64, z: 0 })
    noteLostWeapon(unseen, [{ item: 'stone_sword', n: 1 }], 0, { x: 12, y: 64, z: 5 })
    expect(lostWeaponDrop(unseen, 30_000).pos).toEqual({ x: 12, y: 64, z: 5 })
  })

  it('takes the copy nearest her death spot, not another sword or another item', () => {
    const b = bot({ x: 0, y: 64, z: 0 }, {
      1: drop(1, 'stone_sword', 1, 64, 1), // the player's, by her
      2: drop(2, 'bread', 20, 64, 5),
      3: drop(3, 'stone_sword', 18.2, 63, 9.9),
    })
    noteLostWeapon(b, [{ item: 'stone_sword', n: 1 }], 0, { x: 12, y: 64, z: 5 })
    expect(lostWeaponDrop(b, 30_000).pos).toEqual({ x: 18, y: 63, z: 9 })
  })
})
