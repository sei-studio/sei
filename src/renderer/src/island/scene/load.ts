/** Reads the picture data and turns it into what the graphics card needs. Runs once per scene. */
import type { Look } from '../figure/look';
import type { Pixels } from '../figure/sheet';
import { sheetSoon } from '../figure/soon';
import { BufferAttribute, BufferGeometry, DataTexture, NearestFilter, RGBAFormat, UnsignedByteType } from 'three';
import { assetUrl } from './assets';
import { lab, R, type Vec3 } from './math';

export interface Model { geo: BufferGeometry; lo: Vec3 }
export interface Land { px: Uint8Array; w: number; h: number; geo: BufferGeometry; hang: BufferGeometry | null; fade: number[][] }
export interface FallPicture { w: number; h: number; px: Uint8Array }
export interface Figure { tex: DataTexture; /** opaque pixels, for the click test */ solid: Uint8Array; w: number; /** foot[row][frame]: first empty line under the feet */ foot: number[][] }
export interface Data {
  models: Map<string, Model>;
  land: Land;
  water: Vec3[];
  falls: { side: FallPicture; mist: FallPicture };
  palette: Uint8Array;
  sky: DataTexture;
}

/** The first bytes of every data file: u32 length, json, then plain bytes. */
export function readBin<H>(u8: Uint8Array): [H, Uint8Array] {
  const n = new DataView(u8.buffer, u8.byteOffset).getUint32(0, true);
  return [JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + n))) as H, u8.subarray(4 + n)];
}

async function get(name: string, signal?: AbortSignal): Promise<Response> {
  const r = await fetch(assetUrl(name), { signal });
  // file:// answers with status 0 or 200 depending on the Chromium version
  if (!r.ok && r.status !== 0) throw new Error(`island: ${name} ${r.status}`);
  return r;
}

async function bytes(name: string, signal?: AbortSignal): Promise<Uint8Array> {
  const b = new Uint8Array(await (await get(name, signal)).arrayBuffer());
  if (b[0] !== 31 || b[1] !== 139) return b;
  const plain = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(plain).arrayBuffer());
}

const i8 = (v: number): number => Math.max(-127, Math.min(127, Math.round(v * 127)));
const u8 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

function points(P: Uint16Array, N: Int8Array, C: Uint8Array, V: Int8Array): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('aP', new BufferAttribute(P, 4, false));
  g.setAttribute('aN', new BufferAttribute(N, 4, true));
  g.setAttribute('aC', new BufferAttribute(C, 4, true));
  g.setAttribute('aV', new BufferAttribute(V, 4, true));
  g.setDrawRange(0, P.length / 4);
  return g;
}

interface ModelHead { n: number; lo: Vec3; col: Vec3[]; v: number[][] }

/** The places of the cubes of one piece, in cubes from its corner. Also used by the tests. */
export function modelPlaces(file: Uint8Array): { n: number; lo: Vec3; P: Uint16Array } {
  const [h, d] = readBin<ModelHead>(file), n = h.n, P = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) P[i * 4 + a] = d[a * 2 * n + i] | (d[(a * 2 + 1) * n + i] << 8);
  return { n, lo: h.lo, P };
}

/** One building or part to points. */
export function model(file: Uint8Array): Model {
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
  return { geo: points(P, N, C, V), lo: h.lo };
}

