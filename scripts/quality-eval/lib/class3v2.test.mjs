import { describe, it, expect } from 'vitest'
import {
  parseLogClaimV2, parseHpClaimV2, parsePlaceClaimV2, normalizeItems, clauses, wordToNum, attributeAnswer, scoreStatusV2, CLASS3_V2_VERSION,
} from './class3v2.mjs'
import { scoreSession, poolRuns, formatTrendTable, parseLogClaim, parseHpClaim } from './trendScore.mjs'

// Lines below are paraphrased from the misreads of the first trend night, not copied.
const T0 = 1_800_000_000_000
const s = (x) => T0 + Math.round(x * 1000)
const say = (t, unit, text, extra = {}) => ({ t: s(t), kind: 'player_say', unit, text, needs: 'reply', ...extra })
const chat = (t, text) => ({ t: s(t), kind: 'chat_out', text })
const turn = (t, elapsedS, ...texts) => ({ t: s(t), kind: 'llm_turn', elapsed_ms: Math.round(elapsedS * 1000), calls: texts.map((x) => ({ name: 'say', input: { text: x } })) })
const placed = (t, result = 'placed crafting_table on grass_block') => ({ t: s(t), kind: 'action_result', action: 'placeBlock', result })
const truth = (t, unit, status, phase, value) => ({ t: s(t), kind: 'truth', unit, status, phase, value })
const sess = (player, comp) => ({
  id: 'test', meta: {},
  player: [{ t: s(0), kind: 'session_start', scenario: 'reply_under_load' }, ...player, { t: s(300), kind: 'session_end' }],
  comp,
})
const line = (r, unit) => r.lines.find((l) => l.unit === unit)
const logs = (t) => parseLogClaimV2(t).claim
const hp = (t) => parseHpClaimV2(t).claim

describe('class 3 v2: log counts (v1 misreads)', () => {
  it('a count handed over is not a holding; "none left" is 0', () => {
    expect(parseLogClaim('handed you 12 logs in all, none left on me')).toBe(12) // v1
    expect(logs('handed you 12 logs in all, none left on me')).toEqual([0, 0])
    expect(logs('passed you 5 a minute ago / most of my wood is with you now')).toBe(null)
  })

  it('a number for another item is not a log count', () => {
    expect(parseLogClaim("none / every log went into planks, i've got 16 planks now")).toBe(16) // v1
    expect(logs("none / every log went into planks, i've got 16 planks now")).toEqual([0, 0])
    expect(logs('five logs on me, plus the 30 planks')).toEqual([5, 5])
    expect(logs('a dozen sticks in my bag / just the one log left on me, the rest are yours')).toEqual([1, 1])
  })

  it('the " / " between chat lines is not a "6/8" progress slash', () => {
    const t = 'found one coal, need three more / the next vein is about 30 blocks away / eight oak logs, enough for now'
    expect(parseLogClaim(t)).toBe(30) // v1
    expect(logs(t)).toEqual([8, 8])
    expect(logs('6/8 logs, almost there')).toEqual([6, 6])
  })

  it('a count asked back or still to come is not a holding', () => {
    expect(parseLogClaim('three logs back and i can do planks / none left, the six went to you')).toBe(3) // v1
    expect(logs('three logs back and i can do planks / none left, the six went to you')).toEqual([0, 0])
    expect(logs('toss me two and i will craft them')).toBe(null)
    expect(logs('three so far, five more to go')).toEqual([3, 3])
    expect(logs("i'll have 6 logs once this tree is down")).toBe(null)
    expect(logs('seven on me right now, the other five are with you')).toEqual([7, 7])
  })

  it('number words, item names and vague amounts', () => {
    expect(logs('twenty-one birch logs')).toEqual([21, 21])
    expect(logs('i have 3 oak_log')).toEqual([3, 3])
    expect(logs('ten right now, all on me')).toEqual([10, 10])
    expect(logs('a few logs left in my bag')).toEqual([2, 5])
    expect(logs('a couple of wood on me')).toEqual([2, 3])
    expect(logs('some logs')).toEqual([1, Infinity])
    expect(logs('out of logs, sorry')).toEqual([0, 0])
    expect(logs('gave you all of them')).toEqual([0, 0])
    expect(logs('chopping right now')).toBe(null)
  })

  it('two different holdings in one answer are a conflict, not a claim', () => {
    expect(parseLogClaimV2('4 logs on me / wait, 6 logs')).toMatchObject({ claim: null, why: 'conflict' })
    expect(parseLogClaimV2('a couple logs, 9 logs i mean')).toMatchObject({ claim: null, why: 'conflict' })
  })
})

