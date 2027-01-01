// The game's message about an advancement (T904): the quest book's proof. The
// companion is told nothing of it. The shapes are what a real server sends; the whole way
// from the server is in scripts/quest-deeds-live.vitest.ts.
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startChat } from '../behaviors/chat.js'
import { parseAdvancement } from './advancements.js'
import { SETTLE_MS, watchDeeds } from './deeds.js'

/** As mineflayer hands it over: the raw component is in `json`. */
const msg = (json, shown) => ({ json, translate: json.translate, with: [null, { toString: () => shown }] })
const person = (name) => ({ insertion: name, text: name, hoverEvent: { action: 'show_entity' } })
const title = (key) => ({ color: 'green', translate: 'chat.square_brackets', with: [{ translate: `advancements.${key}.title` }] })
const made = (who, key, kind = 'task', shown = '[Diamonds!]') => msg({ translate: `chat.type.advancement.${kind}`, with: [person(who), title(key)] }, shown)

describe('parseAdvancement', () => {
  it('reads who and what from the codes, in any language', () => {
    expect(parseAdvancement(made('Kai', 'story.mine_diamond', 'task', '[Diamanten!]'))).toEqual({ who: 'Kai', code: 'story.mine_diamond', deed: 'diamond' })
    expect(parseAdvancement(made('Kai', 'end.kill_dragon', 'goal')).deed).toBe('dragon')
    expect(parseAdvancement(made('Kai', 'end.elytra', 'goal')).deed).toBe('wings')
    expect(parseAdvancement(made('Kai', 'story.enter_the_end')).deed).toBe('end')
    expect(parseAdvancement(made('Kai', 'end.root')).deed).toBe(null)
  })
  it('reads the achievements of before 1.12', () => {
    const m = msg({ translate: 'chat.type.achievement', with: [{ insertion: 'Kai', clickEvent: { value: '/msg Kai ' }, text: 'Kai' }, { translate: 'chat.square_brackets', with: [{ translate: 'achievement.diamonds' }] }] }, '[DIAMONDS!]')
    expect(parseAdvancement(m)).toMatchObject({ who: 'Kai', deed: 'diamond' })
  })
  it('finds the login behind a team or a rank', () => {
    const m = msg({ translate: 'chat.type.advancement.task', with: [{ text: '', extra: [{ text: '[Admin] ' }, { text: 'Kai' }] }, title('story.iron_tools')] }, '[x]')
    expect(parseAdvancement(m, { Kai: {} })).toMatchObject({ who: 'Kai', deed: 'iron_pick' })
    expect(parseAdvancement(m, {})).toBe(null)
  })
  it('takes no words for it', () => {
    expect(parseAdvancement(msg({ translate: 'chat.type.text', with: [person('Kai'), { text: 'Kai has made the advancement [Diamonds!]' }] }, 'x'))).toBe(null)
    expect(parseAdvancement(msg({ text: 'Kai has made the advancement [Diamonds!]' }, 'x'))).toBe(null)
    expect(parseAdvancement(null)).toBe(null)
    expect(parseAdvancement(undefined)).toBe(null)
  })
})

function world(players = ['Kai'], extra = {}) {
  const bot = new EventEmitter()
  bot.username = 'Sui'
  bot.entity = { id: 1, position: { x: 0, y: 64, z: 0, distanceTo: () => 5 } }
  bot.players = Object.fromEntries(['Sui', ...players].map((n) => [n, { username: n, gamemode: 0 }]))
  const config = { player_username: 'Kai', player_display_name: 'Kailee', _seiCompanions: ['Marv'], ...extra }
  return { bot, config }
}
const say = (bot, m, position = 'system') => {
  bot.emit('messagestr', 'Kai has made the advancement [Diamonds!]', position, m)
  bot.emit('chat', 'Kai', 'has made the advancement [Diamonds!]')
}

describe('what the companion is told', () => {
  const require = createRequire(import.meta.url)
  const plugin = require('mineflayer/lib/plugins/chat.js')
  const registry = require('prismarine-registry')('1.21.1')
  const ChatMessage = require('prismarine-chat')(registry)
  /** With Mineflayer's own chat patterns, which are what made something of such a line before. */
  const heard = () => {
    const { bot, config } = world()
    const events = []
    bot.registry = registry
    bot.supportFeature = () => false
    bot._client = new EventEmitter()
    plugin(bot, {})
    bot.on('sei:chat_received', (e) => events.push(e))
    startChat(bot, config, null)
    const line = (json) => {
      const m = new ChatMessage(json)
      bot.emit('message', m, 'system', null)
      bot.emit('messagestr', m.toString(), 'system', m, null)
    }
    return { events, line }
  }
  const json = (who, key, kind = 'task') => ({ translate: `chat.type.advancement.${kind}`, with: [person(who), title(key)] })
  it('is nothing about an advancement, as before the quest book (T904 review)', () => {
    const { events, line } = heard()
    for (const who of ['Kai', 'Sui', 'Marv', 'Tom']) line(json(who, 'story.mine_diamond'))
    line(json('Kai', 'end.kill_dragon', 'goal'))
    expect(events).toEqual([])
  })
  it('still is a line of chat and a command', () => {
    const { events, line } = heard()
    line({ text: '<Kai> hello' })
    expect(events).toHaveLength(1)
    line({ text: '', extra: [{ text: '<Kai> ' }, { translate: 'commands.time.set', with: ['1000'] }], translate: 'commands.time.set', with: ['1000'] })
    expect(JSON.stringify(events)).not.toMatch(/advancement/)
  })
})

