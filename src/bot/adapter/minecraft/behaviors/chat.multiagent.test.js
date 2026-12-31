// src/bot/adapter/minecraft/behaviors/chat.multiagent.test.js
//
// 260618 (M1) — multi-agent chat routing. A message aimed only at a sibling
// companion (or a sibling's own chatter) must be RECORDED to history but NOT
// wake this bot: chat.js emits sei:chat_received with suppressInterrupt=true,
// and brain/index.js's onChat records-then-skips on that flag. Here we assert
// the chat.js half: the addressing classification and the suppress flag.

import { describe, it, expect, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { startChat } from './chat.js'

function makeBot(username) {
  const bot = new EventEmitter()
  bot.username = username
  bot.players = {}
  bot.entity = { position: { x: 0, y: 0, z: 0, distanceTo: () => 5 } }
  return bot
}

function capture(bot) {
  const events = []
  bot.on('sei:chat_received', (p) => events.push(p))
  return events
}

describe('chat.js multi-agent addressing', () => {
  let bot, events
  // Sui is this bot; Marv is the sibling companion; Ouen is the human.
  const config = { player_display_name: 'Ouen', _seiCompanions: ['Marv'] }

  beforeEach(() => {
    bot = makeBot('Sui')
    events = capture(bot)
    startChat(bot, config, null)
  })

  it('emits and does NOT suppress when the human addresses this bot', () => {
    bot.emit('chat', 'Ouen', 'sui come here')
    expect(events).toHaveLength(1)
    expect(events[0].suppressInterrupt).toBe(false)
    expect(events[0].addressed).toBe(true)
    expect(events[0].username).toBe('Ouen') // human substituted to display name
  })

  it('emits but SUPPRESSES when the human names only the sibling', () => {
    bot.emit('chat', 'Ouen', 'marv get going')
    expect(events).toHaveLength(1)
    expect(events[0].suppressInterrupt).toBe(true)
    expect(events[0].addressed).toBe(false)
  })

  it('does NOT suppress when both this bot and the sibling are named', () => {
    bot.emit('chat', 'Ouen', 'sui give marv tasks')
    expect(events[0].suppressInterrupt).toBe(false)
    expect(events[0].addressed).toBe(true)
  })

  it('does NOT suppress a general message to no one in particular', () => {
    bot.emit('chat', 'Ouen', "let's build a base")
    expect(events[0].suppressInterrupt).toBe(false)
  })

  it("suppresses a sibling bot's own chatter and keeps its real name", () => {
    bot.emit('chat', 'Marv', 'on it')
    expect(events).toHaveLength(1)
    expect(events[0].suppressInterrupt).toBe(true)
    expect(events[0].playerSpoke).toBe(false)
    expect(events[0].username).toBe('Marv') // NOT rewritten to the human's name
  })

  it('does NOT suppress when a sibling bot addresses THIS bot BY NAME (260619)', () => {
    // The player can delegate task-giving to a teammate ("marv, listen to sui").
    // A sibling's by-name command must wake us, not just land silently in history
    // — otherwise the directed bot sits idle while its teammate keeps asking.
    bot.emit('chat', 'Marv', 'sui, mine that stone with me')
    expect(events).toHaveLength(1)
    expect(events[0].suppressInterrupt).toBe(false) // by-name → wake
    expect(events[0].addressed).toBe(true)
    expect(events[0].playerSpoke).toBe(false) // still a teammate, not the human
    expect(events[0].username).toBe('Marv') // keeps the sibling's real name
  })

  it('matches names on whole words only (no substring false-positives)', () => {
    // "suit" must not count as addressing "Sui"; "marvelous" not as "Marv".
    bot.emit('chat', 'Ouen', 'nice suit, very marvelous')
    expect(events[0].addressed).toBe(false)
    expect(events[0].suppressInterrupt).toBe(false) // sibling not actually named
  })

  it('falls back to single-bot behavior with no roster', () => {
    const solo = makeBot('Sui')
    const soloEvents = capture(solo)
    startChat(solo, { player_display_name: 'Ouen' }, null)
    solo.emit('chat', 'Ouen', 'marv get going')
    expect(soloEvents[0].suppressInterrupt).toBe(false)
  })

  it('accented spellings address the folded login name (261027)', () => {
    // Sofía joins as "Sofia" and Björn as "Bjorn"; players type the accents.
    const sofia = makeBot('Sofia')
    const ev = capture(sofia)
    startChat(sofia, { player_display_name: 'Ouen', _seiCompanions: ['Bjorn'] }, null)
    sofia.emit('chat', 'Ouen', 'sofía come here')
    expect(ev[0].addressed).toBe(true)
    expect(ev[0].suppressInterrupt).toBe(false)
    sofia.emit('chat', 'Ouen', 'björn go mine')
    expect(ev[1].addressed).toBe(false)
    expect(ev[1].suppressInterrupt).toBe(true)
    // A folded letter is still a name character: no false whole-word match.
    sofia.emit('chat', 'Ouen', 'sofiaé')
    expect(ev[2].addressed).toBe(false)
  })
})

// 261231: another person's "bye everyone" carried the player's name, so she
// read it as the player leaving and left with the player still there.
describe('chat.js: another person in the world', () => {
  function join(config, players) {
    const bot = makeBot('Sui')
    bot.players = Object.fromEntries(players.map((n) => [n, { username: n }]))
    const events = capture(bot)
    startChat(bot, config, null)
    return { bot, events }
  }

  it('keeps their own name, and the player keeps theirs', () => {
    const { bot, events } = join({ player_username: 'Alex', player_display_name: 'Alex' }, ['Sui', 'Alex', 'Jonas'])
    bot.emit('chat', 'Jonas', 'bye everyone i gotta go')
    bot.emit('chat', 'Alex', 'bye jonas')
    expect(events.map((e) => [e.username, e.fromOwner])).toEqual([['Jonas', false], ['Alex', true]])
  })

  it('knows the player by the login she met first when that is not their name', () => {
    const { bot, events } = join({ player_username: 'Alex', player_display_name: 'Alex' }, ['Sui', 'blockfan9'])
    bot.emit('chat', 'blockfan9', 'hey')
    bot.players.Jonas = { username: 'Jonas' }
    bot.emit('chat', 'Jonas', 'bye everyone i gotta go')
    bot.emit('chat', 'blockfan9', 'bye jonas')
    expect(events.map((e) => [e.username, e.fromOwner])).toEqual([['Alex', true], ['Jonas', false], ['Alex', true]])
  })

  it('leaves it as it was when nobody can be told to be the player', () => {
    const { bot, events } = join({ player_username: 'Alex', player_display_name: 'Alex' }, ['Sui', 'blockfan9', 'Jonas'])
    bot.emit('chat', 'Jonas', 'hi')
    expect(events[0].username).toBe('Alex')
    expect(events[0].fromOwner).toBeUndefined()
  })

  it('a name the server decorated is not another person', () => {
    const { bot, events } = join({ player_username: 'Alex', player_display_name: 'Alex' }, ['Sui', 'blockfan9'])
    bot.emit('chat', '~blockfan9', 'hi')
    expect(events[0].username).toBe('Alex')
  })
})
