/** A piece of the island as the graphics card gets it (T845): only the cubes one can see, 34 to a tile. */
import { lab, type Vec3 } from './math';

export interface Cloud {
  n: number;
  /** Corner of cube 0, 0, 0, in tiles. */
  lo: Vec3;
  /** x, y, z in cubes from there, and one that is not used. */
  P: Uint16Array;
  /** Normal, times 127; the fourth is the marks of shaders.ts: 1 no fine dark line, 2 no line at all, 8 flame, and those of portal.ts. */
  N: Int8Array;
  /** Colour (math.ts lab, packed), and how bright the painting has it: 0 in the shade, 255 in the light. */
  C: Uint8Array;
  /** How the colour changes between shade and light. */
  V: Int8Array;
}

/** The first bytes of every data file: u32 length, json, then plain bytes. */
export function readBin<H>(u8: Uint8Array): [H, Uint8Array] {
  const n = new DataView(u8.buffer, u8.byteOffset).getUint32(0, true);
  return [JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + n))) as H, u8.subarray(4 + n)];
}

export const i8 = (v: number): number => Math.max(-127, Math.min(127, Math.round(v * 127)));

interface ModelHead { n: number; lo: Vec3; col: Vec3[]; v: number[][] }

/** The places of the cubes of one piece, in cubes from its corner. Also used by the tests. */
export function modelPlaces(file: Uint8Array): { n: number; lo: Vec3; P: Uint16Array } {
  const [h, d] = readBin<ModelHead>(file), n = h.n, P = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) P[i * 4 + a] = d[a * 2 * n + i] | (d[(a * 2 + 1) * n + i] << 8);
  return { n, lo: h.lo, P };
}

export function cloudOf(file: Uint8Array): Cloud {
  const [h, d] = readBin<ModelHead>(file), n = h.n, { P } = modelPlaces(file);
  const plane = (i: number): Uint8Array => d.subarray(i * n, i * n + n), signed = (i: number): Int8Array => new Int8Array(d.buffer, d.byteOffset + i * n, n);
  const N = new Int8Array(n * 4), C = new Uint8Array(n * 4), V = new Int8Array(n * 4);
  const col = h.col.map((c) => { const l = lab(c[0], c[1], c[2]); return [l[0] * 255 + 0.5, (l[1] + 0.25) * 510 + 0.5, (l[2] + 0.25) * 510 + 0.5]; });
  const vt = h.v.map((v) => [i8(v[0] / 0.5), i8(v[1] / 0.1), i8(v[2] / 0.3), v[3]]);
  const nx = signed(6), ny = signed(7), nz = signed(8), ci = plane(9), vi = plane(10), s0 = plane(11);
  for (let i = 0; i < n; i++) {
    const o = i * 4, c = col[ci[i]], v = vt[vi[i]];
    N[o] = nx[i]; N[o + 1] = ny[i]; N[o + 2] = nz[i]; N[o + 3] = v[3];
    C[o] = c[0]; C[o + 1] = c[1]; C[o + 2] = c[2]; C[o + 3] = s0[i] * 17;
    V[o] = v[0]; V[o + 1] = v[1]; V[o + 2] = v[2];
  }
  return { n, lo: h.lo, P, N, C, V };
}

