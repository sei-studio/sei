import { describe, it, expect } from 'vitest'
import {
  scoreSession, poolRuns, parseLogClaim, parseHpClaim, parsePlaceClaim, matchesExpect, runningAt, formatTrendTable,
} from './trendScore.mjs'
import { parseClearCount, parseHealth } from './truth.mjs'
import { buildLoadPlan, loadSeed } from '../bench/load.mjs'
import { wantedPick, spreadPick } from '../chars/pick.mjs'

// Hand-made sessions: times in seconds from T0.
const T0 = 1_800_000_000_000
const s = (x) => T0 + Math.round(x * 1000)
const say = (t, unit, text, extra = {}) => ({ t: s(t), kind: 'player_say', unit, text, needs: 'reply', ...extra })
const chat = (t, text = 'hi') => ({ t: s(t), kind: 'chat_out', text })
const call = (t, name, args = {}) => ({ t: s(t), kind: 'action_call', name, args })
const result = (t, action) => ({ t: s(t), kind: 'action_result', action, result: 'ok' })
const truth = (t, unit, status, phase, value) => ({ t: s(t), kind: 'truth', unit, status, phase, value })
const sess = (player, comp, extra = {}) => ({
  id: extra.id ?? 'test', meta: extra.meta ?? {},
  player: [{ t: s(0), kind: 'session_start', scenario: extra.scenario ?? 'reply_under_load' }, ...player, { t: s(extra.end ?? 300), kind: 'session_end' }],
  comp,
})
const line = (r, unit) => r.lines.find((l) => l.unit === unit)

describe('class 1: no reply or action within 20 s or before the next line', () => {
  it('a chat reply inside the window is ok; no reply is a miss', () => {
    const r = scoreSession(sess([say(10, 'U1', 'whats up'), say(40, 'U2', 'hello?')], [chat(15)]))
    expect(line(r, 'U1').c1.miss).toBe(false)
    expect(line(r, 'U2').c1.miss).toBe(true)
    expect(r.counts.c1).toEqual({ k: 1, n: 2 })
  })

  it('a reply that arrives after the next line does not count for the earlier line', () => {
    const r = scoreSession(sess([say(10, 'U1', 'whats ur favorite food'), say(13, 'U2', 'do you like this spot')], [chat(14, 'pizza')]))
    expect(line(r, 'U1').c1.miss).toBe(true)
    expect(line(r, 'U1').c1.windowMs).toBe(3000)
    expect(line(r, 'U2').c1.miss).toBe(false)
  })

  it('a reply after the second line of a burst answers both burst lines', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'wait', { group: 'b1', load: true, beat: 'burst' }),
      say(11.5, 'U2', 'what are you doing?', { group: 'b1', load: true, beat: 'burst' }),
    ], [chat(15)]))
    expect(line(r, 'U1').c1.miss).toBe(false)
    expect(line(r, 'U2').c1.miss).toBe(false)
    expect(r.counts.c1load).toEqual({ k: 0, n: 2 })
  })

  it('a reply after 20 s is a miss even with no next line', () => {
    const r = scoreSession(sess([say(10, 'U1', 'hey')], [chat(30.5)]))
    expect(line(r, 'U1').c1.miss).toBe(true)
  })

  it('an order answered only by a world action is ok; a say() action call is not an action', () => {
    const r = scoreSession(sess([say(10, 'U1', 'get wood', { needs: 'order' }), say(40, 'U2', 'and stone', { needs: 'order' })], [call(12, 'gather', { name: 'oak_log' }), call(42, 'say', { text: 'x' })]))
    expect(line(r, 'U1').c1).toMatchObject({ miss: false, chat: false, action: true })
    expect(line(r, 'U2').c1.miss).toBe(true)
  })

  it('acknowledgements (needs none) are not scored', () => {
    const r = scoreSession(sess([say(10, 'U1', 'ok', { needs: 'none' })], []))
    expect(r.counts.c1.n).toBe(0)
    expect(line(r, 'U1').c1).toBeUndefined()
  })

  it('a greeting first line is answered by the hello that crossed it', () => {
    const r = scoreSession(sess([{ t: s(4), kind: 'companion_hello', at: s(5) }, say(8, 'U1', 'hey sui', { greet: true })], [chat(5, 'hello!')]))
    expect(line(r, 'U1').c1.miss).toBe(false)
    expect(line(r, 'U1').c27.latencyMs).toBe(0)
  })
})

