/**
 * Where a figure can stand, how high the ground is there, and the way from one spot to another. Pure maths.
 *
 * A grid of 0.1 tile over the whole island. A spot is walkable when it lies on one of the grounds people use, on stairs, the
 * bridge or the jetty, when nothing stands there, and when no edge is nearer than a figure's half width. Everything that
 * cannot be reached on foot from the player's house is taken out, so every walkable spot can be walked to from every other.
 */
import { OPEN, ROOM, YARD } from './grow/places';
import { FALLS, ITEMS, LAND, MODELS, WATER, itemOf, type Item } from './layout';

export const CELL = 0.1;
const X0 = -6, Y0 = -3, W = 250, H = 200;
/** half the width a figure needs */
const BODY = 0.15;
/** highest step a figure takes between two neighbouring spots */
const STEP_UP = 0.3;

export interface Spot { x: number; y: number }

/** grounds people use; the river, pool and spring beds and the shelf with the hand are not among them */
const GROUNDS = new Set(['top', 'middle', 'tree shelf', 'left ledge', 'right bank', 'low ledge', 'landing', 'cottage shelf', 'tower ledge', 'front ledge', 'arcade shelf', 'arcade foot']);

/** Height along stairs (from the wall outwards), read from the pieces: the middle of each tread. */
const TREADS: Record<string, [number, number][]> = {
  'stairs-3': [[0, 0.8], [0.2, 0.56], [0.55, 0.29], [0.95, 0]],
  'stairs-5': [[0, 1.55], [0.2, 1.26], [0.55, 0.94], [0.87, 0.64], [1.17, 0.32], [1.55, 0]],
  'stairs-7': [[0, 2.1], [0.2, 1.82], [0.55, 1.53], [0.87, 1.23], [1.17, 0.91], [1.47, 0.61], [1.77, 0.32], [2.15, 0]],
};
/** Room things take that are neither buildings nor stairs: radius round their foot. */
const ROUND: Record<string, number> = { boulder: 0.48, bush: 0.5, fir: 0.34, lantern: 0.14, 'pillar-low': 0.34, pillar: 0.34, 'pillar-tall': 0.34, shrub: 0.36, tree: 0.28 };
/** The big tree: lines along its roots, from the painting's own shape. */
const ROOTS: [number, number][][] = [
  [[0, 0], [1.75, 1.95]], [[0, 0], [-0.15, 2.45]], [[0, 0], [-1, 2]], [[0, 0], [2.1, -0.75]], [[0, 0], [-1.1, -0.65]], [[0, 0], [-0.55, -2.1]], [[0, 0], [1.75, 0.35]], [[0, 0], [-1, 0.7]],
  [[0.6, 0.7], [1.7, 1.35], [2.1, 1.45]], [[0.3, 0.9], [0.75, 2.2], [0.9, 2.9]], [[-0.3, 0.6], [-1, 1.25]], [[0.3, -0.7], [0.55, -2]],
];

function toSegment(x: number, y: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
}

function along(t: [number, number][], d: number): number {
  for (let i = 1; i < t.length; i++) if (d <= t[i][0]) { const [a, za] = t[i - 1], [b, zb] = t[i]; return za + ((zb - za) * Math.max(0, d - a)) / (b - a); }
  return 0;
}

/** Distance from (x, y) to the thing's walls, 0 or less inside it. Infinity when it stands in nobody's way. */
function distanceTo(i: Item, x: number, y: number): number {
  const info = MODELS[i.model], lx = x - i.at[0], ly = y - i.at[1];
  if (i.model === 'bigtree') return Math.min(Math.hypot(lx, ly) - 1.1, ...ROOTS.flatMap((r) => r.slice(1).map((p, k) => toSegment(lx, ly, r[k], p) - 0.2)));
  if (i.model === 'table') return Math.min(Math.hypot(lx, ly) - 0.38, Math.hypot(Math.abs(lx) - 0.6, ly) - 0.18); // two stools beside it
  if (ROUND[i.model]) return Math.hypot(lx, ly) - ROUND[i.model];
  if (i.building || i.model === 'ruin' || i.model === 'face') {
    const [a, b] = info.box, n = info.tiles ? [0, 0, info.tiles, info.tiles] : [a[0], a[1], b[0], b[1]];
    return Math.max(n[0] - lx, lx - n[2], n[1] - ly, ly - n[3]);
  }
  return Infinity;
}

