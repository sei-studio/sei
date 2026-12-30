/** One house with everything its owner put on it, as one piece (T845). Pure; about a tenth of a second for a full house. */
import type { Cloud } from '../cloud';
import { R, type Vec3 } from '../math';
import { FIND_COLOUR, PARTS, SLOTS, type Find, type Slot } from '../../../../../shared/grow/parts';
import { Body, cubes, type Cube } from './body';
import { HOMES, type HomeFit, type Side, type Spot } from './homes';
import { mainColour, PATHS, PIECES, TRIMS, type Rim } from './parts';
import { facing, grain, hexLab, on, Vox, type Frame } from './vox';

export interface PartView { part: string; colour?: string; find?: Find }
export interface HouseView { slots: Partial<Record<Slot, PartView>>; paint: { roof?: string; wall?: string; door?: string; ground?: 'snow' | 'sand' } }

export const colourOf = (p: PartView): string => mainColour(p.part, PARTS.get(p.part)?.colours[0], p.colour, p.find && FIND_COLOUR[p.find]);

/** So far off the roof that no shingle comes through. */
const PROUD = 0.04;
const rad = (d: number): number => (d * Math.PI) / 180;
const touchSide = (b: Body, q: Side): { at: Vec3; n: Vec3 } | null => { const x = Math.sin(rad(q.deg)), y = Math.cos(rad(q.deg)); return b.touch([q.at[0] + x * 4, q.at[1] + y * 4, q.at[2]], [-x, -y, 0]); };

/** Where a part stands on this house, or null when the house has no such place. */
export function frameOf(fit: HomeFit, b: Body, slot: Slot, part: string): Frame | null {
  if (slot === 'roof_top' || slot === 'chimney') { const q = fit[slot], t = b.touch([q.x, q.y, 7], [0, 0, -1], 9); return t && { ...facing(t.at, q.deg ?? 45), s: q.s }; }
  if (slot === 'roof_face' || slot === 'door_top' || slot === 'door' || slot === 'wall' || slot === 'window') {
    const q = fit[slot], t = touchSide(b, q);
    if (!t) return null;
    if (slot === 'roof_face' && part !== 'two dormers') return { ...on([t.at[0] + t.n[0] * PROUD, t.at[1] + t.n[1] * PROUD, t.at[2] + t.n[2] * PROUD], t.n), s: q.s };
    if (slot === 'door') t.at[2] = b.ground(t.at[0], t.at[1] + 0.12);
    return { ...facing(t.at, q.deg), s: q.s, tall: q.tall };
  }
  if (slot === 'path' || slot === 'edge' || slot === 'roof_edge') return null;
  const q: Spot = fit[slot];
  return { ...facing([q.x, q.y, b.ground(q.x, q.y)], q.deg ?? 0), s: q.s };
}

const rimOf = (at: Vec3[], out: [number, number][], closed: boolean): Rim => { let d = 0; return { at, out, closed, d: at.map((p, i) => (d += i ? Math.hypot(p[0] - at[i - 1][0], p[1] - at[i - 1][1], p[2] - at[i - 1][2]) : 0)) }; };
/** Round the house under its roof. */
export function roofRim(fit: HomeFit, b: Body): Rim {
  const e = fit.roof_edge;
  if ('line' in e) return rimOf(e.line, e.line.map(() => [0, 1]), false);
  const N = 72, r: number[] = [];
  for (let i = 0; i < N; i++) { const q = touchSide(b, { deg: (i / N) * 360, at: [fit.mid[0], fit.mid[1], e.z], s: 1 }); r.push(q ? Math.hypot(q.at[0] - fit.mid[0], q.at[1] - fit.mid[1]) : 0); }
  const calm = r.map((_, i) => [-2, -1, 0, 1, 2].map((k) => r[(i + k + N) % N]).sort((p, q) => p - q)[2]);
  const at = calm.map((q, i): Vec3 => [fit.mid[0] + Math.sin(rad((i / N) * 360)) * q, fit.mid[1] + Math.cos(rad((i / N) * 360)) * q, e.z]);
  return rimOf([...at, at[0]], [...at, at[0]].map((_, i) => { const p = at[(i - 1 + N) % N], q = at[(i + 1) % N], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [-(q[1] - p[1]) / l, (q[0] - p[0]) / l]; }), true);
}
/** Along the plot's edge, where the house leaves room, with a way out in front of the door. */
export function plotRims(fit: HomeFit, b: Body): Rim[] {
  const t = fit.tiles, e = 0.09, step = 0.05, door = fit.door.at[0], out: Rim[] = [], corner: [number, number][] = [[e, e], [e, t - e], [t - e, t - e], [t - e, e], [e, e]];
  let at: Vec3[] = [], o: [number, number][] = [];
  const end = (): void => { if (at.length > 4) out.push(rimOf(at, o, false)); at = []; o = []; };
  corner.slice(1).forEach(([x1, y1], i) => {
    const [x0, y0] = corner[i], n = Math.round(Math.hypot(x1 - x0, y1 - y0) / step), way: [number, number] = [[-1, 0], [0, 1], [1, 0], [0, -1]][i] as [number, number];
    for (let k = i ? 1 : 0; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
      if ((i === 1 && Math.abs(x - door) < 0.3 * fit.door.s) || b.ground(x, y, 0.5) > 0.26) { end(); continue; }
      at.push([x, y, b.ground(x, y, 0.2)]); o.push(way);
    }
  });
  end();
  return out;
}