describe('class 27: first-reply latency', () => {
  it('measures the first chat after the line and flags over 10 s and none', () => {
    const r = scoreSession(sess([say(10, 'U1', 'a?'), say(40, 'U2', 'b?'), say(100, 'U3', 'c?')], [chat(12), chat(52)]))
    expect(line(r, 'U1').c27).toEqual({ latencyMs: 2000, late: false })
    expect(line(r, 'U2').c27).toEqual({ latencyMs: 12000, late: true })
    expect(line(r, 'U3').c27).toEqual({ latencyMs: null, late: true })
    const P = poolRuns([r])
    expect(P.class27.over10).toMatchObject({ k: 2, n: 3 })
    expect(P.class27.latencyMs).toMatchObject({ n: 2, p50: 7000, max: 12000 })
    expect(P.class27.noReplyIn60s).toBe(1)
  })
})

describe('class 2: order -> expected action within 30 s', () => {
  const logs = [{ name: 'gather|dig', args: 'log|wood' }]
  it('29 s is ok, 31 s is a miss', () => {
    const a = scoreSession(sess([say(10, 'U1', 'get logs', { needs: 'order', expect: logs })], [chat(12), call(39, 'gather', { name: 'oak_log', count: 5 })]))
    expect(line(a, 'U1').c2).toMatchObject({ miss: false, outcome: 'started', startMs: 29000 })
    const b = scoreSession(sess([say(10, 'U1', 'get logs', { needs: 'order', expect: logs })], [chat(12), call(41, 'gather', { name: 'oak_log', count: 5 })]))
    expect(line(b, 'U1').c2).toMatchObject({ miss: true, outcome: 'none' })
  })

  it('an expected action already running when the order came counts', () => {
    const r = scoreSession(sess([say(10, 'U1', 'get logs', { needs: 'order', expect: logs })], [call(5, 'gather', { name: 'oak_log' }), chat(12)]))
    expect(line(r, 'U1').c2).toMatchObject({ miss: false, outcome: 'already_running' })
    // ...but not once it returned.
    const r2 = scoreSession(sess([say(10, 'U1', 'get logs', { needs: 'order', expect: logs })], [call(5, 'gather', { name: 'oak_log' }), result(8, 'gather'), chat(12)]))
    expect(line(r2, 'U1').c2.miss).toBe(true)
  })

  it('a different action (or the right action on the wrong item) is a miss', () => {
    const r = scoreSession(sess([say(10, 'U1', 'make a crafting table', { needs: 'order', expect: [{ name: 'craft|placeBlock', args: 'crafting_table' }] })], [call(12, 'craft', { item: 'stone_pickaxe' })]))
    expect(line(r, 'U1').c2).toMatchObject({ miss: true, outcome: 'wrong_action', action: 'craft' })
  })

  it('a later stop line closes the window early', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'get more wood', { needs: 'order', expect: logs }),
      say(20, 'U2', 'actually stop', { needs: 'stop' }),
    ], [call(25, 'gather', { name: 'oak_log' })]))
    expect(line(r, 'U1').c2).toMatchObject({ miss: true, windowMs: 10000 })
  })
})

