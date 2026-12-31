// Her goodbye (quit_game) and the wait before she is gone (leaving.js), driven
// through the real brain: brain/index.js start(), its queue and the real
// orchestrator, with a scripted model and a fake game. Timers are fake, so
// "20 s of silence" is exact; file access and promises are real.
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { z } from 'zod'

let provider = null
vi.mock('./llm/index.js', async (orig) => ({ ...(await orig()), createLlmProvider: () => provider }))

const { start } = await import('./index.js')
const { LEAVE_GRACE_MS, createLeaving } = await import('./leaving.js')
const { NUDGES } = await import('./promptLibrary.js')

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
// A turn reads her memory files (real time) between fake timers, so time moves
// in steps with real time for the disk in each.
const realTimeout = globalThis.setTimeout
const settle = () => new Promise((r) => realTimeout(r, 12))
const pass = async (ms) => {
  let done = 0
  while (done < ms) {
    const step = Math.min(ms - done, done < 2_000 ? 200 : 2_000)
    await settle()
    await vi.advanceTimersByTimeAsync(step)
    done += step
  }
  await settle()
}

const quit = (farewell = 'cya!', more = {}) => ({ text: '', toolUses: [{ id: `q-${farewell}`, name: 'quit_game', input: { farewell, ...more } }] })
const say = (text) => ({ text: '', toolUses: [{ id: `s-${text}`, name: 'say', input: { text } }] })
const nothing = { text: '', toolUses: [] }

/** `choice`: what the small leave-or-stay call answers ('leave_game', 'stay_in_game', or a function). */
function makeProvider(script, choice) {
  const calls = []
  const asks = []
  return {
    calls,
    asks,
    capabilities: { vision: false, cached: false, local: false },
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call(args) {
      if ((args.tools ?? []).some((t) => t.name === 'stay_in_game')) {
        asks.push(args.messages[0].content)
        return typeof choice === 'function' ? choice(args) : { text: '', toolUses: [{ id: 'c', name: choice, input: {} }] }
      }
      calls.push(JSON.stringify(args.messages ?? []))
      const r = script.length > 1 ? script.shift() : (script[0] ?? nothing)
      return typeof r === 'function' ? r(args) : r
    },
  }
}

/** Turns read files in real time: let time pass until `cond` holds. */
const until = async (cond) => { for (let i = 0; i < 100 && !cond(); i++) await pass(200) }
/** An action with a line: a turn that only acts on the player's line is asked again for one. */
const act = (name) => ({ text: '', toolUses: [{ id: `s-${name}`, name: 'say', input: { text: 'ok' } }, { id: `a-${name}-${Math.random()}`, name, input: {} }] })
/** A model call that fails. */
const fails = () => { throw Object.assign(new Error('overloaded'), { status: 529 }) }
/** Actions that run until they are aborted. */
function longActions() {
  const g = { running: [], log: [] }
  g.run = (name, signal) => new Promise((resolve) => {
    g.running.push(name)
    g.log.push(`start ${name}`)
    signal?.addEventListener?.('abort', () => {
      g.running.splice(g.running.indexOf(name), 1)
      g.log.push(`abort ${name}`)
      resolve('aborted')
    }, { once: true })
  })
  return g
}

let seq = 0
async function companion(script, { name = 'Sui', game = null, choice = 'stay_in_game' } = {}) {
  provider = makeProvider(script, choice)
  const model = provider
  let handlers = null
  const said = []
  const adapter = {
    gameName: 'Minecraft',
    listActions: () => ['gather', 'goTo', 'follow', 'unfollow'],
    getActionSchema: () => z.object({ name: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    executeAction: async (n, _args, o) => (game ? game.run(n, o?.signal ?? o) : 'done'),
    createSnapshotComposer: () => ({ next: (o) => `SNAPSHOT last_action_result: ${o?.lastActionResult ?? ''}` }),
    attach: (h) => { handlers = h },
    chat: (t) => said.push(t),
    closeAnySessions: async () => {},
    supportsAutoEat: false,
    supportsFollow: false,
    botUsername: name,
    getKnownPlayers: () => ({}),
  }
  const tag = `${process.pid}-${seq++}-${Math.random().toString(36).slice(2)}`
  const config = {
    player_username: 'Alex',
    player_display_name: 'Alex',
    persona: { name, expanded: 'You are a sharp little companion.', proactiveness: 2 },
    anthropic: { model: 'claude-haiku-4-5', timeout_ms: 20_000, max_retries: 1 },
    llm: { provider: 'anthropic', rate_limit_per_min: 600, debounce_ms: 0, max_hops: 5 },
    memory: {
      player_md_path: path.join(os.tmpdir(), `sei-leaving-${tag}-player.md`),
      memory_md_path: path.join(os.tmpdir(), `sei-leaving-${tag}-memory.md`),
      iteration_cap: 30,
      spawn_settle_delay_ms: 10_000_000,
    },
  }
  const onQuit = vi.fn()
  const onHeld = vi.fn()
  const onStayed = vi.fn()
  const onStarted = vi.fn()
  const inApp = []
  const brain = await start({
    config, adapter, logger: quiet, onQuitRequested: onQuit, onGoodbyeStarted: onStarted, onGoodbyeHeld: (i) => (i.stayed ? onStayed() : onHeld()), onSeiChatReply: (t) => inApp.push(t),
  })
  const line = async (text, more = {}) => {
    handlers.onChat({ username: 'Alex', text, addressed: true, playerSpoke: true, ...more })
    await pass(1_600)
  }
  const memory = () => fs.readFile(config.memory.memory_md_path, 'utf8').catch(() => '')
  return { handlers, brain, model, said, inApp, line, onQuit, onHeld, onStayed, onStarted, memory, on: (k, e) => handlers[k](e) }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) })