/** A cube of the painting, used once more: where, and which way it looks there. */
interface Moved { x: number; y: number; z: number; i: number; turn?: number; flip?: boolean }
const MEAN = { snow: hexLab('#e9eef6'), sand: hexLab('#e3cd9c') };
/** Height of the lawn of a plot. */
const GRASS = 0.138;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** The frame of a painted door is so much higher than the door. */
const RIM = 0.13;
const pick = (c: Cube, n: number): number => Math.floor((grain(Math.round(c.x * R), Math.round(c.y * R), Math.round(c.z * R)) + 0.5) * (n - 1));

/** Works for one house at a time and keeps what it felt on it. */
export class Dresser {
  private readonly fit: HomeFit;
  private readonly all: Cube[];
  private readonly region: ReturnType<HomeFit['region']>[];
  constructor(model: string, private readonly raw: Cloud) {
    this.fit = HOMES[model];
    this.all = cubes(raw);
    this.region = this.all.map((c) => this.fit.region(c));
  }

  /** The house itself, repainted and without what makes room: colours and the cubes to keep. */
  private base(v: HouseView): { C: Uint8Array; keep: Uint8Array; more: Moved[] } {
    const C = this.raw.C.slice(), keep = new Uint8Array(this.raw.n).fill(1), more: Moved[] = [];
    for (const what of ['roof', 'wall', 'door', 'ground'] as const) {
      const p = v.paint[what];
      if (!p || (what === 'door' && v.slots.door)) continue;
      const to = what === 'ground' ? MEAN[p as 'snow'] : hexLab(p), own = this.all.filter((c) => this.region[c.i] === what), m = [0, 0, 0];
      for (const c of own) { m[0] += c.L / own.length; m[1] += c.a / own.length; m[2] += c.b / own.length; }
      // keeps the brush work: only the middle of the colours moves, light ones not as far as the wish so that shade is left
      const L = what === 'ground' ? to[0] : clamp(to[0], 0.36, 0.84);
      for (const c of own) { const o = c.i * 4; C[o] = clamp(L + clamp((c.L - m[0]) * 0.85, -0.4, what === 'ground' ? 0.1 : 0.035), 0, 1) * 255; C[o + 1] = clamp(to[1] + (c.a - m[1]) * 0.3 + 0.25, 0, 0.5) * 510; C[o + 2] = clamp(to[2] + (c.b - m[2]) * 0.3 + 0.25, 0, 0.5) * 510; }
    }
    this.wallUp(v, C);
    for (const cut of this.fit.cuts) {
      if (!cut.slots.some((s) => v.slots[s])) continue;
      for (const c of this.all) if (cut.take(c)) keep[c.i] = 0;
      const taken = new Set<number>(), k = (x: number, y: number, z: number): number => Math.floor(x * R) + 200 + (Math.floor(y * R) + 200) * 1000 + Math.floor(z * R + 50) * 1000000, [mx, my] = this.fit.mid;
      const add = (c: Cube, x: number, y: number, z: number, turn = 0, flip = false): void => { if (!taken.has(k(x, y, z))) { taken.add(k(x, y, z)); more.push({ x, y, z, i: c.i, turn, flip }); } };
      for (const c of this.all) if (keep[c.i]) taken.add(k(c.x, c.y, c.z));
      for (const c of more) taken.add(k(c.x, c.y, c.z));
      for (const w of cut.from ?? []) {
        const a = typeof w === 'object' && 'spin' in w ? rad(w.spin) : 0, cs = Math.cos(a), sn = Math.sin(a), open = new Set(taken);
        for (const c of this.all) {
          if (!keep[c.i] || this.region[c.i] !== cut.of) continue;
          const [x, y] = w === 'mirror' ? [2 * mx - c.x, c.y] : 'by' in w ? [c.x - w.by, c.y] : [mx + (c.x - mx) * cs - (c.y - my) * sn, my + (c.x - mx) * sn + (c.y - my) * cs];
          // not behind or before what is there: a second skin would shine through
          const l = Math.hypot(x - mx, y - my) * R || 1, u = (x - mx) / l, v = (y - my) / l;
          if (cut.hole!({ ...c, x, y }) && ![-2, -1, 0, 1, 2].some((e) => open.has(k(x + u * e, y + v * e, c.z)))) add(c, x, y, c.z, a, w === 'mirror');
        }
      }
      // grass where something stood
      const grass = this.all.filter((c) => this.region[c.i] === 'ground' && c.z > 0.08 && c.z < 0.16);
      if (grass.length) for (const c of this.all) if (!keep[c.i] && c.z < 0.4) for (const [e, f] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const x = c.x + e / R, y = c.y + f / R, m = this.fit.tiles - 0.05;
        if (x < 0.05 || y < 0.05 || x > m || y > m || [-3, -2, -1, 0, 1, 2, 3, 4].some((q) => taken.has(k(x, y, GRASS + q / R)))) continue;
        add(grass[Math.floor((grain(Math.round(x * R), Math.round(y * R), 1) + 0.5) * (grass.length - 1))], x, y, GRASS);
      }
    }
    return { C, keep, more };
  }

