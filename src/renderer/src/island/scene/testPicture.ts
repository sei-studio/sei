/**
 * The picture's number-and-depth layer drawn without a graphics card, so click tests can run in node: the same data, the same
 * projection, plain loops. One pixel per picture pixel.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { camera, project, type Cam, type Origin } from './camera';
import { FALL_ID, SKY, WATER_ID, type Look } from './hit';
import { fadedFrom, FALLS, ITEMS, PIVOT, WATER } from './layout';
import { landFile, modelPlaces } from './load';
import { R, type Vec3 } from './math';

const file = (n: string): Uint8Array => { const b = fs.readFileSync(path.join(__dirname, 'assets', n)); return new Uint8Array(b[0] === 31 ? zlib.gunzipSync(b) : b); };
const W = 1100, H = 900;
export const ORIGIN: Origin = [PIVOT[0], PIVOT[1], W / 2, 520];
const land = landFile(file('land.built.bin'));
export const FADE = Array.from({ length: 8 }, (_, v) => fadedFrom(v, land.fade, ITEMS));
const models = new Map([...new Set(ITEMS.map((i) => i.model))].map((m) => [m, modelPlaces(file(`models/${m}.bin`))]));

export interface Picture { id: Uint8Array; depth: Float32Array; w: number; h: number; look: Look; cam: Cam }

export function drawPicture(yaw: number, hide: number[] = []): Picture {
  const id = new Uint8Array(W * H).fill(SKY), depth = new Float32Array(W * H).fill(99), cam = camera(yaw);
  const dot = (x: number, y: number, z: number, n: number): void => { if (x < 0 || y < 0 || x >= W || y >= H) return; const k = y * W + x; if (z < depth[k]) { depth[k] = z; id[k] = n; } };
  const triangle = (a: Vec3, b: Vec3, c: Vec3, n: number): void => {
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-9) return;
    for (let y = Math.ceil(Math.min(a[1], b[1], c[1]) - 0.5); y + 0.5 <= Math.max(a[1], b[1], c[1]); y++) for (let x = Math.ceil(Math.min(a[0], b[0], c[0]) - 0.5); x + 0.5 <= Math.max(a[0], b[0], c[0]); x++) {
      const px = x + 0.5, py = y + 0.5, u = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area, v = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area, w = 1 - u - v;
      if (u >= -1e-6 && v >= -1e-6 && w >= -1e-6) dot(x, y, u * a[2] + v * b[2] + w * c[2], n);
    }
  };
  const at = (x: number, y: number, z: number): Vec3 => project([x, y, z], cam, ORIGIN);
  const pos = land.geo.getAttribute('position').array, index = land.geo.getIndex()!.array;
  for (let i = 0; i < index.length; i += 3) triangle(...([0, 1, 2].map((k) => { const v = index[i + k] * 3; return at(pos[v], pos[v + 1], pos[v + 2]); }) as [Vec3, Vec3, Vec3]), 0);
  WATER.forEach((w, i) => { const q = [at(w.x[0], w.y[0], w.z), at(w.x[1], w.y[0], w.z), at(w.x[0], w.y[1], w.z), at(w.x[1], w.y[1], w.z)]; if (w.round) return; triangle(q[0], q[1], q[2], WATER_ID + i); triangle(q[1], q[3], q[2], WATER_ID + i); });
  FALLS.forEach((f, i) => { const p = (s: number, z: number): Vec3 => (f.side[1] === 'x' ? at(f.at, s, z) : at(s, f.at, z)), q = [p(f.span[0], f.top), p(f.span[1], f.top), p(f.span[0], f.foot), p(f.span[1], f.foot)]; triangle(q[0], q[1], q[2], FALL_ID + i); triangle(q[1], q[3], q[2], FALL_ID + i); });
  for (const t of ITEMS) {
    if (hide.includes(t.id)) continue;
    const { n, lo, P } = models.get(t.model)!, a = (t.turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    for (let i = 0; i < n; i++) {
      const x = lo[0] + (P[i * 4] + 0.5) / R - t.half, y = lo[1] + (P[i * 4 + 1] + 0.5) / R - t.half, q = at(t.at[0] + t.half + x * c - y * s, t.at[1] + t.half + x * s + y * c, t.at[2] + lo[2] + (P[i * 4 + 2] + 0.5) / R), u = Math.floor(q[0]), v = Math.floor(q[1]);
      dot(u, v, q[2], t.id); dot(u + 1, v, q[2], t.id); dot(u, v + 1, q[2], t.id);
    }
  }
  return { id, depth, w: W, h: H, cam, look: (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? null : { id: id[y * W + x], depth: depth[y * W + x] }) };
}
