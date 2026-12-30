/**
 * A tool put into her hand right after a crafting table closed could vanish on
 * our side (T859, seen live on 26.3 and 26.4): she then dug stone at hand speed
 * and gave up. mineflayer kept ONE window state number for all windows, while
 * the server counts per window (patches/mineflayer+4.38.0.patch, inventory.js).
 * The fake server below answers clicks the way the vanilla one does.
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

const require = createRequire(import.meta.url)
const injectInventory = require('mineflayer/lib/plugins/inventory')
const injectSimple = require('mineflayer/lib/plugins/simple_inventory')
const loadRegistry = require('prismarine-registry')
const loadItem = require('prismarine-item')

const BAG = 11
const HAND = 36

function world(version, serverState) {
  const registry = loadRegistry(version)
  const Item = loadItem(registry)
  const pickaxe = new Item(registry.itemsByName.wooden_pickaxe.id, 1)
  const bot = Object.assign(new EventEmitter(), {
    version, registry, supportFeature: registry.supportFeature, game: {}, entity: {}, _client: new EventEmitter(),
  })
  const sent = []
  // The server's own inventory window: slots, cursor, and its state number.
  const slots = new Array(46).fill(null)
  slots[BAG] = pickaxe
  let cursor = null
  let state = serverState
  const content = () => ({
    windowId: 0, stateId: state, items: slots.map((i) => Item.toNotch(i)), carriedItem: Item.toNotch(cursor),
  })
  bot._client.write = (name, p) => {
    if (name !== 'window_click') return
    sent.push(p.stateId)
    ;[slots[p.slot], cursor] = [cursor, slots[p.slot]]
    if (p.stateId === state) return // it takes our word for the rest
    state++
    const answer = content()
    setTimeout(() => bot._client.emit('window_items', answer), 5)
  }
  injectInventory(bot, {})
  injectSimple(bot, {})
  bot._client.emit('held_item_slot', { slot: 1, slotId: 1 })
  bot._client.emit('window_items', content())
  return { bot, sent, serverHand: () => slots[HAND]?.name, content }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

describe('a tool equipped right after a table closed stays in her hand', () => {
  for (const version of ['1.17.1', '1.20.6', '1.21.1', '26.3', '26.4', '26.4.1']) {
    it(version, async () => {
      const { bot, serverHand, content } = world(version, 16)
      // The table's last answer carries the TABLE's number, one ahead of the inventory's.
      bot._client.emit('set_slot', { windowId: 2, stateId: 17, slot: 0, item: content().items[0] })
      await bot.equip(bot.inventory.slots[BAG], 'hand')
      await wait(30)
      expect(serverHand()).toBe('wooden_pickaxe')
      expect(bot.heldItem?.name).toBe('wooden_pickaxe')
    }, 30_000)
  }

  it("uses the inventory's own number when that one came last", async () => {
    const { bot, sent } = world('26.4', 16)
    await bot.equip(bot.inventory.slots[BAG], 'hand')
    expect(sent).toEqual([16, 16])
    expect(bot.heldItem?.name).toBe('wooden_pickaxe')
  })
})