  /** Where a new door or window comes, the painted one goes: the wall round it goes on behind. */
  private wallUp(v: HouseView, C: Uint8Array): void {
    for (const slot of ['door', 'window'] as const) {
      const q = this.fit.open[slot];
      if (!q || !v.slots[slot]) continue;
      const within = (c: Cube, e: number): boolean => c.x >= q[0] - e && c.x <= q[1] + e && c.y >= q[2] - e && c.y <= q[3] + e && c.z >= q[4] && c.z <= q[5] + RIM, out = slot === 'door' || this.fit.window.deg < 45 ? 1 : 0;
      // the wall on both sides, or what of it looks the same way, without what hangs or stands there
      const near = this.all.filter((c) => (this.fit.plain ? this.region[c.i] === 'wall' && this.raw.N[c.i * 4 + out] > 100 : within(c, 0.14)) && !within(c, 0)), [L, m, n] = (['L', 'a', 'b'] as const).map((k) => near.map((c) => c[k]).sort((x, y) => x - y)[near.length >> 1]);
      const round = near.filter((c) => Math.hypot(c.L - L, (c.a - m) * 2, (c.b - n) * 2) < 0.07);
      if (round.length) for (const c of this.all) if (within(c, 0)) { const i = round[pick(c, round.length)].i * 4; C.set(C.slice(i, i + 3), c.i * 4); }
    }
  }

  make(v: HouseView): Cloud { return this.split(v)[0]; }
  /** The whole house, and what was put on it alone. */
  split(v: HouseView): [Cloud, Cloud] {
    const { raw, fit } = this, { C, keep, more } = this.base(v), b = new Body(raw, (i) => keep[i] === 1, more), vox = new Vox();
    vox.floor = 0;
    for (const slot of SLOTS) {
      const p = v.slots[slot];
      if (!p) continue;
      const m = colourOf(p);
      vox.flag = 0;
      if (slot === 'path') {
        const d = touchSide(b, fit.door), y = (d?.at[1] ?? fit.tiles - 0.4) + 0.05; const room = fit.tiles - y > 0.2;
        // a door right at the edge has its path before the plot
        PATHS[p.part]?.(vox.frame({ ...facing(room ? [fit.door.at[0], y, b.ground(fit.door.at[0], y + 0.1, 0.2)] : [fit.door.at[0], fit.tiles, 0]), s: 1 }), m, room ? fit.tiles - y : 0.44); continue; }
      if (slot === 'edge') { for (const r of plotRims(fit, b)) TRIMS[p.part]?.(vox, m, r); continue; }
      if (slot === 'roof_edge') { TRIMS[p.part]?.(vox, m, roofRim(fit, b)); continue; }
      if (p.part === 'painted stars') { this.stars(C, m); continue; }
      const f = frameOf(fit, b, slot, p.part);
      if (f) PIECES[p.part]?.(vox.frame(f), m);
    }
    const add = vox.cloud();
    return [join(raw, C, keep, more, add), add];
  }

