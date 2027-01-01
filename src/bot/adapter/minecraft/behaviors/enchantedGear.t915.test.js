// T915: on Minecraft 1.20.5+ an enchanted armor piece in her bag ended the bot
// process 500 ms after every spawn. prismarine-item handed out the raw
// component ({ enchantments: [{ id, level }] }) where every reader expects
// [{ name, lvl }], and the armor check threw inside a timer.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import mcDataLib from 'minecraft-data'
import prismarineRegistry from 'prismarine-registry'
import prismarineItem from 'prismarine-item'
import prismarineBlock from 'prismarine-block'
import mineflayerDigging from 'mineflayer/lib/plugins/digging.js'
import { armorUpgrades, startAutoArmor } from './armor.js'
import { chooseDigTool } from './toolSelect.js'
import { fixToolMaterials } from '../registryFixes.js'

const SLOT = { head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 }
const VERSIONS = ['1.20.6', '1.21.1', '1.21.11', '26.1', '26.3']

/** An item as the server sends it: components off the wire, through fromNotch. */
function serverItem(registry, name, enchants = {}) {
  const Item = prismarineItem(registry)
  const list = Object.entries(enchants).map(([n, level]) => ({ id: registry.enchantmentsByName[n].id, level }))
  return Item.fromNotch({
    itemCount: 1,
    itemId: registry.itemsByName[name].id,
    addedComponentCount: list.length ? 1 : 0,
    removedComponentCount: 0,
    components: list.length ? [{ type: 'enchantments', data: { enchantments: list } }] : [],
    removeComponents: [],
  })
}

function fakeBot(registry, bag = [], worn = {}) {
  const inventory = new EventEmitter()
  inventory.slots = new Array(46).fill(null)
  bag.forEach((it, i) => { inventory.slots[9 + i] = it })
  for (const [dest, it] of Object.entries(worn)) inventory.slots[SLOT[dest]] = it
  inventory.items = () => inventory.slots.slice(9, 45).filter(Boolean)
  const bot = new EventEmitter()
  return Object.assign(bot, {
    registry,
    supportFeature: registry.supportFeature,
    inventory,
    heldItem: null,
    game: { gameMode: 'survival' },
    entity: { onGround: true, effects: {}, eyeHeight: 1.62, position: new Vec3(0, 64, 0) },
    blockAt: () => null,
    getEquipmentDestSlot: (d) => SLOT[d],
    equip: vi.fn(async (item, dest) => {
      const from = inventory.slots.indexOf(item)
      const prev = inventory.slots[SLOT[dest]]
      inventory.slots[SLOT[dest]] = item
      inventory.slots[from] = prev
    }),
  })
}

afterEach(() => { vi.useRealTimers() })

describe.each(VERSIONS)('enchanted gear on %s', (version) => {
  const registry = prismarineRegistry(version)
  fixToolMaterials(registry, mcDataLib) // as connect.js does at the spawn
  const Block = prismarineBlock(registry)
  const stone = () => Block.fromStateId(registry.blocksByName.stone.defaultState, 0)

  it('puts on an enchanted chestplate 500 ms after the spawn instead of throwing', async () => {
    vi.useFakeTimers()
    const bot = fakeBot(registry, [serverItem(registry, 'iron_chestplate', { protection: 2 })])
    const stop = startAutoArmor(bot)
    await vi.advanceTimersByTimeAsync(600)
    stop()
    expect(bot.inventory.slots[SLOT.torso]?.name).toBe('iron_chestplate')
  })

  it('still leaves a piece with Curse of Binding in the bag', () => {
    const bot = fakeBot(registry, [
      serverItem(registry, 'diamond_chestplate', { protection: 4, binding_curse: 1 }),
      serverItem(registry, 'iron_chestplate', { unbreaking: 1 }),
    ])
    expect(armorUpgrades(bot).map((u) => u.item.name)).toEqual(['iron_chestplate'])
  })

  it('can pick a dig tool with enchanted things in the bag and on her head', () => {
    const plain = serverItem(registry, 'iron_pickaxe')
    const fast = serverItem(registry, 'iron_pickaxe', { efficiency: 5 })
    const bot = fakeBot(registry, [serverItem(registry, 'iron_sword', { sharpness: 1 }), plain, fast], {
      head: serverItem(registry, 'iron_helmet', { aqua_affinity: 1 }),
    })
    const best = chooseDigTool(bot, stone())
    expect(best.item).toBe(fast)
    expect(best.harvest).toBe(true)
  })

  it('mineflayer can time a dig with an enchanted pickaxe in hand', () => {
    const bot = fakeBot(registry, [])
    mineflayerDigging(bot)
    bot.heldItem = serverItem(registry, 'iron_pickaxe')
    const plainMs = bot.digTime(stone())
    bot.heldItem = serverItem(registry, 'iron_pickaxe', { efficiency: 5 })
    bot.inventory.slots[SLOT.head] = serverItem(registry, 'iron_helmet', { protection: 1 })
    const fastMs = bot.digTime(stone())
    expect(plainMs).toBe(400)
    expect(fastMs).toBeLessThan(plainMs)
  })
})

describe('the armor check and a broken item', () => {
  it('logs and goes on when reading an item throws; the next gain is checked again', async () => {
    vi.useFakeTimers()
    const registry = prismarineRegistry('26.1')
    const bad = { name: 'iron_helmet', count: 1, get enchants() { throw new Error('odd item') } }
    const bot = fakeBot(registry, [bad])
    const warn = vi.fn()
    const stop = startAutoArmor(bot, { logger: { warn } })
    await vi.advanceTimersByTimeAsync(600)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toMatch(/armor check failed/)
    bot.inventory.slots[9] = serverItem(registry, 'iron_helmet')
    bot.inventory.slots[10] = serverItem(registry, 'iron_boots')
    bot.inventory.emit('updateSlot', 10)
    await vi.advanceTimersByTimeAsync(600)
    stop()
    expect(bot.inventory.slots[SLOT.feet]?.name).toBe('iron_boots')
  })
})
