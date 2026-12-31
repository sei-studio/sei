// 261231 (T891): what is left out of a long job's history when it no longer fits.
import { describe, it, expect } from 'vitest'
import { fitMessages, STEPS_LEFT_OUT } from './ollamaTrim.js'

const text = (t) => ({ type: 'text', text: t })
const step = (n, extra = []) => [
  { role: 'assistant', content: [{ type: 'tool_use', id: `u${n}`, name: 'dig', input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: `u${n}`, content: 'x'.repeat(100) }, ...extra] },
]
const tokens = (list) => JSON.stringify(list).length
const all = (list) => JSON.stringify(list)
/** Every result has its call in the message right before, and the other way round. */
function paired(list) {
  for (const [i, m] of list.entries()) {
    const uses = m.content.filter?.((b) => b.type === 'tool_use').map((b) => b.id) ?? []
    const results = (list[i + 1]?.content ?? []).filter?.((b) => b.type === 'tool_result').map((b) => b.tool_use_id) ?? []
    expect(results).toEqual(uses)
  }
}
const seed = { role: 'user', content: [text('SEED: get 60 logs')] }

describe('fitMessages', () => {
  it('sends everything while it fits', () => {
    const list = [seed, ...step(1), ...step(2)]
    const state = { cut: 0, lines: [] }
    expect(fitMessages(list, { state, tokens, limit: 1e6 })).toBe(list)
    expect(state.cut).toBe(0)
  })

  it('leaves out whole steps, oldest first, and stays the same for many steps', () => {
    const list = [seed]
    const state = { cut: 0, lines: [] }
    const cuts = []
    for (let n = 1; n <= 60; n++) {
      list.push(...step(n))
      const out = fitMessages(list, { state, tokens, limit: 6000 })
      expect(tokens(out)).toBeLessThanOrEqual(6000)
      expect(all(out)).toContain('SEED: get 60 logs')
      expect(all(out)).toContain(`"u${n}"`)
      paired(out.slice(1))
      if (cuts.at(-1) !== state.cut) cuts.push(state.cut)
    }
    // About every tenth step, not every one.
    expect(cuts.length).toBeLessThan(9)
    expect(all(fitMessages(list, { state, tokens, limit: 6000 }))).toContain(STEPS_LEFT_OUT)
  })

  it('keeps the words of the player from a step that is left out, not its results', () => {
    const list = [seed, ...step(1), ...step(2, [text('ALEX: make it 80')]), ...Array.from({ length: 20 }, (_, i) => step(i + 3)).flat()]
    const state = { cut: 0, lines: [0, 4] }
    const out = fitMessages(list, { state, tokens, limit: 3000 })
    expect(all(out)).toContain('ALEX: make it 80')
    expect(all(out)).not.toContain('"u2"')
    paired(out.slice(1))
  })

  it('too many words of the player: the oldest go, the newest line stays', () => {
    const list = [seed, ...Array.from({ length: 10 }, (_, i) => step(i + 1, [text(`LINE${i} ${'y'.repeat(400)}`)])).flat(), ...step(11)]
    const state = { cut: 0, lines: list.flatMap((m, i) => (i > 0 && all(m).includes('LINE') ? [i] : [])) }
    const out = fitMessages(list, { state, tokens, limit: 2000 })
    expect(tokens(out)).toBeLessThanOrEqual(2000)
    expect(all(out)).toContain('LINE9')
    expect(all(out)).not.toContain('LINE0')
  })

  it('nothing to leave out: null', () => {
    expect(fitMessages([seed], { state: { cut: 0, lines: [0] }, tokens, limit: 10 })).toBeNull()
    expect(fitMessages([seed, ...step(1), ...step(2)], { state: { cut: 0, lines: [0] }, tokens, limit: 100 })).toBeNull()
  })
})
