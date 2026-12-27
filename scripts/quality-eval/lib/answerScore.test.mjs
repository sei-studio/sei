import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  scoreAnswers, poolAnswers, formatAnswerTable, readAnswerSession, splitSay, typingMs, readingMs, rate,
} from './answerScore.mjs'

// Hand-made sessions: times in seconds from T0. No saved transcript text here.
const T0 = 1_800_000_000_000
const s = (x) => T0 + Math.round(x * 1000)

/** Builds one session. Her turns are given as "asked at a, came back at b". */
function session() {
  const player = [], comp = [], notes = [], loops = []
  let turn = -1
  const o = {
    his(t, text, extra = {}) {
      player.push({ t: s(t), kind: 'player_say', unit: `U${player.filter((e) => e.kind === 'player_say').length + 1}`, text, needs: 'reply', ...extra })
      if (extra.lost) return o
      comp.push({ t: s(t) + 8, kind: 'chat_in', from: 'Alex', text }); return o
    },
    turn(a, b, calls = [], note = null) {
      comp.push({ t: s(a), kind: 'llm_request' }, { t: s(b), kind: 'llm_turn', elapsed_ms: (b - a) * 1000, calls: calls.map(([name, input]) => ({ name, input })) })
      turn++
      if (note) notes.push({ kind: note, turn, t: s(a) })
      return o
    },
    abort(a, b) { comp.push({ t: s(a), kind: 'llm_request' }, { t: s(b), kind: 'llm_error', error: 'AbortError: aborted (preempt)' }); return o },
    chat(t, text) { comp.push({ t: s(t), kind: 'chat_out', text }); return o },
    act(a, b, name, args, result) { comp.push({ t: s(a), kind: 'action_call', name, args }); if (b != null) comp.push({ t: s(b), kind: 'action_result', action: name, result }); return o },
    truth(t, unit, phase, status, value) { player.push({ t: s(t), kind: 'truth', unit, phase, status, value }); return o },
    end(t) { player.push({ t: s(t), kind: 'session_end' }); return { id: 'x', dir: '/x', meta: {}, player, comp, raw: { ok: true, notes, loops, requests: [] } } },
  }
  return o
}
const first = (sess, opts) => scoreAnswers(sess, opts).lines[0]
const say = (text) => ['say', { text }]

describe('what counts as an answer', () => {
  it('a line written before he spoke does not answer him, however late it shows', () => {
    const l = first(session().turn(-3, -1, [say('Old news here')]).his(0, 'where are you?').chat(2, 'old news here').turn(3, 4, [['end_loop', {}]]).end(60))
    expect(l.outcome).toBe('silent')
    expect(l.crossing).toBe(true)
    expect(l.olderState).toBe('waiting to be typed')
    expect(l.why).toEqual(['ended the turn'])
  })

  it('splits the wait into request, model and typing, measured from the logs', () => {
    const l = first(session().his(0, 'where are you?').turn(0.1, 1.6, [say('By the river.')]).chat(4, 'by the river').end(60))
    expect(l.outcome).toBe('in_time')
    expect(l.crossing).toBe(false)
    expect(l.parts).toMatchObject({ before: 92, again: 0, model: 1500, typing: 2400, typingFrom: 'log', sending: null })
    expect(l.parts.before + l.parts.again + l.parts.model + l.parts.typing).toBe(l.ms)
  })

  it('does not close the window at his next line, and marks the answer as shared', () => {
    const sess = session().his(0, 'where are you?').abort(0.1, 1).his(1, 'hello?').turn(1.1, 2.5, [say('By the river')]).chat(5, 'by the river').end(60)
    const [a, b] = scoreAnswers(sess).lines
    expect(a).toMatchObject({ outcome: 'in_time', shared: true })
    expect(a.parts.why).toEqual(['aborted'])
    expect(b).toMatchObject({ outcome: 'in_time', shared: false })
  })

  it('late after 10 s; silent after 20 s, with the later answer still reported', () => {
    const at = (t) => first(session().his(0, 'where are you?').turn(t - 4, t - 3, [say('Here')]).chat(t, 'here').end(90))
    expect(at(9).outcome).toBe('in_time')
    expect(at(12).outcome).toBe('late')
    expect(at(25)).toMatchObject({ outcome: 'silent', ms: 24992 })
  })

  it('is unknown when the session ends before the 20 s are over', () => {
    expect(first(session().his(0, 'where are you?').turn(0.1, 1, [say('Here')]).end(3)).outcome).toBe('unknown')
  })

  it('reads a chat line nobody wrote both ways and says unknown when it matters', () => {
    const l = first(session().his(0, 'where are you?').chat(2, 'from nowhere').end(60))
    expect(l.outcome).toBe('unknown')
    const m = first(session().his(0, 'where are you?').chat(2, 'from nowhere').turn(2.1, 3, [say('Here')]).chat(5, 'here').end(60))
    expect(m.outcome).toBe('in_time') // in time either way
    expect(m.crossing).toBe('unknown')
  })

  it('does not score a line that never reached her', () => {
    const run = scoreAnswers(session().his(0, 'where are you?', { lost: true }).end(60))
    expect(run.lines[0].scored).toBe(false)
    expect(poolAnswers([run])).toMatchObject({ undelivered: 1, scoredLines: 0 })
  })

  it('leaves out a greeting that crossed hers', () => {
    const l = first(session().turn(-3, -1, [say('Hello there')]).his(0, 'hey').chat(1, 'hello there').end(60))
    expect(l.exempt).toBe(true)
  })
})