  /** Stars painted on the roof itself. */
  private stars(C: Uint8Array, m: string): void {
    const c = hexLab(m), [mx, my] = this.fit.mid;
    let z0 = 9, z1 = -9;
    this.all.forEach((q) => { if (this.region[q.i] === 'roof') { z0 = Math.min(z0, q.z); z1 = Math.max(z1, q.z); } });
    for (const q of this.all) {
      if (this.region[q.i] !== 'roof') continue;
      const u = (Math.atan2(q.x - mx, q.y - my) / 6.2832) * 11 + 20, w = ((q.z - z0) / 0.34) + 20, row = Math.floor(w), col = Math.floor(u + (row % 2) * 0.5), du = Math.abs(u + (row % 2) * 0.5 - col - 0.5) * 6.2832 * Math.hypot(q.x - mx, q.y - my) / 11, dz = Math.abs(w - row - 0.5) * 0.34;
      if (q.z > z1 - 0.1 || !(du + dz * 4 < 0.075 || du * 4 + dz < 0.075 || du + dz < 0.05)) continue;
      const o = q.i * 4; C[o] = c[0] * 255; C[o + 1] = (c[1] + 0.25) * 510; C[o + 2] = (c[2] + 0.25) * 510;
    }
  }
}

/** Decides cubes that lie exactly between two places, all the same way. */
const E = 0.01;
function join(raw: Cloud, C0: Uint8Array, keep: Uint8Array, more: Moved[], add: Cloud): Cloud {
  let n = more.length + add.n;
  for (let i = 0; i < raw.n; i++) n += keep[i];
  // on the painting's own grid: half a cube beside it, rounding would tear its edges
  const lo = [0, 1, 2].map((a) => raw.lo[a] - (add.n ? Math.max(0, Math.ceil((raw.lo[a] - add.lo[a]) * R)) : 0) / R) as Vec3, P = new Uint16Array(n * 4), N = new Int8Array(n * 4), C = new Uint8Array(n * 4), V = new Int8Array(n * 4);
  let t = 0;
  const put = (s: Cloud, c: Uint8Array, i: number, x: number, y: number, z: number): void => {
    const o = t++ * 4, f = i * 4;
    P[o] = Math.max(0, Math.round((x - lo[0]) * R - 0.5 - E)); P[o + 1] = Math.max(0, Math.round((y - lo[1]) * R - 0.5 - E)); P[o + 2] = Math.max(0, Math.round((z - lo[2]) * R - 0.5 - E));
    for (let a = 0; a < 4; a++) { N[o + a] = s.N[f + a]; C[o + a] = c[f + a]; V[o + a] = s.V[f + a]; }
  };
  for (const [s, c] of [[raw, C0], [add, add.C]] as const) for (let i = 0; i < s.n; i++) if (s === add || keep[i]) put(s, c, i, s.lo[0] + (s.P[i * 4] + 0.5) / R, s.lo[1] + (s.P[i * 4 + 1] + 0.5) / R, s.lo[2] + (s.P[i * 4 + 2] + 0.5) / R);
  for (const { i, x, y, z, turn = 0, flip } of more) {
    const o = t * 4, nx = raw.N[i * 4], ny = raw.N[i * 4 + 1];
    put(raw, C0, i, x, y, z);
    N[o] = flip ? -nx : Math.round(nx * Math.cos(turn) - ny * Math.sin(turn));
    if (!flip) N[o + 1] = Math.round(nx * Math.sin(turn) + ny * Math.cos(turn));
  }
  return { n, lo, P, N, C, V };
}
