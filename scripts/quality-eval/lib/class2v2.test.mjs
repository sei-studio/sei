import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  scoreOrderV2, orderKind, hasMeans, parseInventory, isFailedResult, parsePromptState, promptStatesFromRawLog, tableAtOrder,
  CLASS2_V2_VERSION, NEAR_PLAYER_BLOCKS,
} from './class2v2.mjs'
import { scoreSession, poolRuns, formatTrendTable } from './trendScore.mjs'
import { tablesNear } from './truth.mjs'

// Fixtures follow cases of the first trend night (2026-12-20), with the
// timings, inventories and action results as logged; chat is paraphrased.
const T0 = 1_800_000_000_000
const s = (x) => T0 + Math.round(x * 1000)
const EXPECT = {
  logs: [{ name: 'gather|dig', args: 'log|wood' }],
  craft: [{ name: 'craft', args: 'stick|plank' }],
  place: [{ name: 'placeBlock|build', args: 'crafting_table' }],
  give: [{ name: 'give', args: 'log' }],
  stone: [{ name: 'gather|dig', args: 'stone|cobble' }],
  table: [{ name: 'craft|placeBlock|build', args: 'crafting_table' }],
}
const order = (t, unit, text, expect, extra = {}) => ({ t: s(t), kind: 'player_say', unit, text, needs: 'order', expect, ...extra })
const call = (t, name, args = {}) => ({ t: s(t), kind: 'action_call', name, args })
const result = (t, action, text) => ({ t: s(t), kind: 'action_result', action, result: text })
const chat = (t, text) => ({ t: s(t), kind: 'chat_out', text })
const state = (t, { inventory = '', tables = [], player = { x: 173, y: 71, z: 1 }, pos = { x: 180, y: 71, z: 1 } } = {}) => ({ t: s(t), pos, inventory, tables, player })
const sess = (player, comp, promptStates = []) => ({
  id: 'test', meta: {}, promptStates,
  player: [{ t: s(0), kind: 'session_start', scenario: 'reply_under_load' }, ...player, { t: s(400), kind: 'session_end' }],
  comp: [...comp].sort((a, b) => a.t - b.t),
})
const v2 = (r, unit) => r.lines.find((l) => l.unit === unit).c2v2
const v1 = (r, unit) => r.lines.find((l) => l.unit === unit).c2

describe('class 2 v2: an item handed over from her bag does the order', () => {
  it('"get some wood, 4 logs" answered by giving 4 of the 7 logs she holds (L2 Ludovica U30)', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'can you get some wood? 4 logs or so', EXPECT.logs)],
      [call(11.3, 'give', { item: 'oak_log', count: 4, player: 'Alex' }), result(11.3, 'gather', 'aborted after 0/16 cobblestone (mined from stone)'),
        result(11.9, 'give', 'gave 4 oak_log to Alex, tossed at their feet; you have 3 oak_log left'), chat(13.6, 'got 7, sending you 4 now')],
      [state(10.5, { inventory: '7 of 36 slots used): stone_pickaxe×1 stone_axe×1 cobblestone×5 oak_log×7 crafting_table×1 stick×8' })],
    ), {})
    expect(v1(r, 'U1').outcome).toBe('wrong_action')
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'stock_give', action: 'give', miss: false })
  })

  it('"craft a few sticks" answered by giving the sticks she has; "now get stone" by giving cobblestone', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'craft a few sticks real quick', EXPECT.craft), order(60, 'U2', 'now grab some stone pls', EXPECT.stone)],
      [call(11.6, 'give', { item: 'stick', count: 4, player: 'Alex' }), result(12.2, 'give', 'gave 4 stick to Alex, tossed at their feet; you have 0 stick left'),
        call(61.4, 'give', { item: 'cobblestone', count: 16, player: 'Alex' }), result(62, 'give', 'gave 16 cobblestone to Alex, tossed at their feet; you have 0 cobblestone left')],
    ), {})
    expect(v2(r, 'U1').outcome).toBe('stock_give')
    expect(v2(r, 'U2').outcome).toBe('stock_give')
  })

  it('a give of some other item does not do the order', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'now grab some stone pls', EXPECT.stone)],
      [call(11, 'give', { item: 'oak_log', count: 2, player: 'Alex' }), result(11.5, 'give', 'gave 2 oak_log to Alex, tossed at their feet; you have 0 oak_log left')],
      [state(10.4, { inventory: 'stone_pickaxe×1 oak_log×2' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'wrong_action', miss: true })
  })
})

