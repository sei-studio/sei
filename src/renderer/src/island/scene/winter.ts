/**
 * Snow on everything (T904). No picture is read for it: the town knows where up is, so snow lies on what looks up and has nothing over it,
 * two or three cubes thick, with icicles at the eaves. `uWinter` of the shaders does the rest: frost on what is green, snow on the land,
 * ice on the water, a cold sky, falling flakes. Summer stays exactly as it was: the snow is drawn after the last cube of a piece.
 */
import type { Cloud } from './cloud';
import { lab } from './math';
import { MOVES, SHINES } from './portal';

export type Part = Pick<Cloud, 'P' | 'N' | 'C' | 'V'>;
/** How snow lies on a piece: how thick in cubes, whether icicles hang from its edges, and how flat a place has to be. */
export interface Lie { deep: number; ice: boolean; flat: number }
export const LIE: Lie = { deep: 3, ice: true, flat: 0.34 };
/** Where people walk or sit it is only a dusting, so nobody sinks in. Fire, light and moving things stay clear. */
const THIN: Lie = { deep: 1, ice: false, flat: 0.6 };
const LEAF: Lie = { deep: 2, ice: false, flat: 0.3 };
const BY_MODEL: Record<string, Lie> = {
  thing: LEAF, // what somebody planted or built between the houses
  'stairs-3': THIN, 'stairs-5': THIN, 'stairs-7': THIN, bridge: THIN, jetty: THIN, camp: THIN, table: { deep: 2, ice: false, flat: 0.6 },
  bigtree: { deep: 3, ice: false, flat: 0.2 }, tree: LEAF, bush: LEAF, shrub: LEAF, fern: LEAF, fir: { deep: 1, ice: false, flat: 0.27 }, face: { deep: 2, ice: true, flat: 0.72 },
  terminal: { deep: 2, ice: false, flat: 0.8 }, gate: { deep: 1, ice: false, flat: 0.8 }, penguin: { deep: 2, ice: true, flat: 0.62 }, sui: { deep: 3, ice: true, flat: 0.5 }, 'timber-house': { deep: 3, ice: true, flat: 0.52 },
};
export const lieOf = (model: string): Lie => BY_MODEL[model] ?? LIE;

const hash = (x: number, y: number, s = 0): number => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
/** Soft noise 0..1. */
function drift(x: number, y: number, s: number): number {
  const X = Math.floor(x), Y = Math.floor(y), u = x - X, v = y - Y, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  return (hash(X, Y, s) * (1 - a) + hash(X + 1, Y, s) * a) * (1 - b) + (hash(X, Y + 1, s) * (1 - a) + hash(X + 1, Y + 1, s) * a) * b;
}

const pack = (hex: number): number[] => { const l = lab(hex >> 16, (hex >> 8) & 255, hex & 255); return [l[0] * 255 + 0.5, (l[1] + 0.25) * 510 + 0.5, (l[2] + 0.25) * 510 + 0.5]; };
/** Lying snow in the light, in a hollow, its edge in the shade, ice. */
const TOP = pack(0xf6f9fd), HOLLOW = pack(0xe2ebf7), EDGE = pack(0xa9bde0), ICE = pack(0xb4dcee), ICE_TIP = pack(0xe3f4fa);

