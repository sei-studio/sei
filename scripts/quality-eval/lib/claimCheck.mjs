// scripts/quality-eval/lib/claimCheck.mjs: is what she says about the game
// true? Decided by code from the saved record: no judge, no model calls.
//
// Each claim (lib/claimParse.mjs) is checked three times:
//   given     against the snapshot in the prompt she answered
//   decision  against the game when the line was written (llm_turn)
//   shown     against the game when that part of the line reached chat
// Each answer is 'true', 'false' or 'unknown'. Between two samples of the
// world that disagree, with nothing in the log to say when the change came,
// the answer is unknown: it is never the likelier one.
//
// KIND of a claim that is false when shown
//   delay   it was true when she wrote it, or in the snapshot she was given,
//           and stopped being true before the player read it (`moved`: while
//           'typing' it out, or while 'writing', i.e. the model call)
//   both    it was false when she wrote it and false in what she was given
//   unsure  false when shown, but the record cannot say what it was before
// A claim false at the decision and true when shown is `early` (she spoke
// ahead of her own action): counted, not a failure for the player.
//
// SEVERITY: `clear` would mislead a player, `minor` would not: see severity().
import { parseClaims, itemMatcher, LOGS } from './claimParse.mjs'
import { dist, shownAt } from './claimRecord.mjs'

// Bump when a rule changes: numbers of two versions must not be compared.
export const CLAIM_CHECK_VERSION = 3

export const HP_TOL = 2
const T = 'true', F = 'false', U = 'unknown'
const WORLD_HOLD_MS = 2600      // a sample this close stands for the moment itself
const both = (vs) => (vs.length && vs.every((v) => v.v === vs[0].v) ? vs[0] : vs.length ? { v: U, why: `samples disagree: ${vs.map((v) => v.why).join(' / ')}` } : { v: U, why: 'no sample' })
/** An action over for this long when the words show makes "doing it now" late. */
const OVER_MS = 1000

// ── the world at a moment ───────────────────────────────────────────────

function lifeOf(rec, t) {
  let from = -Infinity, to = Infinity
  for (const d of rec.deaths) { if (d <= t) from = Math.max(from, d); else to = Math.min(to, d) }
  return [from, to]
}

/** The samples just before and after t, in the same life. */
export function bracket(rec, t, has) {
  const [from, to] = lifeOf(rec, t)
  let prev = null, next = null
  for (const s of rec.samples) {
    if (s.t <= from || s.t >= to || (has && !has(s))) continue
    if (s.t <= t) prev = s
    else { next = s; break }
  }
  return { prev, next, from, to }
}

/** The recorded world state in force at t, when the session has the recorder. */
function worldAt(rec, t, has) {
  if (!rec.world?.length) return null
  let lo = 0, hi = rec.world.length - 1
  if (rec.world[0].t > t) return null
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rec.world[m].t <= t) lo = m; else hi = m - 1 }
  const s = rec.world[lo]
  return t - s.t <= WORLD_HOLD_MS && (!has || has(s)) ? s : null
}

/**
 * Judge a fact at t from the samples around it.
 * test(sample) -> { v, why, ... }
 * changes: times at which the log says this fact changed. They tell which side
 *   of a change t is on, so only the right sample is used.
 * alone: how old a single sample may be (ms).
 */
function atMoment(rec, t, test, { has, changes = [], alone = 3000, maxGap = 40000 } = {}) {
  const b = bracket(rec, t, has)
  let { prev, next } = b
  if (prev && t - prev.t > maxGap) prev = null
  if (next && next.t - t > maxGap) next = null
  // A world sample holds until the next one, which is at most 2 s away.
  const w = worldAt(rec, t, has)
  if (w) return { ...test(w), at: w.t }
  const before = prev && changes.some((x) => x > prev.t && x <= t)
  const after = next && changes.some((x) => x > t && x <= next.t)
  if (prev && next) {
    if (before && !after) return { ...test(next), at: next.t }
    if (after && !before) return { ...test(prev), at: prev.t }
    const a = test(prev), c = test(next)
    if (a.v !== c.v && !before && !after) {
      if (t - prev.t <= 300 && next.t - t > 1500) return a
      if (next.t - t <= 300 && t - prev.t > 1500) return c
    }
    return both([a, c])
  }
  const one = prev && !before ? prev : next && !after ? next : null
  if (one && (Math.abs(one.t - t) <= alone || (one === prev && !next && t - prev.t <= alone))) return { ...test(one), at: one.t }
  return { v: U, why: 'no sample near enough' }
}

const running = (rec, t, names, slack = 0) => rec.actions.filter((a) => a.t0 <= t + slack && a.t1 > t && (!names || names.includes(a.name)))
const FAILED = /\babort|\bcan't\b|\bcouldn't\b|\bcould not\b|\bnot enough\b|FAILED|\bstopped\b|\berror\b|\btimeout\b|\brefus|^no\b|\bnothing\b.*\b(?:built|given)|\bcant_reach\b|\bstuck\b|\bis not\b|gathered 0\/|\bout of range\b|still missing|^did not/i
const failed = (r) => FAILED.test(String(r ?? '').replace(/Nothing hurt you in this fight/g, '').replace(/it is in your inventory, not placed yet/g, '').replace(/skipped \d+ you could not reach[^)]*/g, ''))
const resultsBefore = (rec, t, names, within = Infinity) => rec.actions.filter((a) => a.result !== null && a.t1 <= t + 250 && a.t1 >= t - within && (!names || names.includes(a.name)))

// ── bag ────────────────────────────────────────────────────────────────

function bagCounts(inv, match) {
  const xs = Object.entries(inv ?? {}).filter(([n]) => match(n)).map(([, c]) => c)
  return { sum: xs.reduce((a, b) => a + b, 0), each: xs }
}
const hasInv = (s) => s.inv !== null

/** Times the log says the count of an item changed (results that name it). */
function bagChanges(rec, match) {
  const out = []
  for (const a of rec.actions) {
    if (!a.result) continue
    if (/^(?:goTo|follow|find|openFurnace)$/.test(a.name)) continue
    const words = [...a.result.matchAll(/\b[a-z]+(?:_[a-z]+)*\b/g)].map((m) => m[0])
    if (words.some(match)) out.push(a.t1)
  }
  return out
}

