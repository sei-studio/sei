// scripts/quality-eval/lib/claimStats.mjs: numbers over checked sessions
// (claimCheck.mjs checkSession). Lines of one session hang together (one bad
// fight gives several false lines), so every range here comes from drawing
// WHOLE SESSIONS again with replacement, never lines.
import { rng, quantile, wilson } from './stats.mjs'

export const DRAWS = 2000
const Z95 = 1.959964, Z80 = 0.841621

/** Rates: [share of what, of what]. "decided" = the record settles at least one claim of the line. */
export const METRICS = {
  falseShown: { label: 'false when shown', num: (l) => l.whenShown === 'false', den: (l) => settled(l.whenShown) },
  clearShown: { label: 'false when shown, clear', num: (l) => l.whenShown === 'false' && l.severity === 'clear', den: (l) => settled(l.whenShown) },
  falseDecision: { label: 'false at decision', num: (l) => l.shown !== null && l.atDecision === 'false', den: (l) => l.shown !== null && settled(l.atDecision) },
  delay: { label: 'delay kind (true, then false)', num: (l) => l.kind === 'delay', den: (l) => settled(l.whenShown) },
  clearDelay: { label: 'delay kind, clear', num: (l) => l.kind === 'delay' && l.severity === 'clear', den: (l) => settled(l.whenShown) },
  // Not in "false": she names an action ("putting it down now") that was over by then.
  late: { label: 'late news (action already over)', num: (l) => l.late === true && l.whenShown !== 'false', den: (l) => settled(l.whenShown) },
  delayOrLate: { label: 'delay kind or late news', num: (l) => l.kind === 'delay' || (l.late === true && l.whenShown !== 'false'), den: (l) => settled(l.whenShown) },
  both: { label: 'false at both', num: (l) => l.kind === 'both', den: (l) => settled(l.whenShown) },
  unknown: { label: 'unknown (record cannot settle)', num: (l) => l.whenShown === 'unknown', den: (l) => l.whenShown !== null },
}
const settled = (v) => v === 'true' || v === 'false'
export const ACTIVITIES = ['combat', 'busy', 'idle']

/** Counts of one session per metric: { falseShown: [k, n], ... }, for all lines or one activity. */
export function countSession(lines, activity = null) {
  const ls = activity ? lines.filter((l) => l.activity === activity) : lines
  return Object.fromEntries(Object.entries(METRICS).map(([m, d]) => [m, [ls.filter((l) => d.den(l) && d.num(l)).length, ls.filter(d.den).length]]))
}

const rate = (cs) => { let k = 0, n = 0; for (const [a, b] of cs) { k += a; n += b } return n ? k / n : NaN }

/** Pooled rate and its 95% range over sessions. counts: [[k, n], ...], one per session. */
export function clusterRate(counts, { draws = DRAWS, seed = 7 } = {}) {
  const cs = counts.filter((c) => c[1] > 0)
  const k = cs.reduce((s, c) => s + c[0], 0), n = cs.reduce((s, c) => s + c[1], 0)
  if (!n) return { k, n, sessions: 0, p: NaN, lo: NaN, hi: NaN }
  // Drawing again from sessions that all say the same (all 0, or one session)
  // gives a range of no width; the plain range of the lines is the honest floor.
  if (cs.length < 2 || k === 0 || k === n) { const [lo, hi] = wilson(k, n); return { k, n, sessions: cs.length, p: k / n, lo, hi, few: true } }
  const r = rng(seed), xs = []
  for (let d = 0; d < draws; d++) xs.push(rate(Array.from(cs, () => cs[Math.floor(r() * cs.length)])))
  xs.sort((a, b) => a - b)
  return { k, n, sessions: cs.length, p: k / n, lo: quantile(xs, 0.025), hi: quantile(xs, 0.975), few: cs.length < 8 }
}

/**
 * Pair the sessions of two run sets: same scene, same repeat, same character.
 * Two sets are paired only when the characters match: another character talks
 * another way, which is most of the noise between sessions.
 */