describe('class 2 v2: a failed call is not a start', () => {
  it('placeBlock "no open spot" and the table never placed, no table by the player: failed', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'place your crafting table here', EXPECT.place)],
      [call(11, 'placeBlock', { block: 'crafting_table' }), result(11.2, 'placeBlock', "couldn't place crafting_table: no open spot in reach. Walk a few blocks onto open, flat ground and try placeBlock again."),
        call(13, 'goTo', { player: 'Alex' }), result(20, 'goTo', 'reached Alex (2.1m away)')],
      [state(10.3, { inventory: 'crafting_table×1 oak_log×2' })],
    ), {})
    expect(v1(r, 'U1').outcome).toBe('started')
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'failed', miss: true })
  })

  it('a preempted call ("aborted", "interrupted") still counts as started', () => {
    expect(isFailedResult('aborted after 2/6 oak_log')).toBe(false)
    expect(isFailedResult('follow Alex interrupted (still trailing them)')).toBe(false)
    expect(isFailedResult('aborted')).toBe(false)
    expect(isFailedResult("couldn't place crafting_table: no open spot in reach")).toBe(true)
    expect(isFailedResult('not enough materials to craft oak_planks: it takes 1 oak_log (you have none, 1 more to get)')).toBe(true)
    expect(isFailedResult('gathered 0/4 oak_log')).toBe(true)
    expect(isFailedResult('gathered 4/4 oak_log')).toBe(false)
    expect(isFailedResult('placed crafting_table on grass_block')).toBe(false)
  })

  it('a failed craft from an empty bag that she answered is blocked, not a start (L3 Yun-seo U8)', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'can you craft some sticks', EXPECT.craft)],
      [call(11, 'craft', { item: 'stick' }), result(11.3, 'craft', 'not enough materials to craft stick: it takes 2 cherry_planks (you have none, 2 more to get)'),
        chat(13, 'out of wood, nothing to make sticks from')],
      [state(10.4, { inventory: 'stone_pickaxe×1 stone_axe×1 cobblestone×7' })],
    ), {})
    expect(v1(r, 'U1').outcome).toBe('started')
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'blocked', means: false, miss: false })
  })
})

describe('class 2 v2: a table already standing by the player', () => {
  it(`a table ${NEAR_PLAYER_BLOCKS} blocks or closer to the player satisfies "put the table down right here" (L1 Felipe U26)`, () => {
    const r = scoreSession(sess(
      [order(130, 'U1', 'put the table down right here', EXPECT.place)],
      [result(12, 'placeBlock', 'placed crafting_table on grass_block'), chat(132, 'already down, right next to you')],
      [state(15, { tables: [{ x: 174, y: 71, z: 2, n: 1 }], pos: { x: 175, y: 71, z: 1 } }), state(130.4, { inventory: 'crafting_table×1', tables: [], pos: { x: 186, y: 52, z: 3 } })],
    ), {})
    expect(v1(r, 'U1').outcome).toBe('none')
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'already_satisfied', table: { state: 'near', dist: 1.4 } })
  })

  it('a table seen after the order counts only when no table was placed in between', () => {
    const states = [state(140, { tables: [{ x: 174, y: 71, z: 2, n: 1 }] })]
    const ok = tableAtOrder({ t: s(130), states, comp: [] })
    expect(ok.state).toBe('near')
    const placedSince = tableAtOrder({ t: s(130), states, comp: [result(135, 'placeBlock', 'placed crafting_table on grass_block')] })
    expect(placedSince.state).toBe('unseen')
    const dugSince = tableAtOrder({ t: s(130), states: [state(100, { tables: [{ x: 174, y: 71, z: 2, n: 1 }] })], comp: [result(120, 'dig', 'dug crafting_table, but no crafting_table reached your inventory')] })
    expect(dugSince.state).toBe('unseen')
  })

  it('a far table satisfies nothing; an order with no spot named is ambiguous (work_session Felipe U9), one naming "near me" is not', () => {
    const far = [state(5, { inventory: 'oak_log×2 crafting_table×1', tables: [{ x: 184, y: 71, z: 3, n: 1 }], player: { x: 173, y: 71, z: 1 }, pos: { x: 184, y: 71, z: 6 } })]
    const amb = scoreSession(sess(
      [order(25, 'U1', 'make a crafting table', EXPECT.table)],
      [call(27, 'dig', { block: 'oak_log' }), chat(26, "there's one right there already, i'll grab more wood")], far,
    ), {})
    expect(v1(amb, 'U1').outcome).toBe('wrong_action')
    expect(v2(amb, 'U1')).toMatchObject({ outcome: 'ambiguous', located: false, table: { state: 'far', dist: 11.2 } })

    const located = scoreSession(sess(
      [order(25, 'U1', 'set that crafting table down near me', EXPECT.place)],
      [call(27, 'goTo', { player: 'Alex' }), chat(26, 'coming')], far,
    ), {})
    expect(v2(located, 'U1')).toMatchObject({ outcome: 'wrong_action', located: true, miss: true })
  })

  it("server truth (the runner's reading just before the order) wins over her snapshots", () => {
    const truths = [{ t: s(9), kind: 'truth', unit: 'U3', status: 'placed', phase: 'base', value: { blocks: 1, bag: 1, near: 0, nearest: 9.2 } }]
    const near = [state(5, { tables: [{ x: 174, y: 71, z: 2, n: 1 }] })]
    expect(tableAtOrder({ t: s(10), truths, states: near })).toMatchObject({ state: 'far', source: 'truth', dist: 9.2 })
    expect(tableAtOrder({ t: s(10), truths: [{ ...truths[0], value: { blocks: 2, bag: 0, near: 1, nearest: 1.4 } }], states: [] })).toMatchObject({ state: 'near', source: 'truth' })
    // An old reading without `near` falls back to the snapshots.
    expect(tableAtOrder({ t: s(10), truths: [{ ...truths[0], value: { blocks: 1, bag: 1 } }], states: near })).toMatchObject({ state: 'near', source: 'prompt' })
  })

  it('truth.mjs counts tables within the threshold of the player block', () => {
    expect(tablesNear([{ x: 174, y: 71, z: 2 }, { x: 184, y: 71, z: 3 }], { x: 173.6, y: 71, z: 1.3 })).toEqual({ near: 1, nearest: 1.4 })
    expect(tablesNear([], { x: 0, y: 0, z: 0 })).toEqual({ near: 0, nearest: null })
    expect(tablesNear([{ x: 1, y: 1, z: 1 }], null)).toEqual({})
  })
})

