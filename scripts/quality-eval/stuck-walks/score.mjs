// scripts/quality-eval/stuck-walks/score.mjs: pure scoring of one stuck-walk
// trial from positions written 4 times a second and from the ground before and
// after. No server, no clock: everything here is unit tested.

export const STUCK = { ms: 10000, flat: 2, up: 3 }

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

/** The state that held at each step of a steady clock (samples are written on change). */
export function resample(samples, t0, t1, stepMs = 250) {
  const out = []
  let i = -1
  for (let t = t0; t <= t1; t += stepMs) {
    while (i + 1 < samples.length && samples[i + 1].t <= t) i++
    if (i >= 0) out.push({ ...samples[i], t })
  }
  return out
}

/**
 * Stretches of at least STUCK.ms in which she stays within 2 blocks flat and
 * 3 up or down of where the stretch began, while she still has to get
 * somewhere (`wants` false = already next to the goal, that time is not stuck).
 * Overlapping stretches are joined. rows: [{t,x,y,z,wants}], steady clock.
 */
export function stuckStretches(rows, { ms, flat: f, up } = STUCK) {
  const out = []
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].wants) continue
    let j = i
    while (j + 1 < rows.length && rows[j + 1].wants && flat(rows[i], rows[j + 1]) <= f && Math.abs(rows[j + 1].y - rows[i].y) <= up) j++
    if (rows[j].t - rows[i].t < ms) continue
    const last = out.at(-1)
    if (last && rows[i].t <= last.to) last.to = Math.max(last.to, rows[j].t)
    else out.push({ from: rows[i].t, to: rows[j].t, at: { x: rows[i].x, y: rows[i].y, z: rows[i].z } })
  }
  return out
}

/** Drops of 4 blocks or more (3 costs no health), counted once each. */
export function falls(rows, min = 4) {
  let n = 0, top = null, prev = null
  for (const r of rows) {
    if (prev === null || r.y > prev + 0.01) top = r.y
    else if (r.y >= prev - 0.01) { if (top !== null && top - r.y >= min) n++; top = r.y }
    prev = r.y
  }
  if (top !== null && prev !== null && top - prev >= min) n++
  return n
}

/** Blocks a second from the floor of the hole to its rim. A row with `out` is
 * past the rim on lower ground. Result `out` false: she never got there, the rate is what she had gained. */
export function climb(rows, rimY) {
  if (!rows.length) return null
  const y0 = rows[0].y, t0 = rows[0].t
  if (rimY - y0 < 1.5) return null
  const hit = rows.find((r) => r.y >= rimY - 0.3 || r.out)
  if (hit) { const up = (hit.y >= rimY - 0.3 ? rimY : hit.y) - y0; return { out: true, s: (hit.t - t0) / 1000, blocks: up, perS: up / Math.max(0.25, (hit.t - t0) / 1000) } }
  const best = Math.max(...rows.map((r) => r.y)) - y0, s = (rows.at(-1).t - t0) / 1000
  return { out: false, s, blocks: best, perS: s ? best / s : 0 }
}

const LOOSE = /^(air|cave_air|void_air|water|lava|bubble_column|short_grass|tall_grass|fern|large_fern|dead_bush|snow|seagrass|tall_seagrass|kelp|kelp_plant|vine|leaf_litter|short_dry_grass|tall_dry_grass|bush|firefly_bush|wildflowers|pink_petals|dandelion|poppy|.*_tulip|cornflower|allium|azure_bluet|oxeye_daisy|lily_of_the_valley|sweet_berry_bush|sugar_cane|brown_mushroom|red_mushroom|fire)$/
export const isLoose = (name) => LOOSE.test(name)

/**
 * What she did to the ground. changes: [{x,y,z,from,to}] with block NAMES,
 * groundY(x,z): top solid block of that column before the trial,
 * owned: Set of "x,y,z" the player built or planted.
 */
export function blockWork(changes, { groundY = () => Infinity, owned = new Set() } = {}) {
  let broken = 0, placed = 0, ownedHurt = 0
  const above = new Map()
  for (const c of changes) {
    const a = isLoose(c.from), b = isLoose(c.to)
    if (!a && b) broken++
    if (a && !b) { placed++; if (c.y > groundY(c.x, c.z)) { const k = `${c.x},${c.z}`; above.set(k, [...(above.get(k) ?? []), c.y]) } }
    if (!a && !b && c.from !== c.to && !(/grass_block|dirt/.test(c.from) && /grass_block|dirt/.test(c.to))) { broken++; placed++ }
    if (owned.has(`${c.x},${c.y},${c.z}`)) ownedHurt++
  }
  // A junk pillar: 2 or more of her blocks on top of each other, left above the ground.
  let pillars = 0, litter = 0
  for (const ys of above.values()) {
    litter += ys.length
    ys.sort((p, q) => p - q)
    if (ys.some((y, i) => ys[i + 1] === y + 1)) pillars++
  }
  return { broken, placed, litter, pillars, ownedHurt }
}

/** 95% range of a share (Wilson). */
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 1]
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)]
}

/** Two-sided exact sign test on the pairs that went different ways (b and c). */
export function signTest(b, c) {
  const n = b + c
  if (!n) return 1
  let term = 0.5 ** n, sum = 0
  for (let k = 0; k <= Math.min(b, c); k++) { sum += term; term = term * (n - k) / (k + 1) }
  return Math.min(1, 2 * sum)
}

export const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null }