/** The cubes that lie on a piece in winter. */
export function snowOn({ P, N }: Part, lie: Lie = LIE): Part {
  const n = P.length / 4;
  let w = 0, h = 0;
  for (let i = 0; i < n; i++) { w = Math.max(w, P[i * 4]); h = Math.max(h, P[i * 4 + 1]); }
  w += 3; h += 3;
  // the highest cube of each column, and whether snow can stay on it
  const top = new Int32Array(w * h).fill(-1), at = new Int32Array(w * h).fill(-1), low = new Int32Array(w * h).fill(1e9);
  for (let i = 0; i < n; i++) { const c = (P[i * 4 + 1] + 1) * w + P[i * 4] + 1, z = P[i * 4 + 2]; if (z > top[c]) { top[c] = z; at[c] = i; } if (z < low[c]) low[c] = z; }
  // round a fire it melts
  let fx = 0, fy = 0, fires = 0;
  for (let i = 0; i < n; i++) if (N[i * 4 + 3] & 8) { fx += P[i * 4] + 1; fy += P[i * 4 + 1] + 1; fires++; }
  const melted = (x: number, y: number): boolean => fires > 0 && Math.hypot(x - fx / fires, y - fy / fires) < 27 + 5 * drift(x / 6, y / 6, 9);
  // and what shines or moves stays free, with a little room before it
  const free = new Uint8Array(w * h);
  for (let i = 0; i < n; i++) if (N[i * 4 + 3] & (MOVES | SHINES) && P[i * 4 + 2] > top[(P[i * 4 + 1] + 1) * w + P[i * 4] + 1] - 8) for (let b = -3; b < 4; b++) for (let a = -3; a < 4; a++) { const X = P[i * 4] + 1 + a, Y = P[i * 4 + 1] + 1 + b; if (X >= 0 && Y >= 0 && X < w && Y < h) free[Y * w + X] = 1; }
  const deep = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const c = y * w + x, i = at[c];
    if (i < 0 || free[c] || melted(x, y)) continue;
    if (N[i * 4 + 3] & 8) continue;
    // painted stones and tiles lean this way and that: what counts is the piece round it
    let nz = 0, k = 0, rim = 0;
    for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) { const o = c + b * w + a; if (at[o] >= 0 && Math.abs(top[o] - top[c]) < 5) { nz += N[at[o] * 4 + 2]; k++; } else if (top[o] < top[c]) rim++; }
    nz /= k * 127;
    const v = nz + (drift(x / 9, y / 9, 1) - 0.5) * 0.34 + (drift(x / 3, y / 3, 2) - 0.5) * 0.12;
    if (v < lie.flat || k < 3) continue;
    deep[c] = Math.max(1, Math.min(lie.deep, Math.round((v - lie.flat) * 3.2 + lie.deep * 0.45) - (rim > 3 && lie.deep > 2 ? 1 : 0)));
  }
  // whole patches, no single specks: each place does what most of those round it do
  let keep = deep;
  for (let round = 0; round < 3; round++) {
    const was = keep; keep = was.slice();
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const c = y * w + x;
      if (at[c] < 0 || free[c] || N[at[c] * 4 + 3] & 8 || melted(x, y)) continue;
      let yes = 0, all = 0, sum = 0;
      for (let b = -2; b < 3; b++) for (let a = -2; a < 3; a++) { const o = c + b * w + a; if (at[o] < 0 || Math.abs(top[o] - top[c]) > 9) continue; all++; if (was[o]) { yes++; sum += was[o]; } }
      if (was[c] && yes * 2 < all) keep[c] = 0; else if (!was[c] && yes * 2 > all) keep[c] = Math.max(1, Math.round(sum / yes));
    }
  }

  const p: number[] = [], m: number[] = [], col: number[] = [], vary: number[] = [];
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, c: number[], shade: number, v: number[], flags: number): void => {
    p.push(x - 1, y - 1, z, 1); m.push(Math.round(nx * 127), Math.round(ny * 127), Math.round(nz * 127), flags); col.push(c[0], c[1], c[2], shade); vary.push(...v, 0);
  };
  const height = (c: number): number => (top[c] < 0 ? -99 : top[c] + keep[c]);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const c = y * w + x, d = keep[c];
    if (!d) continue;
    const z = height(c), l = height(c - 1), r = height(c + 1), u = height(c - w), b = height(c + w), cl = (v: number): number => Math.max(-4, Math.min(4, v));
    let gx = cl(z - r) - cl(z - l), gy = cl(z - b) - cl(z - u);
    const g = Math.hypot(gx, gy, 6), hollow = drift(x / 5, y / 5, 4) > 0.62 || (l > z && u > z);
    gx /= g; gy /= g;
    put(x, y, z, gx, gy, 6 / g, hollow ? HOLLOW : TOP, 128, [18, 0, 8], 1);
    // on a slope it covers the steps between its cubes too; down a wall only its own thickness
    const next = Math.min(...[[l, c - 1], [r, c + 1], [u, c - w], [b, c + w]].map(([v, o]) => (keep[o] && z - v < 11 ? v : Math.max(v, top[c]))));
    const side = Math.max(next + 1, 0);
    if (side < z) {
      const sx = (r < z ? 1 : 0) - (l < z ? 1 : 0), sy = (b < z ? 1 : 0) - (u < z ? 1 : 0), e = Math.hypot(sx, sy) || 1;
      for (let q = side; q < z; q++) put(x, y, q, sx / e, sy / e, 0.3, q === side && d > 1 && next === top[c] ? EDGE : q < z - 3 ? HOLLOW : TOP, 128, [40, 0, 26], 1);
    }
    if (!lie.ice) continue;
    // icicles: only where it goes down far enough, next to the edge
    for (const [ox, oy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const o = c + oy * w + ox, drop = top[c] - (top[o] < 0 ? -99 : top[o]);
      if (drop < 12 || keep[o]) continue;
      const along = ox ? y : x, spot = hash(Math.floor(along / 4), ox * 3 + oy + Math.floor(top[c] / 9), 5);
      if (spot > 0.62 || along % 4 !== Math.floor(spot * 6.4)) continue;
      const long = Math.min(drop - 6, 3 + Math.floor(spot * 11));
      for (let q = 0; q < long; q++) put(x + ox, y + oy, top[c] - q, ox, oy, 0.2, q > long - 3 ? ICE_TIP : ICE, 128, [30, 0, 10], 1);
      break;
    }
  }
  return { P: new Uint16Array(p), N: new Int8Array(m), C: new Uint8Array(col.map((v) => Math.max(0, Math.min(255, v)))), V: new Int8Array(vary) };
}

