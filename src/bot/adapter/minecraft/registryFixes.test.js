// 261214 (pass 84): ore and obsidian dig time. minecraft-data (1.20.5+) gives
// blocks that need a stone pickaxe or better the material
// `incorrect_for_wooden_tool`, whose speed table has no stone/iron/diamond
// pickaxe, so prismarine-block's digTime treated every such pickaxe as no
// tool: iron_ore took 4550 ms with a stone pickaxe (vanilla 1150 ms; neutral
// QA 12-14 measured 4.3-4.4 s in game).
import { describe, it, expect } from 'vitest'
import mcDataLib from 'minecraft-data'
import prismarineRegistry from 'prismarine-registry'
import prismarineBlock from 'prismarine-block'
import { fixToolMaterials } from './registryFixes.js'

const digMs = (reg, block, tool, { inWater = false, notOnGround = false } = {}) => {
  const Block = prismarineBlock(reg)
  const b = Block.fromStateId(reg.blocksByName[block].defaultState, 0)
  return b.digTime(tool ? reg.itemsByName[tool].id : null, false, inWater, notOnGround, [], {})
}
// Vanilla: ticks = ceil(1 / (speed / hardness / (correct ? 30 : 100))), 50 ms each.
const vanillaMs = (hardness, speed, correct) => Math.ceil(1 / (speed / hardness / (correct ? 30 : 100))) * 50

describe('tier-tag materials read the pickaxe row (pass 84)', () => {
  it('1.21.11: ores and obsidian dig at vanilla pickaxe speed', () => {
    const reg = prismarineRegistry('1.21.11')
    expect(digMs(reg, 'iron_ore', 'stone_pickaxe')).toBe(4550) // the bug
    const r = fixToolMaterials(reg, mcDataLib)
    expect(r.tierRows).toBe(1)
    expect(digMs(reg, 'iron_ore', 'stone_pickaxe')).toBe(vanillaMs(3, 4, true))
    expect(digMs(reg, 'iron_ore', 'stone_pickaxe')).toBe(1150)
    expect(digMs(reg, 'iron_ore', 'iron_pickaxe')).toBe(vanillaMs(3, 6, true))
    expect(digMs(reg, 'deepslate_iron_ore', 'stone_pickaxe')).toBe(vanillaMs(4.5, 4, true))
    expect(digMs(reg, 'diamond_ore', 'iron_pickaxe')).toBe(vanillaMs(3, 6, true))
    expect(digMs(reg, 'obsidian', 'diamond_pickaxe')).toBe(vanillaMs(50, 8, true))
    expect(digMs(reg, 'iron_ore', 'copper_pickaxe')).toBe(vanillaMs(3, 5, true))
    // A wrong-tier pickaxe keeps its speed but gets no drop (/100), as in game.
    expect(digMs(reg, 'iron_ore', 'wooden_pickaxe')).toBe(vanillaMs(3, 2, false))
    expect(digMs(reg, 'diamond_ore', 'stone_pickaxe')).toBe(vanillaMs(3, 4, false))
    // No pickaxe: hand speed, no drop. A shovel is no help either.
    expect(digMs(reg, 'iron_ore', null)).toBe(vanillaMs(3, 1, false))
    expect(digMs(reg, 'iron_ore', 'iron_shovel')).toBe(vanillaMs(3, 1, false))
    // Under water: five times slower, 5.65 s (was 22.75 s).
    expect(digMs(reg, 'iron_ore', 'stone_pickaxe', { inWater: true })).toBe(vanillaMs(3, 4 / 5, true))
  })

  it('leaves blocks outside the tier tag as they were', () => {
    const reg = prismarineRegistry('1.21.11')
    const before = ['stone', 'coal_ore', 'oak_log', 'dirt', 'furnace'].map((b) => [digMs(reg, b, 'stone_pickaxe'), digMs(reg, b, 'stone_axe'), digMs(reg, b, 'stone_shovel'), digMs(reg, b, null)])
    fixToolMaterials(reg, mcDataLib)
    const after = ['stone', 'coal_ore', 'oak_log', 'dirt', 'furnace'].map((b) => [digMs(reg, b, 'stone_pickaxe'), digMs(reg, b, 'stone_axe'), digMs(reg, b, 'stone_shovel'), digMs(reg, b, null)])
    expect(after).toEqual(before)
    expect(digMs(reg, 'coal_ore', 'stone_pickaxe')).toBe(1150)
  })

  it('every version with the tier material gets it; 1.20.4 (no tier material) is untouched', () => {
    for (const v of ['1.20.6', '1.21.1', '1.21.4', '26.1', '26.3', '26.4', '26.4.1']) {
      const reg = prismarineRegistry(v)
      fixToolMaterials(reg, mcDataLib)
      expect(digMs(reg, 'iron_ore', 'stone_pickaxe'), v).toBe(1150)
    }
    const old = prismarineRegistry('1.20.4')
    expect(fixToolMaterials(old, mcDataLib).tierRows).toBe(0)
    expect(digMs(old, 'iron_ore', 'stone_pickaxe')).toBe(1150)
  })

  it('does not touch the shared minecraft-data JSON', () => {
    fixToolMaterials(prismarineRegistry('1.21.11'), mcDataLib)
    expect(digMs(prismarineRegistry('1.21.11'), 'iron_ore', 'stone_pickaxe')).toBe(4550)
  })
})
