/**
 * Things made of cubes in code (T845), the size and look of the painted ones: a few shapes in a frame of their own, which may stand at
 * any angle, and at the end the cubes one can see with their normals. Pure.
 */
import { i8, type Cloud } from '../cloud';
import { lab, R, type Vec3 } from '../math';

/** Where a thing stands and how it is turned. x to its right (seen by who looks at it), y towards who looks, z up. */
export interface Frame { o: Vec3; x: Vec3; y: Vec3; z: Vec3; /** how big things in it are, 1 when left out */ s?: number; /** stretched upwards, 1 when left out */ tall?: number }
/** A colour, or one for each spot of the shape. */
export type Paint = string | ((x: number, y: number, z: number) => string);

/** Frame on the ground that looks towards `deg`: 0 is +y (the first view's left), 90 is +x (its right). */
export function facing(o: Vec3, deg = 0): Frame {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { o, x: [c, -s, 0], y: [s, c, 0], z: [0, 0, 1] };
}
const unit = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/** Frame flat on a surface that looks along `n`; its z stays as upright as it can. */
export function on(o: Vec3, n: Vec3): Frame {
  const y = unit(n), x = unit(Math.hypot(y[0], y[1]) < 0.05 ? [1, 0, 0] : [y[1], -y[0], 0]);
  return { o, x, y, z: [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]] };
}

const packed = new Map<string, Vec3>();
export function hexLab(hex: string): Vec3 {
  let c = packed.get(hex);
  if (!c) { const n = parseInt(hex.slice(1), 16); c = lab(n >> 16, (n >> 8) & 255, n & 255); packed.set(hex, c); }
  return c;
}
/** Always the same for the same spot. -.5 .. .5 */
export const grain = (x: number, y: number, z: number): number => { let h = (x * 374761393 + y * 668265263 + z * 2147483647 + 1274126177) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296 - 0.5; };

export const FLAME = 10, LEAF = 1;
const OFF = 512;
const key = (x: number, y: number, z: number): number => x + OFF + (y + OFF) * 1024 + (z + OFF) * 1048576;

export class Vox {
  private readonly at = new Map<number, number>();
  private readonly look: { c: Vec3; flag: number }[] = [];
  private readonly known = new Map<string, number>();
  private f: Frame = facing([0, 0, 0]);
  /** No cube lower than this. */
  floor = -Infinity;
  /** Marks for what is made next, FLAME or LEAF. */
  flag = 0;

  frame(f: Frame): this { this.f = f; return this; }
  /** A frame inside the one that is set. */
  sub(x: number, y: number, z: number, turn = 0): Frame {
    const { f } = this, a = (turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), mix = (p: Vec3, q: Vec3, u: number, v: number): Vec3 => [p[0] * u + q[0] * v, p[1] * u + q[1] * v, p[2] * u + q[2] * v];
    return { o: this.world(x, y, z), x: mix(f.x, f.y, c, -s), y: mix(f.x, f.y, s, c), z: f.z, s: f.s, tall: f.tall };
  }
  world(x: number, y: number, z: number): Vec3 {
    const { o, x: a, y: b, z: c, s = 1, tall = 1 } = this.f;
    x *= s; y *= s; z *= s * tall;
    return [o[0] + a[0] * x + b[0] * y + c[0] * z, o[1] + a[1] * x + b[1] * y + c[1] * z, o[2] + a[2] * x + b[2] * y + c[2] * z];
  }

