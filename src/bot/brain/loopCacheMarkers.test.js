// 261227: the block right before the last turn's snapshot carries a cache
// marker. Everything up to it is sent again on the next call; without the
// marker it was billed as new input first and stored only on that next call.
// A request may carry four markers, so the system tail's gives way.

import { describe, it, expect } from 'vitest'
import { createLoop } from './loop.js'
import { fitCacheMarkers } from './anthropicClient.js'

function started() {
  const loop = createLoop({ iterationCap: 30, speakReminder: 'REMINDER' })
  loop.appendUserTurn([
    { type: 'text', name: 'seed_player', text: 'PLAYER', cache_control: { type: 'ephemeral' } },
    { type: 'text', name: 'event', text: 'EVENT' },
    { type: 'text', name: 'snapshot', text: 'SNAP 0' },
  ], { seed: true })
  return loop
}
let id = 0
function answer(loop, result, opts) {
  const use = `u${++id}`
  loop.appendAssistant([{ type: 'tool_use', id: use, name: 'say', input: { text: 'ok' } }])
  loop.appendToolResults([{ type: 'tool_result', tool_use_id: use, content: result }], opts)
}

describe('cache markers', () => {
  it('marks the block right before the last snapshot, on that turn only', () => {
    const loop = started()
    expect(JSON.stringify(loop.buildAnthropicPayload()[0].content.slice(1))).not.toContain('cache_control')
    answer(loop, 'said', { snapshot: 'S1', eventText: 'E1' })
    answer(loop, 'done', { snapshot: 'S2' })
    const payload = loop.buildAnthropicPayload()
    expect(payload.map((m) => m.content.filter((b) => b.cache_control).length)).toEqual([1, 0, 0, 0, 1])
    expect(payload[4].content[0]).toMatchObject({ type: 'tool_result', content: 'done', cache_control: { type: 'ephemeral' } })
    expect(JSON.stringify(loop._internal.messages.slice(1))).not.toContain('cache_control')
  })

  it('everything up to the marker is sent word for word again on the next call', () => {
    const loop = started()
    answer(loop, 'said', { snapshot: 'S1', eventText: 'E1' })
    const upTo = (payload) => { const all = payload.flatMap((m) => m.content); return JSON.stringify(all.slice(0, all.findLastIndex((b) => b.cache_control) + 1).map(({ cache_control: _c, ...b }) => b)) }
    const before = upTo(loop.buildAnthropicPayload())
    answer(loop, 'done', { snapshot: 'S2' })
    expect(upTo(loop.buildAnthropicPayload()).startsWith(before.slice(0, -1))).toBe(true)
  })

  it('fitCacheMarkers takes the seed\'s markers when a request has more than four, never the system\'s', () => {
    const c = { cache_control: { type: 'ephemeral' } }
    const system = [{ type: 'text', text: 'a' }, { type: 'text', text: 'b', ...c }]
    const seed = { role: 'user', content: [{ type: 'text', text: 's1', ...c }, { type: 'text', text: 's2', ...c }] }
    const later = (n) => Array.from({ length: n }, () => ({ role: 'assistant', content: [{ type: 'text', text: 'x', ...c }] }))
    const three = [seed, ...later(1)]
    expect(fitCacheMarkers(system, three)).toBe(three)
    const marked = (messages) => fitCacheMarkers(system, messages).map((m) => m.content.map((b) => !!b.cache_control))
    expect(marked([seed, ...later(2)])).toEqual([[false, true], [true], [true]])
    expect(marked([seed, ...later(3)])).toEqual([[false, false], [true], [true], [true]])
    expect(seed.content[0].cache_control).toBeTruthy()
  })
})