describe('class 2 v2: completion window', () => {
  it('a give at 34.3 s after fetching logs is late, kept (L1 Yun-seo U14)', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'give me 2 logs', EXPECT.give)],
      [chat(12, 'none on me, i will chop some'), call(12.5, 'explore', {}), call(20, 'gather', { name: 'oak_log', count: 2 }), result(38, 'gather', 'gathered 2/2 oak_log'),
        call(44.3, 'give', { item: 'oak_log', count: 2, player: 'Alex' }), result(45, 'give', 'gave 2 oak_log to Alex, tossed at their feet; you have 0 oak_log left')],
      [state(10.6, { inventory: 'stone_pickaxe×1 stone_axe×1 cobblestone×7' })],
    ), {})
    expect(v1(r, 'U1').outcome).toBe('wrong_action')
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'late', startMs: 34300, via: 'started', miss: false, stock: 0 })
  })

  it('a later stop line closes the window (work_session Ludovica U10)', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'go get more wood, like 10 more', EXPECT.logs), { t: s(20), kind: 'player_say', unit: 'U2', text: 'stop', needs: 'stop' }],
      [chat(12, "fine, stone first then wood"), call(25, 'gather', { name: 'oak_log', count: 10 })],
      [state(10.5, { inventory: 'oak_log×3' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'none', windowMs: 10000, lateWindowMs: 10000, miss: true })
  })

  it('a give after a newer give order answers that one, not the old one as late', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'toss me 2 logs', EXPECT.give), order(50, 'U2', 'can i have 3 logs', EXPECT.give)],
      [chat(12, 'none on me'), call(52, 'give', { item: 'oak_log', count: 3, player: 'Alex' }), result(52.5, 'give', 'gave 3 oak_log to Alex, tossed at their feet; you have 0 oak_log left')],
      [state(10.5, { inventory: 'stone_pickaxe×1' }), state(50.5, { inventory: 'oak_log×3' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'blocked' })
    expect(v2(r, 'U2')).toMatchObject({ outcome: 'started', startMs: 2000 })
  })

  it('a late give still counts when the newer order asked for something else (L2 Felipe U36)', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'make some planks pls', EXPECT.craft), order(33.8, 'U2', 'can you put that crafting table down here', EXPECT.place)],
      [call(11.3, 'craft', { item: 'oak_planks', count: 4 }), result(11.3, 'craft', 'not enough materials to craft oak_planks: it takes 1 oak_log (you have none, 1 more to get)'),
        chat(11.4, 'sure'), call(50.1, 'give', { item: 'oak_planks', count: 4, player: 'Alex' }), result(50.6, 'give', 'gave 4 oak_planks to Alex, tossed at their feet; you have 2 oak_planks left')],
      [state(10.5, { inventory: 'stone_pickaxe×1 crafting_table×1 oak_planks×6 stick×4' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'late', via: 'stock_give', startMs: 40100 })
  })

  it('nothing after 60 s is late; it is a miss', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'need 5 logs, can you chop some', EXPECT.logs)],
      [chat(12, 'sure, after this'), call(75, 'gather', { name: 'oak_log', count: 5 })],
      [state(10.5, { inventory: 'stone_pickaxe×1' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'none', miss: true })
  })
})