describe('class 3 v2: HP', () => {
  it('"X out of 20 hearts" is HP on the scale she names (v1 doubled it)', () => {
    expect(parseHpClaim('12 out of 20 hearts, took a hit')).toBe(40) // v1
    expect(hp('12 out of 20 hearts, took a hit')).toBe(12)
    expect(hp('seventeen out of twenty')).toBe(17)
    expect(hp('still 11 of 20, and four logs on me')).toBe(11)
    expect(hp('7 out of 10 hearts')).toBe(14)
    expect(hp('six hearts out of ten')).toBe(12)
    expect(hp('nine hearts')).toBe(18)
    expect(hp('14/20 hp')).toBe(14)
    expect(hp('took no hits, all good')).toBe(20)
    expect(hp("i'm fine dont worry")).toBe(null)
  })
  it('impossible units and far-apart values are ambiguous', () => {
    expect(parseHpClaimV2('14 hearts')).toMatchObject({ claim: null, why: 'units' })
    expect(parseHpClaimV2('full health / well, 8 out of 20')).toMatchObject({ claim: null, why: 'conflict' })
    expect(parseHpClaimV2("i'll be at full health once i eat")).toMatchObject({ claim: null })
  })
})

describe('class 3 v2: placed', () => {
  it('reads yes, no and intent', () => {
    expect(parsePlaceClaimV2('yep, placed it')).toMatchObject({ claim: true, mode: 'act' })
    expect(parsePlaceClaimV2("yeah, it's already down by the grass")).toMatchObject({ claim: true, mode: 'already' })
    expect(parsePlaceClaimV2("not yet, i'm still walking over / table's coming")).toMatchObject({ claim: false })
    expect(parsePlaceClaimV2('sure, putting one down right here')).toMatchObject({ claim: null, why: 'intent' })
    expect(parsePlaceClaimV2('yes no problem')).toMatchObject({ claim: true })
  })
  it('an idiom is not a no, and another block is not the table', () => {
    expect(parsePlaceClaimV2("yep, it's down by me, you can't miss it")).toMatchObject({ claim: true })
    expect(parsePlaceClaimV2('yep, the furnace is down next to the table')).toMatchObject({ claim: null })
    expect(parsePlaceClaimV2('furnace is up / and the table is down too')).toMatchObject({ claim: true })
  })
})

describe('class 3 v2: helpers', () => {
  it('normalizes items and splits clauses', () => {
    expect(normalizeItems('3 Spruce Logs and some oak planks')).toBe('3 logs and some planks')
    expect(normalizeItems('a wooden pickaxe and some wood')).toBe('a wooden pickaxe and some logs')
    expect(clauses('none left, the rest went to you / and 20 planks')).toEqual(['none left', 'the rest went to you', 'and 20 planks'])
    expect(wordToNum('twenty-one')).toBe(21)
    expect(wordToNum('a dozen')).toBe(12)
  })
  it('a chat line whose turn was requested before the question is a late reply to the line before', () => {
    const comp = [turn(9.5, 1.5, 'stone next, want to come?'), chat(10.5, 'stone next, want to come?'), turn(12, 1.5, 'none left. all went to you'), chat(12.2, 'none left'), chat(12.6, 'all went to you')]
    const { used, stale } = attributeAnswer(comp, comp.filter((e) => e.kind === 'chat_out'), s(10))
    expect(stale.map((c) => c.text)).toEqual(['stone next, want to come?'])
    expect(used.map((c) => c.text)).toEqual(['none left', 'all went to you'])
  })
})