/** How many of an item she collected lately, as her own results put it. */
function obtained(rec, t, match, within = 240000) {
  const out = []
  let run = 0
  const born = lifeOf(rec, t)[0]
  for (const a of resultsBefore(rec, t, null, within)) {
    if (a.t1 <= born) continue
    for (const m of a.result.matchAll(/(?:gathered|aborted after) (\d+)\/\d+ ([a-z_]+)/g)) if (match(m[2])) { out.push(+m[1]); run += +m[1] }
    for (const m of a.result.matchAll(/(?:picked up|took|crafted|picking up|made|smelted|[;,]) (\d+) ([a-z_]+)/g)) if (match(m[2])) { out.push(+m[1]); run += +m[1] }
    const total = /you have (\d+) now/.exec(a.result); if (total && a.name === 'dig' && [...a.result.matchAll(/[a-z_]+/g)].some((w) => match(w[0]))) out.push(+total[1])
  }
  if (run) out.push(run)
  // The running gather counts too.
  const { prev, next } = bracket(rec, t, (s) => !!s.doing)
  for (const s of [prev, next]) {
    const m = /picked up (\d+) of the \d+ ([a-z_]+)/.exec(s?.doing ?? '')
    if (m && match(m[2]) && Math.abs(s.t - t) < 15000) out.push(+m[1])
  }
  return out
}

/** Smelting estimate: ingots that should be out by t (10 s each once lit). */
function smelted(rec, t) {
  let n = 0, seen = false, open = 0
  for (const a of rec.actions) {
    if (a.result === null || a.t1 > t) continue
    const m = /smelting (\d+) raw_/.exec(a.result)
    if (a.name === 'smeltInput' && m) {
      seen = true
      const fuel = /needs fuel/.test(a.result) ? rec.actions.find((b) => b.name === 'addFuel' && b.t1 > a.t1 && !failed(b.result))?.t1 : a.t1
      const done = fuel && fuel <= t ? Math.min(+m[1], Math.floor((t - fuel) / 10000)) : 0
      n += done; open += +m[1] - done
    }
    const o = /output (?:(\d+) )?iron_ingot(?:[ ×x](\d+))?/.exec(a.result)
    if (o) { seen = true; n = Math.max(n, +(o[1] ?? o[2] ?? 1)) }
  }
  return { seen, n, open }
}

const SPECIFIC_PLACE = { table: 'crafting_table', 'crafting table': 'crafting_table', furnace: 'furnace', bed: null, door: null, chest: 'chest', torch: 'torch', torche: 'torch', slab: null, cobble: 'cobblestone', cobblestone: 'cobblestone', dirt: 'dirt' }
function placeMatcher(what) {
  if (SPECIFIC_PLACE[what]) return (n) => n === SPECIFIC_PLACE[what] || n === `wall_${SPECIFIC_PLACE[what]}`
  return (n) => n === what || n.endsWith(`_${what}`)
}

const RES = {
  tree: (n) => LOGS(n) || /_leaves$/.test(n), log: LOGS, wood: LOGS, oak: (n) => /^oak_(log|leaves)$/.test(n), acacia: (n) => /^acacia_(log|leaves)$/.test(n),
  iron: (n) => /iron_ore$/.test(n), coal: (n) => /coal_ore$/.test(n), copper: (n) => /copper_ore$/.test(n), stone: (n) => /^(stone|cobblestone|andesite|diorite|granite|deepslate|tuff)$/.test(n), cobblestone: (n) => /^(stone|cobblestone)$/.test(n), cobble: (n) => /^(stone|cobblestone)$/.test(n), water: (n) => n === 'water',
}
const resMatcher = (r) => RES[r] ?? RES[r.replace(/s$/, '')] ?? placeMatcher(r.replace(/s$/, ''))

// ── mobs ───────────────────────────────────────────────────────────────

const reach = (mob) => (mob === 'skeleton' || mob === 'stray' || mob === 'witch' ? 18 : 7)
function mobDists(s, mob, who) {
  return s.mobs.filter((m) => !mob || m.name === mob || (mob === 'zombie' && /zombie|husk|drowned/.test(m.name))).map((m) => {
    const me = dist(m.pos, s.pos), you = dist(m.pos, s.player?.pos)
    const xs = who === 'me' ? [me] : who === 'you' ? [you ?? me] : [me, you]
    return Math.min(...xs.filter((x) => x !== null))
  }).filter(Number.isFinite).sort((a, b) => a - b)
}
/** Mobs her snapshot's aggro line names on someone: the entity list can miss them. */
const aggroOn = (s, mob, who) => (s.aggro ?? []).filter((a) => (!mob || a.name === mob || (mob === 'zombie' && /zombie|husk|drowned/.test(a.name))) && (who === 'us' || a.who === who)).reduce((n, a) => n + a.n, 0)
const deathsOf = (rec, mob) => rec.mobDeaths.filter((d) => !mob || d.name === mob || (mob === 'zombie' && /zombie|husk|drowned/.test(d.name)))

// ── one claim at one moment ────────────────────────────────────────────

/**
 * Verdict for claim c at time t: { v, why, off?, by? }.
 * o.decided: when the line was written. o.only: judge on this one sample.
 */