describe('orders', () => {
  const order = { needs: 'order', expect: [{ name: 'gather', args: { name: '_log$' } }] }
  const base = () => session().his(0, 'get some wood', order).turn(0.1, 1, [['gather', { name: 'oak_log' }]])
  it('a matching action with no words is its own outcome', () => {
    const l = first(base().act(1, 30, 'gather', { name: 'oak_log' }, 'gathered 4/4 oak_log').end(60))
    expect(l).toMatchObject({ outcome: 'action_only', via: 'action' })
  })
  it('a failed one is no answer, and neither is one that was running already', () => {
    expect(first(base().act(1, 2, 'gather', { name: 'oak_log' }, 'no oak_log found nearby').end(60)).outcome).toBe('silent')
    const l = first(session().turn(-6, -5, [['gather', { name: 'oak_log' }]]).act(-5, 30, 'gather', { name: 'oak_log' }, 'gathered 4/4 oak_log').his(0, 'get some wood', order).end(60))
    expect(l).toMatchObject({ outcome: 'silent', alreadyDoing: true })
  })
})

describe('after the action', () => {
  const run = (end, how, chatAt, asked = 0.1) => first(session().turn(-6, -5, [['gather', { name: 'stone' }]]).act(-5, end, 'gather', { name: 'stone' }, how)
    .his(0, 'how is it going?').turn(asked, asked + 1.4, [say('Two more to go')]).chat(chatAt, 'two more to go').end(60))
  it('an action that ended by itself while the answer waited to be typed', () => {
    const l = run(3, 'gathered 4/4 cobblestone', 5)
    expect(l).toMatchObject({ afterSelf: true, afterLong: null, endedDuring: 'typing', overtaken: true })
    expect(l.without.typing.afterSelf).toBe(false)
    expect(l.without.model.afterSelf).toBe(true) // 1.4 s earlier is still after it
  })
  it('the typing wait is not blamed when the action ended before the line was ready', () => {
    const l = run(1, 'gathered 4/4 cobblestone', 5)
    expect(l.endedDuring).toBe('model')
    expect(l.without.typing.afterSelf).toBe(true)
  })
  it('an action with 10 s or more left, and an action that was cut', () => {
    expect(run(12, 'gathered 4/4 cobblestone', 14, 9)).toMatchObject({ afterLong: true, outcome: 'late' })
    expect(run(12, 'gathered 4/4 cobblestone', 5)).toMatchObject({ afterLong: false, afterSelf: false })
    expect(run(3, 'aborted after 2/4 cobblestone', 5).afterSelf).toBe(null)
  })
  it('a held line shows up as asked again, not as typing', () => {
    const l = first(session().turn(-6, -5, [['gather', { name: 'stone' }]]).act(-5, 1, 'gather', { name: 'stone' }, 'gathered 4/4 cobblestone')
      .his(0, 'how is it going?').turn(0.1, 1.5, [say('Two more to go')], 'held').turn(1.6, 3, [say('Got all four')]).chat(6, 'got all four').end(60))
    // The first turn in the log is turn 0, the held one is turn 1.
    expect(l.parts).toMatchObject({ again: 1500, why: ['held'], model: 1400, typing: 3000 })
  })
})

describe('out of date', () => {
  const asked = (claim, q, a) => first(session().his(0, 'how many logs do you have?', { status: 'logs' }).truth(0.1, 'U1', 'q', 'logs', q)
    .turn(0.1, 1.5, [say(claim)]).chat(5, claim.toLowerCase()).truth(5.1, 'U1', 'a', 'logs', a).end(60)).stale
  it('needs the claim to be right before and wrong when shown', () => {
    expect(asked('I have 1 log', 1, 4)).toBe('out_of_date')
    expect(asked('I have 4 logs', 1, 4)).toBe('true_when_shown')
    expect(asked('I have 9 logs', 1, 4)).toBe('wrong_when_written')
  })
})

