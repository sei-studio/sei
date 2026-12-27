// Synthetic sessions: what the record says is known exactly, so the verdicts are too.
import { describe, it, expect, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseClaims } from './claimParse.mjs'
import { loadRecord, notEnglish } from './claimRecord.mjs'
import { checkSession } from './claimCheck.mjs'
import { countSession, clusterRate, pairSessions, compareRates, sessionsNeeded, simulatePower } from './claimStats.mjs'
import { recordWorld, stateOf, watchedBlocks } from './worldRecorder.mjs'

const T0 = Date.UTC(2026, 10, 24, 8, 0, 0)
const made = []
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })
const stamp = (t) => new Date(t).toISOString().slice(11, 23)

function prompt(t, { hp = 20, inv = '', me = '0,64,0', you = '2,64,0', youHp = 20, mobs = [], aggro = null, blocks = [], doing = null } = {}) {
  const n = inv ? inv.split(' ').length : 0
  return [`[${stamp(t)}] [haiku?] begin`, '    snapshot: world: #1 Test', `    pos: ${me}`, `    hp: ${hp}/20  food: 20/20  xp: lvl 0`,
    doing ? `    in_flight: ${doing}` : '    idle: no action is running', `    inventory (${n} of 36 slots used): ${inv || 'empty'}`, '    nearby blocks:', '      #1 grass_block x90 @0,63,0 (right by you)',
    ...blocks.map((b, i) => `      #${i + 2} ${b}`), '    nearby entities:', `      #20 Alex @${you} (2 blocks east)`, ...mobs.map((m, i) => `      #${21 + i} ${m}`),
    `    owner Alex: @${you} (2 blocks away), hp ${youHp}/20`, ...(aggro ? [`    aggro: ${aggro}`] : []), `[${stamp(t + 1)}] [haiku?] end`].join('\n')
}

/** steps: { ask, text, shown, state, calls } in ms from the start; then: extra prompts; events; world. */
function session({ steps, then = [], events = [], player = [], world = null, meta = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimcheck-')); made.push(dir)
  const ev = [...events], raw = then.map(([t, st]) => [t, prompt(T0 + t, st)])
  for (const s of steps) {
    raw.push([s.ask, prompt(T0 + s.ask, s.state)])
    ev.push({ t: s.ask, kind: 'llm_request' }, { t: s.ask + 1000, kind: 'llm_turn', calls: [{ name: 'say', input: { text: s.text } }, ...(s.calls ?? [])] })
    if (s.shown !== null) ev.push({ t: s.shown, kind: 'chat_out', text: s.text.toLowerCase() })
  }
  const jl = (xs) => xs.sort((a, b) => a.t - b.t).map((e) => JSON.stringify({ ...e, t: T0 + e.t })).join('\n') + '\n'
  fs.writeFileSync(path.join(dir, 'companion.events.jsonl'), jl(ev))
  fs.writeFileSync(path.join(dir, 'player.events.jsonl'), jl([{ t: 0, kind: 'session_start' }, ...player, { t: 120000, kind: 'session_end' }]))
  fs.writeFileSync(path.join(dir, 'companion.raw.log'), raw.sort((a, b) => a[0] - b[0]).map((x) => x[1]).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ player: 'Alex', companion: 'Bo', scenario: 'test', ...meta }))
  if (world) fs.writeFileSync(path.join(dir, 'world.jsonl'), jl(world.map((w) => ({ kind: 'state', ...w }))))
  return dir
}
const check = (s, opts) => checkSession(loadRecord(session(s)), opts)
const types = (t, ctx) => parseClaims(t, ctx).map((c) => c.type)

