// 261230 (T857): what stays out after a refusal, and when a line is hidden.
import { describe, it, expect } from 'vitest'
import { createRefusedTalk } from './refusedTalk.js'

/** One line of the player's: asked, and once more without older talk when refused. */
function chat(refuses) {
  const t = createRefusedTalk()
  const talk = []
  const hidden = []
  const call = (id, opts) => {
    const view = talk.filter((x) => !hidden.includes(x))
    const plan = t.plan(view, opts)
    const sent = [...view.filter((x) => !plan.out.includes(x)), ...(id ? [id] : [])]
    const bad = refuses(sent)
    if (bad) hidden.push(...t.refused(plan))
    else t.passed(plan)
    return { bad, sent, plan }
  }
  return {
    t, hidden,
    say(id) {
      const first = call(id, { asked: true })
      const last = first.bad ? call(id, { asked: true, cut: true }) : first
      if (last.bad) t.refusedAlone([id])
      talk.push(id)
      return { calls: first.bad ? 2 : 1, answered: !last.bad, sent: last.sent }
    },
    look: () => call(null, {}),
  }
}

describe('older talk', () => {
  it('is back after one refusal, and stays out after two in a row', () => {
    const bad = { on: false }
    const d = chat((s) => bad.on && s.includes('old'))
    for (const x of ['a', 'old', 'b']) d.say(x)
    bad.on = true
    expect(d.say('c')).toMatchObject({ calls: 2, sent: ['c'] })
    expect(d.say('d')).toMatchObject({ calls: 2, sent: ['d'] })
    expect(d.say('e')).toMatchObject({ calls: 1, sent: ['d', 'e'] })
    expect(d.t.active).toBe(true)
    expect(d.hidden).toEqual([])
  })

  it('one refusal by chance, then a full request: it starts from nothing again', () => {
    let n = 0
    const d = chat(() => [3, 6].includes(n += 1))
    for (const x of ['a', 'b', 'c', 'd', 'e', 'f']) d.say(x)
    expect(d.say('g')).toMatchObject({ calls: 1, sent: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })
  })
})

describe('a line refused with and without older talk', () => {
  it('is read once more when a request without it went through, and hidden when that is refused', () => {
    const c = chat((s) => s.includes('bad'))
    c.say('a')
    expect(c.say('bad')).toMatchObject({ calls: 2, answered: false })
    expect(c.say('b')).toMatchObject({ calls: 1, sent: ['a', 'b'] })
    expect(c.hidden).toEqual([])
    expect(c.t.mayReturn).toEqual(['bad'])
    expect(c.say('c')).toMatchObject({ calls: 2, answered: true, sent: ['c'] })
    expect(c.hidden).toEqual(['bad'])
    // Never again.
    for (const x of ['d', 'e']) expect(c.say(x).calls).toBe(1)
    expect(c.t.active).toBe(false)
  })

  it('refused twice by chance: it is not lost', () => {
    let n = 0
    const c = chat(() => [2, 3].includes(n += 1))
    c.say('a')
    expect(c.say('stop')).toMatchObject({ calls: 2, answered: false })
    c.say('b')
    expect(c.say('c')).toMatchObject({ calls: 1, sent: ['a', 'stop', 'b', 'c'] })
    expect(c.hidden).toEqual([])
    expect(c.t.active).toBe(false)
  })

  it('two in a row: back once a request went through, then both are hidden', () => {
    const c = chat((s) => s.some((x) => x.startsWith('bad')))
    for (const x of ['a', 'bad1', 'bad2']) c.say(x)
    expect(c.say('b')).toMatchObject({ calls: 1, sent: ['a', 'b'] })
    expect(c.t.mayReturn).toEqual(['bad1', 'bad2'])
    expect(c.say('c')).toMatchObject({ calls: 2, answered: true })
    expect(c.hidden).toEqual(['bad1', 'bad2'])
    expect(c.say('d')).toMatchObject({ calls: 1, sent: ['a', 'b', 'c', 'd'] })
  })

  it('every request is refused: nothing is hidden, and all of it is read again once that is over', () => {
    let down = true
    const c = chat(() => down)
    for (const x of ['help', 'stop', 'hey', 'nuts']) c.say(x)
    c.look()
    down = false
    expect(c.look().sent).toEqual([])
    expect(c.say('b')).toMatchObject({ calls: 1, sent: ['help', 'stop', 'hey', 'nuts', 'b'] })
    expect(c.hidden).toEqual([])
    expect(c.t.active).toBe(false)
  })

  it('one of them asked again on its own says nothing about the others', () => {
    const t = createRefusedTalk()
    for (const id of ['a', 'b']) { t.refused(t.plan([])); t.refusedAlone([id]) }
    t.passed(t.plan([]))
    expect(t.refused(t.plan([], { own: ['b'], cut: true, asked: true }))).toEqual(['b'])
    expect(t.waiting).toEqual(['a'])
    t.passed(t.plan([], { own: ['a'], cut: true, asked: true }))
    expect(t.waiting).toEqual([])
  })

  it('refused for its age and request together: neither is ever hidden', () => {
    const c = chat((s) => s.includes('age') && s.includes('ask'))
    for (const x of ['age', 'a', 'ask', 'b', 'c', 'd', 'e']) expect(c.say(x).answered).toBe(true)
    expect(c.hidden).toEqual([])
    expect(c.say('f')).toMatchObject({ calls: 1 })
    expect(c.say('g').sent).not.toContain('ask')
  })
})