afterEach(() => { vi.useRealTimers() })

describe('a goodbye and the time before she is gone', () => {
  it('a real goodbye: she says it, starts nothing new, and is gone after the wait', async () => {
    const c = await companion([quit('cya alex')])
    await c.line('gtg, bye')
    expect(c.said).toEqual(['cya alex'])
    await pass(LEAVE_GRACE_MS - 2_000)
    expect(c.onQuit).not.toHaveBeenCalled()
    await pass(3_000)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
    // No idle turn in between: one model call, one line.
    expect(c.model.calls).toHaveLength(1)
    expect(c.said).toEqual(['cya alex'])
    expect(c.onHeld).not.toHaveBeenCalled()
  })

  it('the player speaks during the wait: she stays, and the turn knows why', async () => {
    const c = await companion([quit('night!', { next_time: 'finish the roof' }), say('oh, the day in the game'), nothing])
    await c.line("i'm done for today")
    await pass(8_000)
    await c.line('wait where are you going')
    expect(c.onStayed).toHaveBeenCalledTimes(1)
    expect(c.model.calls[1]).toContain(NUDGES.goodbyeHeld)
    expect(c.said).toContain('oh, the day in the game')
    await pass(LEAVE_GRACE_MS * 3)
    expect(c.onQuit).not.toHaveBeenCalled()
    // The plan of a goodbye that did not happen is not kept.
    expect(await c.memory()).not.toContain('finish the roof')
    // And a later turn is an ordinary one again.
    await c.line('nice, back to work')
    expect(c.model.calls.at(-1)).not.toContain(NUDGES.goodbyeHeld)
  })

  it('a second quit_game, as the answer to the line that kept her, leaves at once with no second goodbye', async () => {
    const c = await companion([quit('cya'), quit('byee')])
    await c.line('bye')
    await pass(5_000)
    await c.line('byeee love u')
    await pass(1_000)
    expect(c.said).toEqual(['cya'])
    expect(c.model.asks).toHaveLength(0)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a goodbye much later in the same session gets its own wait', async () => {
    const c = await companion([quit('cya'), say('ok staying'), quit('for real now')])
    await c.line('bye')
    await c.line('no wait, stay')
    await pass(500)
    await c.line('ok gtg')
    await pass(5_000)
    expect(c.onQuit).not.toHaveBeenCalled()
    await pass(LEAVE_GRACE_MS)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('the world closes during the wait: it counts as her goodbye, at once, with its plan', async () => {
    const c = await companion([quit('see you', { next_time: 'finish the roof' })])
    await c.line('gtg')
    await pass(3_000)
    // Main hears of it when it starts, for a quit of the app during the wait.
    expect(c.onStarted.mock.calls).toEqual([[{ nextStepHook: true }]])
    const stopped = c.brain.stop()
    // Synchronously, before the runtime can report a closed world.
    expect(c.onQuit).toHaveBeenCalledTimes(1)
    expect(c.onQuit.mock.calls[0][0]).toMatchObject({ nextStepHook: true })
    await settle()
    await stopped
    expect((await c.memory()).split('Plan for next time in Minecraft: finish the roof')).toHaveLength(2)
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a stop with no goodbye on its way asks for nothing', async () => {
    const c = await companion([say('hey')])
    await c.line('hi')
    await c.brain.stop()
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('a stop after she was kept in the game is not her goodbye', async () => {
    const c = await companion([quit('cya'), say('ok staying')])
    await c.line('bye')
    await c.line('no stay')
    await c.brain.stop()
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('she dies during the wait: the death turn runs, she still goes, one goodbye', async () => {
    const c = await companion([quit('cya'), quit('cya again')])
    await c.line('gtg')
    await pass(2_000)
    c.on('onDeath', { pos: null })
    await pass(1_000)
    expect(c.model.calls).toHaveLength(2)
    expect(c.said).toEqual(['cya'])
    await pass(LEAVE_GRACE_MS)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a hit during the wait gets its turn and does not keep her', async () => {
    const c = await companion([quit('cya'), say('ow'), nothing])
    await c.line('gtg')
    c.on('onAttacked', { attackerKind: 'mob', attackerLabel: 'zombie' })
    await pass(1_000)
    expect(c.said).toEqual(['cya', 'ow'])
    await pass(LEAVE_GRACE_MS)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })
})

describe('with an action running when she says goodbye', () => {
  it('the action ends with the goodbye, and silence still lets her go', async () => {
    const game = longActions()
    const c = await companion([act('gather'), quit('cya')], { game })
    await c.line('get some wood')
    await until(() => game.running.length)
    expect(game.running).toEqual(['gather'])
    await c.line('gtg')
    expect(c.said).toEqual(['ok', 'cya'])
    expect(game.running).toEqual([])
    await pass(LEAVE_GRACE_MS + 1_000)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
    expect(game.log).toEqual(['start gather', 'abort gather'])
  })

  it('kept with "wait, stay": she knows what was stopped, and a later stop finds nothing left running', async () => {
    const game = longActions()
    const c = await companion([act('gather'), quit('cya'), say('ok staying'), { text: '', toolUses: [{ id: 'st', name: 'stop', input: {} }] }], { game })
    await c.line('get some wood')
    await until(() => game.running.length)
    await c.line('gtg')
    await c.line('no wait, stay')
    expect(c.model.calls[2]).toContain('said goodbye, still in the game. gather was stopped for the goodbye')
    await c.line('stop')
    expect(game.running).toEqual([])
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('kept with a new order: only the new action runs, and stop reaches it', async () => {
    const game = longActions()
    const c = await companion([act('gather'), quit('cya'), act('goTo'), { text: '', toolUses: [{ id: 'st', name: 'stop', input: {} }] }, nothing], { game })
    await c.line('get some wood')
    await until(() => game.running.length)
    await c.line('gtg')
    await c.line('no wait, come here')
    await until(() => game.running.length)
    expect(game.running).toEqual(['goTo'])
    await c.line('stop')
    expect(game.running).toEqual([])
  })

  it('a follow ends with the goodbye through its own stop action', async () => {
    const game = longActions()
    const c = await companion([act('follow'), quit('cya'), say('ok staying')], { game })
    await c.line('follow me')
    await until(() => game.running.length)
    await c.line('gtg')
    expect(game.log).toEqual(['start follow', 'abort follow', 'start unfollow'])
    await c.line('no stay')
    expect(c.model.calls[2]).toContain('follow was stopped for the goodbye')
  })

  it('a goodbye with nothing running does not claim something was stopped', async () => {
    const c = await companion([quit('cya'), say('ok staying')])
    await c.line('gtg')
    await c.line('no wait')
    expect(c.model.calls[1]).toContain('said goodbye, still in the game')
    expect(c.model.calls[1]).not.toContain('was stopped for the goodbye')
  })
})

describe('what counts as an answer to her goodbye', () => {
  it('only the reply to the line that kept her leaves without a wait, not a goodbye after more play', async () => {
    const game = { run: async () => { await new Promise((r) => setTimeout(r, 5_000)); return 'gathered 3 oak_log' } }
    const c = await companion([quit('cya'), act('gather'), quit('now bye')], { game })
    await c.line('bye')
    await c.line('wait, get me some wood first')
    await pass(7_000)
    expect(c.said).toEqual(['cya', 'ok', 'now bye'])
    await pass(5_000)
    expect(c.onQuit).not.toHaveBeenCalled()
    await pass(LEAVE_GRACE_MS)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a line that lands after the model answered but before quit_game runs keeps her', async () => {
    let c = null
    const late = () => {
      let told = false
      const input = {}
      Object.defineProperty(input, 'farewell', {
        enumerable: true,
        get() {
          if (!told) { told = true; c.on('onChat', { username: 'Alex', text: 'wait', addressed: true, playerSpoke: true }) }
          return 'cya'
        },
      })
      return { text: '', toolUses: [{ id: 'q-late', name: 'quit_game', input }] }
    }
    c = await companion([late, say('ok i stay')])
    await c.line('gtg')
    await pass(2_000)
    expect(c.said).toContain('ok i stay')
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('the turn for the line that kept her fails for good: she goes, after a fresh wait, with her plan', async () => {
    const c = await companion([quit('cya', { next_time: 'finish the roof' }), fails], { choice: fails })
    await c.line('gtg')
    await c.line('thanks for today')
    expect(c.onHeld).toHaveBeenCalledTimes(1)
    await pass(15_000)
    expect(c.onQuit).not.toHaveBeenCalled()
    await pass(60_000)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
    await settle()
    expect(await c.memory()).toContain('finish the roof')
  })

  it('a failed call that works on the next try does not send her away', async () => {
    const c = await companion([quit('cya'), fails, say('ok staying')])
    await c.line('gtg')
    await c.line('no stay')
    await pass(80_000)
    expect(c.said).toContain('ok staying')
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('on a group call too: the turn that answers the line fails, and she goes after a fresh wait', async () => {
    const c = await companion([quit('cya'), fails], { choice: fails })
    c.brain.setCompanions(['Marv'])
    c.brain.setVoiceCall(true)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'bye', voice: true })
    await pass(3_000)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'thanks you two', voice: true })
    await pass(5_000)
    expect(c.onQuit).not.toHaveBeenCalled()
    await pass(60_000)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it("someone else's chat does not keep her when the player is known; the player's own line does", async () => {
    const a = await companion([quit('cya'), nothing])
    await a.line('gtg', { fromOwner: true })
    await a.line('lol', { username: 'Bob', fromOwner: false })
    await pass(LEAVE_GRACE_MS)
    expect(a.onHeld).not.toHaveBeenCalled()
    expect(a.onQuit).toHaveBeenCalledTimes(1)

    const b = await companion([quit('cya'), say('ok')])
    await b.line('gtg', { fromOwner: true })
    await b.line('wait', { fromOwner: true })
    await pass(LEAVE_GRACE_MS * 2)
    expect(b.onQuit).not.toHaveBeenCalled()
  })

  it('a call opened during the wait keeps her: she greets and does not leave', async () => {
    const c = await companion([quit('cya'), say('hey, whats up'), nothing])
    await c.line('gtg')
    await pass(3_000)
    c.brain.setVoiceCall(true)
    c.brain.deliverVoiceCallGreeting()
    await pass(3_000)
    expect(c.onHeld).toHaveBeenCalledTimes(1)
    expect(c.inApp).toEqual(['hey, whats up'])
    expect(c.model.calls[1]).not.toContain(NUDGES.goodbyeHeld)
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })
})

describe('with a second companion', () => {
  it('both say goodbye: they do not wake or keep each other', async () => {
    const a = await companion([quit('bye alex')], { name: 'Sui' })
    const b = await companion([quit('later')], { name: 'Marv' })
    await a.line('bye guys')
    await b.line('bye guys')
    a.on('onChat', { username: 'Marv', text: 'later', playerSpoke: false, fromCompanion: true })
    b.on('onChat', { username: 'Sui', text: 'bye sui', playerSpoke: false, fromCompanion: true })
    await pass(LEAVE_GRACE_MS + 1_000)
    for (const c of [a, b]) {
      expect(c.model.calls).toHaveLength(1)
      expect(c.onQuit).toHaveBeenCalledTimes(1)
    }
  })

  // Through each game's real chat wires.
  const games = {
    Minecraft: async (c, roster) => {
      const { startChat } = await import('../adapter/minecraft/behaviors/chat.js')
      const { wireBotEvents } = await import('../adapter/minecraft/fsmWires.js')
      const bot = new EventEmitter()
      Object.assign(bot, { username: 'Sui', players: { Alex: {}, Sui: {}, ...Object.fromEntries(roster.map((n) => [n, {}])) }, entity: { position: { distanceTo: () => 5 } } })
      startChat(bot, { player_username: 'Alex', player_display_name: 'Alex', _seiCompanions: roster }, null)
      wireBotEvents(bot, c.handlers)
      return { line: (text, who = 'Alex') => bot.emit('chat', who, text), join: (n) => { bot.players[n] = {} } }
    },
    Stardew: async (c, roster) => {
      const { wireStardewEvents } = await import('../adapter/stardew/fsmWires.js')
      const client = new EventEmitter()
      wireStardewEvents(client, c.handlers, { botName: 'Sui', companions: () => roster })
      return { line: (text, who = 'Alex') => client.emit('chat', { from: who, text, isHost: who === 'Alex' }), join() {} }
    },
    "Don't Starve Together": async (c, roster) => {
      const { wireLinkEvents } = await import('../adapter/dontstarve/fsmWires.js')
      const link = new EventEmitter()
      wireLinkEvents(link, c.handlers, { botName: 'Sui', companions: () => roster, playerUserid: () => 'KU_alex' })
      return { line: (text, who = 'Alex') => link.emit('chat', { name: who, userid: `KU_${who.toLowerCase()}`, text }), join() {} }
    },
  }

  for (const [game, wire] of Object.entries(games)) {
    it(`${game}: a line that names only the other companion does not keep her; one for her or for nobody does`, async () => {
      const a = await companion([quit('ok, off i go'), nothing])
      const chat = await wire(a, ['Marv'])
      chat.line('sui you can head out, marv stays')
      await pass(2_000)
      chat.line('marv chop some wood')
      await pass(LEAVE_GRACE_MS)
      expect(a.onHeld).not.toHaveBeenCalled()
      expect(a.onQuit).toHaveBeenCalledTimes(1)

      for (const text of ['actually sui stay', 'marv and sui, wait', 'wait, one more thing']) {
        const b = await companion([quit('ok, off i go'), say('still here')])
        const talk = await wire(b, ['Marv'])
        talk.line('sui you can head out')
        await pass(2_000)
        talk.line(text)
        await pass(LEAVE_GRACE_MS * 2)
        expect(b.onQuit).not.toHaveBeenCalled()
      }
    }, 60_000)

    it(`${game}: another person's chat does not keep her after the player's bye`, async () => {
      const a = await companion([quit('cya'), nothing])
      const chat = await wire(a, [])
      chat.join('Bob')
      chat.line('gtg')
      await pass(2_000)
      chat.line('lol', 'Bob')
      await pass(LEAVE_GRACE_MS)
      expect(a.onQuit).toHaveBeenCalledTimes(1)
    }, 60_000)

    it(`${game}: she said goodbye to someone the game does not take for her player: they keep her, a third person does not`, async () => {
      for (const [who, stays] of [['Kim', true], ['Bob', false]]) {
        const c = await companion([quit('cya'), ...(stays ? [say('ok staying')] : []), nothing])
        const chat = await wire(c, [])
        for (const n of ['Kim', 'Bob']) chat.join(n)
        chat.line('sui gtg', 'Kim')
        await pass(2_000)
        chat.line('sui wait stay', who)
        await pass(LEAVE_GRACE_MS * 2)
        expect(c.said).toEqual(stays ? ['cya', 'ok staying'] : ['cya'])
        expect([who, c.onQuit.mock.calls.length]).toEqual([who, stays ? 0 : 1])
      }
    }, 60_000)
  }

  it('on a group call: "bye marv" does not keep her, a line that names nobody does', async () => {
    for (const [text, stays] of [['bye marv', false], ['wait you two', true], ['sui wait', true]]) {
      const c = await companion([quit('later'), stays ? say('ok') : nothing])
      c.brain.setCompanions(['Marv'])
      c.brain.setVoiceCall(true)
      c.brain.deliverSeiChat({ from: 'Alex', text: 'bye sui, gotta go', voice: true })
      await pass(3_000)
      c.brain.deliverSeiChat({ from: 'Alex', text, voice: true })
      await pass(LEAVE_GRACE_MS * 2)
      expect([text, c.onQuit.mock.calls.length]).toEqual([text, stays ? 0 : 1])
    }
  }, 60_000)

  it('on a group call: the same for a companion who is on the call and not in this world', async () => {
    const c = await companion([nothing, quit('later'), nothing])
    c.brain.setVoiceCall(true)
    c.brain.observeSeiChat({ from: 'Doc Marvin', text: 'hey all' })
    await pass(3_000)
    expect(c.model.calls).toHaveLength(1)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'bye sui, gotta go', voice: true })
    await pass(3_000)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'bye doc marvin', voice: true })
    await pass(LEAVE_GRACE_MS)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  }, 60_000)
})

describe('on a voice call and in the app', () => {
  it('a spoken line keeps her, heard before the queue gets to it', async () => {
    const c = await companion([quit('night then'), say('right, the bed in the game')])
    c.brain.setVoiceCall(true)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'good night', voice: true })
    await pass(3_000)
    expect(c.inApp).toEqual(['night then'])
    c.brain.deliverSeiChat({ from: 'Alex', text: 'no i mean go to bed', voice: true })
    expect(c.onHeld).toHaveBeenCalledTimes(1)
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
    expect(c.model.calls[1]).toContain(NUDGES.goodbyeHeld)
  })

  it('out of the game but still talking: the second quit_game takes her out', async () => {
    const c = await companion([quit('sure, just talk then'), quit('yeah, hopping out')])
    c.brain.setVoiceCall(true)
    c.brain.deliverSeiChat({ from: 'Alex', text: "let's stop playing and just chat", voice: true })
    await pass(3_000)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'so how was your day', voice: true })
    await pass(12_000)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a line typed while the world is paused keeps her, though its turn waits', async () => {
    const c = await companion([quit('cya'), say('ok')])
    await c.line('bye')
    c.brain.setWorldHold(true)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'wait, just pausing' })
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
    c.brain.setWorldHold(false)
    await pass(1_000)
    expect(c.model.calls[1]).toContain(NUDGES.goodbyeHeld)
  })
})