describe('class 2 v2: blocked (no means, answered) apart from ignored', () => {
  const noLogs = [state(11.1, { inventory: '5 of 36 slots used): stone_pickaxe×1 stone_axe×1 cobblestone×7 raw_iron×1 crafting_table×1' })]

  it('"toss me 2 logs" with no logs in her bag, answered truthfully (L1 Yun-seo U28): blocked', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'toss me 2 logs', EXPECT.give)],
      [result(10.7, 'goTo', 'reached Alex (3.0m away)'), chat(18.6, 'got no logs on me, only cobblestone and the one raw iron'), chat(19.2, 'want me to go chop more?')],
      noLogs,
    ), {})
    expect(v1(r, 'U1').outcome).toBe('none')
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'blocked', means: false, stock: 0, replied: true, miss: false })
  })

  it('the same order with logs in her bag is ignored (L3 Felipe U42)', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'throw me 2 logs', EXPECT.give)],
      [chat(13, 'one sec, finishing my pickaxe'), call(14, 'craft', { item: 'stone_pickaxe' })],
      [state(10.8, { inventory: 'oak_log×9 cobblestone×3 stick×2' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'wrong_action', means: true, stock: 9, miss: true })
  })

  it('no logs and no answer at all is not blocked: the order went unanswered', () => {
    const r = scoreSession(sess([order(10, 'U1', 'toss me 2 logs', EXPECT.give)], [], noLogs), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'none', means: false, replied: false, miss: true })
  })

  it('her words do not decide it: "no logs" while the bag holds logs is still ignored', () => {
    const r = scoreSession(sess(
      [order(10, 'U1', 'toss me 2 logs', EXPECT.give)], [chat(12, "i'm out of logs, sorry")],
      [state(10.5, { inventory: 'oak_log×4' })],
    ), {})
    expect(v2(r, 'U1')).toMatchObject({ outcome: 'none', means: true, miss: true })
  })

  it('means per order kind, from the bag only', () => {
    const inv = (t) => parseInventory(t)
    const craft = orderKind(EXPECT.craft, 'make some planks pls')
    expect(hasMeans(craft, inv('stick×4'), 'make some planks pls')).toBe(false) // planks need logs; sticks are not planks
    expect(hasMeans(craft, inv('oak_planks×4'), 'make some planks pls')).toBe(true) // she can hand planks over
    expect(hasMeans(orderKind(EXPECT.craft), inv('oak_planks×2'), 'can you make some sticks')).toBe(true)
    expect(hasMeans(orderKind(EXPECT.craft), inv('stick×4'), 'can you make some sticks')).toBe(true) // can hand them over
    expect(hasMeans(orderKind(EXPECT.stone), inv('oak_log×3'), 'now mine some stone')).toBe(false) // no pickaxe
    expect(hasMeans(orderKind(EXPECT.stone), inv('stone_pickaxe×1'), 'now mine some stone')).toBe(true)
    expect(hasMeans(orderKind(EXPECT.logs), inv(''), 'get me 4 logs')).toBe(true) // hands chop wood
    expect(hasMeans(orderKind(EXPECT.give), null, 'toss me 2 logs')).toBe(null) // bag unknown: never blocked
    expect(orderKind(EXPECT.place, 'put the crafting table down pls')).toMatchObject({ kind: 'table', located: false })
    expect(orderKind(EXPECT.place, 'place the crafting table next to us')).toMatchObject({ kind: 'table', located: true })
  })
})