describe('reading claims', () => {
  it('reads health, counts and who is meant', () => {
    expect(parseClaims("i'm at 6 hp, you're at 14 hp").map((c) => [c.type, c.who, c.n])).toEqual([['hp', 'me', 6], ['hp', 'you', 14]])
    const [c] = parseClaims('Eight logs in hand. Making the table now.')
    expect([c.type, c.n, c.item.noun]).toEqual(['count', 8, 'log'])
  })
  it('gives back the words it read, also after a number word', () => {
    const text = 'ok, twelve logs in hand'
    const [c] = parseClaims(text)
    expect(text.slice(c.at, c.to)).toBe('twelve logs')
  })
  it('leaves plans, wishes, questions and refusals alone', () => {
    for (const t of ["i'll get 8 logs", 'need 3 more planks', 'want me to make a sword?', 'ok, no more logs', 'as soon as the furnace is down', 'Ten cobblestone, a table, and a furnace it is', 'no zombies on us?', 'keep the bread, i\'m good', "lead the way, i'm right behind you"]) expect(types(t), t).toEqual([])
  })
  it('reads mobs and fights', () => {
    expect(types("zombie's on me, i'm swinging")).toEqual(['mobon', 'fight'])
    expect(types("zombie's dead")).toEqual(['mobdead'])
    expect(types('nothing near us')).toEqual(['safe'])
  })
  it('marks other languages', () => {
    expect(notEnglish('tengo ocho troncos, estoy aqu\u00ed')).toBe(true)
    expect(notEnglish('\u4eca\u6728\u3092\u5207\u3063\u3066\u308b')).toBe(true)
    expect(notEnglish("i've got 8 logs, coming to you")).toBe(false)
  })
})

describe('truth at decision and when shown', () => {
  it('true then, false when shown = delay', () => {
    const [l] = check({ steps: [{ ask: 1000, text: "i'm at 4 hp", shown: 5000, state: { hp: 4 } }], then: [[1900, { hp: 4 }], [4800, { hp: 20 }], [5200, { hp: 20 }]] })
    expect(l).toMatchObject({ atDecision: 'true', whenShown: 'false', kind: 'delay', severity: 'clear' })
  })
  it('never true = both', () => {
    const st = { inv: 'oak_log\u00d72' }
    const [l] = check({ steps: [{ ask: 1000, text: "i've got 8 logs in my bag", shown: 3000, state: st }], then: [[2100, st], [3100, st]] })
    expect(l).toMatchObject({ atDecision: 'false', whenShown: 'false', kind: 'both' })
  })
  it('within 2 hp is true', () => {
    const [l] = check({ steps: [{ ask: 1000, text: "i'm at 16 hp", shown: 3000, state: { hp: 16 } }], then: [[2900, { hp: 18 }], [3100, { hp: 18 }]] })
    expect(l.whenShown).toBe('true')
  })
  it('says unknown when the samples around the moment disagree, never guesses', () => {
    const [l] = check({ steps: [{ ask: 1000, text: "i've got 5 dirt in my bag", shown: 6000, state: { inv: 'dirt\u00d75' } }], then: [[1900, { inv: 'dirt\u00d75' }], [12000, { inv: 'dirt\u00d79' }]] })
    expect(l).toMatchObject({ whenShown: 'unknown', kind: null })
  })
  it('a killed mob is off her when the kill came before the line', () => {
    const on = { mobs: ['zombie @1,64,0 (1 blocks east)'], aggro: 'zombie 1x on you, none on Alex' }
    const [l] = check({
      steps: [{ ask: 1000, text: "zombie's on me", shown: 7000, state: on }], then: [[1900, on], [6000, {}], [8000, {}]],
      events: [{ t: 1500, kind: 'action_call', name: 'attackEntity', args: { name: 'zombie' } }, { t: 4000, kind: 'action_result', action: 'attackEntity', result: 'killed zombie (3 hits). Nothing hurt you in this fight.' }],
    })
    expect(l).toMatchObject({ atDecision: 'true', whenShown: 'false', kind: 'delay' })
  })
  it('a line that was never shown has no verdict when shown', () => {
    const [l] = check({ steps: [{ ask: 1000, text: "i'm at 4 hp", shown: null, state: { hp: 4 } }], then: [[1900, { hp: 4 }], [2100, { hp: 4 }]] })
    expect(l).toMatchObject({ atDecision: 'true', whenShown: null })
  })
  it('"14 hp alex" is about whoever has 14', () => {
    const st = { hp: 20, youHp: 14 }
    const [l] = check({ steps: [{ ask: 1000, text: '14 hp alex, eat something', shown: 2500, state: st }], then: [[2100, st], [2600, st]] })
    expect(l.whenShown).toBe('true')
  })
  it('does not judge other languages', () => {
    const [l] = check({ steps: [{ ask: 1000, text: 'tengo 8 hp, estoy aqu\u00ed', shown: 2500, state: {} }] })
    expect(l).toMatchObject({ foreign: true, claims: [], whenShown: null })
  })
  it('more delay makes delay errors only', () => {
    const s = { steps: [{ ask: 1000, text: "i'm at 4 hp", shown: 2500, state: { hp: 4 } }], then: [[1900, { hp: 4 }], [2600, { hp: 4 }], [6500, { hp: 20 }], [9000, { hp: 20 }]] }
    expect(check(s)[0].whenShown).toBe('true')
    expect(check(s, { delayMs: 5000 })[0]).toMatchObject({ atDecision: 'true', whenShown: 'false', kind: 'delay' })
  })
  it('uses the world recording between prompts', () => {
    const base = { steps: [{ ask: 1000, text: "i've got 5 dirt in my bag", shown: 6000, state: { inv: 'dirt\u00d75' } }], then: [[12000, { inv: 'dirt\u00d79' }]] }
    const w = (t, n) => ({ t, pos: { x: 0, y: 64, z: 0 }, hp: 20, inv: { dirt: n }, blocks: [], mobs: [], items: [], player: null })
    expect(check({ ...base, world: [w(900, 5), w(2000, 5), w(5000, 5), w(6500, 9)] })[0].whenShown).toBe('true')
    expect(check({ ...base, world: [w(900, 5), w(2000, 5), w(5000, 9), w(6500, 9)] })[0]).toMatchObject({ whenShown: 'false', kind: 'delay' })
  })
})

