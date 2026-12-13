// 261213 (quality pass 82): a furnace in view says whether it is lit, and the
// "what you left in the furnace" line calls input cooking only while it burns.
// pass81 combat_night-01 B: "stay close while the furnace cooks" said next to
// a furnace she had just placed with nothing in it.
import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { cookerLit, cookerTag } from './furnaceState.js'
import { furnaceLine } from './progression.js'

const require = createRequire(import.meta.url)
const Block = require('prismarine-block')('1.21.4')
const mcData = require('minecraft-data')('1.21.4')

/** A real prismarine block for `name` with the given lit state. */
function cooker(name, lit) {
  const def = mcData.blocksByName[name]
  for (let s = def.minStateId; s <= def.maxStateId; s++) {
    const b = Block.fromStateId(s, 0)
    if (b.getProperties().lit === lit) return b
  }
  throw new Error('no state')
}

const botWith = (block) => ({ blockAt: () => block })

describe('cookerLit / cookerTag', () => {
  it('reads lit from the furnace block state', () => {
    expect(cookerLit(botWith(cooker('furnace', false)), { x: 1, y: 2, z: 3 })).toBe(false)
    expect(cookerLit(botWith(cooker('furnace', true)), [1, 2, 3])).toBe(true)
    expect(cookerLit(botWith(cooker('blast_furnace', true)), [1, 2, 3])).toBe(true)
    expect(cookerLit(botWith(cooker('smoker', false)), [1, 2, 3])).toBe(false)
  })

  it('knows nothing about a block that is not a furnace, or no block', () => {
    expect(cookerLit(botWith({ name: 'stone', getProperties: () => ({}) }), [0, 0, 0])).toBeNull()
    expect(cookerLit(botWith(null), [0, 0, 0])).toBeNull()
    expect(cookerLit({}, [0, 0, 0])).toBeNull()
    expect(cookerLit(botWith(cooker('furnace', true)), null)).toBeNull()
  })

  it('tags a cold furnace as not cooking and a lit one as burning, nothing else', () => {
    expect(cookerTag(botWith(cooker('furnace', false)), 'furnace', { x: 1, y: 2, z: 3 })).toBe(', not lit: nothing is cooking in it')
    expect(cookerTag(botWith(cooker('furnace', true)), 'furnace', { x: 1, y: 2, z: 3 })).toBe(', lit: fuel is burning in it')
    expect(cookerTag(botWith(cooker('furnace', true)), 'crafting_table', { x: 1, y: 2, z: 3 })).toBe('')
    expect(cookerTag(botWith(null), 'furnace', { x: 1, y: 2, z: 3 })).toBe('')
  })
})

describe('furnaceLine with the live lit state', () => {
  const rec = { pos: [5, 64, 2], input: '3 raw_iron', output: null, t: 0 }
  it('input in an unlit furnace is not cooking', () => {
    expect(furnaceLine(rec, 4000, { lit: false }))
      .toBe('furnace @5,64,2: 3 raw_iron in it but not cooking (the furnace is not lit; it needs fuel) when you checked 4s ago; takeSmelted at the furnace collects what is done')
  })
  it('input in a lit furnace is cooking', () => {
    expect(furnaceLine(rec, 4000, { lit: true })).toContain('3 raw_iron cooking when you checked 4s ago (each item takes about 10s to cook)')
  })
  it('out of sight, a record with no fuel and no flame says not cooking', () => {
    expect(furnaceLine({ ...rec, fuel: null, burning: false }, 4000)).toContain('3 raw_iron in it but not cooking (no fuel)')
    expect(furnaceLine({ ...rec, fuel: null, burning: false }, 4000)).not.toContain('each item takes')
  })
  it('out of sight, fuel in the slot or a flame keeps it cooking', () => {
    expect(furnaceLine({ ...rec, fuel: '1 coal', burning: false }, 4000)).toContain('3 raw_iron cooking')
    expect(furnaceLine({ ...rec, fuel: null, burning: true }, 4000)).toContain('3 raw_iron cooking')
  })
  it('output waiting is reported either way', () => {
    expect(furnaceLine({ pos: [1, 2, 3], input: null, output: '3 iron_ingot', t: 0 }, 5000, { lit: false }))
      .toBe('furnace @1,2,3: 3 iron_ingot done and not taken when you checked 5s ago; takeSmelted at the furnace collects what is done')
  })
})