export function pairSessions(as, bs) {
  const take = new Map()
  for (const b of bs) (take.get(b.key) ?? take.set(b.key, []).get(b.key)).push(b)
  const pairs = [], loneA = []
  for (const a of as) { const b = take.get(a.key)?.shift(); if (b) pairs.push([a, b]); else loneA.push(a) }
  return { pairs, loneA, loneB: [...take.values()].flat() }
}

/** Fewer sessions than this a side: drawing them again makes the range too narrow to call anything. */
export const MIN_CLEAR = 8

/**
 * B minus A for one metric, 95% range, and the smallest true change this
 * comparison would have caught 4 times in 5. Pairs are drawn together; without
 * pairs each side is drawn on its own.
 */
export function compareRates(a, b, { paired = false, draws = DRAWS, seed = 11 } = {}) {
  const pA = rate(a), pB = rate(b), r = rng(seed), xs = []
  const draw = (cs) => Array.from(cs, () => Math.floor(r() * cs.length))
  for (let d = 0; d < draws; d++) {
    const ia = draw(a), ib = paired ? ia : draw(b)
    const x = rate(ib.map((i) => b[i])) - rate(ia.map((i) => a[i]))
    if (Number.isFinite(x)) xs.push(x)
  }
  xs.sort((x, y) => x - y)
  const m = xs.reduce((s, x) => s + x, 0) / xs.length
  const se = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, xs.length - 1))
  const none = !(se > 0)
  return { pA, pB, diff: pB - pA, lo: none ? NaN : quantile(xs, 0.025), hi: none ? NaN : quantile(xs, 0.975), se, smallest: none ? NaN : (Z95 + Z80) * se, few: Math.min(a.length, b.length) < MIN_CLEAR, clear: !none && Math.min(a.length, b.length) >= MIN_CLEAR && (quantile(xs, 0.025) > 0 || quantile(xs, 0.975) < 0) }
}

/**
 * Sessions per side needed to see a rate fall by `drop` (0.5 = by half), 4
 * times in 5 at 95%. Side B is side A with that share of its hits taken out at
 * random, so the clumping inside sessions is the measured one.
 */
export function sessionsNeeded(counts, { drop = 0.5, seed = 5, copies = 60 } = {}) {
  const cs = counts.filter((c) => c[1] > 0), S = cs.length
  const k = cs.reduce((s, c) => s + c[0], 0), n = cs.reduce((s, c) => s + c[1], 0)
  if (S < 4 || k < 4) return { sessions: S, k, n, p: n ? k / n : NaN, need: null }
  const p = k / n, mean = n / S, r = rng(seed)
  const v = (ks, q) => cs.reduce((s, c, i) => s + (ks[i] - q * c[1]) ** 2, 0) / (S - 1) / mean ** 2
  const vA = v(cs.map((c) => c[0]), p)
  let vB = 0
  for (let j = 0; j < copies; j++) {
    const ks = cs.map((c) => { let x = 0; for (let i = 0; i < c[0]; i++) if (r() >= drop) x++; return x })
    vB += v(ks, ks.reduce((s, x) => s + x, 0) / n) / copies
  }
  return { sessions: S, k, n, p, linesPerSession: mean, need: Math.ceil(((Z95 + Z80) ** 2 * (vA + vB)) / (drop * p) ** 2) }
}

/** Try it: how often a comparison of `per` sessions a side comes out clear when the rate falls by `drop` (0 = no change). */
export function simulatePower(counts, per, { drop = 0.5, trials = 300, draws = 300, seed = 3 } = {}) {
  const cs = counts.filter((c) => c[1] > 0), r = rng(seed)
  let hit = 0
  for (let t = 0; t < trials; t++) {
    const pick = () => Array.from({ length: per }, () => cs[Math.floor(r() * cs.length)])
    const a = pick(), b = pick().map(([k, n]) => { let x = 0; for (let i = 0; i < k; i++) if (r() >= drop) x++; return [x, n] })
    if (compareRates(a, b, { draws, seed: t + 1 }).clear) hit++
  }
  return hit / trials
}