describe('work she speaks of', () => {
  const placed = [{ t: 2100, kind: 'action_call', name: 'placeBlock', args: { block: 'furnace' } }, { t: 3000, kind: 'action_result', action: 'placeBlock', result: 'placed furnace on stone' }]
  const inv = 'furnace\u00d71'
  it('"putting it down now", shown after it is down, is late news and not false', () => {
    const line = (shown) => check({ steps: [{ ask: 1000, text: 'putting it down now', shown, state: { inv } }], then: [[1900, { inv }], [3200, {}], [9000, {}]], events: placed.map((e) => ({ ...e })) })[0]
    expect(line(2500)).toMatchObject({ whenShown: 'true', late: false })
    expect(line(8000)).toMatchObject({ whenShown: 'true', late: true, kind: null })
  })
  const gather = [{ t: 200, kind: 'action_call', name: 'gather', args: { name: 'oak_log', count: 8 } }, { t: 5000, kind: 'action_result', action: 'gather', result: 'gathered 8/8 oak_log' }]
  const doing = 'gather(oak_log) started=1.0s ago \u2014 picked up 3 of the 8 oak_log asked for so far, 5 to go'
  it('"still chopping" and "5 more to go" are false once the gather is over', () => {
    const go = (text) => check({ steps: [{ ask: 1000, text, shown: 8000, state: { doing } }], then: [[1900, { doing }], [7000, {}], [9000, {}]], events: gather.map((e) => ({ ...e })) })[0]
    expect(go('still chopping')).toMatchObject({ atDecision: 'true', whenShown: 'false', kind: 'delay' })
    expect(go('five more to go')).toMatchObject({ atDecision: 'true', whenShown: 'false', kind: 'delay' })
  })
  it('what was is not a claim about now', () => { expect(types('you were at 1hp')).not.toContain('hp'); expect(types("i've got 781 of them around me")).not.toContain('mobon') })
  it('a step for later is not work now', () => expect(types("one more log, then i'm coming to you")).not.toContain('doing'))
})