// 261231: a line that does not keep her by itself, and holds that must not last.
describe('no false promise while she is leaving', () => {
  const onCall = async (script) => {
    const c = await companion(script)
    c.brain.setCompanions(['Marv'])
    c.brain.setVoiceCall(true)
    c.talk = async (text) => { c.brain.deliverSeiChat({ from: 'Alex', text, voice: true }); await pass(3_000) }
    await c.talk("let's call it here")
    return c
  }

  it('on a call, a line about the other companion: that turn knows she is leaving, and asked to stay she stays', async () => {
    const c = await onCall([quit('later'), say('ok i stay')])
    await c.talk("wait don't go, marv isn't done yet")
    expect(c.model.calls[1]).toContain(NUDGES.goodbyeRunning)
    expect(c.inApp).toEqual(['later', 'ok i stay'])
    expect(c.model.asks).toHaveLength(1)
    expect(c.onStayed).toHaveBeenCalledTimes(1)
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('she answers just as her time runs out: she is not gone in the middle of it', async () => {
    let answer
    const slow = () => new Promise((r) => { answer = () => r(say('ok i stay')) })
    const c = await onCall([quit('later'), slow, nothing])
    await pass(LEAVE_GRACE_MS - 5_000)
    await c.talk("wait don't go, marv isn't done yet")
    expect(c.onQuit).not.toHaveBeenCalled()
    answer()
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.inApp).toContain('ok i stay')
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('she starts something for that line: she stays for it', async () => {
    const game = longActions()
    const c = await companion([quit('later'), { text: '', toolUses: [{ id: 'g', name: 'gather', input: {} }] }], { game })
    c.brain.setCompanions(['Marv'])
    c.brain.setVoiceCall(true)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'bye sui', voice: true })
    await pass(3_000)
    c.brain.deliverSeiChat({ from: 'Alex', text: 'marv still needs wood', voice: true })
    await pass(LEAVE_GRACE_MS * 2)
    expect(game.running).toEqual(['gather'])
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('she says nothing to it, or says goodbye again: she leaves at her time', async () => {
    for (const reply of [nothing, quit('really gotta go')]) {
      const c = await onCall([quit('later'), reply, nothing])
      await c.talk('bye marv')
      expect(c.onHeld).not.toHaveBeenCalled()
      await pass(LEAVE_GRACE_MS)
      expect(c.onQuit).toHaveBeenCalledTimes(1)
      expect(c.model.asks).toHaveLength(0)
      expect(c.inApp).toEqual(['later'])
    }
  })

  it("another person's order gets no turn: she promises nothing and starts nothing", async () => {
    const game = longActions()
    const c = await companion([quit('cya'), act('gather')], { game })
    await c.line('gtg', { fromOwner: true })
    await c.line('sui get me some wood', { username: 'Bob', fromOwner: false })
    await pass(LEAVE_GRACE_MS)
    expect(c.model.calls).toHaveLength(1)
    expect(game.log).toEqual([])
    expect(c.said).toEqual(['cya'])
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('whoever she said goodbye to keeps her, also when someone else counts as her player', async () => {
    const c = await companion([quit('cya'), say('ok staying')])
    await c.line('gtg', { username: 'Kim', fromOwner: false })
    await c.line('wait stay', { username: 'Kim', fromOwner: false })
    expect(c.said).toEqual(['cya', 'ok staying'])
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('a call on which the player said nothing lets her go when it ends, after a new wait', async () => {
    for (const greeting of [null, fails, say('hey')]) {
      const c = await companion([quit('cya'), ...(greeting ? [greeting] : []), nothing])
      await c.line('gtg')
      c.brain.setVoiceCall(true)
      if (greeting) c.brain.deliverVoiceCallGreeting()
      await pass(LEAVE_GRACE_MS + 5_000)
      expect(c.onQuit).not.toHaveBeenCalled()
      c.brain.setVoiceCall(false)
      await pass(LEAVE_GRACE_MS - 5_000)
      expect(c.onQuit).not.toHaveBeenCalled()
      await pass(10_000)
      expect(c.onQuit).toHaveBeenCalledTimes(1)
    }
  }, 60_000)

  it('on a call that keeps her, what the player says there decides', async () => {
    for (const [text, choice] of [['one more thing', 'stay_in_game'], ['thanks for today', 'leave_game']]) {
      const c = await companion([quit('cya'), say('mhm'), nothing], { choice })
      await c.line('gtg')
      c.brain.setVoiceCall(true)
      c.brain.deliverSeiChat({ from: 'Alex', text, voice: true })
      await pass(3_000)
      expect(c.onQuit).not.toHaveBeenCalled()
      c.brain.setVoiceCall(false)
      await pass(LEAVE_GRACE_MS * 2)
      expect([text, c.onQuit.mock.calls.length]).toEqual([text, choice === 'leave_game' ? 1 : 0])
    }
  }, 60_000)

  it('an older line that is tried again does not keep her', async () => {
    const c = await companion([{ text: '', toolUses: [], stopReason: 'refusal' }, quit('cya'), say('cake')])
    // The provider refuses it, so it is asked again on its own after the newer line.
    c.handlers.onChat({ username: 'Alex', text: 'cake or pie?', addressed: true, playerSpoke: true })
    await pass(600)
    await c.line('gtg bye')
    await pass(LEAVE_GRACE_MS + 2_000)
    expect(c.onHeld).not.toHaveBeenCalled()
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })
})

// 261231: the goodbye does not turn into staying because of a closing line.
describe('a line after her goodbye that she neither answers with quit_game nor with something new', () => {
  const endLoop = { text: '', toolUses: [{ id: 'e', name: 'end_loop', input: {} }] }

  it('a closing line: she leaves after a new wait, whatever her turn was', async () => {
    for (const [text, reply] of [['<3', endLoop], ['thanks!', say('anytime')], ['lol', nothing]]) {
      const c = await companion([quit('cya', { next_time: 'finish the roof' }), reply, nothing], { choice: 'leave_game' })
      await c.line('gtg')
      await c.line(text)
      await pass(LEAVE_GRACE_MS - 5_000)
      expect(c.onQuit).not.toHaveBeenCalled()
      expect(c.model.asks).toHaveLength(1)
      expect(c.model.asks[0]).toContain(text)
      await pass(8_000)
      expect([text, c.onQuit.mock.calls.length]).toEqual([text, 1])
      expect(c.onStayed).not.toHaveBeenCalled()
      expect(c.said.filter((l) => l === 'cya')).toHaveLength(1)
      await settle()
      expect(await c.memory()).toContain('finish the roof')
    }
  }, 60_000)

  it('"no wait, stay" with a spoken answer only: the call reads both lines, and she stays', async () => {
    const c = await companion([quit('cya'), say("ok i'm staying"), nothing])
    await c.line('gtg')
    await c.line('no wait, stay')
    await pass(LEAVE_GRACE_MS * 3)
    expect(c.model.asks).toHaveLength(1)
    expect(c.model.asks[0]).toMatch(/Alex.*: gtg\n.*you: cya\n.*Alex.*: no wait, stay\nyou: ok i'm staying/)
    expect(c.onStayed).toHaveBeenCalledTimes(1)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('her turn on it calls nothing: asked once more, she can still leave without a second goodbye', async () => {
    const c = await companion([quit('cya'), nothing, quit('bye again'), nothing])
    await c.line('gtg')
    await c.line('lol')
    await pass(2_000)
    expect(c.model.calls[2]).toContain('call quit_game again and go')
    expect(c.said).toEqual(['cya'])
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('she starts something: no question, she stays for it', async () => {
    const game = longActions()
    const c = await companion([quit('cya'), act('gather')], { game, choice: 'leave_game' })
    await c.line('gtg')
    await c.line('one more thing, get me some wood')
    await pass(LEAVE_GRACE_MS * 3)
    expect(c.model.asks).toHaveLength(0)
    expect(game.running).toEqual(['gather'])
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('ending a follow is not starting something: she still leaves after a closing line', async () => {
    const c = await companion([quit('cya'), act('unfollow'), nothing], { choice: 'leave_game' })
    await c.line('gtg')
    await c.line('thanks!')
    await pass(LEAVE_GRACE_MS + 5_000)
    expect(c.model.asks).toHaveLength(1)
    expect(c.onStayed).not.toHaveBeenCalled()
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('line after line: each is asked about once, and the waits get short', async () => {
    const c = await companion([quit('cya'), endLoop], { choice: 'leave_game' })
    await c.line('gtg')
    for (const t of ['<3', 'thanks', 'lol']) await c.line(t)
    expect(c.model.asks).toHaveLength(3)
    expect(c.onQuit).not.toHaveBeenCalled()
    await pass(5_000)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('no choice twice, or the call fails twice: her goodbye stands', async () => {
    for (const choice of [() => nothing, fails]) {
      const c = await companion([quit('cya'), endLoop], { choice })
      await c.line('gtg')
      await c.line('<3')
      await pass(LEAVE_GRACE_MS + 2_000)
      expect(c.model.asks).toHaveLength(2)
      expect(c.onQuit).toHaveBeenCalledTimes(1)
    }
  }, 60_000)

  it('one failed or empty call does not send her away: it is tried once more', async () => {
    for (const first of [fails, () => nothing, () => ({ text: '', toolUses: [], stopReason: 'refusal' })]) {
      const picks = [first, () => ({ text: '', toolUses: [{ id: 'c', name: 'stay_in_game', input: {} }] })]
      const c = await companion([quit('cya'), say("ok i'm staying"), nothing], { choice: () => picks.shift()() })
      await c.line('bye')
      await c.line('no wait, stay')
      await pass(LEAVE_GRACE_MS + 10_000)
      expect(c.model.asks).toHaveLength(2)
      expect(c.onStayed).toHaveBeenCalledTimes(1)
      expect(c.onQuit).not.toHaveBeenCalled()
    }
  }, 60_000)

  it('the name of the tool written as text is a pick, both names are none', async () => {
    for (const [text, asks, quits] of [['stay_in_game', 1, 0], ['<leave_game/>', 1, 1], ['leave_game or stay_in_game?', 2, 1]]) {
      const c = await companion([quit('cya'), say('mhm'), nothing], { choice: () => ({ text, toolUses: [] }) })
      await c.line('bye')
      await c.line('hm')
      await pass(LEAVE_GRACE_MS + 10_000)
      expect([text, c.model.asks.length, c.onQuit.mock.calls.length]).toEqual([text, asks, quits])
    }
  }, 60_000)

  it('a stop between the two tries: no second call', async () => {
    const c = await companion([quit('cya'), say('mhm'), nothing], { choice: fails })
    await c.line('bye')
    await c.line('hm')
    await pass(1_000)
    expect(c.model.asks).toHaveLength(1)
    await c.brain.stop()
    await pass(LEAVE_GRACE_MS)
    expect(c.model.asks).toHaveLength(1)
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a line to the other companion does not throw the open question away', async () => {
    const open = []
    const c = await companion([quit('later'), say('ok staying'), nothing], { choice: () => new Promise((r) => open.push(r)) })
    c.brain.setCompanions(['Marv'])
    c.brain.setVoiceCall(true)
    for (const text of ['gotta go sui', 'sui wait, stay', 'marv come here']) {
      c.brain.deliverSeiChat({ from: 'Alex', text, voice: true })
      await pass(3_000)
    }
    expect(open).toHaveLength(1)
    open[0]({ text: '', toolUses: [{ id: 'c', name: 'stay_in_game', input: {} }] })
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onStayed).toHaveBeenCalledTimes(1)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('a call opened and closed while the question is open: it is asked again', async () => {
    let first = true
    const never = () => new Promise(() => {})
    const c = await companion([quit('cya'), say('ok staying'), nothing], { choice: () => {
      if (first) { first = false; return never() }
      return { text: '', toolUses: [{ id: 'c', name: 'stay_in_game', input: {} }] }
    } })
    await c.line('bye')
    await c.line('no wait, stay')
    c.brain.setVoiceCall(true)
    await pass(3_000)
    c.brain.setVoiceCall(false)
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.model.asks).toHaveLength(2)
    expect(c.onQuit).not.toHaveBeenCalled()
  })

  it('a pause during her turn on the line: the question is asked when the game goes on', async () => {
    const cut = ({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    for (const [text, choice, quits] of [['<3', 'leave_game', 1], ['no wait, stay', 'stay_in_game', 0]]) {
      const c = await companion([quit('cya'), cut, nothing], { choice })
      await c.line('bye')
      await c.line(text)
      expect(c.model.calls).toHaveLength(2)
      c.brain.setGamePaused(true)
      await pass(60_000)
      expect(c.onQuit).not.toHaveBeenCalled()
      c.brain.setGamePaused(false)
      await pass(LEAVE_GRACE_MS * 3)
      expect(c.model.asks).toHaveLength(1)
      expect([text, c.onQuit.mock.calls.length]).toEqual([text, quits])
    }
  }, 60_000)

  it('she said she stays and then they do leave: that goodbye is said', async () => {
    // The question about "stay" is still open when the next line comes.
    const c = await companion([quit('cya'), say('ok staying'), quit('ok really bye'), nothing], { choice: () => new Promise(() => {}) })
    await c.line('bye')
    await c.line('no wait, stay')
    await c.line('ok now i really have to go')
    expect(c.model.calls[2]).toContain(NUDGES.goodbyeHeldTalked)
    await pass(5_000)
    expect(c.said).toEqual(['cya', 'ok staying', 'ok really bye'])
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('small talk that was part of the goodbye brings no second one', async () => {
    const c = await companion([quit('cya'), say('anytime'), quit('bye again')], { choice: 'leave_game' })
    await c.line('gtg')
    await c.line('thanks!')
    await c.line('<3')
    await pass(3_000)
    expect(c.said).toEqual(['cya', 'anytime'])
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a question after her goodbye: the answer goes out, the goodbye not twice', async () => {
    const both = { text: '', toolUses: [say('in the chest by the door').toolUses[0], quit('bye again').toolUses[0]] }
    const c = await companion([quit('cya'), both])
    await c.line('gtg')
    await c.line('where did you put the axe?')
    await pass(3_000)
    expect(c.said).toEqual(['cya', 'in the chest by the door'])
    expect(c.onQuit).toHaveBeenCalledTimes(1)
  })

  it('a new line while the question is open: the old answer no longer counts', async () => {
    const open = []
    const c = await companion([quit('cya'), endLoop, say('ok staying'), nothing], { choice: () => new Promise((r) => open.push(r)) })
    const pick = (i, name) => open[i]({ text: '', toolUses: [{ id: 'c', name, input: {} }] })
    await c.line('gtg')
    await c.line('<3')
    await c.line('no wait, stay')
    expect(open).toHaveLength(2)
    pick(0, 'leave_game')
    // Her time runs out with the second question open: she waits for it.
    await pass(LEAVE_GRACE_MS + 5_000)
    expect(c.onQuit).not.toHaveBeenCalled()
    pick(1, 'stay_in_game')
    await pass(LEAVE_GRACE_MS * 2)
    expect(c.onStayed).toHaveBeenCalledTimes(1)
    expect(c.onQuit).not.toHaveBeenCalled()
  })
})

describe('createLeaving', () => {
  it('keeps the first goodbye and its time, and leaves once', async () => {
    const onLeave = vi.fn()
    const l = createLeaving({ onLeave })
    expect(l.begin(1_000, 'a')).toBe(true)
    expect(l.begin(5_000, 'b')).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onLeave.mock.calls).toEqual([['a']])
    expect(l.now()).toBe(false)
    expect(l.hold()).toBe(false)
  })
})