export function landFile(file: Uint8Array): Land {
  const [h, d] = readBin<{ w: number; h: number; parts: Record<string, [number, number]>; fade: number[][] }>(file), n = h.w * h.h, px = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) { px[i * 4] = d[i]; px[i * 4 + 1] = d[n + i]; px[i * 4 + 2] = d[2 * n + i]; px[i * 4 + 3] = d[3 * n + i]; }
  const part = (k: string): ArrayBuffer => { const [o, l] = h.parts[k]; return d.slice(o, o + l * 4).buffer as ArrayBuffer; };
  const f = (k: string): Float32Array => new Float32Array(part(k)), g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(f('pos'), 3));
  g.setAttribute('aUV', new BufferAttribute(f('uv'), 3));
  g.setAttribute('aN', new BufferAttribute(f('nor'), 3));
  g.setAttribute('aS', new BufferAttribute(f('s0'), 1));
  g.setIndex(new BufferAttribute(new Uint32Array(part('index')), 1));
  const H = f('hang'), m = H.length / 14, P = new Uint16Array(m * 4), N = new Int8Array(m * 4), C = new Uint8Array(m * 4), V = new Int8Array(m * 4);
  for (let i = 0; i < m; i++) {
    const o = i * 4, s = i * 14;
    for (let a = 0; a < 3; a++) { P[o + a] = Math.round((H[s + a] + 8) * R); N[o + a] = i8(H[s + 3 + a]); }
    N[o + 3] = H[s + 13];
    C[o] = u8(H[s + 6] * 255); C[o + 1] = u8((H[s + 7] + 0.25) * 510); C[o + 2] = u8((H[s + 8] + 0.25) * 510); C[o + 3] = u8(H[s + 12] * 255);
    V[o] = i8(H[s + 9] / 0.5); V[o + 1] = i8(H[s + 10] / 0.1); V[o + 2] = i8(H[s + 11] / 0.3);
  }
  return { px, w: h.w, h: h.h, geo: g, hang: m ? points(P, N, C, V) : null, fade: h.fade ?? [] };
}

function drawn(d: Pixels): { tex: DataTexture; d: Pixels } {
  const tex = new DataTexture(new Uint8Array(d.data.buffer), d.width, d.height, RGBAFormat, UnsignedByteType, undefined, undefined, undefined, NearestFilter, NearestFilter);
  tex.needsUpdate = true;
  return { tex, d };
}

/** A picture without any colour management, so every pixel arrives as painted. */
async function picture(name: string, signal?: AbortSignal): Promise<{ tex: DataTexture; d: Pixels }> {
  const b = await createImageBitmap(await (await get(name, signal)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const x = new OffscreenCanvas(b.width, b.height).getContext('2d', { willReadFrequently: true });
  if (!x) throw new Error('island: no 2d canvas');
  x.drawImage(b, 0, 0);
  b.close();
  return drawn(x.getImageData(0, 0, x.canvas.width, x.canvas.height));
}

export const loadSky = async (time: 'day' | 'night', signal?: AbortSignal): Promise<DataTexture> => (await picture(time === 'day' ? 'sky.png' : 'sky-night.png', signal)).tex;

export const CELL_W = 32, CELL_H = 48, FRAMES = 13, ROWS = 4;

/** A figure sheet: cells of 32x48, rows front, left, right, back; 0 rest, 1 breath, 2 blink, 3-8 walk, 9 sit. */
export async function loadFigure(name: string, signal?: AbortSignal): Promise<Figure> {
  const { tex, d } = name.startsWith('{') ? drawn(await sheetSoon(JSON.parse(name) as Look)) : await picture(`people/${name}.png`, signal), solid = new Uint8Array(d.width * d.height);
  for (let i = 0; i < solid.length; i++) solid[i] = d.data[i * 4 + 3] > 127 ? 1 : 0;
  const foot = Array.from({ length: ROWS }, (_, r) => Array.from({ length: FRAMES }, (_, c) => {
    for (let y = CELL_H - 1; y >= 0; y--) for (let x = 0; x < CELL_W; x++) if (solid[(r * CELL_H + y) * d.width + c * CELL_W + x]) return y + 1;
    return 0;
  }));
  return { tex, solid, w: d.width, foot };
}

interface Materials { tone: { water: Vec3[] }; falls: Record<'side' | 'mist', { w: number; h: number; rgb: number }> }

export async function load(modelNames: string[], signal?: AbortSignal): Promise<Data> {
  const [land, mat, palette, sky, files] = await Promise.all([
    bytes('land.built.bin', signal).then(landFile), bytes('land.bin', signal), bytes('palette.bin', signal), loadSky('day', signal),
    Promise.all(modelNames.map((n) => bytes(`models/${n}.bin`, signal))),
  ]);
  const [h, d] = readBin<Materials>(mat);
  const fall = (k: 'side' | 'mist'): FallPicture => { const s = h.falls[k]; return { w: s.w, h: s.h, px: d.slice(s.rgb, s.rgb + s.w * s.h * 3) }; };
  return { land, palette, sky, water: h.tone.water, falls: { side: fall('side'), mist: fall('mist') }, models: new Map(modelNames.map((n, i) => [n, model(files[i])])) };
}
