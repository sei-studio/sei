/**
 * Pieces of the island without a browser: the same steps as shaders.ts (double size, one real sample per pixel, soft dark lines, the
 * palette), one after the other in plain code. For looking at house parts by the hundred and for the tests; land, water and night are
 * not in it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync, gunzipSync } from 'node:zlib';
import { camera } from '../camera';
import { cloudOf, type Cloud } from '../cloud';
import { R, type Vec3 } from '../math';

const ASSETS = new URL('../assets/', import.meta.url).pathname;
const plain = (f: string): Uint8Array => { const b = readFileSync(ASSETS + f); return new Uint8Array(b[0] === 31 ? gunzipSync(b) : b); };
export const readModel = (name: string): Cloud => cloudOf(plain(`models/${name}.bin`));
const palette = plain('palette.bin');

export interface Piece { cloud: Cloud; at: Vec3; turn?: number; half?: number; id?: number }
export interface Picture { w: number; h: number; px: Uint8Array; /** which piece each pixel shows, 0 none */ id: Uint8Array }

const byte = (v: number): number => { const c = Math.min(1, Math.max(0, v)); return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255); };
function snap(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const r8 = byte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) >> 2, g8 = byte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) >> 2, b8 = byte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s) >> 2;
  const q = 1 + palette[1 + (palette[0] + 1) * 3 + ((r8 << 12) | (g8 << 6) | b8)] * 3;
  return [palette[q], palette[q + 1], palette[q + 2]];
}

/** `mid`: what lies in the middle of the picture. */
export function softPicture(pieces: readonly Piece[], yaw: number, w: number, h: number, mid: Vec3, back = [150, 176, 205]): Picture {
  const [c, s, k] = camera(yaw), W = w * 2, H = h * 2, Z = new Float32Array(W * H).fill(1e9), C = new Float32Array(W * H * 3), F = new Uint8Array(W * H), I = new Uint8Array(W * H);
  const project = (x: number, y: number, z: number): Vec3 => { const X = (x - mid[0]) * c - (y - mid[1]) * s, Y = (x - mid[0]) * s + (y - mid[1]) * c; return [(X - Y) * 24 * k + w / 2, (X + Y) * 12 * k - (z - mid[2]) * 29.3939 + h / 2, -((X + Y) * 0.6124 + z * 0.5)]; };
  pieces.forEach(({ cloud: { n, lo, P, N, C: K, V }, at, turn = 0, half = 0, id = 1 }) => {
    const a = (turn * Math.PI) / 180, tc = Math.cos(a), ts = Math.sin(a);
    for (let i = 0; i < n; i++) {
      const o = i * 4, x = lo[0] + (P[o] + 0.5) / R - half, y = lo[1] + (P[o + 1] + 0.5) / R - half, z = lo[2] + (P[o + 2] + 0.5) / R;
      const wx = (N[o] * tc - N[o + 1] * ts) / 127, wy = (N[o] * ts + N[o + 1] * tc) / 127, nx = wx * c - wy * s, ny = wx * s + wy * c;
      if ((nx + ny) * 0.6124 + (N[o + 2] / 127) * 0.5 < -0.27) continue;
      const q = project(x * tc - y * ts + half + at[0], x * ts + y * tc + half + at[1], z + at[2]), px = Math.floor(q[0] * 2), py = Math.floor(q[1] * 2);
      const ds = Math.min(1, Math.max(0, 0.5 + 0.5 * (ny - nx))) - K[o + 3] / 255, L0 = K[o] / 255, L = Math.min(L0 + (V[o] / 127) * 0.5 * ds, Math.max(0.9, L0));
      const A = K[o + 1] / 510 - 0.25 + (V[o + 1] / 127) * 0.1 * ds, B = K[o + 2] / 510 - 0.25 + (V[o + 2] / 127) * 0.3 * ds;
      for (let j = -1; j < 2; j++) for (let e = -1; e < 2; e++) {
        const u = px + e, v = py + j;
        if (u < 0 || v < 0 || u >= W || v >= H) continue;
        const core = !e && !j, d = q[2] + (core ? 0 : 0.09), t = v * W + u;
        if (d >= Z[t]) continue;
        Z[t] = d; C[t * 3] = L; C[t * 3 + 1] = A; C[t * 3 + 2] = B; F[t] = N[o + 3] | (core ? 0 : 128); I[t] = id;
      }
    }
  });
  const z1 = new Float32Array(w * h).fill(999), c1 = new Float32Array(w * h * 3), f1 = new Uint8Array(w * h), id = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const q = [0, 1, 2, 3].map((i) => (y * 2 + (i >> 1)) * W + x * 2 + (i & 1)), on = q.filter((t) => Z[t] < 1e8);
    if (on.length < 2) continue;
    const near = Math.min(...on.map((t) => Z[t])), core = on.filter((t) => F[t] < 128 && Z[t] < near + 0.12), from = core.length ? core : on;
    let best = 1e9, pick = from[0];
    for (const t of from) { let v = (Z[t] / 80 + 0.5) * 0.16; for (const r of from) v += Math.hypot(C[t * 3] - C[r * 3], (C[t * 3 + 1] - C[r * 3 + 1]) * 1, (C[t * 3 + 2] - C[r * 3 + 2]) * 1); if (v < best) { best = v; pick = t; } }
    const o = y * w + x;
    z1[o] = Z[pick]; f1[o] = F[pick] & 127; id[o] = I[pick];
    for (let i = 0; i < 3; i++) c1[o * 3 + i] = C[pick * 3 + i];
  }
  const px = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * w + x;
    if (!id[o]) { px.set(back, o * 3); continue; }
    let [L, a, b] = [c1[o * 3], c1[o * 3 + 1], c1[o * 3 + 2]];
    if (!(f1[o] & 10)) {
      let e = -9;
      for (const t of [x ? o - 1 : o, x < w - 1 ? o + 1 : o, y ? o - w : o, y < h - 1 ? o + w : o]) e = Math.max(e, z1[t] - z1[o]);
      if (e > 1.1 || (e > 0.42 && !(f1[o] & 1))) { const t = Math.min(L, 0.3 + 0.28 * Math.max(L - 0.3, 0)); a = a * 0.75 + 0.008; b = b * 0.75 - (L > t + 0.1 ? 0.012 : 0); L = t; }
    }
    px.set(snap(L, a, b), o * 3);
  }
  return { w, h, px, id };
}

/** Pictures side by side, `across` in a row, each `zoom` times as big. */
export function sheet(list: readonly Picture[], across: number, zoom = 1): Picture {
  const w = list[0].w * zoom, h = list[0].h * zoom, W = w * across, H = h * Math.ceil(list.length / across), px = new Uint8Array(W * H * 3);
  list.forEach((p, n) => { const x0 = (n % across) * w, y0 = Math.floor(n / across) * h; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const f = (Math.floor(y / zoom) * p.w + Math.floor(x / zoom)) * 3, t = ((y0 + y) * W + x0 + x) * 3; px[t] = p.px[f]; px[t + 1] = p.px[f + 1]; px[t + 2] = p.px[f + 2]; } });
  return { w: W, h: H, px, id: new Uint8Array(0) };
}

export function savePng(file: string, { w, h, px }: Picture): void {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(px.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
  const part = (t: string, d: Buffer): Buffer => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(b.length + 8); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc32(b), b.length + 4); return o; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 2], 8);
  writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(raw)), part('IEND', Buffer.alloc(0))]));
}