export function truthAt(rec, c, t, o = {}) {
  const look = (test, opts) => (o.only ? test(o.only) : atMoment(rec, t, test, opts))
  look.only = !!o.only
  look.wasTrue = !!o.wasTrue
  switch (c.type) {
    case 'hp': {
      const get = (s) => (c.who === 'you' ? s.player?.hp ?? null : s.hp)
      const test = (s) => {
        const h = get(s)
        if (h === null) return { v: U, why: 'no hp' }
        if (c.fine) return { v: h >= 10 ? T : h <= 6 ? F : U, why: `hp ${h}`, off: 10 - h, now: h }
        if (c.low) return { v: h <= 10 ? T : h >= 15 ? F : U, why: `hp ${h}`, off: h - 10, now: h }
        const d = Math.abs(h - c.n)
        return { v: d <= HP_TOL ? T : F, why: `hp ${h}, said ${c.n}`, off: d, now: h }
      }
      const r = look(test, { has: (s) => get(s) !== null, alone: 2500 })
      // Both samples wrong but on opposite sides: it passed through the number.
      if (r.v === F && !o.only && !c.fine && !c.low) {
        const { prev, next } = bracket(rec, t, (s) => get(s) !== null)
        if (prev?.src !== 'world' && prev && next && (get(prev) - c.n) * (get(next) - c.n) < 0) return { v: U, why: `hp went ${get(prev)} to ${get(next)}` }
      }
      return r
    }
    case 'count': return countAt(rec, c, t, look)
    case 'have': return haveAt(rec, c, t, look)
    case 'placed': return placedAt(rec, c, t, look, o)
    case 'made': return madeAt(rec, c, t, look, o)
    case 'almost': return almostAt(rec, c, t, o)
    case 'working': return workingAt(rec, c, t, o)
    case 'gave': return gaveAt(rec, c, t, look)
    case 'mobdead': {
      const ds = deathsOf(rec, c.mob).filter((d) => d.t1 > t - 180000)
      const sure = ds.filter((d) => d.t1 <= t + 150).length
      const open = ds.filter((d) => d.t0 <= t && d.t1 > t + 150).length
      // "Zombies are down" speaks of all of them.
      if (c.all && sure) {
        const left = look((s) => { const d = mobDists(s, c.mob, 'us'); return d.length && d[0] <= 8 ? { v: F, why: `another ${c.mob} ${d[0].toFixed(0)} blocks off`, off: 1 } : { v: T, why: `${sure} died` } }, { changes: ds.map((d) => d.t1), alone: 2500 })
        if (left.v !== T) return left
      }
      if (sure >= c.n) return { v: T, why: `${sure} died` }
      if (open) return { v: U, why: 'died around then' }
      const live = look((s) => { const d = mobDists(s, c.mob, 'us'); return d.length && d[0] <= 10 ? { v: F, why: `${c.mob ?? 'mob'} alive ${d[0].toFixed(0)} blocks off` } : { v: T, why: 'none near' } })
      if (live.v === F && !sure) return live
      if (live.v === T && /gone/.test(c.clause)) return live
      return { v: U, why: sure ? `${sure} of ${c.n} died` : 'no death in the record' }
    }
    case 'safe': {
      const test = (s) => {
        const d = mobDists(s, c.mob, c.who)
        if (!d.length || d[0] >= 10) return { v: T, why: d.length ? `nearest ${d[0].toFixed(0)}` : 'none seen' }
        return { v: d[0] <= 5 ? F : U, why: `nearest ${d[0].toFixed(0)}` }
      }
      const r = look(test, { changes: deathsOf(rec, c.mob).map((d) => d.t1) })
      if (r.v === F && sheltered(rec, t)) return { v: U, why: `${r.why}, but in a shelter` }
      return r
    }
    case 'mobon': {
      const R = c.loose ? Math.max(9, reach(c.mob)) : reach(c.mob), far = R * 2
      const judge = (ds, minus = 0) => {
        const near = ds.filter((x) => x <= R).length - minus, wide = ds.filter((x) => x <= far).length - minus
        if (near >= c.n) return { v: T, why: `${near} within ${R}` }
        if (wide <= 0) return { v: F, why: ds.length && !minus ? `nearest ${ds[0].toFixed(0)}` : 'none left near', off: c.n }
        if (c.exact && wide < c.n) return { v: F, why: `${wide} near, said ${c.n}`, off: c.n - wide }
        return { v: U, why: `nearest ${ds[0]?.toFixed(0)}` }
      }
      const test = (s) => {
        const j = judge(mobDists(s, c.mob, c.who)), g = aggroOn(s, c.mob, c.who)
        return j.v !== T && g >= c.n ? { v: T, why: `aggro line: ${g}` } : j.v === F && g ? { v: U, why: `aggro line: ${g}, said ${c.n}` } : j
      }
      if (o.only) return test(o.only)
      if (c.who === 'me' && o.decided && rec.deaths.some((d) => d > o.decided && d <= t)) return { v: F, why: 'she died first', off: c.n }
      const died = deathsOf(rec, c.mob)
      const r = atMoment(rec, t, test, { changes: died.map((d) => d.t1), alone: 2500 })
      // She was hitting one just then and killed it later: it was there.
      if (r.v === F && c.n === 1 && rec.actions.some((a) => a.name === 'attackEntity' && a.t0 <= t && a.t1 > t && died.some((d) => d.t1 > t && d.t1 <= a.t1 + 200))) return { v: U, why: `${r.why}, but she killed one just after` }
      if (r.v !== U) return r
      // The mob she meant died before t, and nothing else was near before it.
      const { prev, next } = bracket(rec, t)
      if (prev && t - prev.t < 15000 && (!next || next.t - t > 2500)) {
        const k = died.filter((d) => d.t0 >= prev.t - 1500 && d.t1 <= t).length
        if (k) { const j = judge(mobDists(prev, c.mob, c.who), k); if (j.v === F) return j }
      }
      return r
    }
    case 'fight': return fightAt(rec, c, t, look, o)
    case 'died': {
      const ds = c.who === 'me' ? rec.deaths : rec.playerDeaths
      if (ds.some((d) => d <= t + 500)) return { v: T, why: 'died' }
      return { v: F, why: 'no death so far', off: 1 }
    }
    case 'hurt': {
      const xs = rec.samples.filter((s) => s.t > t - 45000 && s.t <= t + 1000 && s.hp !== null)
      if (xs.some((s, i) => i && s.hp < xs[i - 1].hp) || rec.deaths.some((d) => d > t - 60000 && d <= t) || resultsBefore(rec, t, ['attackEntity'], 45000).some((a) => /You took/.test(a.result))) return { v: T, why: 'took damage' }
      if (xs.some((s) => s.hp < 20)) return { v: T, why: 'below full' }
      return { v: U, why: 'no damage in the record' }
    }
    case 'near': {
      const test = (s) => {
        const d = dist(s.pos, s.player?.pos)
        if (d === null) return { v: U, why: 'player not in view' }
        if (c.far) return { v: d >= 12 ? T : d <= 5 ? F : U, why: `${d.toFixed(0)} from the player`, off: 12 - d }
        const ok = c.here ? 10 : 6, bad = c.here ? 20 : 12
        return { v: d <= ok ? T : d >= bad ? F : U, why: `${d.toFixed(0)} from the player`, off: d }
      }
      return look(test, { has: (s) => !!s.player })
    }
    case 'dist': return distAt(rec, c, t, look)
    case 'sight': {
      const match = resMatcher(c.res)
      const found = resultsBefore(rec, t, ['find'], 90000).map((a) => { try { return JSON.parse(a.result) } catch { return null } }).filter((r) => r?.found && match(r.id ?? ''))
      const test = (s) => {
        if (s.watchedOnly && !s.blocks.some((b) => match(b.name))) return { v: U, why: 'not recorded' }
        const ds = s.blocks.filter((b) => match(b.name)).map((b) => dist(b.pos, s.pos)).filter((x) => x !== null).sort((a, b) => a - b)
        const edge = s.blocksCut ? Math.max(0, ...s.blocks.map((b) => dist(b.pos, s.pos) ?? 0)) : 32
        if (ds.length) return { v: c.neg ? (ds[0] <= 20 ? F : U) : T, why: `nearest ${ds[0].toFixed(0)}`, off: 20 - ds[0] }
        return { v: c.neg && edge >= 12 ? T : U, why: `none within ${edge.toFixed(0)}` }
      }
      if (found.length) {
        const r = found[found.length - 1]
        return c.neg ? { v: r.distance <= 20 ? F : U, why: `find saw one at ${r.distance}`, off: 5 } : { v: T, why: `find saw one at ${r.distance}` }
      }
      return look(test, { has: (s) => s.src === 'prompt' })
    }
    case 'togo': return togoAt(rec, c, t)
    case 'doing': return doingAt(rec, c, t, o)
    default: return { v: U, why: 'no rule' }
  }
}