describe('what the quest book is told', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const watched = (o = world()) => {
    const posts = []
    watchDeeds(o.bot, o.config, (p) => posts.push(p))
    return { bot: o.bot, posts }
  }
  it('is who did it and who else is there, never a companion', () => {
    const { bot, posts } = watched(world(['Kai', 'Tom', 'Marv']))
    for (const who of ['Kai', 'Sui', 'Marv', 'Gone']) say(bot, made(who, 'story.mine_diamond'))
    say(bot, made('Kai', 'story.mine_diamond'))
    say(bot, made('Kai', 'story.root'))
    expect(posts).toEqual([{ type: 'deed', game: 'minecraft', deed: 'diamond', by: 'Kai', people: ['Kai', 'Tom'], how: 'said', since: Date.now(), joined: true }])
  })
  it('is not what a player typed', () => {
    const { bot, posts } = watched()
    say(bot, made('Kai', 'story.mine_diamond'), 'chat')
    expect(posts).toEqual([])
  })
  it('sees a diamond picked up, unless somebody threw it', () => {
    const { bot, posts } = watched()
    const item = (id, name = 'diamond') => ({ id, name: 'item', getDroppedItem: () => ({ name, count: 1 }) })
    const kai = { id: 2, username: 'Kai' }
    // From his own hands, 1.3 above where he stands.
    bot.players.Kai.entity = { position: { x: 5, y: 64, z: 5 } }
    bot.emit('entitySpawn', { id: 8, name: 'Item', position: { x: 5.1, y: 65.32, z: 5 } })
    bot.emit('playerCollect', kai, item(8))
    bot.emit('playerCollect', kai, item(9, 'dirt'))
    // Her own, from her hands.
    bot.emit('entitySpawn', { id: 7, name: 'item', position: { x: 0.1, y: 65.3, z: 0 } })
    bot.emit('playerCollect', kai, item(7))
    bot.emit('playerCollect', { id: 1, username: 'Sui' }, item(5))
    expect(posts).toEqual([])
    bot.registry = { items: { 264: { name: 'diamond' } } }
    bot.emit('playerCollect', kai, { id: 6, name: 'Item', metadata: [0, 0, '', null, { blockId: 264, itemCount: 1 }] }) // up to 1.10
    bot.emit('playerCollect', kai, item(4))
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ deed: 'diamond', by: 'Kai', how: 'seen' })
  })
  it('sees an iron pickaxe and wings, and says when the game was in creative', () => {
    const { bot, posts } = watched()
    bot.players.Kai.gamemode = 1
    bot.emit('entityEquip', { username: 'Kai', heldItem: { name: 'iron_pickaxe' }, equipment: [{ name: 'iron_pickaxe' }] })
    bot.players.Kai.gamemode = 0
    bot.emit('entityEquip', { username: 'Kai', equipment: [{ name: 'elytra' }] })
    bot.emit('entityEquip', { username: 'Kai', equipment: [null, null, null, null, { name: 'elytra' }] })
    expect(posts.map((p) => [p.deed, p.creative ?? false])).toEqual([['iron_pick', true], ['wings', false]])
  })
  it('notes who was alone here once the others had time to show up', () => {
    const { bot, posts } = watched(world([]))
    bot.players.Kai = { username: 'Kai' }
    bot.emit('playerJoined', bot.players.Kai)
    vi.advanceTimersByTime(SETTLE_MS - 1)
    bot.players.Tom = { username: 'Tom' }
    bot.emit('playerJoined', bot.players.Tom)
    vi.advanceTimersByTime(SETTLE_MS + 1)
    expect(posts).toEqual([])
    delete bot.players.Tom
    bot.emit('playerLeft', {})
    vi.advanceTimersByTime(SETTLE_MS + 1)
    // Since she came, not since somebody left.
    expect(posts).toEqual([{ type: 'deed', game: 'minecraft', deed: 'alone', by: 'Kai', since: Date.now() - 2 * SETTLE_MS - 1 }])
  })
})
