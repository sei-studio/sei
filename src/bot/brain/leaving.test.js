// Her goodbye (quit_game) and the wait before she is gone (leaving.js), driven
// through the real brain: brain/index.js start(), its queue and the real
// orchestrator, with a scripted model and a fake game. Timers are fake, so
// "20 s of silence" is exact; file access and promises are real.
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

function makeProvider(script) {
  const calls = []
  return {
    calls,
    capabilities: { vision: false, cached: false, local: false },
    buildCachedSystem: (blocks) => blocks,
    setAuthToken() {},
    setBackend() {},
    async call(args) {
      calls.push(JSON.stringify(args.messages ?? []))
      const r = script.length > 1 ? script.shift() : (script[0] ?? nothing)
      return typeof r === 'function' ? r(args) : r
    },
  }
}

let seq = 0
async function companion(script, { name = 'Sui' } = {}) {
  provider = makeProvider(script)
  const model = provider
  let handlers = null
  const said = []
  const adapter = {
    gameName: 'Minecraft',
    listActions: () => ['gather'],
    getActionSchema: () => z.object({ name: z.string().optional() }),
    getActionDescription: (n) => `do ${n}`,
    capabilityParagraph: () => 'caps',
    worldPrimer: () => 'world',
    actionRules: () => 'rules',
    eventAddendum: () => '',
    executeAction: async () => 'done',
    createSnapshotComposer: () => ({ next: () => 'SNAPSHOT' }),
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
  const inApp = []
  const brain = await start({
    config, adapter, logger: quiet, onQuitRequested: onQuit, onGoodbyeHeld: onHeld, onSeiChatReply: (t) => inApp.push(t),
  })
  const line = async (text, more = {}) => {
    handlers.onChat({ username: 'Alex', text, addressed: true, playerSpoke: true, ...more })
    await pass(1_600)
  }
  const memory = () => fs.readFile(config.memory.memory_md_path, 'utf8').catch(() => '')
  return { brain, model, said, inApp, line, onQuit, onHeld, memory, on: (k, e) => handlers[k](e) }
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
    expect(c.onHeld).toHaveBeenCalledTimes(1)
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

  it('a second quit_game, as the answer to the line that kept her, leaves at once', async () => {
    const c = await companion([quit('cya'), quit('byee')])
    await c.line('bye')
    await pass(5_000)
    await c.line('byeee love u')
    await pass(1_000)
    expect(c.said).toEqual(['cya', 'byee'])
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
    const stopped = c.brain.stop()
    // Synchronously, before the runtime can report a closed world.
    expect(c.onQuit).toHaveBeenCalledTimes(1)
    expect(c.onQuit.mock.calls[0][0]).toMatchObject({ nextStepHook: true })
    await settle()
    await stopped
    expect(await c.memory()).toContain('Plan for next time in Minecraft: finish the roof')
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

  it('a line for the other companion does not keep her; one for her does', async () => {
    const a = await companion([quit('ok, off i go')], { name: 'Sui' })
    await a.line('sui you can head out, marv stays')
    await a.line('marv grab some wood', { suppressInterrupt: true })
    await pass(LEAVE_GRACE_MS)
    expect(a.onQuit).toHaveBeenCalledTimes(1)

    const b = await companion([quit('ok, off i go'), say('still here')], { name: 'Sui' })
    await b.line('sui you can head out')
    await b.line('actually sui stay')
    await pass(LEAVE_GRACE_MS * 2)
    expect(b.onQuit).not.toHaveBeenCalled()
  })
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