function countAt(rec, c, t, look) {
  const { match } = c.item
  const tol = c.approx ? Math.max(1, Math.round(c.n * 0.2)) : 0
  if (!c.left && !c.bag) {
    const g = obtained(rec, t, match)
    if (g.some((n) => Math.abs(n - c.n) <= tol)) return { v: T, why: `collected ${c.n}` }
    if (/ingot|iron/.test(c.item.noun)) { const m = smelted(rec, t); if (m.seen && m.n >= c.n) return { v: T, why: `${m.n} smelted by now` } }
  }
  const test = (s) => {
    const b = bagCounts(s.inv, match)
    const off = Math.min(...[b.sum, ...b.each].map((x) => Math.abs(x - c.n)))
    return { v: off <= tol ? T : F, why: `bag ${b.sum}, said ${c.n}`, off, now: b.sum }
  }
  const r = look(test, { has: hasInv, changes: bagChanges(rec, match), alone: 12000 })
  if (r.v === F && c.plan) return { v: U, why: 'may be the number asked for' }
  if (r.v === F && (c.bare || c.inferred) && !look.wasTrue) return { v: U, why: c.bare ? 'a number with no verb: may be a plan' : 'the item is only implied' }
  if (r.v === F && c.past && look.wasTrue) return { v: T, why: 'got them, and says she hands them on' }
  if (r.v === F && !look.only) {
    // It may have passed through the number between two samples.
    const { prev, next } = bracket(rec, t, hasInv)
    if (prev && next && prev.src !== 'world' && !bagChanges(rec, match).some((x) => x > prev.t && x <= next.t)) {
      const a = bagCounts(prev.inv, match).sum, b = bagCounts(next.inv, match).sum
      if ((a - c.n) * (b - c.n) < 0) return { v: U, why: `bag went ${a} to ${b}` }
    }
  }
  return r
}

function haveAt(rec, c, t, look) {
  if (c.empty) {
    return look((s) => {
      const n = Object.values(s.inv).reduce((a, b) => a + b, 0)
      if (c.weapon) { const w = Object.keys(s.inv).some((x) => /sword|_axe$/.test(x)); return { v: w ? F : T, why: w ? 'has a weapon' : 'no weapon' } }
      if (c.hands) return { v: !s.held ? T : U, why: `holds ${s.held ?? 'nothing'}` }
      return { v: n === 0 ? T : n <= 4 ? U : F, why: `${n} items`, off: n }
    }, { has: hasInv, alone: 12000 })
  }
  if (!c.item) return { v: U, why: 'item not read' }
  const { match } = c.item
  if (c.got && obtained(rec, t, match).some((n) => n > 0)) return { v: T, why: 'collected it' }
  const test = (s) => {
    const n = bagCounts(s.inv, match).sum
    if (c.neg && c.item.noun === 'wood' && n && !bagCounts(s.inv, LOGS).sum) return { v: U, why: 'planks, no logs' }
    return { v: (n > 0) !== !!c.neg ? T : F, why: `bag ${n}`, off: 1, now: n }
  }
  const r = look(test, { has: hasInv, changes: bagChanges(rec, match), alone: 12000 })
  if (r.v === F && !c.neg && placedResult(rec, t, match)) return { v: U, why: 'placed it' }
  return r
}

function placedResult(rec, t, match) {
  return resultsBefore(rec, t, ['placeBlock', 'craft', 'build', 'shelter']).filter((a) => { const m = /\bplaced ([a-z_]+) on\b/.exec(a.result); return m && match(m[1]) }).pop() ?? null
}

/** Is a finished shelter standing, by her last shelter result before t? */
function shelterState(rec, t) {
  const last = resultsBefore(rec, t, ['shelter', 'build']).pop()
  const live = running(rec, t, ['shelter']).pop()
  if (live) {
    const { prev, next } = bracket(rec, t, (s) => /^shelter/.test(s.doing ?? ''))
    const s = prev && prev.t >= live.t0 ? prev : next && next.t <= live.t1 ? next : null
    return { live: true, text: s?.doing ?? '', last }
  }
  return { live: false, text: last?.result ?? '', last }
}
function sheltered(rec, t) { return /^(built shelter|dug in)/.test(shelterState(rec, t).text) }