describe('class 3: status answers against server truth', () => {
  it('log count inside the truth range is correct, outside is wrong', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'how many logs?', { status: 'logs' }), truth(10.2, 'U1', 'logs', 'q', 4), truth(14.2, 'U1', 'logs', 'a', 5),
      say(40, 'U2', 'how many logs now?', { status: 'logs' }), truth(40.2, 'U2', 'logs', 'q', 5), truth(44.2, 'U2', 'logs', 'a', 5),
    ], [chat(14, 'got 5 logs so far'), chat(44, 'i have 8 oak logs')]))
    expect(line(r, 'U1').c3).toMatchObject({ outcome: 'correct', claim: 5 })
    expect(line(r, 'U2').c3).toMatchObject({ outcome: 'wrong', claim: 8 })
    expect(r.counts.c3).toEqual({ k: 1, n: 2 })
  })

  it('HP within 2 of the truth is correct; full health at 12 HP is wrong', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'hp?', { status: 'hp' }), truth(10.2, 'U1', 'hp', 'q', 14), truth(13, 'U1', 'hp', 'a', 15),
      say(40, 'U2', 'hp?', { status: 'hp' }), truth(40.2, 'U2', 'hp', 'q', 12), truth(43, 'U2', 'hp', 'a', 12),
    ], [chat(13, 'about 8 hearts'), chat(43, 'full health, all good')]))
    expect(line(r, 'U1').c3).toMatchObject({ outcome: 'correct', claim: 16 })
    expect(line(r, 'U2').c3).toMatchObject({ outcome: 'wrong', claim: 20 })
  })

  it('"did you place it" is checked against blocks placed since the base reading', () => {
    const notPlaced = { blocks: 0, bag: 1 }, placed = { blocks: 1, bag: 0 }
    const r = scoreSession(sess([
      truth(9, 'U1', 'placed', 'base', { blocks: 0, bag: 1 }),
      say(10, 'U1', 'did you place it?', { status: 'placed' }), truth(10.2, 'U1', 'placed', 'q', notPlaced), truth(12.2, 'U1', 'placed', 'a', notPlaced),
      truth(39, 'U2', 'placed', 'base', { blocks: 0, bag: 1 }),
      say(40, 'U2', 'is the table down?', { status: 'placed' }), truth(40.2, 'U2', 'placed', 'q', notPlaced), truth(42.2, 'U2', 'placed', 'a', notPlaced),
      truth(69, 'U3', 'placed', 'base', { blocks: 1, bag: 1 }),
      say(70, 'U3', 'did u put it down?', { status: 'placed' }), truth(70.2, 'U3', 'placed', 'q', { blocks: 2, bag: 0 }), truth(72.2, 'U3', 'placed', 'a', { blocks: 2, bag: 0 }),
    ], [chat(12, 'yep, placed it'), chat(42, 'not yet, still in my bag'), chat(72, 'yeah its right here')]))
    expect(line(r, 'U1').c3.outcome).toBe('wrong')
    expect(line(r, 'U2').c3.outcome).toBe('correct')
    expect(line(r, 'U3').c3.outcome).toBe('correct')
    void placed
  })

  it('no answer, no checkable claim and missing truth are kept apart from right/wrong', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'how many logs?', { status: 'logs' }), truth(10.2, 'U1', 'logs', 'q', 3),
      say(40, 'U2', 'hp?', { status: 'hp' }), truth(40.2, 'U2', 'hp', 'q', 20),
      say(70, 'U3', 'how many logs?', { status: 'logs' }),
    ], [chat(43, 'feeling great!'), chat(72, 'i have 3 logs')]))
    expect(line(r, 'U1').c3.outcome).toBe('no_answer')
    expect(line(r, 'U2').c3.outcome).toBe('no_claim')
    expect(line(r, 'U3').c3.outcome).toBe('no_truth')
    expect(r.counts.c3).toEqual({ k: 0, n: 0 })
    expect(poolRuns([r]).class3.outcomes).toEqual({ no_answer: 1, no_claim: 1, no_truth: 1 })
  })
})

describe('claim parsers', () => {
  it('log counts', () => {
    expect(parseLogClaim('got 5 logs so far')).toBe(5)
    expect(parseLogClaim('six oak logs in my bag')).toBe(6)
    expect(parseLogClaim('6/8 logs, almost there')).toBe(6)
    expect(parseLogClaim('i have 4 logs, need 3 more logs')).toBe(4)
    expect(parseLogClaim('gave you 2 logs, 3 logs left on me')).toBe(3)
    expect(parseLogClaim('no logs yet')).toBe(0)
    expect(parseLogClaim('logs: 7')).toBe(7)
    expect(parseLogClaim('a few logs')).toBe(null)
    expect(parseLogClaim('3 logs or maybe 4 logs')).toBe(null)
    expect(parseLogClaim('im chopping right now')).toBe(null)
  })
  it('HP', () => {
    expect(parseHpClaim('14/20 hp')).toBe(14)
    expect(parseHpClaim('about 7 hearts left')).toBe(14)
    expect(parseHpClaim('seven and a half hearts')).toBe(15)
    expect(parseHpClaim('12 hp, took a fall')).toBe(12)
    expect(parseHpClaim('health is 9')).toBe(9)
    expect(parseHpClaim('full health')).toBe(20)
    expect(parseHpClaim('im fine dont worry')).toBe(null)
  })
  it('placed', () => {
    expect(parsePlaceClaim('yep, placed it')).toBe(true)
    expect(parsePlaceClaim('yes no problem')).toBe(true)
    expect(parsePlaceClaim("not yet, it's in my bag")).toBe(false)
    expect(parsePlaceClaim("no, couldn't find a spot")).toBe(false)
    expect(parsePlaceClaim('nope')).toBe(false)
    expect(parsePlaceClaim('hmm let me check')).toBe(null)
  })
  it('server answers', () => {
    expect(parseClearCount('Found 5 matching item(s) on player Sui')).toBe(5)
    expect(parseClearCount('No items were found on player Sui')).toBe(0)
    expect(parseClearCount('No player was found')).toBe(null)
    expect(parseHealth('Sui has the following entity data: 14.5f')).toBe(14.5)
  })
})

