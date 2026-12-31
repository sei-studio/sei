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
    const state = { cut: 0, lines: [{ at: 0, text: 'ALEX: get 60 logs' }, { at: 4, text: 'ALEX: make it 80' }] }
    const out = fitMessages(list, { state, tokens, limit: 3000 })
    expect(all(out)).toContain('ALEX: make it 80')
    expect(all(out)).not.toContain('"u2"')
    paired(out.slice(1))
  })

  it('too many words of the player: the oldest go, the newest line stays', () => {
    const list = [seed, ...Array.from({ length: 10 }, (_, i) => step(i + 1, [text(`LINE${i} ${'y'.repeat(400)}`)])).flat(), ...step(11)]
    const state = { cut: 0, lines: list.flatMap((m, i) => (i > 0 && all(m).includes('LINE') ? [{ at: i, text: `LINE${i / 2 - 1}` }] : [])) }
    const out = fitMessages(list, { state, tokens, limit: 2000 })
    expect(tokens(out)).toBeLessThanOrEqual(2000)
    expect(all(out)).toContain('LINE9')
    expect(all(out)).not.toContain('LINE0')
  })

  it('nothing to leave out: null', () => {
    expect(fitMessages([seed], { state: { cut: 0, lines: [{ at: 0, text: 'x' }] }, tokens, limit: 10 })).toBeNull()
    expect(fitMessages([seed, ...step(1), ...step(2)], { state: { cut: 0, lines: [{ at: 0, text: 'x' }] }, tokens, limit: 100 })).toBeNull()
  })

  const saying = (n, text, result = 'said') => [
    { role: 'assistant', content: [{ type: 'tool_use', id: `s${n}`, name: 'say', input: { text } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `s${n}`, content: result }] },
  ]
  /** The ids of these say() calls: the ones whose line was sent. */
  const sent = (...n) => new Set(n.map((i) => `s${i}`))
  const steps = (from, n) => Array.from({ length: n }, (_, i) => step(from + i)).flat()
  const first = (out) => out[0].content.map((b) => b.text).join('\n')

  it('what she said in the steps that go stays, in order with their lines, and she is told that she answered', () => {
    const list = [seed, ...saying(1, 'hi alex, on it'), ...step(2, [text('INSTRUCTIONS. ALEX: how many now')]), ...saying(3, 'twelve'), ...saying(4, 'twelve!', 'not sent: you already said exactly this'), ...steps(5, 20)]
    const state = { cut: 0, sent: sent(1, 3), lines: [{ at: 0, text: 'ALEX: get 60 logs' }, { at: 4, text: 'ALEX: how many now' }] }
    const out = fitMessages(list, { state, tokens, limit: 3000 })
    expect(state.cut).toBeGreaterThan(8)
    expect(first(out)).toContain('you: hi alex, on it\nALEX: how many now\nyou: twelve\nYou have already greeted the player and answered what stands above.')
    expect(first(out)).not.toContain('INSTRUCTIONS')
    expect(first(out)).not.toContain('twelve!')
  })

  it('a line she still owes an answer keeps its whole text, also when she said something else since', () => {
    const list = [seed, ...saying(1, 'on it'), ...step(2, [text('INSTRUCTIONS. ALEX: how many now')]), ...saying(3, 'ouch'), ...steps(4, 20)]
    const state = { cut: 0, sent: sent(1, 3), owed: 4, lines: [{ at: 0, text: 'ALEX: get 60 logs' }, { at: 4, text: 'ALEX: how many now' }] }
    const out = fitMessages(list, { state, tokens, limit: 3000 })
    expect(first(out)).toMatch(/you: on it\nyou: ouch\n[^]*INSTRUCTIONS\. ALEX: how many now/)
    // Answered later, in a step that is still there: the first turn does not change for it.
    state.owed = null
    state.sent.add('s99')
    list.push(...saying(99, 'twelve'))
    expect(first(fitMessages(list, { state, tokens, limit: 3300 }))).toBe(first(out))
  })

  it('a very long job keeps her newest lines and her answers, not all of them', () => {
    const list = [seed, ...saying(0, 'FIRST'), ...Array.from({ length: 60 }, (_, i) => saying(i + 1, `chatter ${i}.`)).flat(), ...steps(100, 20)]
    const out = fitMessages(list, { state: { cut: 0, sent: sent(...Array(61).keys()), lines: [{ at: 0, text: 'ALEX: get 60 logs' }] }, tokens, limit: 4000 })
    expect(first(out)).toContain('you: FIRST')
    expect(first(out)).toContain('chatter 59.')
    expect(first(out)).not.toContain('chatter 40.')
  })

  it('a say() of which nothing was sent is not hers, whatever its result says', () => {
    const list = [seed, ...saying(1, '(silence)', 'say: nothing sent (empty after cleanup)'), ...steps(2, 25)]
    const out = fitMessages(list, { state: { cut: 0, sent: sent(), lines: [{ at: 0, text: 'x' }] }, tokens, limit: 3000 })
    expect(first(out)).not.toMatch(/already|silence/)
  })

  it('she said nothing: she is not told that she did', () => {
    const out = fitMessages([seed, ...steps(1, 30)], { state: { cut: 0, lines: [{ at: 0, text: 'x' }] }, tokens, limit: 3000 })
    expect(first(out)).not.toContain('already')
  })
})