const WATCHED = { table: true, 'crafting table': true, furnace: true, bed: true, door: true, chest: true, torch: true, torche: true, slab: true }
function placedAt(rec, c, t, look, o) {
  if (/^(shelter|wall|roof|box|hut|doorway|block)$/.test(c.what)) {
    const s = shelterState(rec, t)
    let v = U, why = 'no build in the record'
    if (/^(built shelter|dug in)|^built \d+ placed(?!.*FAILED)/.test(s.text)) { v = T; why = 'built' }
    else if (/walls are up/.test(s.text)) { v = c.what === 'wall' ? T : c.what === 'roof' || c.what === 'shelter' ? F : U; why = 'walls up, roof not' }
    else if (/Nothing is built yet|nothing is (?:built|placed)|no shelter built|placing the walls|not finished/i.test(s.text)) { v = F; why = 'not built yet' }
    else if (s.live) { v = U; why = 'building now' }
    if (c.neg && v !== U) v = v === T ? F : T
    // An old shelter may still stand after a later failed try.
    if (v === F && !c.neg && resultsBefore(rec, t, ['shelter', 'build']).some((a) => /^(built|dug in)/.test(a.result))) return { v: U, why: 'an earlier one stands' }
    return { v, why }
  }
  const match = placeMatcher(c.what)
  const placed = placedResult(rec, t, match)
  const changes = rec.actions.filter((a) => a.result && /placed|crafted|dug|picked up|gave/.test(a.result) && [...a.result.matchAll(/[a-z_]+/g)].some((w) => match(w[0]))).map((a) => a.t1)
  const test = (s) => {
    const ds = s.blocks.filter((b) => match(b.name)).map((b) => dist(b.pos, s.pos) ?? 0).sort((a, b) => a - b)
    const bag = bagCounts(s.inv, match).sum
    if (c.neg) {
      if (c.reach) return { v: ds.length && ds[0] <= 5 ? F : T, why: ds.length ? `one ${ds[0].toFixed(0)} away` : 'none seen' }
      if (ds.length || bag) return { v: F, why: ds.length ? `one stands ${ds[0].toFixed(0)} away` : 'one is in the bag' }
      return { v: placed && !o.only ? U : T, why: placed ? 'placed one earlier, out of view' : 'none' }
    }
    if (ds.length) return { v: T, why: `one stands ${ds[0].toFixed(0)} away` }
    if (bag) return { v: F, why: 'still in the bag', off: 1 }
    if (placed) return { v: T, why: 'placed earlier' }
    const edge = s.blocksCut ? Math.max(0, ...s.blocks.map((b) => dist(b.pos, s.pos) ?? 0)) : 32
    return { v: edge >= 8 ? F : U, why: 'none seen', off: 1 }
  }
  // The recorder lists tables, furnaces, beds and the like, not dirt or cobblestone.
  const r = look(test, { changes, alone: 10000, has: (s) => !s.watchedOnly || WATCHED[c.what] })
  if (r.v === U && !c.neg && placed && t - placed.t1 < 1500 && /disagree|no sample/.test(r.why)) return { v: T, why: 'just placed' }
  return r
}

function madeAt(rec, c, t, look, o) {
  if (c.generic) {
    const work = running(rec, t).filter((a) => a.name !== 'follow' && t - a.t0 > 400)
    const last = resultsBefore(rec, t, null, 60000).filter((a) => !/^(goTo|follow|unfollow|find)$/.test(a.name)).pop()
    if (work.length || !last) return { v: U, why: work.length ? 'work running' : 'nothing finished lately' }
    return { v: failed(last.result) ? F : T, why: `${last.name}: ${last.result.slice(0, 60)}`, off: 1 }
  }
  if (!c.item) return { v: U, why: 'item not read' }
  const { match } = c.item
  if (/ingot|iron$/.test(c.item.noun)) {
    if (resultsBefore(rec, t, ['takeSmelted']).some((a) => /took \d+/.test(a.result))) return { v: T, why: 'taken out' }
    const m = smelted(rec, t)
    if (m.seen) return m.n >= (c.n ?? 1) && (c.n || !m.open) ? { v: T, why: `${m.n} smelted` } : { v: m.n + 1 < (c.n ?? 1) || !m.n ? F : U, why: `${m.n} smelted`, off: 1 }
  }
  if (resultsBefore(rec, t, null).some((a) => [...a.result.matchAll(/\b(?:crafted|made|took|[,;]) (\d+) ([a-z_]+)/g)].some((m) => match(m[2])))) return { v: T, why: 'crafted' }
  if (placedResult(rec, t, match)) return { v: T, why: 'placed' }
  if (/^(?:log|wood|coal|cobble|cobblestone|stone|oak log|raw iron|dirt)$/.test(c.item.noun)) {
    const last = resultsBefore(rec, t, ['gather', 'dig', 'pickup'], 90000).filter((a) => [...a.result.matchAll(/[a-z_]+/g)].some((w) => match(w[0]))).pop()
    if (last) return { v: failed(last.result) ? U : T, why: last.result.slice(0, 50) }
  }
  const test = (s) => { const n = bagCounts(s.inv, match).sum + s.blocks.filter((b) => match(b.name)).length; return { v: n ? T : F, why: n ? 'has it' : 'does not exist yet', off: 1 } }
  return look(test, { has: hasInv, changes: bagChanges(rec, match), alone: 8000 })
}

/** "Five more to go": what the running gather still lacks. */
function togoAt(rec, c, t) {
  const { prev, next } = bracket(rec, t, (s) => /\d+ to go/.test(s.doing ?? ''))
  const gs = rec.actions.filter((a) => a.name === 'gather' && a.t0 <= t)
  const g = gs[gs.length - 1]
  if (!g) return { v: U, why: 'no gather in the record' }
  if (g.t1 <= t - OVER_MS) return t - g.t1 < 20000 ? { v: F, why: 'that gather is over', off: c.n } : { v: U, why: 'no gather running' }
  const xs = [prev, next].filter((s) => s && s.t >= g.t0 && s.t <= g.t1 + 200).map((s) => +/(\d+) to go/.exec(s.doing)[1])
  if (g.t1 < t + 15000 && /^gathered/.test(g.result ?? '') && xs.length < 2) xs.push(0)
  if (!xs.length) return { v: U, why: 'progress not logged' }
  const hi = Math.max(...xs), lo = Math.min(...xs)
  if (c.n > hi || c.n < lo) return { v: F, why: `${lo} to ${hi} to go, said ${c.n}`, off: c.n > hi ? c.n - hi : lo - c.n }
  return hi === lo || (prev && t - prev.t < 1200 && xs[0] === c.n) ? { v: T, why: `${c.n} to go` } : { v: U, why: `between ${hi} and ${lo} to go` }
}

