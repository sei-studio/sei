/** Reads the picture data and turns it into what the graphics card needs. Runs once per scene. */
import type { Look } from '../figure/look';
import type { ExtraPose, Pixels } from '../figure/sheet';
import { sheetSoon } from '../figure/soon';
import { BufferAttribute, BufferGeometry, DataTexture, NearestFilter, RGBAFormat, UnsignedByteType } from 'three';
import { assetUrl } from './assets';
import { cloudOf, i8, readBin, type Cloud } from './cloud';
import { lab, R, type Vec3 } from './math';
import { ARCADE_MODEL, mark, PORTAL_MODEL } from './portal';

export interface Model { geo: BufferGeometry; lo: Vec3; cloud: Cloud }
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
  /** What moves on the Portal: the colours its cubes go through, and the small parts over it. */
  portal: { colours: FallPicture; parts: { tex: DataTexture; d: Pixels } };
}

export { modelPlaces, readBin } from './cloud';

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

const u8 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

export function points({ P, N, C, V }: Pick<Cloud, 'P' | 'N' | 'C' | 'V'>): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('aP', new BufferAttribute(P, 4, false));
  g.setAttribute('aN', new BufferAttribute(N, 4, true));
  g.setAttribute('aC', new BufferAttribute(C, 4, true));
  g.setAttribute('aV', new BufferAttribute(V, 4, true));
  g.setDrawRange(0, P.length / 4);
  return g;
}

/** One building or part to points. */
export function model(file: Uint8Array, marks?: Uint8Array): Model {
  const cloud = cloudOf(file);
  if (marks) mark(cloud, marks);
  return { geo: points(cloud), lo: cloud.lo, cloud };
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
  return { px, w: h.w, h: h.h, geo: g, hang: m ? points({ P, N, C, V }) : null, fade: h.fade ?? [] };
}

/** A land that came later, read again each time: whoever gets it may move it. */
export const loadLand = async (name: string, signal?: AbortSignal): Promise<Land> => landFile(await bytes(name, signal));

function drawn(d: Pixels): { tex: DataTexture; d: Pixels } {
  const tex = new DataTexture(new Uint8Array(d.data.buffer), d.width, d.height, RGBAFormat, UnsignedByteType, undefined, undefined, undefined, NearestFilter, NearestFilter);
  tex.needsUpdate = true;
  return { tex, d };
}

/** A picture without any colour management, so every pixel arrives as painted. */
async function pixels(name: string, signal?: AbortSignal): Promise<Pixels> {
  const b = await createImageBitmap(await (await get(name, signal)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const x = new OffscreenCanvas(b.width, b.height).getContext('2d', { willReadFrequently: true });
  if (!x) throw new Error('island: no 2d canvas');
  x.drawImage(b, 0, 0);
  b.close();
  return x.getImageData(0, 0, x.canvas.width, x.canvas.height);
}
const picture = async (name: string, signal?: AbortSignal): Promise<{ tex: DataTexture; d: Pixels }> => drawn(await pixels(name, signal));

export const loadSky = async (time: 'day' | 'night', signal?: AbortSignal): Promise<DataTexture> => (await picture(time === 'day' ? 'sky.png' : 'sky-night.png', signal)).tex;

export const CELL_W = 32, CELL_H = 48, FRAMES = 13, ROWS = 4;

/** A figure sheet: cells of 32x48, rows front, left, right, back; 0 rest, 1 breath, 2 blink, 3-8 walk, 9 sit. `extra`: the sheet of one more pose. */
export async function loadFigure(name: string, signal?: AbortSignal, extra?: ExtraPose): Promise<Figure> {
  const { tex, d } = name.startsWith('{') ? drawn(await sheetSoon(JSON.parse(name) as Look, extra)) : await picture(`people/${name}.png`, signal), solid = new Uint8Array(d.width * d.height);
  for (let i = 0; i < solid.length; i++) solid[i] = d.data[i * 4 + 3] > 127 ? 1 : 0;
  const foot = Array.from({ length: ROWS }, (_, r) => Array.from({ length: extra ? d.width / CELL_W : FRAMES }, (_, c) => {
    for (let y = CELL_H - 1; y >= 0; y--) for (let x = 0; x < CELL_W; x++) if (solid[(r * CELL_H + y) * d.width + c * CELL_W + x]) return y + 1;
    return 0;
  }));
  return { tex, solid, w: d.width, foot };
}

interface Materials { tone: { water: Vec3[] }; falls: Record<'side' | 'mist', { w: number; h: number; rgb: number }> }

export async function load(modelNames: string[], signal?: AbortSignal): Promise<Data> {
  const [land, mat, palette, sky, files, gate, arcade, colours, parts] = await Promise.all([
    bytes('land.built.bin', signal).then(landFile), bytes('land.bin', signal), bytes('palette.bin', signal), loadSky('day', signal),
    Promise.all(modelNames.map((n) => bytes(`models/${n}.bin`, signal))),
    bytes('portal/marks.bin', signal), bytes('arcade/marks.bin', signal), pixels('portal/colours.png', signal), picture('portal/parts.png', signal),
  ]);
  const [h, d] = readBin<Materials>(mat);
  const fall = (k: 'side' | 'mist'): FallPicture => { const s = h.falls[k]; return { w: s.w, h: s.h, px: d.slice(s.rgb, s.rgb + s.w * s.h * 3) }; };
  const table = new Uint8Array(colours.width * colours.height * 3).map((_, i) => colours.data[Math.floor(i / 3) * 4 + (i % 3)]);
  return {
    land, palette, sky, portal: { colours: { w: colours.width, h: colours.height, px: table }, parts }, water: h.tone.water, falls: { side: fall('side'), mist: fall('mist') }, 
    models: new Map(modelNames.map((n, i) => [n, model(files[i], n === PORTAL_MODEL ? gate : n === ARCADE_MODEL ? arcade : undefined)])),
  };
}