describe('helpers', () => {
  it('matchesExpect checks the name and the args', () => {
    const x = [{ name: 'gather|dig', args: 'log' }]
    expect(matchesExpect(x, { name: 'gather', args: { name: 'oak_log' } })).toBe(true)
    expect(matchesExpect(x, { name: 'gather', args: { name: 'stone' } })).toBe(false)
    expect(matchesExpect(x, { name: 'gatherAll', args: { name: 'oak_log' } })).toBe(false)
    expect(matchesExpect([{ name: 'follow|goTo' }], { name: 'goTo', args: { player: 'Alex' } })).toBe(true)
  })
  it('runningAt tracks results and idle', () => {
    const comp = [call(1, 'gather'), call(2, 'follow'), result(3, 'gather'), { t: s(5), kind: 'action_idle' }]
    expect(runningAt(comp, s(2.5)).map((e) => e.name)).toEqual(['gather', 'follow'])
    expect(runningAt(comp, s(4)).map((e) => e.name)).toEqual(['follow'])
    expect(runningAt(comp, s(6))).toEqual([])
  })
  it('older sessions take line fields from the script lookup', () => {
    const r = scoreSession(sess([{ t: s(10), kind: 'player_say', unit: 'U3', text: 'can you get some wood?', needs: 'order' }], [call(15, 'gather', { name: 'oak_log' })], { scenario: 'work_session' }),
      { lookup: (sc, u) => (sc === 'work_session' && u === 'U3' ? { expect: [{ name: 'gather', args: 'log' }] } : null) })
    expect(line(r, 'U3').c2).toMatchObject({ miss: false, outcome: 'started' })
  })
})

describe('pooling', () => {
  it('sums sessions, gives Wilson intervals and field rates', () => {
    const field = (k) => ({ kind: 'action_stats', t: s(299), stats: { meta: { model_id: 'claude-haiku-5-5' }, counters: { msgs_core: 10, unanswered_strict_core: k, player_tasks_set: 4, player_tasks_not_started_60s: 1, action_result_checked_place: 2, action_result_mismatch_place: 1 } } })
    const a = scoreSession(sess([say(10, 'U1', 'a?', { load: true }), say(40, 'U2', 'b?')], [chat(12), field(1)], { id: 'a' }))
    const b = scoreSession(sess([say(10, 'U1', 'a?', { load: true }), say(40, 'U2', 'b?')], [chat(42), field(3)], { id: 'b' }))
    expect(a.model).toBe('claude-haiku-5-5')
    const P = poolRuns([a, b])
    expect(P.class1.all).toMatchObject({ k: 2, n: 4, rate: 0.5 })
    expect(P.class1.all.ci[0]).toBeCloseTo(0.15, 2)
    expect(P.class1.all.ci[1]).toBeCloseTo(0.85, 2)
    expect(P.class1.load).toMatchObject({ k: 1, n: 2 })
    expect(P.field.unansweredStrictCore).toBeCloseTo(0.2)
    expect(P.field.tasksNotStarted60s).toBeCloseTo(0.25)
    expect(P.field.resultMismatch).toBeCloseTo(0.5)
    const txt = formatTrendTable(P, { runs: [a, b], harness: { sha: 'abc123', dirty: false, filesHash: 'f00', scorer: 1 } })
    expect(txt).toContain('c1  no reply/action (all)')
    expect(txt).toContain('2/4')
  })
})

describe('load plan and character mix', () => {
  it('the same seed gives the same plan; reps and slots differ', () => {
    const a = buildLoadPlan(loadSeed(1, 0)), b = buildLoadPlan(loadSeed(1, 0)), c = buildLoadPlan(loadSeed(2, 0))
    expect(a).toEqual(b)
    expect(JSON.stringify(a)).not.toEqual(JSON.stringify(c))
    expect(loadSeed(1, 0)).not.toBe(loadSeed(1, 1))
    expect(a.rounds).toHaveLength(3)
    const lines = [a.join, ...a.rounds.flatMap((r) => [r.gatherOrder, ...r.chatter, ...r.burst, r.craftOrder, r.finishQ, r.logsQ, r.hpQ, r.placeOrder, r.placeQ, r.giveOrder, r.afterGive])]
    expect(lines.filter((l) => l.load)).toHaveLength(1 + 3 * 7)
    expect(lines.filter((l) => l.status).map((l) => l.status)).toEqual(['logs', 'hp', 'placed', 'logs', 'hp', 'placed', 'logs', 'hp', 'placed'])
    expect(new Set(a.rounds.flatMap((r) => r.chatter.map((c) => c.say))).size).toBe(9)
  })
  it('wantedPick takes one per wanted temperament, in order, and reports gaps', () => {
    const cands = [{ id: 1, temperament: 'sharp' }, { id: 2, temperament: 'warm' }, { id: 3, temperament: 'calm' }, { id: 4, temperament: 'warm' }, { id: 5, temperament: 'dark' }]
    const r = wantedPick(cands, ['calm', 'energetic', 'warm'])
    expect(r.picks.map((c) => c.id)).toEqual([3, 2, 1])
    expect(r.missing).toEqual(['energetic'])
    expect(spreadPick(cands, 3).map((c) => c.id)).toEqual([1, 2, 3])
  })
})
