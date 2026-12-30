// 261230 (T857): one older line gets every request refused. Which one?
import { expect, it } from 'vitest'
import { createHunt, HUNT_EXTRA_CALLS, HUNT_TESTS } from './refusedHunt.js'

/** Player lines against a provider that refuses `bad`; each adds itself and an answer to the talk. */
function play({ older, bad, lines, unanswered = [], other = false }) {
  const hunt = createHunt()
  const talk = [...older]
  const kept = []
  let extra = 0
  for (let n = 0; n < lines; n += 1) {
    const seen = talk.filter((id) => !kept.includes(id))
    const plan = hunt.plan(seen, { test: true, unanswered: unanswered.filter((id) => seen.includes(id)) })
    if (other || seen.some((id) => bad.includes(id) && !plan.out.includes(id))) {
      extra += 1
      kept.push(...hunt.fineWithout(plan, seen))
    } else hunt.accepted(plan)
    talk.push(`q${n}`, `a${n}`)
  }
  return { hunt, kept, extra }
}
const rows = (n) => Array.from({ length: n }, (_, i) => `r${i}`)

it('ends on the one line, wherever it is, for a handful of extra calls', () => {
  for (const at of [0, 1, 17, 38, 39]) {
    const { kept, extra, hunt } = play({ older: rows(40), bad: [`r${at}`], lines: 20 })
    expect(kept).toEqual([`r${at}`])
    expect(extra).toBeLessThanOrEqual(2 + HUNT_TESTS)
    expect(hunt.active).toBe(false)
  }
})

it('a refusal that was chance keeps nothing from her', () => {
  const hunt = createHunt()
  for (let i = 0; i < 5; i += 1) {
    expect(hunt.fineWithout(hunt.plan(rows(3), { test: true }), rows(3))).toEqual([])
    hunt.accepted(hunt.plan(rows(3), { test: true }))
  }
  expect(hunt.active).toBe(false)
})

it('looks at the lines that got no answer first', () => {
  const { kept, extra } = play({ older: rows(20), bad: ['r19'], unanswered: ['r19'], lines: 8 })
  expect(kept).toEqual(['r19'])
  expect(extra).toBe(3)
})

it('two bad lines are both found', () => {
  expect(play({ older: rows(16), bad: ['r2', 'r12'], lines: 40 }).kept.sort()).toEqual(['r12', 'r2'])
})

it('a turn nobody waits for brings nothing back', () => {
  const hunt = createHunt()
  for (let i = 0; i < 2; i += 1) hunt.fineWithout(hunt.plan(rows(4), { test: true }), rows(4))
  hunt.accepted(hunt.plan(rows(4)))
  expect(hunt.plan(rows(4))).toEqual({ out: rows(4), back: [] })
  expect(hunt.plan(rows(4), { test: true }).back).toHaveLength(2)
})

it('is over once the lines are too old to be in the talk', () => {
  const hunt = createHunt()
  for (let i = 0; i < 2; i += 1) hunt.fineWithout(hunt.plan(rows(4), { test: true }), rows(4))
  hunt.plan(rows(4))
  expect(hunt.active).toBe(true)
  expect(hunt.plan(['n1'], { test: true })).toEqual({ out: [], back: [] })
  expect(hunt.active).toBe(false)
})

it('when it is none of the lines, nothing is kept from her and the search ends', () => {
  const { hunt, kept } = play({ older: rows(12), bad: [], other: true, lines: HUNT_EXTRA_CALLS * 3 })
  expect(kept).toEqual([])
  expect(hunt.spent).toBe(true)
})