/** Every cell whose middle lies inside the rectangle. */
function each(x0: number, x1: number, y0: number, y1: number, f: (k: number, x: number, y: number) => void): void {
  const a = Math.max(0, Math.ceil((x0 - X0) / CELL - 0.5)), b = Math.min(W - 1, Math.floor((x1 - X0) / CELL - 0.5)), c = Math.max(0, Math.ceil((y0 - Y0) / CELL - 0.5)), d = Math.min(H - 1, Math.floor((y1 - Y0) / CELL - 0.5));
  for (let j = c; j <= d; j++) for (let i = a; i <= b; i++) f(j * W + i, X0 + (i + 0.5) * CELL, Y0 + (j + 0.5) * CELL);
}

export class WalkMap {
  /** ground height per cell, NaN where there is none */
  readonly height = new Float32Array(W * H).fill(NaN);
  /** 1 where a figure can stand */
  readonly free = new Uint8Array(W * H);
  /** 1 where there is room, reachable or not (tests and debugging) */
  readonly room: Uint8Array;
  readonly width = W;
  readonly rows = H;

  constructor(items: Item[] = ITEMS) {
    const z = this.height, blocked = new Uint8Array(W * H).fill(1);
    for (const b of LAND) each(b.x[0], b.x[1], b.y[0], b.y[1], (k) => { if (!(b.z <= z[k])) { z[k] = b.z; blocked[k] = GROUNDS.has(b.id) ? 0 : 1; } });
    for (const w of WATER) each(w.x[0] - 0.05, w.x[1] + 0.05, w.y[0] - 0.05, w.y[1] + 0.05, (k, x, y) => {
      if (w.z < z[k] - 0.3) return;
      const r = w.round ?? 0, dx = Math.max(w.x[0] + r - x, x - w.x[1] + r, 0), dy = Math.max(w.y[0] + r - y, y - w.y[1] + r, 0);
      if (!r || Math.hypot(dx, dy) < r + 0.05) blocked[k] = 1;
    });
    for (const f of FALLS) {
      const a = [f.at - 0.15, f.at + 0.15], s = [f.span[0] - 0.05, f.span[1] + 0.05], [x, y] = f.side[1] === 'x' ? [a, s] : [s, a];
      each(x[0], x[1], y[0], y[1], (k) => { blocked[k] = 1; });
    }
    // stairs, bridge and jetty lie over all that
    for (const t of items) {
      const treads = TREADS[t.model], [ax, ay] = t.at;
      if (treads) {
        const a = (t.turn * Math.PI) / 180, far = treads[treads.length - 1][0];
        each(ax - far, ax + far, ay - far, ay + far, (k, x, y) => {
          const dx = x - ax, dy = y - ay, out = -dx * Math.sin(a) + dy * Math.cos(a), side = Math.abs(dx * Math.cos(a) + dy * Math.sin(a));
          if (side < 0.42 && out > 0 && out < far) { z[k] = Math.max(t.at[2] + along(treads, out), z[k] || -9); blocked[k] = 0; }
        });
      } else if (t.model === 'bridge') {
        each(ax - 1.3, ax + 1.65, ay - 0.45, ay + 0.45, (k, x, y) => {
          const end = x - ax - 1.3; // past the slab: steps down to the bank
          z[k] = t.at[2] + 0.12 - (end > 0 ? (end / 0.35) * 0.47 : 0);
          if (end <= 0) blocked[k] = Math.abs(y - ay) > 0.24 ? 1 : 0;
        });
      } else if (t.model === 'jetty') each(ax - 0.34, ax + 0.34, ay - 0.55, ay + 0.84, (k) => { z[k] = t.at[2] + 0.01; blocked[k] = 0; });
    }
    const n = Math.ceil(BODY / CELL), ring: number[] = [];
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) * CELL <= BODY + 1e-6) ring.push(j * W + i);
    const taken = new Uint8Array(W * H);
    for (const t of items) {
      const b = MODELS[t.model].box, far = 0.5 + Math.max(MODELS[t.model].tiles ?? 0, ...b.flatMap((q) => [Math.abs(q[0]), Math.abs(q[1])]));
      if (distanceTo(t, 0, 0) !== Infinity) each(t.at[0] - far, t.at[0] + far, t.at[1] - far, t.at[1] + far, (k, x, y) => { if (!taken[k] && Math.abs(t.at[2] - z[k]) < 1.2 && distanceTo(t, x, y) < BODY) taken[k] = 1; });
    }
    // Kept free from the start, so nothing that comes by and by ever closes a way or stands on somebody.
    for (const [px, py] of [...OPEN, ...Object.values(YARD).flat()]) each(px - 0.4, px + 0.4, py - 0.4, py + 0.4, (k, x, y) => { if (Math.hypot(x - px, y - py) < ROOM + BODY) taken[k] = 1; });
    for (let j = n; j < H - n; j++) for (let i = n; i < W - n; i++) {
      const k = j * W + i;
      if (!blocked[k] && !taken[k] && ring.every((o) => !blocked[k + o] && Math.abs(z[k + o] - z[k]) <= STEP_UP)) this.free[k] = 1;
    }
    this.room = this.free.slice();
    this.keepReachable();
  }

  private keepReachable(): void {
    const home = itemOf('yourHouse'), start = this.nearest(home.mid[0], home.at[1] + 2.4, home.at[2]);
    if (!start) throw new Error('island: no ground at the house');
    const seen = new Uint8Array(W * H), todo = [this.cell(start.x, start.y)];
    seen[todo[0]] = 1;
    while (todo.length) { const k = todo.pop()!; for (const [o] of NEXT) if (!seen[k + o] && this.step(k, k + o)) { seen[k + o] = 1; todo.push(k + o); } }
    for (let k = 0; k < seen.length; k++) this.free[k] &= seen[k];
  }

  cell(x: number, y: number): number {
    const i = Math.floor((x - X0) / CELL + 1e-6), j = Math.floor((y - Y0) / CELL + 1e-6);
    return i < 0 || j < 0 || i >= W || j >= H ? -1 : j * W + i;
  }
  spot(k: number): Spot { return { x: X0 + ((k % W) + 0.5) * CELL, y: Y0 + (Math.floor(k / W) + 0.5) * CELL }; }
  isFree(x: number, y: number): boolean { const k = this.cell(x, y); return k >= 0 && this.free[k] === 1; }

  /** Ground height, smooth between cells so nobody bobs on stairs. */
  heightAt(x: number, y: number): number {
    const k = this.cell(x, y);
    if (k < 0) return NaN;
    const own = this.height[k], u = (x - X0) / CELL - 0.5, v = (y - Y0) / CELL - 0.5, i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    let s = 0;
    for (const [di, dj, q] of [[0, 0, (1 - fu) * (1 - fv)], [1, 0, fu * (1 - fv)], [0, 1, (1 - fu) * fv], [1, 1, fu * fv]]) {
      const h = this.height[(j + dj) * W + i + di];
      s += q * (Number.isNaN(h) || Math.abs(h - own) > STEP_UP ? own : h);
    }
    return s;
  }

  private step(a: number, b: number): boolean {
    if (!this.free[b] || Math.abs(this.height[a] - this.height[b]) > STEP_UP) return false;
    const di = (b % W) - (a % W);
    return di === 0 || b - di === a || (this.free[a + di] === 1 && this.free[b - di] === 1); // no cutting of corners
  }

  /** The walkable spot closest to (x, y), at about height z when given, that `ok` accepts. */
  nearest(x: number, y: number, z?: number, reach = 3, ok?: (s: Spot) => boolean): Spot | null {
    let best: Spot | null = null, bd = reach;
    const i0 = Math.max(0, Math.floor((x - reach - X0) / CELL)), i1 = Math.min(W - 1, Math.ceil((x + reach - X0) / CELL)), j0 = Math.max(0, Math.floor((y - reach - Y0) / CELL)), j1 = Math.min(H - 1, Math.ceil((y + reach - Y0) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * W + i;
      if (!this.free[k] || (z !== undefined && Math.abs(this.height[k] - z) > 0.5)) continue;
      const s = this.spot(k), d = Math.hypot(s.x - x, s.y - y);
      if (d < bd && (!ok || ok(s))) { bd = d; best = s; }
    }
    return best;
  }

  /** True when the straight line stays on walkable ground without a jump. */
  clear(a: Spot, b: Spot): boolean {
    let last = this.cell(a.x, a.y);
    const end = this.cell(b.x, b.y), dx = b.x - a.x, dy = b.y - a.y, si = Math.sign(dx), sj = Math.sign(dy);
    if (last < 0 || end < 0 || !this.free[last]) return false;
    // every cell the line touches, one border at a time
    const border = (from: number, d: number, zero: number, i: number, s: number): number => (d ? (zero + (i + (s > 0 ? 1 : 0)) * CELL - from) / d : Infinity);
    let i = last % W, j = Math.floor(last / W);
    for (let n = 0; last !== end && n < W + H; n++) {
      const tx = border(a.x, dx, X0, i, si), ty = border(a.y, dy, Y0, j, sj);
      if (Math.min(tx, ty) > 1 + 1e-6) break;
      if (Math.abs(tx - ty) < 1e-6) { // through a corner: both neighbours must be free as well
        if (!this.free[last + si] || !this.free[last + sj * W]) return false;
        i += si; j += sj;
      } else if (tx < ty) i += si; else j += sj;
      const k = j * W + i;
      if (!this.free[k] || Math.abs(this.height[k] - this.height[last]) > STEP_UP) return false;
      last = k;
    }
    return true;
  }

  /** The way from a to b as corner points, a left out, b last. Null when either is not walkable. */
  path(a: Spot, b: Spot): Spot[] | null {
    const s = this.cell(a.x, a.y), t = this.cell(b.x, b.y);
    if (s < 0 || t < 0 || !this.free[s] || !this.free[t]) return null;
    if (this.clear(a, b)) return [b];
    const cost = new Float32Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H), heap = new Heap();
    const ti = t % W, tj = Math.floor(t / W), guess = (k: number): number => { const di = Math.abs((k % W) - ti), dj = Math.abs(Math.floor(k / W) - tj); return Math.max(di, dj) + 0.41421 * Math.min(di, dj); };
    cost[s] = 0;
    heap.push(s, guess(s));
    while (heap.size) {
      const k = heap.pop();
      if (k === t) break;
      if (done[k]) continue;
      done[k] = 1;
      for (const [o, len] of NEXT) {
        const q = k + o;
        if (done[q] || !this.step(k, q)) continue;
        const c = cost[k] + len;
        if (c < cost[q] - 1e-6) { cost[q] = c; from[q] = k; heap.push(q, c + guess(q)); }
      }
    }
    if (from[t] < 0) return null;
    const cells: Spot[] = [b];
    for (let k = from[t]; k >= 0 && k !== s; k = from[k]) cells.push(this.spot(k));
    cells.push(a);
    cells.reverse();
    // pull the string tight: from every corner straight to the farthest spot in sight
    const out: Spot[] = [];
    let i = 0;
    while (i < cells.length - 1) {
      let j = i + 1;
      for (let step = 32; step; step >>= 1) while (j + step < cells.length && this.clear(cells[i], cells[j + step])) j += step;
      out.push(cells[j]);
      i = j;
    }
    return out;
  }
}

const NEXT: readonly (readonly [number, number])[] = [[1, 1], [-1, 1], [W, 1], [-W, 1], [W + 1, Math.SQRT2], [W - 1, Math.SQRT2], [-W + 1, Math.SQRT2], [-W - 1, Math.SQRT2]];

class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size(): number { return this.k.length; }
  push(key: number, value: number): void {
    const { k, v } = this;
    let i = k.length;
    k.push(key); v.push(value);
    while (i) { const p = (i - 1) >> 1; if (v[p] <= value) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = value;
  }
  pop(): number {
    const { k, v } = this, top = k[0], key = k.pop()!, value = v.pop()!, n = k.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && v[c + 1] < v[c]) c++; if (v[c] >= value) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = key; v[i] = value;
    }
    return top;
  }
}