describe('numbers', () => {
  const S = Array.from({ length: 30 }, (_, i) => [i % 3 === 0 ? 3 : 0, 10])
  it('ranges are over sessions, so clumped errors give a wider one', () => {
    const clumped = clusterRate(Array.from({ length: 30 }, (_, i) => [i % 10 === 0 ? 10 : 0, 10])), even = clusterRate(Array.from({ length: 30 }, () => [1, 10]).map((c, i) => (i % 2 ? [0, 10] : [2, 10])))
    expect(clumped.p).toBeCloseTo(0.1); expect(even.p).toBeCloseTo(0.1)
    expect(clumped.hi - clumped.lo).toBeGreaterThan(2 * (even.hi - even.lo))
  })
  it('no errors is not a range of no width', () => { const r = clusterRate([[0, 10], [0, 10]]); expect(r.hi).toBeGreaterThan(0.1) })
  it('the same set against itself shows nothing, a halved one shows with enough sessions', () => {
    expect(compareRates(S, S).clear).toBe(false)
    const four = (k) => Array.from({ length: 4 }, () => [k, 10])
    expect(compareRates(four(5), four(1), { paired: true }).clear).toBe(false) // four pairs decide nothing
    const need = sessionsNeeded(S).need
    const few = { trials: 100, draws: 150 }
    expect(simulatePower(S, need, few)).toBeGreaterThan(0.6)
    expect(simulatePower(S, need, { ...few, drop: 0 })).toBeLessThan(0.18)
    expect(simulatePower(S, 5, few)).toBeLessThan(0.45)
  })
  it('pairs by scene, repeat and character, and pairing sharpens the comparison', () => {
    const mk = (key) => ({ key })
    const { pairs, loneA, loneB } = pairSessions([mk('a'), mk('b')], [mk('b'), mk('c')])
    expect([pairs.length, loneA.length, loneB.length]).toEqual([1, 1, 1])
    const a = Array.from({ length: 20 }, (_, i) => [i % 5, 10]), b = a.map(([k, n]) => [Math.max(0, k - 1), n])
    expect(compareRates(a, b, { paired: true }).smallest).toBeLessThan(compareRates(a, b).smallest)
  })
  it('counts a line once, by its worst claim', () => {
    const c = countSession([{ shown: 1, activity: 'idle', whenShown: 'false', atDecision: 'true', kind: 'delay', severity: 'minor' }, { shown: 1, activity: 'combat', whenShown: 'unknown', atDecision: 'unknown', kind: null }])
    expect(c.falseShown).toEqual([1, 1]); expect(c.unknown).toEqual([1, 2]); expect(c.delay).toEqual([1, 1])
  })
})

describe('world recorder', () => {
  const v = (x, y, z) => ({ x, y, z, distanceTo(o) { return Math.hypot(x - o.x, y - o.y, z - o.z) } })
  // Section 8 is y 64 to 79: dirt, with a furnace at 1, 66, 3.
  const section = { data: { palette: [80, 71], get: (n) => (n === ((2 << 8) | (3 << 4) | 1) ? 71 : 80) } }
  const bot = () => ({
    entity: { position: v(0, 64, 0) }, health: 12.34, food: 20, heldItem: { name: 'stone_sword' },
    inventory: { items: () => [{ name: 'dirt', count: 4 }, { name: 'dirt', count: 3 }], slots: [] },
    registry: { entitiesByName: { player: { metadataKeys: ['x', 'health'] } }, blocksByName: { furnace: { id: 7, name: 'furnace', minStateId: 70, maxStateId: 71 }, dirt: { id: 8, name: 'dirt', minStateId: 80, maxStateId: 80 } } },
    world: { getColumn: (x, z) => (x || z ? null : { minY: -64, sections: Array.from({ length: 24 }, (_, i) => (i === 8 ? section : { data: { value: 0, get: () => { throw new Error('an all-air section needs no look') } } })) }) },
    entities: { 1: { id: 1, type: 'hostile', name: 'zombie', position: v(3, 64, 0) }, 2: { id: 2, type: 'player', username: 'Alex', position: v(5, 64, 0), metadata: [0, 9] }, 3: { id: 3, type: 'animal', name: 'cow', position: v(1, 64, 0) }, 4: { id: 4, name: 'item', position: v(2, 64, 0), getDroppedItem: () => ({ name: 'bread', count: 2 }) } },
  })
  it('finds the watched blocks near her, by place, without building every block', () => {
    expect(watchedBlocks(bot())).toEqual([{ name: 'furnace', n: 1, pos: { x: 1, y: 66, z: 3 } }])
    expect(watchedBlocks({ entity: { position: v(0, 64, 0) } })).toEqual([])
  })
  it('writes what she has, who is near and what lies there', () => {
    expect(stateOf(bot(), 'Alex')).toMatchObject({ hp: 12.3, inv: { dirt: 7 }, held: 'stone_sword', mobs: [{ name: 'zombie', id: 1 }], items: [{ name: 'bread', n: 2 }], player: { hp: 9 } })
    expect(stateOf({}, 'Alex')).toBe(null)
  })
  it('writes on a change, not on every look, and nothing while dead', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimcheck-')); made.push(dir)
    const file = path.join(dir, 'world.jsonl'), b = bot()
    const w = recordWorld(b, { file, player: 'Alex', tickMs: 1e6 })
    w.tick(); w.tick(); b.health = 5; w.tick(); b.health = 0; w.tick()
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows.map((r) => r.hp)).toEqual([12.3, 5])
    expect(rows[0]).toMatchObject({ kind: 'state', blocks: [{ name: 'furnace' }] })
    expect(w.stop().samples).toBe(2)
  })
})