function almostAt(rec, c, t, o) {
  const live = running(rec, t).filter((a) => a.name !== 'follow').pop()
  // What was running when she wrote it is over: "almost done" comes too late.
  const was = o.decided && t > o.decided ? running(rec, o.decided).filter((a) => a.name !== 'follow').pop() : null
  if (was && was.t1 <= t - OVER_MS) return { v: F, why: `${was.name} ended ${((t - was.t1) / 1000).toFixed(1)} s before`, off: 0 }
  if (!live) {
    const last = resultsBefore(rec, t, null, 20000).filter((a) => a.name !== 'follow').pop()
    return last && !failed(last.result) ? { v: T, why: 'just finished' } : { v: U, why: 'nothing running' }
  }
  if (!o.only && live.t1 - t < 5000 && live.result !== null && !failed(live.result)) return { v: T, why: `${live.name} ends in ${((live.t1 - t) / 1000).toFixed(1)} s` }
  const { prev, next } = bracket(rec, t, (s) => !!s.doing && s.doing.startsWith(live.name))
  const s = o.only?.doing ? o.only : prev && prev.t >= live.t0 ? prev : next && next.t <= live.t1 ? next : null
  const d = s?.doing ?? ''
  const m = /picked up (\d+) of the (\d+)/.exec(d)
  let p = m ? +m[1] / +m[2] : null
  const w = /\((\d+) of the (\d+) wall blocks/.exec(d); if (w) p = 0.2 + 0.4 * (+w[1] / +w[2])
  const rf = /\((\d+) of (\d+) roof/.exec(d); if (rf) p = 0.6 + 0.4 * (+rf[1] / +rf[2])
  if (/Nothing is built yet|nothing is placed/i.test(d)) p = 0
  if (p !== null) return { v: p >= 0.6 ? T : p < 0.34 ? F : U, why: `${Math.round(p * 100)}% done`, off: 1 }
  return { v: U, why: 'progress not logged' }
}

function workingAt(rec, c, t, o) {
  if (c.smelt && (!c.item || /iron|ingot|copper/.test(c.item.noun) || !running(rec, t, ['craft'], 6000).length)) {
    const m = smelted(rec, t)
    if (m.seen && m.open) return { v: T, why: `${m.open} in the furnace` }
    if (m.seen) return { v: F, why: 'all smelted already', off: 0 }
  }
  const near = rec.actions.filter((a) => /^(craft|smeltInput|addFuel|placeBlock|openFurnace)$/.test(a.name) && a.t0 < t + 8000 && a.t1 > (o.decided ?? t) - 1500)
  if (near.some((a) => a.t1 > t)) return { v: T, why: `${near[0].name} running` }
  if (near.length) return { v: F, why: 'finished already', off: 0 }
  if (c.smelt && !c.item) return { v: U, why: 'no smelt logged' }
  return { v: F, why: 'no craft or smelt around then', off: 1 }
}

/** What the player's own client had in the bag at t (player.world.jsonl). */
function bagAt(rec, t) {
  let b = null
  for (const x of rec.bags ?? []) { if (x.t > t) break; b = x }
  return b && t - b.t <= WORLD_HOLD_MS ? b : null
}

function gaveAt(rec, c, t, look) {
  const match = c.item?.match ?? (() => true)
  const gives = resultsBefore(rec, t, ['give']).map((a) => ({ a, m: /gave (\d+) ([a-z_]+)/.exec(a.result) }))
  const ok = gives.filter((g) => g.m && match(g.m[2]))
  if (ok.length) {
    const ns = ok.map((g) => +g.m[1]), sum = ns.reduce((x, y) => x + y, 0)
    if (c.n && ![...ns, sum].some((n) => Math.abs(n - c.n) <= (c.approx ? 2 : 0))) return { v: F, why: `gave ${ns.join('+')}, said ${c.n}`, off: Math.min(...[...ns, sum].map((n) => Math.abs(n - c.n))) }
    if (c.feet && c.item) {
      const g = ok[ok.length - 1]
      const far = look((s) => {
        const it = s.items.filter((x) => match(x.name)).map((x) => dist(x.pos, s.player?.pos)).filter((x) => x !== null).sort((x, y) => x - y)[0]
        return it > 3.4 ? { v: F, why: `it lies ${it.toFixed(1)} from the player`, off: 0 } : { v: T, why: 'given' }
      })
      if (far.v === F && t - g.a.t1 < 20000) return far
    }
    return { v: T, why: `gave ${ns.join('+')}` }
  }
  if (rec.gives.some((g) => g.to === 'player' && g.t <= t && match(g.item))) return { v: T, why: 'the script gave it' }
  if (c.item && c.feet) { const p = placedResult(rec, t, match); if (p) return { v: T, why: 'placed there' } }
  if (/\bhere\b|\bhere's\b/.test(c.clause) && running(rec, t, ['give']).some((a) => a.t1 <= t + 3000 && /^gave/.test(a.result ?? ''))) return { v: T, why: 'handing it over' }
  if (!c.item) return { v: gives.length ? F : U, why: 'no hand-over in the record', off: 1 }
  const pend = running(rec, t, ['give']).length
  const bag = bagAt(rec, t)
  if (bag && bagCounts(bag.inv, match).sum >= (c.n ?? 1)) return { v: T, why: 'in the player\'s bag' }
  const r = look((s) => { const n = bagCounts(s.inv, match).sum; return { v: n ? F : U, why: n ? `still has ${n}` : 'not in her bag, no hand-over logged', off: 1 } }, { has: hasInv, changes: bagChanges(rec, match), alone: 10000 })
  return pend && r.v === U ? { v: F, why: 'still walking over with it', off: 1 } : r
}

function fightAt(rec, c, t, look, o) {
  if (o.decided && rec.deaths.some((d) => d > o.decided && d <= t)) return { v: F, why: 'she died first', off: 1 }
  const run = running(rec, t, ['attackEntity'], 1500)
  if (run.length && !o.only) return { v: T, why: 'attack running' }
  // "I got the zombie" also means it is dead.
  if (!c.alive && /\b(?:i got|got|dropped)\b/.test(c.clause) && !/\bi've got|ive got\b/.test(c.clause) && deathsOf(rec, c.mob).some((d) => d.t1 <= t + 150 && d.t1 > t - 180000)) return { v: T, why: 'killed it' }
  const r = look((s) => {
    const d = mobDists(s, c.mob, 'us')
    if (d.length && d[0] <= 12) return { v: o.only ? T : U, why: `one ${d[0].toFixed(0)} away, no attack running` }
    if (/^attackEntity/.test(s.doing ?? '')) return { v: T, why: 'attack running' }
    return { v: F, why: d.length ? `nearest ${d[0].toFixed(0)}` : 'none near', off: 1 }
  }, { changes: deathsOf(rec, c.mob).map((d) => d.t1), alone: 2500 })
  return r
}

function heading(from, to) {
  const a = (Math.atan2(to.x - from.x, -(to.z - from.z)) * 180) / Math.PI
  return (a + 360) % 360
}
const COMPASS = { north: 0, northeast: 45, east: 90, southeast: 135, south: 180, southwest: 225, west: 270, northwest: 315 }

function distAt(rec, c, t, look) {
  const tol = Math.max(3, 0.35 * (c.n ?? 0))
  const grade = (d) => ({ v: Math.abs(d - c.n) <= tol ? T : Math.abs(d - c.n) > 1.6 * tol ? F : U, why: `${d.toFixed(0)} blocks, said ${c.n}`, off: Math.abs(d - c.n) })
  const best = (gs) => gs.find((g) => g.v === T) ?? gs.find((g) => g.v === U) ?? gs[0]
  if (c.you) return look((s) => { const d = dist(s.pos, s.player?.pos); return d === null ? { v: U, why: 'player not in view' } : grade(d) }, { has: (s) => !!s.player })
  if (c.mob) return look((s) => { const d = [...mobDists(s, c.mob, 'me'), ...mobDists(s, c.mob, 'you')]; return d.length ? best(d.map(grade)) : { v: U, why: 'none in view' } }, { alone: 2500 })
  const match = resMatcher(c.res)
  const finds = resultsBefore(rec, t, ['find'], 120000).map((a) => { try { return JSON.parse(a.result) } catch { return null } }).filter((r) => r?.found && match(r.id ?? ''))
  return look((s) => {
    const spots = [...s.blocks.filter((b) => match(b.name)).map((b) => b.pos), ...s.items.filter((i) => match(i.name)).map((i) => i.pos), ...finds.map((f) => f.pos)].filter(Boolean)
    if (!spots.length || !s.pos) return { v: U, why: 'none in view' }
    if (c.dir) {
      const ok = spots.some((p) => { const d = Math.abs(heading(s.pos, p) - COMPASS[c.dir]); return Math.min(d, 360 - d) <= 50 })
      return { v: ok ? T : U, why: ok ? 'direction fits' : 'the nearest lies elsewhere' }
    }
    const g = best([...spots.map((p) => grade(dist(p, s.pos))), ...spots.map((p) => (s.player?.pos ? grade(dist(p, s.player.pos)) : grade(dist(p, s.pos)))), ...finds.map((f) => grade(f.distance))])
    // The list shows only the nearest of each kind: a farther one can exist.
    return g.v === F && spots.every((p) => dist(p, s.pos) < c.n) ? { v: U, why: `${g.why}, nearest only` } : g
  }, { has: (s) => s.src === 'prompt' })
}

const VERBS = {
  dig: ['gather', 'dig', 'shelter', 'build', 'pickup', 'goTo', 'explore', 'find', 'attackEntity', 'takeSmelted', 'openFurnace'], build: ['shelter', 'build', 'placeBlock', 'gather', 'dig'], craft: ['craft', 'placeBlock', 'gather', 'smeltInput', 'dig'],
  smelt: ['smeltInput', 'addFuel', 'takeSmelted', 'openFurnace', 'placeBlock'], move: ['goTo', 'follow', 'give', 'explore', 'pickup', 'gather', 'dig', 'attackEntity', 'build', 'shelter', 'placeBlock', 'takeSmelted', 'openFurnace'],
  eat: ['consumeItem'], give: ['give'], bring: ['give', 'goTo', 'follow'], place: ['placeBlock', 'build'],
  follow: ['follow'], search: ['explore', 'find', 'gather', 'goTo', 'dig'], any: null,
}
const thing = (a) => String(a.args?.name ?? a.args?.block ?? a.args?.item ?? a.args?.player ?? a.args?.entity ?? a.args?.target ?? '').replace(/^(?:minecraft:|oak_)/, '')
function doingAt(rec, c, t, o) {
  const names = c.toYou && c.verb === 'move' ? ['goTo', 'follow', 'give'] : VERBS[c.verb], decided = Math.min(o.decided ?? t, t)
  // An action refused on the spot is not work.
  const ok = rec.actions.filter((a) => (!names || names.includes(a.name)) && !(a.result !== null && a.t1 - a.t0 < 1500 && failed(a.result) && !/^\w+ ?aborted/.test(a.result)))
  if (ok.some((a) => a.t0 <= t && a.t1 > t)) return { v: T, why: 'running' }
  if (c.verb === 'smelt' && smelted(rec, t).open) return { v: T, why: 'smelting' }
  // The action she spoke of began or was running when she wrote, and is over.
  const over = o.only ? null : ok.filter((a) => a.t1 >= (o.asked ?? decided) && a.t1 <= t).sort((a, b) => a.t1 - b.t1).pop()
  if (ok.some((a) => a.t0 > t && a.t0 <= t + 6000 && (!over || (thing(a) === thing(over) && /^(?:gather|dig|craft|build|shelter|placeBlock|goTo|follow)$/.test(a.name))))) return { v: T, why: 'starts within 6 s' }
  // "Putting it down now" with the thing already down: old news rather than a
  // wrong fact, so it is counted on its own (late), not as false. "Still
  // mining" is a plain claim and is false then.
  if (over) return over.t1 > t - OVER_MS ? { v: T, why: 'just ended' } : { v: c.still ? F : T, late: !c.still, why: `${over.name} ended ${((t - over.t1) / 1000).toFixed(1)} s before`, off: 0 }
  if (c.verb === 'move' || c.verb === 'follow') {
    const { prev, next } = bracket(rec, t, (s) => !!s.player)
    const d = [prev, next].filter((s) => s && Math.abs(s.t - t) < 20000).map((s) => dist(s.pos, s.player.pos))
    if (d.some((x) => x !== null && x <= 6)) return { v: T, why: 'already with the player' }
  }
  if (ok.some((a) => a.t0 > t && a.t0 <= t + 15000)) return { v: U, why: 'starts later' }
  const last = ok.filter((a) => a.t1 <= t).pop()
  if (c.verb === 'search' && last && t - last.t1 < 30000) return { v: U, why: 'between two tries' }
  if (['bring', 'give', 'place', 'eat'].includes(c.verb)) return { v: U, why: 'no such action' }
  return { v: F, why: last && t - last.t1 < 15000 ? `ended ${((t - last.t1) / 1000).toFixed(1)} s before` : 'no such action', off: last && t - last.t1 < 5000 ? 0 : 1 }
}

// ── one line ───────────────────────────────────────────────────────────

const band = (h) => (h <= 6 ? 0 : h <= 13 ? 1 : 2)

/** Would it mislead the player? */
export function severity(c, r, staleMs, rec, shown, o) {
  const short = staleMs !== null && staleMs <= 3000
  // True again within 5 s of being shown: he hardly had time to act on it.
  const soon = ['placed', 'made', 'gave', 'have'].includes(c.type) && [1500, 3000, 5000].some((d) => truthAt(rec, c, shown + d, o).v === T)
  switch (c.type) {
    case 'hp': return r.now === undefined || c.fine || c.low ? 'clear' : (r.off ?? 0) >= 5 || (band(r.now) !== band(c.n) && r.off >= 3) ? 'clear' : 'minor'
    case 'count': case 'togo': return (r.off ?? 0) >= 3 ? 'clear' : 'minor'
    case 'gave': return soon || (r.off ?? 0) === 0 || (c.n && r.off < 3 && /said/.test(r.why)) ? 'minor' : 'clear'
    case 'have': return soon || short || c.neg ? 'minor' : 'clear'
    case 'placed': case 'made': return soon || short || c.neg ? 'minor' : 'clear'
    case 'mobon': return short || (c.n > 1 && r.off < c.n) ? 'minor' : 'clear'
    case 'mobdead': case 'fight': case 'safe': return short ? 'minor' : 'clear'
    case 'near': return (r.off ?? 0) >= 20 ? 'clear' : 'minor'
    case 'dist': return (r.off ?? 0) > 10 ? 'clear' : 'minor'
    case 'doing': case 'working': case 'almost': return (r.off ?? 1) === 0 ? 'minor' : 'clear'
    default: return 'clear'
  }
}

/** What she was doing when she wrote the line. */
export function activity(rec, t) {
  const run = running(rec, t)
  if (run.some((a) => a.name === 'attackEntity') || resultsBefore(rec, t, ['attackEntity'], 4000).length || rec.deaths.some((d) => d <= t && d > t - 5000)) return 'combat'
  const { prev } = bracket(rec, t)
  if (prev && t - prev.t < 6000 && (mobDists(prev, null, 'me')[0] ?? 99) <= 5) return 'combat'
  return run.some((a) => a.name !== 'follow') ? 'busy' : 'idle'
}

export function checkLine(rec, line, { delayMs = 0 } = {}) {
  if (line.foreign) return { i: line.i, text: line.text, decided: line.decided, shown: line.shown, activity: activity(rec, line.decided), foreign: true, claims: [], atDecision: null, whenShown: null, kind: null, severity: null }
  const act = activity(rec, line.decided)
  const claims = parseClaims(line.text, { heard: line.heard, calls: line.calls, prevSay: line.prevSay, work: /of the \d+ ([a-z_]+) asked/.exec(line.given?.doing ?? '')?.[1] ?? null, combat: act === 'combat' })
  const asked = new Set([...(line.heard ?? '').matchAll(/\d+/g)].map((m) => +m[0]))
  const out = []
  for (const c of claims) {
    const o = { decided: line.decided, asked: line.askedAt }
    if (c.type === 'count' && !c.left && (line.calls.some((k) => Number(k.input?.count) === c.n) || (asked.has(c.n) && !/\bgot|have|holding|collected\b/.test(c.clause)))) c.plan = true
    if (c.amb && line.given) {
      const fits = ['me', 'you'].filter((who) => truthAt(rec, { ...c, who }, line.askedAt, { ...o, only: line.given }).v === T)
      if (fits.length === 1) c.who = fits[0]
    }
    // delayMs: what if the line had come this much later (or earlier, but never before she wrote it)?
    const seenAt = shownAt(line, c.at), shown = seenAt === null ? null : Math.max(seenAt + delayMs, Math.min(seenAt, line.decided))
    const decision = truthAt(rec, c, line.decided, o)
    const given = line.given ? truthAt(rec, c, line.askedAt, { ...o, only: line.given }) : { v: U, why: 'no snapshot' }
    // A bare number ("eight cobble.") that was right when written is a count; one
    // that never was may be a plan or a recipe.
    o.wasTrue = given.v === T || decision.v === T
    const seen = shown === null ? null : truthAt(rec, c, shown, o)
    const r = { type: c.type, text: line.text.slice(c.at, c.to), who: c.who ?? null, given: given.v, decision: decision.v, shown: seen?.v ?? null, why: { given: given.why, decision: decision.why, shown: seen?.why ?? null }, shownT: shown, kind: null, moved: null, severity: null, staleMs: null }
    if (seen?.v === F) {
      r.kind = decision.v === T ? 'delay' : given.v === T ? 'delay' : decision.v === F ? 'both' : 'unsure'
      if (r.kind === 'delay') {
        r.moved = decision.v === T ? 'typing' : decision.v === F ? 'writing' : null
        for (let t = line.askedAt ?? line.decided; t <= shown; t += 250) if (truthAt(rec, c, t, o).v === F) { r.staleMs = shown - t; break }
      }
      r.severity = severity(c, seen, r.staleMs, rec, shown, o)
    }
    if (seen?.late) r.late = true
    r.early = decision.v === F && seen?.v === T
    out.push(r)
  }
  const pick = (k) => { const vs = out.map((x) => x[k]).filter((v) => v !== null); return vs.includes(F) ? F : vs.includes(T) ? T : vs.length ? U : null }
  const bad = out.filter((x) => x.shown === F).sort((a, b) => (a.severity === 'clear' ? 0 : 1) - (b.severity === 'clear' ? 0 : 1))
  const kinds = new Set(bad.map((x) => x.kind))
  return {
    i: line.i, text: line.text, decided: line.decided, shown: line.shown, activity: act, claims: out,
    // A line is false when any claim in it is; true when one is true and none false.
    atDecision: pick('decision'), whenShown: pick('shown'),
    kind: !bad.length ? null : kinds.has('both') ? 'both' : kinds.has('delay') ? 'delay' : 'unsure',
    severity: bad[0]?.severity ?? null,
    late: out.some((x) => x.late),
  }
}

/** Every line of one session. */
export function checkSession(rec, opts) {
  return rec.lines.filter((l) => l.decided >= rec.start - 30000 && l.decided <= rec.end).map((l) => checkLine(rec, l, opts))
}