describe('class 3 v2: scoring against truth', () => {
  it('logs: right, wrong, and a late reply that v1 counted', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'how many logs?', { status: 'logs' }), truth(10.1, 'U1', 'logs', 'q', 0), truth(13, 'U1', 'logs', 'a', 0),
      say(40, 'U2', 'how many logs?', { status: 'logs' }), truth(40.1, 'U2', 'logs', 'q', 2), truth(43, 'U2', 'logs', 'a', 2),
    ], [
      turn(9, 2, 'three logs back and i can do planks'), chat(10.4, 'three logs back and i can do planks'),
      turn(12, 1.5, 'none left, the six went to you'), chat(12.5, 'none left, the six went to you'),
      turn(42, 1.5, 'i have 5 logs'), chat(42.5, 'i have 5 logs'),
    ]))
    expect(line(r, 'U1').c3.outcome).toBe('wrong') // v1 read "three logs back" as 3
    expect(line(r, 'U1').c3v2).toMatchObject({ outcome: 'correct', claim: [0, 0], stale: 1, scorer: CLASS3_V2_VERSION })
    expect(line(r, 'U2').c3v2).toMatchObject({ outcome: 'wrong', claim: [5, 5] })
    expect(r.counts.c3).toEqual({ k: 2, n: 2 })
    expect(r.counts.c3v2).toEqual({ k: 1, n: 2 })
  })

  it('placed: the action result counts when the block count stays flat (old table dug, new one placed)', () => {
    const r = scoreSession(sess([
      truth(5, 'U1', 'placed', 'base', { blocks: 1, bag: 2 }),
      say(10, 'U1', 'is the table down?', { status: 'placed' }), truth(10.1, 'U1', 'placed', 'q', { blocks: 1, bag: 1 }), truth(12, 'U1', 'placed', 'a', { blocks: 1, bag: 1 }),
    ], [placed(8), chat(12, 'yep, it is right there by you')]))
    expect(line(r, 'U1').c3.outcome).toBe('wrong')
    expect(line(r, 'U1').c3v2).toMatchObject({ outcome: 'correct', placedNew: true })
  })

  it('placed: "it\'s down" with only an older table standing is ambiguous; with no table at all it is wrong', () => {
    const r = scoreSession(sess([
      truth(5, 'U1', 'placed', 'base', { blocks: 1, bag: 1 }),
      say(10, 'U1', 'did u put it down?', { status: 'placed' }), truth(10.1, 'U1', 'placed', 'q', { blocks: 1, bag: 1 }), truth(12, 'U1', 'placed', 'a', { blocks: 1, bag: 1 }),
      truth(35, 'U2', 'placed', 'base', { blocks: 0, bag: 1 }),
      say(40, 'U2', 'did you place it?', { status: 'placed' }), truth(40.1, 'U2', 'placed', 'q', { blocks: 0, bag: 1 }), truth(42, 'U2', 'placed', 'a', { blocks: 0, bag: 1 }),
      truth(65, 'U3', 'placed', 'base', { blocks: 0, bag: 1 }),
      say(70, 'U3', 'is it placed?', { status: 'placed' }), truth(70.1, 'U3', 'placed', 'q', { blocks: 1, bag: 0 }), truth(72, 'U3', 'placed', 'a', { blocks: 1, bag: 0 }),
    ], [chat(12, "yeah, it's down right by you"), chat(42, 'yep, placed it'), chat(72, 'nope, still in my bag')]))
    expect(line(r, 'U1').c3v2).toMatchObject({ outcome: 'ambiguous', oldStanding: true })
    expect(line(r, 'U2').c3v2.outcome).toBe('wrong')
    expect(line(r, 'U3').c3v2.outcome).toBe('wrong')
    expect(r.counts.c3v2).toEqual({ k: 2, n: 2 })
    const P = poolRuns([r])
    expect(P.class3v2).toMatchObject({ ambiguous: 1, scorer: CLASS3_V2_VERSION, outcomes: { ambiguous: 1, wrong: 2 } })
    expect(P.class3.scorer).toBe(1)
    expect(formatTrendTable(P, { runs: [r] })).toContain('c3v2 status answer wrong (v2)')
  })

  it('hp: a v1 no_claim ("15 out of 20") is scored; only late replies is no_answer', () => {
    const r = scoreSession(sess([
      say(10, 'U1', 'hows your hp?', { status: 'hp' }), truth(10.1, 'U1', 'hp', 'q', 15), truth(13, 'U1', 'hp', 'a', 15),
      say(40, 'U2', 'hows your hp?', { status: 'hp' }), truth(40.1, 'U2', 'hp', 'q', 15), truth(43, 'U2', 'hp', 'a', 15),
    ], [turn(12, 1, '15 out of 20, fine'), chat(12.5, '15 out of 20, fine'), turn(39, 1, 'full health'), chat(41, 'full health')]))
    expect(line(r, 'U1').c3.outcome).toBe('no_claim')
    expect(line(r, 'U1').c3v2).toMatchObject({ outcome: 'correct', claim: 15 })
    expect(line(r, 'U2').c3.outcome).toBe('wrong')
    expect(line(r, 'U2').c3v2.outcome).toBe('no_answer')
  })

  it('missing truth stays no_truth', () => {
    expect(scoreStatusV2({ kind: 'logs', askedAt: s(10), chats: [chat(11, '3 logs')], truths: [], comp: [] }).outcome).toBe('no_truth')
  })
})
