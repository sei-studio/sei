// 261227: the requests one long loop really sends, per game: the real adapter
// prompts, brain and Anthropic client, with only the network and the body
// faked. Pinned here:
//   - the system prompt or the tools carry a cache marker on EVERY call. The
//     cloud proxy leaves both out of the per-minute limit only then
//     (sei-proxy src/anthropic/tokenize.ts hasMarker, src/rateLimit/gate.ts);
//   - what a call stored is sent word for word again on the next one, except
//     from the turn where a batch of older texts went short;
//   - never more than four markers.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'

vi.mock('../adapter/minecraft/behaviors/visualize.js', () => ({
  visualizeAction: vi.fn(async () => ({ text: 'x' })), __resetVisualizeDedupeCache: vi.fn(), CANT_SEE_COPY: '',
  orientationToYawOffset: vi.fn(() => null), yawToUnit: vi.fn(() => [0, -1]), faceYaw: vi.fn(async () => {}), captureFrame: vi.fn(async () => ({ ok: false })),
}))

import { ConfigSchema } from '../config.js'
import { createMinecraftAdapter } from '../adapter/minecraft/index.js'
import { createStardewAdapter } from '../adapter/stardew/index.js'
import { createDontStarveAdapter } from '../adapter/dontstarve/index.js'
import { createObservationState, createHandleRegistry } from '../adapter/dontstarve/protocol.js'
import { createAnthropicProvider } from './llm/anthropicProvider.js'
import { createOrchestrator, _setTickIntervalForTests } from './orchestrator.js'

const quiet = { info() {}, warn() {}, error() {}, debug() {}, trace() {} }
const GAMES = {
  Minecraft: { kind: 'minecraft', action: ['goTo', { x: 1, y: 70, z: 1 }], make: (config) => createMinecraftAdapter({ bot: { chat() {}, username: 'Sui', players: {}, on() {}, off() {}, removeListener() {}, once() {} }, config, visionEnabled: true }) },
  Stardew: { kind: 'stardew', action: ['water', {}], make: (config) => createStardewAdapter({ client: { welcome: { hello: { version: '0.1.3' } }, on() {}, off() {}, request: async () => ({ ok: true, detail: 'done' }) }, config, botUsername: 'Sui', logger: quiet }) },
  'Don\'t Starve': { kind: 'dontstarve', action: ['chop', {}], make: (config) => createDontStarveAdapter({ link: { events: new EventEmitter(), state: createObservationState(), handles: createHandleRegistry(), botName: 'Sui', body: { fight: true }, playerName: () => 'Alex', playerUserid: () => 'KU_a', send: async () => 'done', say() {}, setPaused() {}, paused: false, hasCaps: true, guid: 1, modVersion: '0.3.0' }, config }) },
}

let dir, bodies, script, orch
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'sei-loop-requests-')); bodies = []; script = []; _setTickIntervalForTests(10_000_000) })
afterEach(() => { try { orch?.dispose?.() } catch {} vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }) })

