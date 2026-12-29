// The one grid everything is drawn on: each pixel stores (material, tone 0..5). Colours come last.
import type { Cell, Palette, PutOptions, RGB } from './types';
export const W = 32,
  H = 48;
type Legend = Record<string, [string, number]>;
export class Layer {
  m: (string | null)[] = new Array<string | null>(W * H).fill(null);
  t = new Int8Array(W * H);
  set(x: number, y: number, m: string | null | undefined, t: number): void {
    if (x < 0 || y < 0 || x >= W || y >= H || m == null) return;
    const i = y * W + x;
    this.m[i] = m;
    this.t[i] = t;
  }
  get(x: number, y: number): string | null {
    return x < 0 || y < 0 || x >= W || y >= H ? null : this.m[y * W + x];
  }
  tone(x: number, y: number): number {
    return this.t[y * W + x];
  }
  clear(x: number, y: number): void {
    if (x >= 0 && y >= 0 && x < W && y < H) this.m[y * W + x] = null;
  }
  // rows of characters. digits are tones of `mat`; other characters come from `leg` {ch:[mat,tone]}
  stamp(rows: string[], x: number, y: number, mat: string, leg: Legend = {}, flip = false): this {
    rows.forEach((r, j) => {
      const n = r.length;
      for (let i = 0; i < n; i++) {
        const c = r[flip ? n - 1 - i : i];
        if (c === '.' || c === ' ') continue;
        if (c === '_') {
          this.clear(x + i, y + j);
          continue;
        }
        if (c >= '0' && c <= '5') this.set(x + i, y + j, mat, +c);
        else if (leg[c]) this.set(x + i, y + j, leg[c][0], leg[c][1]);
      }
    });
    return this;
  }
  // a limb through points; tones run across its width
  limb(pts: [number, number][], mat: string, tones: number[]): this {
    for (let k = 0; k < pts.length - 1; k++) {
      const [x0, y0] = pts[k],
        [x1, y1] = pts[k + 1];
      const n = Math.max(Math.abs(y1 - y0), Math.abs(x1 - x0), 1);
      for (let s = 0; s <= n; s++) {
        const x = Math.round(x0 + ((x1 - x0) * s) / n),
          y = Math.round(y0 + ((y1 - y0) * s) / n);
        tones.forEach((t, i) => this.set(x + i, y, mat, t));
      }
    }
    return this;
  }
  span(y: number, x0: number, x1: number, mat: string, f: number | ((x: number, u: number) => number)): this {
    for (let x = x0; x <= x1; x++) this.set(x, y, mat, typeof f === 'function' ? f(x, (x - x0) / Math.max(1, x1 - x0)) : f);
    return this;
  }
  /** Per pixel: null clears it, [material, tone] replaces it, 0 keeps it. */
  map(f: (m: string, t: number, x: number, y: number) => [string, number] | null | 0): this {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (this.m[i] != null) {
          const r = f(this.m[i]!, this.t[i], x, y);
          if (r === null) this.m[i] = null;
          else if (r) {
            this.m[i] = r[0];
            this.t[i] = r[1];
          }
        }
      }
    return this;
  }
  shift(dx: number, dy = 0, from = 0, to = H - 1): Layer {
    const c = new Layer();
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const m = this.get(x, y);
        if (m == null) continue;
        const inb = y >= from && y <= to;
        c.set(x + (inb ? dx : 0), y + (inb ? dy : 0), m, this.tone(x, y));
      }
    return c;
  }
}
export const onto = (l: Layer, o: Layer): Layer => {
  for (let i = 0; i < W * H; i++)
    if (o.m[i] != null) {
      l.m[i] = o.m[i];
      l.t[i] = o.t[i];
    }
  return l;
};
export class Sprite extends Layer {
  private out = new Set<number>();
  // line: tone of a separating line drawn on what lies below the part; shade: soft shadow just under it
  add(l: Layer, { line = null, shade = true, lineMat = null, only = null }: PutOptions = {}): this {
    const pend: [number, string | null, number][] = [];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (l.m[i] != null || this.m[i] == null) continue;
        const nb = [
          [0, -1],
          [-1, 0],
          [1, 0],
          [0, 1],
        ].map(([a, b]) => l.get(x + a, y + b));
        const n = nb.find((v) => v != null);
        if (n != null && line != null) pend.push([i, lineMat || n, line]);
        else if (shade && (nb[0] != null || (line == null && nb[1] != null))) pend.push([i, this.m[i], Math.max(1, this.t[i] - 1)]);
        else if (shade && line != null && l.get(x, y - 2) != null) pend.push([i, this.m[i], Math.max(1, this.t[i] - 1)]);
      }
    for (const [i, m, t] of pend) {
      if (only && !only.includes(this.m[i] ?? '')) continue;
      this.m[i] = m;
      this.t[i] = t;
    }
    for (let i = 0; i < W * H; i++)
      if (l.m[i] != null) {
        this.m[i] = l.m[i];
        this.t[i] = l.t[i];
      }
    return this;
  }
  outline(): this {
    const p: [number, number, string][] = [];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (this.get(x, y) != null) continue;
        for (const [a, b] of [
          [0, 1],
          [0, -1],
          [1, 0],
          [-1, 0],
        ]) {
          const m = this.get(x + a, y + b);
          if (m != null) {
            p.push([x, y, m]);
            break;
          }
        }
      }
    this.out = new Set();
    for (const [x, y, m] of p) {
      this.set(x, y, m, 0);
      this.out.add(y * W + x);
    }
    return this;
  }
  render(pal: Palette, flip = false): Cell {
    const px = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (this.m[i] == null) continue;
        const r: RGB[] = pal[this.m[i]!] ?? [[255, 0, 255]];
        const c = this.t[i] === 0 && !this.out.has(i) && r[6] ? r[6] : r[Math.min(this.t[i], r.length - 1)];
        const o = (y * W + (flip ? W - 1 - x : x)) * 4;
        px[o] = c[0];
        px[o + 1] = c[1];
        px[o + 2] = c[2];
        px[o + 3] = 255;
      }
    return { px, w: W, h: H };
  }
}
