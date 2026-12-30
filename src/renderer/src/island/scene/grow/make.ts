/** Things that stand by themselves, and the lamps among what was made (T845). Pure. */
import type { Cloud } from '../cloud';
import { R, type Vec3 } from '../math';
import { FLAME, facing, grain, LEAF, Vox } from './vox';
import { colourOf, type PartView } from './dress';
import { PIECES } from './parts';

/** Things the island had before, a little smaller than the ones that are part of it. `from`: what lies lower stays away. */
const OF_THE_ISLAND: Record<string, { model: string; size: number; from: number; up?: number }> = {
  tree: { model: 'tree', size: 0.75, from: 0 }, fir: { model: 'fir', size: 0.7, from: 0 }, bush: { model: 'bush', size: 0.6, from: 0 },
  boulder: { model: 'boulder', size: 0.75, from: -0.14, up: 0.1 }, 'carved stone hand': { model: 'hand', size: 0.34, from: 0.7 }, 'stone face': { model: 'face', size: 0.5, from: 0 },
};
/** The file a thing is made of, null when code makes it. */
export const modelOf = (part: string): string | null => OF_THE_ISLAND[part]?.model ?? null;

/** The same thing in fewer cubes. */
export function shrink(c: Cloud, size: number, from = -Infinity, up = 0): Cloud {
  const seen = new Set<number>(), take: number[] = [], P: number[] = [], lo: Vec3 = [Math.round(c.lo[0] * size * R) / R, Math.round(c.lo[1] * size * R) / R, 0];
  for (let i = 0; i < c.n; i++) {
    const o = i * 4, q = [0, 1, 2].map((a) => (c.lo[a] + (c.P[o + a] + 0.5) / R - (a === 2 ? Math.max(from, -9) : 0)) * size + (a === 2 && from > -9 ? up : 0));
    if (q[2] < 0 && from > -9) continue;
    const x = Math.max(0, Math.floor((q[0] - lo[0]) * R)), y = Math.max(0, Math.floor((q[1] - lo[1]) * R)), z = Math.max(0, Math.floor(q[2] * R)), k = x + y * 512 + z * 262144;
    if (seen.has(k)) continue;
    seen.add(k); take.push(o); P.push(x, y, z, 0);
  }
  const pick = <T extends Int8Array | Uint8Array>(from8: T, to: T): T => { take.forEach((o, n) => { for (let a = 0; a < 4; a++) to[n * 4 + a] = from8[o + a]; }); return to; };
  return { n: take.length, lo, P: new Uint16Array(P), N: pick(c.N, new Int8Array(P.length)), C: pick(c.C, new Uint8Array(P.length)), V: pick(c.V, new Int8Array(P.length)) };
}

function fern(v: Vox): void {
  v.flag = LEAF;
  for (let i = 0; i < 9; i++) {
    const a = i * 0.7 + 0.35 * grain(i, 2, 3), l = 0.3 + 0.08 * grain(i, 5, 1), at = (t: number, h: number): Vec3 => [Math.cos(a) * l * t, Math.sin(a) * l * t, h];
    v.line([at(0, 0), at(0.35, 0.2), at(0.75, 0.26), at(1.1, 0.13)], 0.045, i % 3 ? '#6f9a63' : '#86ad70', 0.018);
  }
}

/** One thing on the ground, looking towards the first view. */
export function thingOf(p: PartView, raw: Cloud | null): Cloud {
  const own = OF_THE_ISLAND[p.part];
  if (own && raw) return shrink(raw, own.size, own.from, own.up);
  const v = new Vox();
  v.floor = 0;
  v.frame(facing([0, 0, 0], 45));
  if (p.part === 'fern') fern(v); else PIECES[p.part]?.(v, colourOf(p));
  return v.cloud();
}
export const canStand = (part: string): boolean => part === 'fern' || part in OF_THE_ISLAND || part in PIECES;

/** Where it glows, one place for each lamp. */
export function lampsOf(c: Cloud): Vec3[] {
  const all: { at: Vec3; n: number }[] = [];
  for (let i = 0; i < c.n; i++) {
    const o = i * 4;
    if (!(c.N[o + 3] & (FLAME & 8))) continue;
    const q = [0, 1, 2].map((a) => c.lo[a] + (c.P[o + a] + 0.5) / R) as Vec3, near = all.find((l) => Math.hypot(...q.map((v, a) => v - l.at[a])) < 0.5);
    if (!near) { all.push({ at: q, n: 1 }); continue; }
    near.n++;
    for (let a = 0; a < 3; a++) near.at[a] += (q[a] - near.at[a]) / near.n;
  }
  return all.filter((l) => l.n > 5).sort((a, b) => b.n - a.n).map((l) => l.at);
}