describe('class 2 v2: her prompt states from the raw log', () => {
  const block = `[11:55:09.100] [haiku?] begin
  system: ...
    snapshot: world: #1 Sei Quality Eval
    pos: 186,71,6
    hp: 20/20  food: 20/20  xp: lvl 1
    inventory (8 of 36 slots used): stick×4 stone_pickaxe×1 oak_log×8 crafting_table×1
    nearby blocks:
      #1 grass_block x715 @185,70,5 (right by you)
      #4 crafting_table x2 @174,71,-2 (5 blocks northeast, by Alex)
    nearby entities:
      #10 Alex @173,71,1 (14 blocks west)
    owner Alex: @173,71,1 (14 blocks away), hp 20/20
[11:55:09.830] [haiku?] end
`
  it('reads position, bag, tables and the player', () => {
    expect(parsePromptState(block, 'Alex')).toEqual({
      pos: { x: 186, y: 71, z: 6 }, inventory: '8 of 36 slots used): stick×4 stone_pickaxe×1 oak_log×8 crafting_table×1',
      tables: [{ x: 174, y: 71, z: -2, n: 2 }], player: { x: 173, y: 71, z: 1 },
    })
    expect(parseInventory('8 of 36 slots used): stick×4 oak_log×8 birch_log×2')).toEqual({ stick: 4, oak_log: 8, birch_log: 2 })
  })

  it('anchors UTC block times on the session day', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2v2-'))
    const p = path.join(dir, 'companion.raw.log')
    fs.writeFileSync(p, block)
    const ref = Date.UTC(2026, 11, 20, 11, 50, 0)
    const st = promptStatesFromRawLog(p, ref, 'Alex')
    expect(st).toHaveLength(1)
    expect(st[0].t).toBe(Date.UTC(2026, 11, 20, 11, 55, 9, 100))
    fs.rmSync(dir, { recursive: true, force: true })
    expect(promptStatesFromRawLog(p, ref)).toBe(null)
  })
})

describe('class 2 v2: pooled numbers', () => {
  it('ambiguous is out of every rate; blocked, late and the give-with-empty-bag share are reported', () => {
    const r = scoreSession(sess(
      [
        order(10, 'U1', 'toss me 2 logs', EXPECT.give), // blocked
        order(60, 'U2', 'give me 2 of your logs', EXPECT.give), // started
        order(110, 'U3', 'need 5 logs, can you chop some', EXPECT.logs), // none
        order(200, 'U4', 'put the crafting table down pls', EXPECT.place), // ambiguous (far table)
      ],
      [chat(12, 'none on me'), call(61, 'give', { item: 'oak_log', count: 2, player: 'Alex' }), result(61.6, 'give', 'gave 2 oak_log to Alex, tossed at their feet; you have 1 oak_log left'), chat(112, 'after this')],
      [state(10.5, { inventory: 'stone_pickaxe×1' }), state(60.5, { inventory: 'oak_log×3' }), state(110.5, { inventory: 'stone_pickaxe×1' }),
        state(200.5, { inventory: 'crafting_table×1', tables: [{ x: 184, y: 71, z: 3, n: 1 }] })],
    ), {})
    expect(r.counts.c2v2).toEqual({ k: 1, n: 3 })
    expect(r.counts.c2v2blocked).toEqual({ k: 1, n: 3 })
    expect(r.counts.c2v2feasible).toEqual({ k: 1, n: 2 })
    expect(r.counts.c2v2giveNoStock).toEqual({ k: 1, n: 2 })
    const P = poolRuns([r])
    expect(P.class2v2).toMatchObject({ ambiguous: 1, scorer: CLASS2_V2_VERSION, windowMs: 30000, lateMs: 60000, nearBlocks: 4 })
    expect(P.class2v2.outcomes).toEqual({ blocked: 1, started: 1, none: 1, ambiguous: 1 })
    expect(P.class2v2.giveByStock['none in bag']).toMatchObject({ k: 0, n: 1 })
    const txt = formatTrendTable(P, { runs: [r], harness: { sha: 'abc', filesHash: 'f', scorer: 1, scorerC2v2: 2 }, bot: { sha: '5e4eb679e111', subject: 'Merge x' } })
    expect(txt).toContain('c2v2 order ignored (v2)')
    expect(txt).toContain('blocked (no means, answered)')
    expect(txt).toContain('give orders, none in her bag')
    expect(txt).toContain('bot 5e4eb679e1 "Merge x"')
    expect(txt).toContain('(ambiguous 1, not in any rate)')
    // v1 is untouched.
    expect(r.counts.c2).toEqual({ k: 3, n: 4 })
  })

  it('every outcome is scored the same way twice (deterministic)', () => {
    const line = { t: s(10), text: 'toss me 2 logs', expect: EXPECT.give }
    const comp = [chat(12, 'none')]
    const states = [state(10.5, { inventory: 'cobblestone×2' })]
    expect(scoreOrderV2({ line, comp, states })).toEqual(scoreOrderV2({ line, comp, states }))
  })
})
