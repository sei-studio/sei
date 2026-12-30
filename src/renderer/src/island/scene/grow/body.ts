/** A house as cubes to feel for (T845): where its walls and roof are, how the ground lies, what of it is roof and what is wall. Pure. */
import type { Cloud } from '../cloud';
import { R, type Vec3 } from '../math';

export interface Touch { at: Vec3; n: Vec3 }
/** One cube of a house: where, its colour as in math.ts, and how bright the painting has it. */
export interface Cube { x: number; y: number; z: number; L: number; a: number; b: number; i: number }
export type Take = (c: Cube) => boolean;

export class Body {
  private readonly full: Uint8Array;
  private readonly w: number;
  private readonly h: number;
  private readonly d: number;
  private readonly lo: Vec3;

  /** `more`: cubes that are there as well. */
  constructor(c: Cloud, keep: (i: number) => boolean = () => true, more: readonly { x: number; y: number; z: number }[] = []) {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < c.n; i++) { x = Math.max(x, c.P[i * 4]); y = Math.max(y, c.P[i * 4 + 1]); z = Math.max(z, c.P[i * 4 + 2]); }
    this.w = x + 1; this.h = y + 1; this.d = z + 1; this.lo = c.lo;
    this.full = new Uint8Array(this.w * this.h * this.d);
    for (let i = 0; i < c.n; i++) if (keep(i)) this.full[c.P[i * 4] + (c.P[i * 4 + 1] + c.P[i * 4 + 2] * this.h) * this.w] = 1;
    for (const q of more) { const [i, j, k] = this.cell([q.x, q.y, q.z]); if (i >= 0 && j >= 0 && k >= 0 && i <= x && j <= y && k <= z) this.full[i + (j + k * this.h) * this.w] = 1; }
  }
  private has(i: number, j: number, k: number): boolean { return i >= 0 && j >= 0 && k >= 0 && i < this.w && j < this.h && k < this.d && this.full[i + (j + k * this.h) * this.w] === 1; }
  private cell(p: Vec3): Vec3 { return [Math.floor((p[0] - this.lo[0]) * R), Math.floor((p[1] - this.lo[1]) * R), Math.floor((p[2] - this.lo[2]) * R)]; }

  /** The first cube on the way from `from` along `dir`, and which way the surface looks there. */
  touch(from: Vec3, dir: Vec3, far = 8, round = 4): Touch | null {
    const l = Math.hypot(...dir), s = 0.4 / R;
    for (let t = 0; t < far; t += s) {
      const p: Vec3 = [from[0] + (dir[0] / l) * t, from[1] + (dir[1] / l) * t, from[2] + (dir[2] / l) * t], [i, j, k] = this.cell(p);
      if (!(this.has(i, j, k) || this.has(i + 1, j, k) || this.has(i, j + 1, k) || this.has(i, j, k + 1))) continue;
      return { at: p, n: this.lean(i, j, k, dir, round) };
    }
    return null;
  }
  /** Which way the shell looks: across the plane that lies best in the cubes round here. */
  private lean(i: number, j: number, k: number, dir: Vec3, r: number): Vec3 {
    const q: Vec3[] = [];
    for (let c = -r; c <= r; c++) for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (a * a + b * b + c * c <= r * r && this.has(i + a, j + b, k + c)) q.push([a, b, c]);
    const m: Vec3 = [0, 0, 0];
    for (const p of q) for (let a = 0; a < 3; a++) m[a] += p[a] / q.length;
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of q) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += (p[a] - m[a]) * (p[b] - m[b]);
    // the direction with the least spread: the largest one of (trace - C)
    const t = C[0][0] + C[1][1] + C[2][2], l = Math.hypot(...dir);
    let n: Vec3 = [-dir[0] / l, -dir[1] / l, -dir[2] / l];
    for (let s = 0; s < 40; s++) { const o = n.map((v, a) => t * v - C[a][0] * n[0] - C[a][1] * n[1] - C[a][2] * n[2]) as Vec3, L = Math.hypot(...o) || 1; n = [o[0] / L, o[1] / L, o[2] / L]; }
    return n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2] > 0 ? [-n[0], -n[1], -n[2]] : n;
  }
  /** Height of the plot, of what one can stand on up to `max`. */
  ground(x: number, y: number, max = 0.3): number { return this.touch([x, y, max], [0, 0, -1], max + 0.3)?.at[2] ?? 0; }
}

export function cubes(c: Cloud): Cube[] {
  const out: Cube[] = [];
  for (let i = 0; i < c.n; i++) { const o = i * 4; out.push({ x: c.lo[0] + (c.P[o] + 0.5) / R, y: c.lo[1] + (c.P[o + 1] + 0.5) / R, z: c.lo[2] + (c.P[o + 2] + 0.5) / R, L: c.C[o] / 255, a: c.C[o + 1] / 510 - 0.25, b: c.C[o + 2] / 510 - 0.25, i }); }
  return out;
}