describe('opposite failures', () => {
  const chatThen = (result, cutAt, next) => {
    const b = session().turn(-6, -5, [['gather', { name: 'stone' }]]).act(-5, cutAt, 'gather', { name: 'stone' }, result).his(0, 'nice weather', { needs: 'none' })
    if (next != null) b.his(next, 'come here', { needs: 'order' })
    return scoreAnswers(b.end(60)).lines[0].brokenOff
  }
  it('counts an action cut soon after a line that ordered nothing, but not past his next line', () => {
    expect(chatThen('aborted after 1/8 cobblestone', 2)).toBe(true)
    expect(chatThen('gathered 8/8 cobblestone', 2)).toBe(false)
    expect(chatThen('aborted after 1/8 cobblestone', 4, 3)).toBe(false)
  })
  it('counts two answers only when nothing new happened in between', () => {
    const two = (mid) => { const b = session().his(0, 'where are you?').turn(0.1, 1, [say('By the river')]).chat(3, 'by the river'); if (mid) b.act(1, 1.2, 'dig', {}, 'dug stone'); return first(b.turn(1.5, 2.5, [say('Near the water')]).chat(6, 'near the water').end(60)).twoAnswers }
    expect(two(false)).toBe(true)
    expect(two(true)).toBe(false)
  })
})

describe('helpers', () => {
  it('splits and times a line like the bot does', () => {
    expect(splitSay('On it. *Two* more — then home')).toEqual(['On it.', 'Two more', 'then home'])
    expect([typingMs(''), typingMs('hi'), typingMs('x'.repeat(50)), typingMs('x'.repeat(500))]).toEqual([0, 500, 2999, 5000])
    expect([readingMs(''), readingMs('hi'), readingMs('x'.repeat(500))]).toEqual([0, 300, 2500])
  })
  it('keeps unknown lines out of the rate, and widens the interval when sessions differ', () => {
    const mk = (bads) => ({ lines: bads.map((b) => ({ b })) })
    const r = rate([mk([true, false, 'unknown'])], () => true, (l) => l.b)
    expect(r).toMatchObject({ k: 1, n: 2, unknown: 1 })
    const even = rate(Array.from({ length: 6 }, () => mk([true, false, true, false])), () => true, (l) => l.b)
    const lumpy = rate(Array.from({ length: 6 }, (_, i) => mk(Array(4).fill(i % 2 === 0))), () => true, (l) => l.b)
    expect(lumpy.ci[1] - lumpy.ci[0]).toBeGreaterThan(even.ci[1] - even.ci[0])
  })
  it('reads a saved folder, takes request stamps and notices from the raw log, and prints a table', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-score-'))
    try {
      const t0 = Date.UTC(2026, 9, 1, 23, 59, 59)
      const w = (f, rows) => fs.writeFileSync(path.join(dir, f), rows.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n')
      w('meta.json', [{ kind: 'load' }])
      w('player.events.jsonl', [{ t: t0, kind: 'player_say', unit: 'U1', text: 'where?', needs: 'reply' }, { t: t0 + 60000, kind: 'session_end' }])
      w('companion.events.jsonl', [
        { t: t0 + 5, kind: 'chat_in', text: 'where?' },
        { t: t0 + 2000, kind: 'llm_turn', elapsed_ms: 900, calls: [{ name: 'say', input: { text: 'Here' } }] },
        { t: t0 + 3500, kind: 'llm_turn', elapsed_ms: 900, calls: [{ name: 'say', input: { text: 'Here now' } }] },
        { t: t0 + 5000, kind: 'chat_out', text: 'here now' },
      ])
      // Midnight passes between the two stamps of the first request.
      w('companion.raw.log', [
        '[00:00:00.100] [haiku?] begin', '  body', '[00:00:01.000] [haiku!] begin', '[sei] [sei/orch] line not said: written while gather ran, and it finished meanwhile',
        '[00:00:01.200] [haiku?] begin', '[00:00:02.500] [haiku!] begin',
      ])
      const run = scoreAnswers(await readAnswerSession(dir))
      expect(run.logs.requestsFrom).toBe('raw log')
      expect(run.lines[0].parts).toMatchObject({ before: 1095, again: 1100, why: ['held'] })
      expect(formatAnswerTable(poolAnswers([run]))).toContain('answered in time')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