/** Icicles along a waterfall and a crust of ice at both its sides. `span` across, all in tiles, 34 cubes each. */
export function iceAt(f: { side: string; at: number; span: number[]; top: number; foot: number }, R: number): Part & { lo: [number, number, number] } {
  const p: number[] = [], m: number[] = [], col: number[] = [], vary: number[] = [], sx = f.side[1] === 'x', out = f.side[0] === '+' ? 1 : -1;
  const wide = Math.round((f.span[1] - f.span[0]) * R), tall = Math.min(Math.round((f.top - f.foot) * R), 84), room = 6;
  const put = (a: number, o: number, z: number, c: number[], na = 0): void => { p.push(sx ? o : a + room, sx ? a + room : o, z, 0); const e = Math.hypot(1, na); m.push(...(sx ? [out / e, na / e] : [na / e, out / e]).map((v) => Math.round(v * 120)), 40, 1); col.push(...c, 128); vary.push(34, 0, 14, 0); };
  for (const end of [0, 1]) for (let i = -5; i < 9; i++) {
    const a = end ? wide - 1 - i : i, k = i < 0 ? 0.45 + (i + 5) * 0.1 : 1 - i * 0.1, long = Math.floor(tall * k * (0.25 + 0.75 * hash(Math.floor(i / 2), end + f.at, 6)));
    for (let q = -2; q < long; q++) { const thick = Math.max(0, Math.round(2.4 * (1 - q / long) - Math.abs(i - 1) * 0.12)); put(a, room + out * (2 + thick), tall - 1 - q, q < 1 ? TOP : (i + 20) % 3 === 0 ? ICE_TIP : q > long - 4 ? ICE_TIP : ICE, i % 2 ? 0.5 : -0.4); if (thick) put(a, room + out * (1 + thick), tall - 1 - q, ICE); }
  }
  const lo: [number, number, number] = sx ? [f.at - (room + 0.5) / R, f.span[0] - (room + 0.5) / R, f.top - tall / R] : [f.span[0] - (room + 0.5) / R, f.at - (room + 0.5) / R, f.top - tall / R];
  return { P: new Uint16Array(p), N: new Int8Array(m), C: new Uint8Array(col.map((v) => Math.max(0, Math.min(255, v)))), V: new Int8Array(vary), lo };
}

/** Snow, ice and frost the island's 224 colours do not have. */
const COLD = [0xffffff, 0xf6f9fd, 0xeaf1fa, 0xdce7f5, 0xcbd9ee, 0xb8c9e6, 0xa3b7db, 0x8da3cd, 0x7890be, 0xcfeaf3, 0xb4dcee, 0x93c6e2, 0x6fa9d0, 0x4f88b8, 0x86a5a6, 0x6c8f97, 0x547883, 0x40616f, 0x2f4a5c, 0xa8c0bf, 0xc6d6d4, 0xb9b3bd, 0x9c97a6];
/** The colour table (palette.bin: how many less one, the colours, then which one for each of 64 x 64 x 64) with the cold ones in it. */
export function winterPalette(d: Uint8Array): Uint8Array {
  const n = d[0] + 1, extra = COLD.slice(0, 256 - n), m = n + extra.length, o = new Uint8Array(1 + m * 3 + 262144), dist = (r: number, g: number, b: number, q: number[]): number => 2 * (r - q[0]) ** 2 + 4 * (g - q[1]) ** 2 + 3 * (b - q[2]) ** 2;
  o[0] = m - 1; o.set(d.subarray(1, 1 + n * 3), 1);
  const cold = extra.map((c) => [c >> 16, (c >> 8) & 255, c & 255]);
  cold.forEach((c, i) => o.set(c, 1 + (n + i) * 3));
  for (let i = 0; i < 262144; i++) {
    const r = (i >> 12) * 4 + 2, g = ((i >> 6) & 63) * 4 + 2, b = (i & 63) * 4 + 2, was = d[1 + n * 3 + i];
    let best = dist(r, g, b, [d[1 + was * 3], d[2 + was * 3], d[3 + was * 3]]), pick = was;
    for (let k = 0; k < cold.length; k++) { const v = dist(r, g, b, cold[k]); if (v < best) { best = v; pick = n + k; } }
    o[1 + m * 3 + i] = pick;
  }
  return o;
}

/** The sky of a cold day or a clear night from the one that is painted: same clouds, other light. */
export function winterSky(d: Uint8Array, night: boolean): Uint8Array {
  const o = new Uint8Array(d.length), m = (a: number, b: number, t: number): number => a + (b - a) * t;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (night) {
      const l = 0.3 * r + 0.59 * g + 0.11 * b, rose = Math.max(0, r - b * 0.72) * 0.35;
      o[i] = 12 + l * 0.62 + rose * 0.9; o[i + 1] = 18 + l * 0.92 + rose * 0.35; o[i + 2] = 48 + l * 1.42 + rose * 0.4;
    } else {
      // how white a cloud is shows best in its red: the clear sky has little of it
      const t = Math.max(0, Math.min(1, (r - 150) / 96)), warm = Math.max(0, r - b) * 0.5, dark = Math.max(0, 215 - g) * 0.8;
      o[i] = Math.min(255, m(142, 232, t) - dark + warm * 0.45); o[i + 1] = Math.min(255, m(184, 240, t) - dark - warm * 0.2); o[i + 2] = Math.min(255, m(224, 251, t) - dark * 0.8 - warm * 0.45);
    }
    o[i + 3] = d[i + 3];
  }
  return o;
}