  /** Every cube in the box (own frame) that `inside` takes. `paint` null: takes cubes away. */
  fill(lo: Vec3, hi: Vec3, inside: (x: number, y: number, z: number) => boolean, paint: Paint | null): this {
    const { o, x: a, y: b, z: c, s = 1, tall = 1 } = this.f, w0: Vec3 = [1e9, 1e9, 1e9], w1: Vec3 = [-1e9, -1e9, -1e9];
    for (let i = 0; i < 8; i++) { const p = this.world(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]); for (let k = 0; k < 3; k++) { w0[k] = Math.min(w0[k], p[k]); w1[k] = Math.max(w1[k], p[k]); } }
    w0[2] = Math.max(w0[2], this.floor);
    const n0 = w0.map((v) => Math.floor(v * R) - 1), n1 = w1.map((v) => Math.ceil(v * R) + 1);
    for (let k = n0[2]; k <= n1[2]; k++) for (let j = n0[1]; j <= n1[1]; j++) for (let i = n0[0]; i <= n1[0]; i++) {
      const X = ((i + 0.5) / R - o[0]) / s, Y = ((j + 0.5) / R - o[1]) / s, Z = ((k + 0.5) / R - o[2]) / s;
      if ((k + 0.5) / R < this.floor) continue;
      const x = X * a[0] + Y * a[1] + Z * a[2], y = X * b[0] + Y * b[1] + Z * b[2], z = (X * c[0] + Y * c[1] + Z * c[2]) / tall;
      if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2] || !inside(x, y, z)) continue;
      if (paint === null) this.at.delete(key(i, j, k)); else this.at.set(key(i, j, k), this.colour(typeof paint === 'string' ? paint : paint(x, y, z)));
    }
    return this;
  }
  private colour(hex: string): number {
    const k = `${hex}${this.flag}`;
    let n = this.known.get(k);
    if (n === undefined) { n = this.look.push({ c: hexLab(hex), flag: this.flag }) - 1; this.known.set(k, n); }
    return n;
  }

  /** Half as thick as a thing has to be so that no cube falls through. */
  private get least(): number { return 0.55 / R / (this.f.s ?? 1); }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, p: Paint | null): this {
    const w = (a: number, b: number): [number, number] => { const m = (a + b) / 2, h = Math.max((b - a) / 2, this.least); return [m - h, m + h]; };
    [x0, x1] = w(x0, x1); [y0, y1] = w(y0, y1); [z0, z1] = w(z0, z1);
    return this.fill([x0, y0, z0], [x1, y1, z1], () => true, p);
  }
  ball(x: number, y: number, z: number, rx: number, p: Paint | null, ry = rx, rz = rx): this {
    return this.fill([x - rx, y - ry, z - rz], [x + rx, y + ry, z + rz], (a, b, c) => ((a - x) / rx) ** 2 + ((b - y) / ry) ** 2 + ((c - z) / rz) ** 2 <= 1, p);
  }
  /** Round and straight from a to b, `r` thick at a and `r2` at b. */
  rod(a: Vec3, b: Vec3, r: number, p: Paint | null, r2 = r): this {
    r = Math.max(r, this.least); r2 = Math.max(r2, this.least * 0.7);
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, m = Math.max(r, r2), lo: Vec3 = [0, 0, 0], hi: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(a[i], b[i]) - m; hi[i] = Math.max(a[i], b[i]) + m; }
    return this.fill(lo, hi, (x, y, z) => {
      const t = ((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / l2;
      return t >= 0 && t <= 1 && Math.hypot(x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t) <= r + (r2 - r) * t;
    }, p);
  }
  /** A line through these spots. */
  line(q: readonly Vec3[], r: number, p: Paint, r2 = r): this {
    for (let i = 1; i < q.length; i++) { const at = (n: number): number => r + ((r2 - r) * n) / (q.length - 1); this.rod(q[i - 1], q[i], at(i - 1), p, at(i)); this.ball(...q[i], at(i), p); }
    return this;
  }
  /** A flat shape that looks at you, from y0 to y1: `q` are its corners, right and up. */
  plate(q: readonly (readonly [number, number])[], y0: number, y1: number, p: Paint | null): this {
    const m = (y0 + y1) / 2, h = Math.max((y1 - y0) / 2, this.least);
    y0 = m - h; y1 = m + h;
    const xs = q.map((c) => c[0]), zs = q.map((c) => c[1]);
    return this.fill([Math.min(...xs), y0, Math.min(...zs)], [Math.max(...xs), y1, Math.max(...zs)], (x, _y, z) => {
      let odd = false;
      for (let i = 0, j = q.length - 1; i < q.length; j = i++) if (q[i][1] > z !== q[j][1] > z && x < ((q[j][0] - q[i][0]) * (z - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) odd = !odd;
      return odd;
    }, p);
  }
  /** A crescent that looks at you. */
  moon(x: number, z: number, r: number, y0: number, y1: number, p: Paint): this {
    return this.fill([x - r, y0, z - r], [x + r, y1, z + r], (a, _y, c) => Math.hypot(a - x, c - z) <= r && Math.hypot(a - x - r * 0.5, c - z - r * 0.18) > r * 0.8, p);
  }
  /** Lying ring. */
  ring(x: number, y: number, z: number, r: number, t: number, p: Paint, up = t): this {
    return this.fill([x - r - t, y - r - t, z - up], [x + r + t, y + r + t, z + up], (a, b, c) => ((Math.hypot(a - x, b - y) - r) / t) ** 2 + ((c - z) / up) ** 2 <= 1, p);
  }
  /** A ring that looks at you. */
  hoop(x: number, y: number, z: number, r: number, t: number, p: Paint, deep = t): this {
    return this.fill([x - r - t, y - deep, z - r - t], [x + r + t, y + deep, z + r + t], (a, b, c) => ((Math.hypot(a - x, c - z) - r) / t) ** 2 + ((b - y) / deep) ** 2 <= 1, p);
  }
  /** A bunch of leaves: a ball with a rough rim, light on top, in tufts. */
  leaves(x: number, y: number, z: number, r: number, [dark, mid, light]: readonly [string, string, string], rz = r * 0.85, rough = 0.16): this {
    const was = this.flag;
    this.flag |= LEAF;
    this.fill([x - r, y - r, z - rz], [x + r, y + r, z + rz], (a, b, c) => {
      const q = Math.hypot((a - x) / r, (b - y) / r, (c - z) / rz);
      return q <= 1 - rough * (0.5 + grain(Math.round(a * 11), Math.round(b * 11), Math.round(c * 11)));
    }, (a, b, c) => {
      const t = (c - z) / rz + 1.5 * grain(Math.round(a * 13), Math.round(b * 13), Math.round(c * 13)) + 0.5 * grain(Math.round(a * 34), Math.round(b * 34), Math.round(c * 34));
      return t > 0.45 ? light : t < -0.35 ? dark : mid;
    });
    this.flag = was;
    return this;
  }

  get empty(): boolean { return this.at.size === 0; }
  /** Every cube, seen or not. */
  each(f: (x: number, y: number, z: number) => void): void { for (const k of this.at.keys()) f((k % 1024) - OFF, (Math.floor(k / 1024) % 1024) - OFF, Math.floor(k / 1048576) - OFF); }

  /** What one can see of it. */
  cloud(): Cloud {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    this.each((x, y, z) => { const p = [x, y, z]; for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); } });
    if (this.empty) return { n: 0, lo: [0, 0, 0], P: new Uint16Array(0), N: new Int8Array(0), C: new Uint8Array(0), V: new Int8Array(0) };
    const w = hi[0] - lo[0] + 5, h = hi[1] - lo[1] + 5, full = new Uint8Array(w * h * (hi[2] - lo[2] + 5)), cell = (x: number, y: number, z: number): number => x - lo[0] + 2 + (y - lo[1] + 2) * w + (z - lo[2] + 2) * w * h;
    this.each((x, y, z) => { full[cell(x, y, z)] = 1; });
    const ways: [number, Vec3][] = [];
    for (let z = -2; z <= 2; z++) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) { const l = x * x + y * y + z * z; if (l && l <= 6) ways.push([x + y * w + z * w * h, [x / l, y / l, z / l]]); }
    const P: number[] = [], N: number[] = [], C: number[] = [], V: number[] = [], next = [1, w, w * h];
    for (const [k, l] of this.at) {
      const x = (k % 1024) - OFF, y = (Math.floor(k / 1024) % 1024) - OFF, z = Math.floor(k / 1048576) - OFF, i = cell(x, y, z);
      if (next.every((s) => full[i + s] && full[i - s])) continue;
      let a = 0, b = 0, c = 0;
      for (const [s, d] of ways) if (!full[i + s]) { a += d[0]; b += d[1]; c += d[2]; }
      const q = Math.hypot(a, b, c), { c: col, flag } = this.look[l], glow = flag & 8;
      // one cube thin: it has two sides
      const thin = q < 1.2 ? next.findIndex((s) => !full[i + s] && !full[i - s]) : -1;
      for (const m of thin >= 0 ? [1, -1] : [1]) {
        const n = thin >= 0 ? [0, 0, 0] : [a / (q || 1), b / (q || 1), c / (q || 1)];
        if (thin >= 0) n[thin] = m;
        const L = col[0] + (glow ? 0 : 0.045 * n[2] + 0.03 * grain(x >> 1, y >> 1, z >> 1));
        P.push(x - lo[0], y - lo[1], z - lo[2], 0);
        N.push(i8(n[0]), i8(n[1]), i8(n[2]), flag);
        C.push(Math.max(0, Math.min(255, L * 255)), (col[1] + 0.25) * 510, (col[2] + 0.25) * 510, 128);
        V.push(...(glow ? [0, 0, 0] : [i8(0.4), i8(0.02), i8(0.13)]), 0);
      }
    }
    return { n: P.length / 4, lo: [lo[0] / R, lo[1] / R, lo[2] / R], P: new Uint16Array(P), N: new Int8Array(N), C: new Uint8Array(C), V: new Int8Array(V) };
  }
}