let uid = 0
function stubNetwork() {
  vi.stubGlobal('fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    const content = (script.shift() ?? [['end_loop', {}]]).map(([name, input]) => ({ type: 'tool_use', id: `toolu_${++uid}`, name, input }))
    const msg = { id: 'm', type: 'message', role: 'assistant', model: body.model, content, stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }
    if (!body.stream) return new Response(JSON.stringify(msg), { status: 200, headers: { 'content-type': 'application/json' } })
    const events = [
      { type: 'message_start', message: { ...msg, content: [], stop_reason: null } },
      ...content.flatMap((b, index) => [
        { type: 'content_block_start', index, content_block: { ...b, input: {} } },
        { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } },
        { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
    ]
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })
}

/** One loop: an order, then `gaps[i]` actions and a line, over and over. */
async function play({ kind, action, make }, gaps) {
  stubNetwork()
  const config = ConfigSchema.parse({
    chat_mode: 'chat', realistic_typing: false, player_username: 'Alex', player_display_name: 'Alex',
    persona: { name: 'Sui', expanded: 'You are Sui, a sharp little companion.', proactiveness: 2 },
    anthropic: { api_key: 'sk-test', model: 'claude-haiku-5-5' },
    adapter: { kind, minecraft: { host: '127.0.0.1', port: 25565, auth: 'offline', username: 'Sui', version: 'auto' }, stardew: { username: 'Sui' }, dontstarve: { username: 'Sui' } },
    memory: { player_md_path: `${dir}/PLAYER.md`, memory_md_path: `${dir}/MEMORY.md`, heartbeat_md_path: `${dir}/HEARTBEAT.md`, worlds_json_path: `${dir}/worlds.json` },
    vision: {}, web: { enabled: false },
  })
  const real = make(config)
  let finish = null
  let n = 0
  const over = {
    createSnapshotComposer: () => ({ next: () => `SNAPSHOT ${++n}: you stand at ${n},70,1` }), chat() {}, closeAnySessions: async () => {},
    executeAction: () => new Promise((resolve) => { finish = () => { finish = null; resolve('done') } }),
  }
  const adapter = new Proxy(real, { get: (t, k) => (k in over ? over[k] : t[k]) })
  const queue = []
  orch = createOrchestrator({
    adapter, config, logger: quiet, reenqueue: (event, data) => queue.push([event, data]),
    sessionState: { playerData: () => ({}), onLoopTerminal: async () => {} }, playerStore: { formatPlayerSeedBlock: () => 'PLAYER' },
    _anthropicOverride: createAnthropicProvider(config),
  })
  const settle = () => new Promise((r) => setTimeout(r, 5))
  const line = async (text) => { orch.recordIncomingChat('Alex', text); await orch.handleDispatch('sei:chat_received', { text, message: text, username: 'Alex', playerSpoke: true, ts: Date.now() }) }
  script.push([['say', { text: 'on it' }], action])
  await line('get us some things please')
  let ln = 0
  for (const gap of gaps) {
    for (let i = 0; i < gap; i++) {
      script.push([action])
      finish()
      for (let k = 0; k < 20 && !queue.length; k++) await settle()
      while (queue.length) { const [event, data] = queue.shift(); if (event === 'sei:action_complete') await orch.handleDispatch(event, data) }
    }
    script.push([['say', { text: `answer number ${++ln}` }]])
    await line(`line number ${ln}`)
  }
  return bodies
}

const markers = (body) => [...(body.tools ?? []), ...body.system, ...body.messages.flatMap((m) => m.content)].filter((b) => b.cache_control)
const blocks = (body) => body.messages.flatMap((m, turn) => m.content.map(({ cache_control, ...b }) => ({ turn, marked: !!cache_control, s: JSON.stringify(b) })))
const upToLastMarker = (body) => { const all = blocks(body); return all.slice(0, all.findLastIndex((b) => b.marked) + 1) }
const isLine = (body) => /line number \d+/.test(JSON.stringify(body.messages.at(-1).content))
/** The turn where `next` first differs from what `prev` stored; -1 = nowhere. */
function changedAt(prev, next) {
  const now = blocks(next)
  const at = upToLastMarker(prev).findIndex((b, i) => b.s !== now[i]?.s)
  return at < 0 ? -1 : blocks(prev)[at].turn
}

describe.each(Object.entries(GAMES))('%s: a loop of many calls', (_name, game) => {
  it('keeps a marker on the system prompt or the tools on every call', async () => {
    const sent = await play(game, [1, 3, 2, 3, 1])
    expect(sent.length).toBe(16)
    for (const n of [1, 2, 10, ...sent.keys()].map((x) => Math.max(1, x))) {
      const body = sent[n - 1]
      expect(JSON.stringify(body.messages.at(-1)), `call ${n}: snapshot`).toContain('SNAPSHOT')
      expect(JSON.stringify([body.system, body.tools]), `call ${n}: system or tools`).toContain('cache_control')
      expect(markers(body).length, `call ${n}: markers`).toBeLessThanOrEqual(4)
      if (n === 1) continue
      const last = body.messages.at(-1).content
      const snap = last.findIndex((b) => b.text?.startsWith('SNAPSHOT'))
      expect(last[snap - 1].cache_control, `call ${n}: before the snapshot`).toBeTruthy()
      expect(body.messages.findLast((m) => m.role === 'assistant').content.at(-1).cache_control, `call ${n}: the last answer`).toBeTruthy()
    }
  })

  it('what is stored stays as it is; only a player line shortens older ones, right after a marker that was stored', async () => {
    const sent = await play(game, [1, 3, 2, 3, 1])
    let batches = 0
    for (let i = 1; i < sent.length; i++) {
      const turn = changedAt(sent[i - 1], sent[i])
      if (turn < 0) continue
      expect(isLine(sent[i]), `call ${i + 1}`).toBe(true)
      if (turn === 0) continue // the seed's own transcript left
      batches++
      const answer = sent[i].messages.slice(0, turn).findLastIndex((m) => m.role === 'assistant')
      expect(sent[i].messages[answer].content.at(-1).cache_control).toBeTruthy()
      // That point was marked, and so stored, on an earlier call.
      expect(sent.slice(0, i).some((b) => b.messages[answer]?.content.at(-1).cache_control)).toBe(true)
    }
    expect(batches).toBeGreaterThan(0)
    const last = JSON.stringify(sent.at(-1).messages)
    expect(last.split('Your recent conversation with the player').length - 1).toBe(1)
    for (let n = 1; n <= 5; n++) expect(last).toContain(`line number ${n}`)
  })
})
