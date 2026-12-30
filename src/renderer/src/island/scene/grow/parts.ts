/**
 * The house parts of the art kit as things with all their sides (T845), one short recipe each, in tiles. Every part stands in the frame it
 * is given: on the ground its foot is 0, 0, 0; on a wall or roof 0, 0, 0 lies on the surface and y points away from it.
 * `m` is its main colour: its own, a painted version, or that of the material it was made of.
 */
import type { Vec3 } from '../math';
import { FLAME, grain, hexLab, type Paint, type Vox } from './vox';

export type Make = (v: Vox, m: string) => void;
/** A part that follows a line round the house or the plot: spots with the way out of the wall at each. */
export interface Rim { at: Vec3[]; out: [number, number][]; /** length so far at each spot */ d: number[]; closed: boolean }
export type Trim = (v: Vox, m: string, rim: Rim) => void;

const GOLD = '#d9a441', GOLD2 = '#f0cf7a', GOLD3 = '#a8742c', IRON = '#5c5f74', IRON2 = '#80859c', WOOD = '#8a5a3a', WOOD2 = '#a9744a', WOOD3 = '#6b4532', PALE = '#d3b48c';
const GLOW = '#ffe9a0', GLOW2 = '#ffd268', WHITE = '#eceaf0', STONE = '#b9b0a6', STONE2 = '#cfc7bb', STONE3 = '#968f8c', RED = '#c9524a', BLUE = '#5b8fd0', NAVY = '#3d4b86', CREAM = '#efe2c4', ICE = '#b4dcf2';
export const GREEN = ['#4f8a4a', '#6eae56', '#96c866'] as const, DEEP = ['#3c7350', '#55935a', '#79b266'] as const, FIR = ['#3a6a68', '#4f8a80', '#76ad98'] as const;

/** The same colour, lighter (+) or darker (-). */
export function tone(hex: string, by: number): string {
  const n = parseInt(hex.slice(1), 16), f = (c: number): number => Math.round(by > 0 ? c + (255 - c) * by : c * (1 + by));
  return `#${((1 << 24) | (f(n >> 16) << 16) | (f((n >> 8) & 255) << 8) | f(n & 255)).toString(16).slice(1)}`;
}
/** Boards side by side along x, or one over the other along z. */
const boards = (m: string, w: number, up = false): Paint => { const d = tone(m, -0.28), l = tone(m, 0.12); return (x, _y, z) => { const q = (up ? z : x) / w + 40, n = Math.floor(q); return q - n < 0.03 / w ? d : n % 2 ? l : m; }; };
const spots = (m: string, s: string, size: number, share: number): Paint => (x, y, z) => (grain(Math.round(x / size), Math.round(y / size), Math.round(z / size)) > 0.5 - share ? s : m);
const lit = (v: Vox, f: () => void): void => { const w = v.flag; v.flag = FLAME; f(); v.flag = w; };
const bright = (m: string): boolean => hexLab(m)[0] > 0.7;
/** Corners of a star with n points. */
const star = (n: number, r: number, r2: number, x = 0, z = 0): [number, number][] => Array.from({ length: n * 2 }, (_, i) => { const a = (i * Math.PI) / n; return [x + Math.sin(a) * (i % 2 ? r2 : r), z + Math.cos(a) * (i % 2 ? r2 : r)]; });
const flowers = (v: Vox, x: number, y: number, z: number, r: number, n: number, col: readonly string[], s = 0.045): void => {
  for (let i = 0; i < n; i++) { const a = i * 2.4, q = Math.sqrt((i + 0.6) / n); const X = x + Math.cos(a) * r * q, Y = y + Math.sin(a) * r * q, Z = z + r * 0.8 * Math.sqrt(Math.max(0, 1 - q * q)); v.ball(X, Y, Z, s, col[i % col.length]); v.ball(X, Y, Z + s * 0.7, s * 0.45, GLOW2); }
};
const blade = (v: Vox, a: Vec3, b: Vec3, w: number, p: Paint): void => { v.rod(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 + 0.03], w * 0.4, p, w); v.rod([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 + 0.03], b, w, p, 0.02); };

function tree(v: Vox, h: number, r: number, leaf: readonly [string, string, string], trunk = 0.13): void {
  v.rod([0, 0, 0], [0.02, 0, h * 0.62], trunk * 1.25, spots(WOOD, WOOD3, 0.07, 0.35), trunk * 0.8);
  for (const a of [0.4, 2.5, 4.4]) v.rod([Math.cos(a) * trunk * 2.1, Math.sin(a) * trunk * 2.1, 0], [0, 0, h * 0.2], trunk * 0.45, WOOD, trunk * 0.7);
  const c = h - r * 0.8;
  for (const [a, s] of [[0.5, 1], [1.8, 0.9], [3, 1], [4.2, 0.92], [5.4, 0.96]]) { const X = Math.cos(a) * r * 0.52, Y = Math.sin(a) * r * 0.52; v.rod([0, 0, h * 0.4], [X * 0.8, Y * 0.8, c - r * 0.1], trunk * 0.5, WOOD3); v.leaves(X, Y, c - r * 0.12 + (s - 0.9) * r, r * 0.56 * s, leaf); }
  v.leaves(0, 0, c + r * 0.2, r * 0.66, leaf);
}
function firTree(v: Vox, h: number, r: number, leaf: readonly [string, string, string]): void {
  v.rod([0, 0, 0], [0, 0, h * 0.3], 0.07, WOOD3);
  for (let i = 0; i < 4; i++) {
    const z = h * (0.16 + i * 0.2), R1 = r * (1 - i * 0.22), H = h * 0.34;
    const was = v.flag; v.flag |= 1;
    v.fill([-R1, -R1, z], [R1, R1, z + H], (x, y, q) => { const t = (q - z) / H, a = Math.atan2(y, x), d = Math.hypot(x, y); return d <= R1 * (1 - t) ** 1.15 * (0.86 + 0.14 * Math.sin(a * 9 + i)); }, (x, y, q) => { const t = (q - z) / H, g = grain(Math.round(x * 14), Math.round(y * 14), Math.round(q * 14)); return t < 0.16 + g * 0.2 ? leaf[2] : g > 0.12 ? leaf[1] : t > 0.55 ? leaf[1] : leaf[0]; });
    v.flag = was;
  }
}
const FROST = ['#8fb3bd', '#c7dde6', '#f1f6fa'] as const;
const OLD: Record<string, readonly [string, string, string]> = { green: ['#467f48', '#66a552', '#90c463'], blossom: ['#d183a6', '#eba6c1', '#f8cfdc'], autumn: ['#b8632f', '#dc8b3c', '#efb35c'], frost: FROST };

function lamp(v: Vox, x: number, y: number, z: number, s: number, metal: string): void {
  v.box(x - s, x + s, y - s, y + s, z - s * 0.25, z, metal);
  lit(v, () => v.box(x - s * 0.72, x + s * 0.72, y - s * 0.72, y + s * 0.72, z, z + s * 1.7, (_a, _b, c) => (c > z + s * 0.9 ? GLOW2 : GLOW)));
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) v.box(x + a * s * 0.8 - 0.015, x + a * s * 0.8 + 0.015, y + b * s * 0.8 - 0.015, y + b * s * 0.8 + 0.015, z, z + s * 1.7, metal);
  v.rod([x, y, z + s * 1.7], [x, y, z + s * 2.6], s * 1.35, metal, 0.03);
}
function fish(v: Vox, x: number, y: number, z: number, s: number, m: string, up = false): void {
  const p: Paint = (a, _b, c) => ((up ? a - x : c - z) < -0.1 * s ? tone(m, 0.45) : m);
  if (up) { v.ball(x, y, z, s * 0.4, p, s * 0.28, s); v.plate([[x, z - s * 0.7], [x - s * 0.5, z - s * 1.5], [x + s * 0.5, z - s * 1.5]], y - 0.03, y + 0.03, m); v.ball(x, y + s * 0.24, z + s * 0.55, 0.028, '#2f3350'); }
  else { v.ball(x, y, z, s, p, s * 0.3, s * 0.45); v.plate([[x + s * 0.7, z], [x + s * 1.5, z + s * 0.5], [x + s * 1.5, z - s * 0.5]], y - 0.03, y + 0.03, m); v.plate([[x - s * 0.2, z + s * 0.3], [x + s * 0.3, z + s * 0.75], [x + s * 0.4, z + s * 0.2]], y - 0.025, y + 0.025, tone(m, -0.2)); for (const k of [1, -1]) v.ball(x - s * 0.6, y + k * s * 0.2, z + 0.02, 0.03, '#2f3350'); }
}
const vane = (v: Vox, top: (z: number) => void): void => { v.rod([0, 0, -0.2], [0, 0, 0.58], 0.026, IRON); v.rod([-0.24, 0, 0.26], [0.24, 0, 0.26], 0.02, IRON); v.rod([0, -0.24, 0.26], [0, 0.24, 0.26], 0.02, IRON); for (const [x, y] of [[0.24, 0], [-0.24, 0], [0, 0.24], [0, -0.24]]) v.ball(x, y, 0.26, 0.045, IRON2); v.ball(0, 0, 0.42, 0.05, GOLD); top(0.72); };

function shelter(v: Vox, m: string, stripes: boolean): void {
  const l = tone(m, 0.72), d = tone(m, -0.18), W = 0.36, D = 0.3;
  v.fill([-W, 0, -0.02], [W, D, 0.24], (_x, y, z) => { const t = 0.2 - (y / D) * 0.17 + 0.02 * Math.sin((y / D) * 3); return Math.abs(z - t) < 0.032 || (y > D - 0.05 && z < t && z > t - 0.07 - 0.02 * Math.abs(Math.sin((_x / W) * 9.4))); }, (x, y) => (stripes ? (Math.floor((x + W) / 0.12) % 2 ? l : m) : y > D - 0.05 ? d : y < 0.06 ? tone(m, 0.18) : m));
}
function dormer(v: Vox, m: string): void {
  v.box(-0.17, 0.17, -0.3, 0.17, -0.2, 0.18, CREAM);
  v.fill([-0.17, -0.3, 0.18], [0.17, 0.17, 0.36], (x, _y, z) => z < 0.36 - Math.abs(x) * 1.05, CREAM);
  for (const s of [1, -1]) v.fill([-0.27, -0.34, 0.06], [0.27, 0.22, 0.46], (x, _y, z) => x * s >= -0.02 && Math.abs(z - (0.42 - Math.abs(x) * 1.05)) < 0.05, (_x, y, z) => ((y * 9 + 40) % 1 < 0.16 || (z * 8 + 40) % 1 < 0.15 ? tone(m, -0.25) : m));
  v.box(-0.11, 0.11, 0.15, 0.2, -0.14, 0.17, WOOD);
  lit(v, () => v.box(-0.075, 0.075, 0.17, 0.215, -0.1, 0.14, (x, _y, z) => (Math.abs(x) < 0.016 || Math.abs(z - 0.02) < 0.016 ? WOOD : GLOW)));
}
/** A door of any kind, over the one that is painted there. */
function door(v: Vox, p: Paint, frame: string, o: { round?: boolean; w?: number; h?: number; pane?: boolean; knob?: string; twin?: boolean } = {}): void {
  const w = o.w ?? 0.2, h = o.h ?? 0.6, arch = (W: number, H: number) => (x: number, _y: number, z: number): boolean => Math.abs(x) <= W && (z <= H - W || (o.round === false ? z <= H : Math.hypot(x, z - H + W) <= W));
  v.fill([-w - 0.055, -0.12, 0], [w + 0.055, 0.05, h + 0.055], arch(w + 0.055, h + 0.055), frame);
  v.fill([-w, -0.1, 0], [w, 0.075, h], arch(w, h), p);
  if (o.pane) { v.hoop(0, 0.075, h - w * 1.05, 0.075, 0.028, GOLD3, 0.02); lit(v, () => v.fill([-0.07, 0.05, h - w * 1.05 - 0.07], [0.07, 0.09, h - w * 1.05 + 0.07], (x, _y, z) => Math.hypot(x, z - h + w * 1.05) < 0.07, GLOW)); }
  if (o.twin) { v.box(-0.013, 0.013, 0.06, 0.085, 0, h, tone(WOOD3, -0.25)); v.ball(-0.045, 0.09, h * 0.45, 0.028, GOLD2); v.ball(0.045, 0.09, h * 0.45, 0.028, GOLD2); } else v.ball(w * 0.6, 0.09, h * 0.42, 0.033, o.knob ?? GOLD2);
  v.box(-w - 0.09, w + 0.09, -0.06, 0.12, -0.05, 0.02, STONE2);
}
function pane(v: Vox, frame: string, glass = GLOW, r = 0.17): void {
  v.fill([-r - 0.05, -0.1, -r - 0.05], [r + 0.05, 0.055, r + 0.05], (x, _y, z) => Math.hypot(x, z) < r + 0.05, frame);
  lit(v, () => v.fill([-r, 0, -r], [r, 0.07, r], (x, _y, z) => Math.hypot(x, z) < r - 0.01, (_x, _y, z) => (z > r * 0.35 ? tone(glass, 0.3) : glass)));
  v.box(-0.016, 0.016, 0.05, 0.085, -r, r, frame); v.box(-r, r, 0.05, 0.085, -0.016, 0.016, frame);
}
function flowerBox(v: Vox, a: string, b: string): void {
  pane(v, WOOD);
  v.box(-0.25, 0.25, 0, 0.17, -0.33, -0.2, boards(WOOD2, 0.13));
  for (let i = 0; i < 5; i++) { v.leaves(-0.2 + i * 0.1, 0.09, -0.17, 0.085, GREEN, 0.07); v.ball(-0.2 + i * 0.1, 0.1 + (i % 2) * 0.05, -0.105 + (i % 2) * 0.025, 0.045, i % 2 ? b : a); }
}
const GLASS: Record<string, string> = { warm: GLOW, moon: '#a9d3f5', rose: '#f6b6cf', green: '#b6e3a2', red: '#f0887a' };
function pot(v: Vox, x: number, y: number, z: number, r: number, h: number, m: string): void { v.rod([x, y, z], [x, y, z + h], r * 0.75, m, r); v.ring(x, y, z + h, r, 0.03, tone(m, 0.2)); }
const tuft = (v: Vox, col: readonly string[], r: number, h: number): void => { for (let i = 0; i < 9; i++) { const a = i * 2.4, q = r * Math.sqrt((i + 0.4) / 9), x = Math.cos(a) * q, y = Math.sin(a) * q, H = h * (0.75 + 0.25 * Math.sin(i * 5)); blade(v, [x * 0.6, y * 0.6, 0], [x * 1.35, y * 1.35, H * 0.7], 0.04, i % 2 ? GREEN[1] : GREEN[0]); v.rod([x * 0.7, y * 0.7, 0], [x, y, H], 0.014, GREEN[0]); v.ball(x, y, H, 0.062, col[i % col.length]); v.ball(x, y, H + 0.045, 0.024, GLOW2); } };
function mushroom(v: Vox, x: number, y: number, h: number, r: number, m: string, dots = true): void {
  v.rod([x, y, 0], [x, y, h], r * 0.42, CREAM, r * 0.32);
  v.fill([x - r, y - r, h - r * 0.12], [x + r, y + r, h + r * 0.75], (a, b, c) => ((a - x) ** 2 + (b - y) ** 2) / (r * r) + ((c - h + r * 0.12) / (r * 0.86)) ** 2 <= 1, (_a, _b, c) => (c < h ? CREAM : m));
  if (dots) for (let i = 0; i < 8; i++) { const a = i * 2.39, q = i ? 0.72 : 0.1; v.ball(x + Math.cos(a) * r * q, y + Math.sin(a) * r * q, h - r * 0.12 + r * 0.86 * Math.sqrt(1 - q * q), r * 0.16, WHITE); }
}
function crystal(v: Vox, m: string, s: number): void {
  const p = (x0: number, y0: number, x: number, y: number, h: number, r: number): void => { const c: Paint = (a, b) => (a - b > x - y + 0.02 ? tone(m, -0.15) : a - b < x - y - 0.05 ? tone(m, 0.45) : m); v.rod([x0, y0, 0], [x, y, h * 0.7], r, c); v.rod([x, y, h * 0.7], [x * 1.1, y * 1.1, h], r, c, 0.015); };
  p(0, 0, 0.02 * s, 0, 0.62 * s, 0.11 * s); p(0.12 * s, 0.05 * s, 0.22 * s, 0.1 * s, 0.38 * s, 0.075 * s); p(-0.12 * s, 0.04 * s, -0.2 * s, 0.1 * s, 0.34 * s, 0.07 * s); p(0, -0.12 * s, 0.02, -0.2 * s, 0.42 * s, 0.075 * s); p(0.02, 0.14 * s, 0.03, 0.22 * s, 0.24 * s, 0.06 * s);
}
function spyglass(v: Vox, a: Vec3, b: Vec3, r: number, m: string, bands: string): void {
  const at = (t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  v.rod(at(0), at(0.42), r * 0.7, m); v.rod(at(0.42), at(1), r, m);
  for (const [t, u, q] of [[0, 0.06, 0.8], [0.38, 0.46, 1.12], [0.68, 0.74, 1.1], [0.92, 1, 1.2]]) v.rod(at(t), at(u), r * q, bands);
  v.rod(at(0.985), at(1.015), r * 0.86, '#5f8fe0'); v.ball(at(1.01)[0] - r * 0.25, at(1.01)[1], at(1.01)[2] + r * 0.3, r * 0.3, '#cfe4fb');
}
const crate = (v: Vox, x: number, y: number, z: number, s: number): void => { const p = boards(WOOD2, s * 0.5, true); v.box(x - s, x + s, y - s, y + s, z, z + s * 2, p); for (const a of [-1, 1]) for (const b of [-1, 1]) v.box(x + a * s - 0.03, x + a * s + 0.03, y + b * s - 0.03, y + b * s + 0.03, z, z + s * 2, WOOD); for (const c of [0, s * 2 - 0.05]) { v.box(x - s - 0.02, x + s + 0.02, y - s - 0.02, y + s + 0.02, z + c, z + c + 0.05, WOOD); v.box(x - s + 0.04, x + s - 0.04, y - s + 0.04, y + s - 0.04, z + c, z + c + 0.05, p); } };
const stoneWall = (v: Vox, w: number, h: number): void => { v.fill([-w, -0.12, 0], [w, 0.12, h], (x, _y, z) => z < h * (0.72 + 0.28 * Math.sin(x * 5 + 1)) + 0.05 * grain(Math.round(x * 6), 0, 1), (x, _y, z) => { const row = Math.floor(z / 0.14), q = (x + (row % 2) * 0.12) / 0.24 + 40; return z / 0.14 - row < 0.17 || q % 1 < 0.1 ? STONE3 : grain(Math.floor(q), row, 3) > 0.15 ? STONE2 : grain(Math.floor(q), row, 5) > 0.34 ? '#8fa878' : STONE; }); };
const column = (v: Vox, h: number, whole: boolean): void => { v.box(-0.2, 0.2, -0.2, 0.2, 0, 0.1, STONE2); v.rod([0, 0, 0.1], [0, 0, 0.17], 0.18, STONE2); v.fill([-0.16, -0.16, 0.15], [0.16, 0.16, h], (x, y, z) => Math.hypot(x, y) < 0.14 + 0.014 * Math.sin(Math.atan2(y, x) * 10) && (whole || z < h - 0.12 + x * 0.7 + 0.06 * grain(Math.round(x * 12), Math.round(y * 12), 1)), spots(STONE2, STONE, 0.09, 0.4)); if (whole) { v.rod([0, 0, h - 0.02], [0, 0, h + 0.05], 0.15, STONE2, 0.2); v.box(-0.22, 0.22, -0.22, 0.22, h + 0.05, h + 0.13, STONE2); } else { v.rod([0.28, 0.2, 0.09], [0.42, 0.02, 0.09], 0.09, STONE); } v.leaves(-0.13, 0.14, 0.06, 0.09, DEEP); };
const legs = (v: Vox, h: number, s: number, p: string): void => { for (const a of [0.5, 2.6, 4.7]) v.rod([Math.cos(a) * s, Math.sin(a) * s, 0], [0, 0, h], 0.026, p); };
/** A cat, sitting, that looks at you. */
const cat = (v: Vox, m: string): void => {
  const d = tone(m, -0.25), l = '#f3dfc4';
  v.ball(0, -0.05, 0.13, 0.12, m, 0.14, 0.14); v.ball(0, 0.03, 0.16, 0.085, l, 0.09, 0.12); v.ball(0, 0.05, 0.33, 0.115, (x, _y, z) => (z > 0.38 && Math.abs(x) < 0.02 ? d : m), 0.1, 0.1);
  for (const s of [1, -1]) { v.plate([[s * 0.03, 0.4], [s * 0.115, 0.39], [s * 0.095, 0.5]], 0.02, 0.08, m); v.ball(s * 0.05, 0.145, 0.34, 0.02, '#3b3a52'); v.ball(s * 0.05, 0.09, 0.03, 0.04, l); }
  v.ball(0, 0.15, 0.305, 0.03, l); v.line([[0.09, -0.15, 0.04], [0.2, -0.1, 0.05], [0.22, 0.02, 0.09], [0.19, 0.06, 0.17]], 0.036, m);
};

export const PIECES: Record<string, Make> = {
  // ── roof top ──
  'sprout': (v) => { v.rod([0, 0, -0.1], [0.02, 0, 0.3], 0.035, GREEN[1], 0.028); for (const s of [1, -1]) { v.fill([-0.36, -0.16, 0.2], [0.36, 0.16, 0.6], (x, y, z) => { const t = (x * s - 0.02) / 0.33; return t > 0 && t < 1 && Math.abs(y) < 0.13 * Math.sin(t * 3.14) ** 0.8 && Math.abs(z - 0.3 - 0.2 * Math.sin(t * 2.4)) < 0.024; }, (_x, y) => (Math.abs(y) < 0.014 ? GREEN[0] : y * s > 0 ? GREEN[2] : '#83bd5e')); } },
  'young tree': (v) => tree(v, 1.15, 0.5, OLD.green, 0.075),
  'old tree': (v, m) => tree(v, 1.75, 0.8, OLD[m] ?? OLD.green, 0.13),
  'great telescope': (v, m) => { v.rod([0, 0, -0.1], [0, 0, 0.26], 0.17, WOOD, 0.12); v.rod([0, 0, 0.22], [0, 0, 0.32], 0.09, IRON); spyglass(v, [0.36, -0.12, 0.2], [-0.42, 0.14, 0.72], 0.155, m || GOLD, GOLD3); },
  'star and feather': (v) => { v.plate(star(8, 0.32, 0.13, -0.08, 0.32), -0.07, 0.07, (x, _y, z) => (x + 0.08 + (z - 0.32) > 0 ? GOLD2 : GOLD)); v.ball(-0.08, 0, 0.32, 0.12, GOLD2, 0.11); v.rod([0, -0.02, 0.1], [0.34, -0.06, 0.98], 0.018, '#7fa6cf'); v.fill([0, -0.1, 0.3], [0.5, 0, 1.02], (x, y, z) => { const t = (z - 0.3) / 0.7, c = 0.08 + 0.26 * ((z - 0.1) / 0.88); return Math.abs(y + 0.04) < 0.022 && t > 0 && t < 1 && Math.abs(x - c) < 0.115 * Math.sin(Math.min(1, t * 1.05) * 3.0) ** 0.7; }, (x, _y, z) => (Math.floor((z + x) * 11) % 3 ? '#9cc8ee' : '#c7e2f7')); },
  'flag': (v, m) => { v.rod([0, 0, -0.1], [0, 0, 1.12], 0.032, WOOD); v.ball(0, 0, 1.14, 0.055, GOLD); v.fill([0, -0.12, 0.55], [0.72, 0.12, 1.1], (x, y, z) => { const t = x / 0.7, c = 0.86 - 0.05 * Math.sin(t * 4), h = 0.19 * (1 - t * 0.35); return Math.abs(y - 0.07 * Math.sin(t * 5)) < 0.022 && Math.abs(z - c) < h && !(t > 0.72 && Math.abs(z - c) < (t - 0.72) * 0.6); }, (x) => (Math.sin(x * 7) > 0.3 ? tone(m, 0.16) : Math.sin(x * 7) < -0.6 ? tone(m, -0.15) : m)); },
  'giant pickaxe': (v, m) => { v.rod([-0.2, 0, -0.1], [0.16, 0, 0.92], 0.05, WOOD2); v.fill([-0.52, -0.07, 0.4], [0.62, 0.07, 1.15], (x, y, z) => { const X = x - 0.13, Z = z - 0.86, u = X * 0.94 - Z * 0.34, w = X * 0.34 + Z * 0.94, t = Math.abs(u) / 0.52; return t < 1 && Math.abs(w + 0.2 * t * t) < 0.075 * (1 - t) + 0.014 && Math.abs(y) < 0.06 * (1 - t * 0.7) + 0.01; }, (x, _y, z) => (z + x * 0.34 > 0.93 ? tone(m, 0.35) : m)); v.box(0.05, 0.22, -0.075, 0.075, 0.78, 0.96, IRON); },
  'map rolls': (v) => { for (const [x, y, h, r, a] of [[-0.14, 0.05, 0.62, 0.1, -0.1], [0.1, -0.06, 0.8, 0.105, 0.12], [0.12, 0.17, 0.46, 0.08, 0.2]]) { v.rod([x, y, -0.1], [x + a, y, h], r, (p, q, z) => (grain(Math.round(p * 9), Math.round(q * 9), Math.round(z * 9)) > 0.34 ? '#b98f63' : '#e6cda0')); v.rod([x + a, y, h - 0.005], [x + a, y, h + 0.02], r * 0.62, '#b98f63'); v.ring(x + a * 0.45, y, h * 0.42, r, 0.022, RED); } },
  'shell horn': (v) => { v.rod([0, 0, -0.1], [0, 0, 0.42], 0.045, WOOD2); v.rod([-0.16, 0, 0.44], [0.12, 0, 0.7], 0.05, '#f0d8c4', 0.2); v.rod([0.1, 0, 0.68], [0.15, 0, 0.73], 0.21, '#f6e6da', 0.19); v.rod([0.12, 0, 0.7], [0.16, 0, 0.74], 0.14, '#ec9c9a', 0.12); for (const t of [0.25, 0.5, 0.75]) v.rod([-0.16 + 0.28 * t, 0, 0.44 + 0.26 * t], [-0.13 + 0.28 * t, 0, 0.47 + 0.26 * t], 0.07 + 0.15 * t, '#dcaf98'); },
  'fish vane': (v, m) => vane(v, (z) => fish(v, 0, 0, z, 0.22, m)),
  'moon vane': (v, m) => vane(v, (z) => v.moon(0, z + 0.06, 0.23, -0.05, 0.05, (x) => (x < -0.1 ? tone(m, 0.35) : m))),
  // ── roof front ──
  'two dormers': dormer,
  'boards': (v) => { for (const [z, a] of [[0.07, 0.12], [-0.08, -0.08]]) v.fill([-0.24, -0.04, z - 0.09], [0.24, 0.045, z + 0.09], (x, _y, q) => Math.abs(q - z - x * a) < 0.05, (x) => (Math.abs(Math.abs(x) - 0.19) < 0.018 ? IRON : PALE)); },
  'cloth patch': (v, m) => v.fill([-0.2, -0.05, -0.17], [0.2, 0.035, 0.17], (x, _y, z) => Math.abs(x + z * 0.2) < 0.15 + 0.02 * Math.sin(z * 40) && Math.abs(z - x * 0.15) < 0.13 + 0.015 * Math.sin(x * 40), (x, _y, z) => (Math.abs(Math.abs(x) - 0.125) < 0.017 && Math.floor(z * 17 + 40) % 2 ? CREAM : Math.abs(Math.abs(z) - 0.105) < 0.017 && Math.floor(x * 17 + 40) % 2 ? CREAM : Math.floor(x * 11 + 40) % 2 === Math.floor(z * 11 + 40) % 2 ? tone(m, 0.13) : m)),
  'round gold window': (v, m) => { v.rod([0, -0.16, 0], [0, 0.06, 0], 0.27, m); v.hoop(0, 0.07, 0, 0.225, 0.045, tone(m, 0.35), 0.035); lit(v, () => v.rod([0, 0, 0], [0, 0.105, 0], 0.185, GLOW)); for (const [a, b] of [[1, 0], [0, 1]]) v.box(-0.19 * a - 0.02, 0.19 * a + 0.02, 0.06, 0.15, -0.19 * b - 0.017, 0.19 * b + 0.017, m); },
  'compass': (v, m) => { v.rod([0, -0.16, 0], [0, 0.06, 0], 0.27, m); v.hoop(0, 0.07, 0, 0.23, 0.04, tone(m, 0.3), 0.035); v.rod([0, 0, 0], [0, 0.105, 0], 0.19, CREAM); v.plate(star(4, 0.17, 0.05), 0.09, 0.13, '#c9ab83'); v.plate([[0.115, 0.13], [-0.045, 0.03], [0.02, -0.05]], 0.1, 0.16, RED); v.plate([[-0.115, -0.13], [-0.03, 0.05], [0.045, -0.02]], 0.1, 0.16, NAVY); v.ball(0, 0.14, 0, 0.032, GOLD2); },
  'moon sign': (v, m) => { v.moon(0, 0, 0.28, -0.06, 0.09, (x, _y, z) => (x < -0.13 || z > 0.15 ? tone(m, 0.4) : m)); v.plate(star(5, 0.075, 0.03, 0.13, 0.05), 0, 0.09, GOLD2); },
  'sun panels': (v, m) => { for (const s of [1, -1]) { v.box(s * 0.24 - 0.2, s * 0.24 + 0.2, -0.03, 0.055, -0.17, 0.17, '#aeb6c8'); v.box(s * 0.24 - 0.175, s * 0.24 + 0.175, 0, 0.075, -0.145, 0.145, (x, _y, z) => ((x - s * 0.24 + 0.175) % 0.117 < 0.02 || (z + 0.145) % 0.097 < 0.02 ? '#86a6d6' : z + x * 0.5 > 0.06 ? tone(m, 0.12) : m)); } },
  'clasp': (v, m) => { for (const s of [1, -1]) { v.hoop(s * 0.17, 0.03, 0.02, 0.075, 0.032, m, 0.05); v.ball(s * 0.25, 0.03, 0.1, 0.045, GOLD2); } v.ball(0, 0.02, 0, 0.17, m, 0.09, 0.2); v.ball(0, 0.07, 0, 0.115, (_x, _y, z) => (z > 0.05 ? '#a4dcf6' : '#4f9fd8'), 0.08, 0.145); v.ball(-0.035, 0.14, 0.06, 0.03, '#eaf6fd'); },
  // ── chimney side ──
  'stove pipe': (v, m) => { v.rod([-0.1, 0, 0.06], [0.08, 0, 0.1], 0.08, m); v.ball(0.08, 0, 0.1, 0.085, m); v.rod([0.08, 0, 0.1], [0.08, 0, 0.52], 0.078, (_x, _y, z) => (Math.abs(z - 0.3) < 0.02 ? tone(m, -0.25) : m)); v.rod([0.08, 0, 0.5], [0.08, 0, 0.58], 0.105, tone(m, 0.18)); v.rod([0.08, 0, 0.56], [0.08, 0, 0.585], 0.065, '#3c3b50'); },
  'brick chimney': (v, m) => { const p: Paint = (x, y, z) => { const r = Math.floor(z / 0.085), q = (x + y + (r % 2) * 0.08) / 0.16 + 40; return z / 0.085 - r < 0.2 || q % 1 < 0.13 ? tone(m, 0.45) : grain(Math.floor(q), r, 1) > 0.1 ? m : tone(m, -0.12); }; v.box(-0.13, 0.13, -0.13, 0.13, -0.35, 0.52, p); v.box(-0.165, 0.165, -0.165, 0.165, 0.52, 0.6, STONE2); v.box(-0.08, 0.08, -0.08, 0.08, 0.58, 0.61, '#4a3f4a'); },
  'acorn room': (v) => { v.rod([-0.25, 0, -0.08], [0.02, 0, 0.02], 0.06, WOOD); v.fill([-0.23, -0.23, -0.28], [0.23, 0.23, 0.14], (x, y, z) => Math.hypot(x, y) < 0.23 * Math.sqrt(Math.max(0, 1 - ((0.12 - z) / 0.41) ** 2.4)), (x) => ((x * 12 + 40) % 1 < 0.14 ? '#b8793a' : '#dc9f55')); v.fill([-0.28, -0.28, 0.08], [0.28, 0.28, 0.34], (x, y, z) => Math.hypot(x, y) < 0.28 * Math.sqrt(Math.max(0, 1 - ((z - 0.08) / 0.25) ** 2)), (x, y, z) => ((Math.round(z / 0.06) + Math.round((Math.atan2(y, x) * 14) / 6.28)) % 2 ? '#7c5138' : '#936244')); v.rod([0, 0, 0.32], [0.03, 0, 0.46], 0.032, WOOD3); for (const s of [0, 1]) { v.frame(v.sub(0, 0, 0, s ? -90 : 0)); lit(v, () => v.fill([-0.07, 0.15, -0.09], [0.07, 0.235, 0.05], () => true, (x, _y, z) => (Math.abs(x) < 0.015 || Math.abs(z + 0.02) < 0.015 ? WOOD : GLOW))); } },
  'crystal': (v, m) => crystal(v, m, 1),
  'dish': (v) => { v.rod([0, 0, -0.15], [0, 0, 0.26], 0.03, IRON); v.fill([-0.32, -0.1, 0.05], [0.3, 0.4, 0.66], (x, y, z) => { const Y = y - 0.05, Z = z - 0.36, u = Y * 0.82 + Z * 0.57, q = Math.hypot(x, Z * 0.82 - Y * 0.57); return q < 0.26 && Math.abs(u - q * q * 1.5) < 0.026; }, (x, _y, z) => (z - 0.36 + x > 0.1 ? '#f3f3f8' : '#d4d6e2')); v.rod([0, 0.05, 0.36], [0, 0.28, 0.52], 0.016, IRON2); v.ball(0, 0.29, 0.53, 0.042, RED); },
  // ── over the door ──
  'awning': (v, m) => shelter(v, m, false),
  'striped awning': (v, m) => shelter(v, m, true),
  'blossom': (v) => { v.rod([-0.36, 0.06, 0.08], [0.36, 0.06, 0.08], 0.03, WOOD3); for (let i = 0; i < 9; i++) { const x = -0.36 + i * 0.09, l = 0.1 + 0.09 * Math.abs(Math.sin(i * 2.1)); v.leaves(x, 0.08, 0.1, 0.075, DEEP); for (let q = 0; q < 4; q++) v.ball(x + 0.01 * Math.sin(q * 3), 0.11, 0.05 - (q / 3) * l, 0.045 - q * 0.007, q % 2 ? '#c9b1ea' : '#a78bd6'); } },
  // ── door ──
  'door home': (v, m) => door(v, boards(m, 0.1), WOOD, { pane: true }),
  'door round': (v, m) => door(v, boards(m, 0.09), STONE, { w: 0.23, h: 0.56, knob: GOLD2 }),
  'door double': (v, m) => door(v, boards(m, 0.09), WOOD3, { w: 0.25, h: 0.62, twin: true }),
  'door steel': (v, m) => door(v, (x, _y, z) => (Math.abs(Math.abs(x) - 0.15) < 0.022 && Math.floor(z * 11) % 2 ? tone(m, 0.35) : Math.abs(z - 0.42) < 0.06 && Math.abs(x) < 0.09 ? '#a9d3f5' : m), IRON2, { round: false, knob: '#d9dce8' }),
  'door shed': (v, m) => { door(v, boards(m, 0.1), WOOD3, { round: false, knob: IRON2 }); v.fill([-0.2, 0.06, 0.04], [0.2, 0.095, 0.56], (x, _y, z) => Math.abs(z - 0.12) < 0.03 || Math.abs(z - 0.48) < 0.03 || (z > 0.12 && z < 0.48 && Math.abs(x - (z - 0.3) * 0.95) < 0.03), PALE); },
  // ── wall ──
  'iron lantern': (v, m) => { v.box(-0.035, 0.035, -0.05, 0.03, 0.14, 0.28, m); v.rod([0, 0, 0.24], [0, 0.15, 0.26], 0.02, m); lamp(v, 0, 0.15, 0, 0.075, m); },
  'climbing vine': (v) => { let x = 0; for (let i = 0; i < 11; i++) { const z = -0.32 + i * 0.075, X = 0.09 * Math.sin(i * 1.3); if (i) v.rod([x, 0.02, z - 0.075], [X, 0.02, z], 0.016, DEEP[0]); x = X; v.leaves(X + 0.05 * (i % 2 ? 1 : -1), 0.03, z, 0.062, GREEN, 0.055); } v.ball(0.1, 0.07, 0.25, 0.034, '#f3b8cd'); v.ball(-0.1, 0.07, 0.02, 0.034, '#f3b8cd'); },
  'hung fish': (v) => { v.rod([-0.17, 0.05, 0.22], [0.17, 0.05, 0.22], 0.018, WOOD); for (const [x, m] of [[-0.1, '#6d9fd6'], [0.09, '#8cb8e4']] as const) { v.rod([x, 0.05, 0.12], [x, 0.05, 0.22], 0.01, CREAM); fish(v, x, 0.06, 0, 0.115, m, true); } },
  'ladder': (v, m) => { for (const s of [1, -1]) v.rod([s * 0.115, 0.13, -0.38], [s * 0.115, 0.03, 0.4], 0.022, m); for (let i = 0; i < 6; i++) v.rod([-0.12, 0.115 - i * 0.017, -0.28 + i * 0.125], [0.12, 0.115 - i * 0.017, -0.28 + i * 0.125], 0.018, tone(m, 0.15)); },
  'spade': (v, m) => { v.rod([0, 0.09, -0.1], [0, 0.04, 0.36], 0.022, WOOD2); v.rod([-0.06, 0.04, 0.37], [0.06, 0.04, 0.37], 0.022, WOOD); v.plate([[-0.085, -0.08], [0.085, -0.08], [0.08, -0.26], [0, -0.36], [-0.08, -0.26]], 0.07, 0.115, (x) => (x < -0.02 ? tone(m, 0.3) : m)); },
  'fuse box': (v, m) => { v.box(-0.11, 0.11, -0.05, 0.09, -0.12, 0.2, m); v.box(-0.085, 0.085, 0.08, 0.1, -0.09, 0.17, tone(m, 0.22)); for (const [x, c] of [[-0.05, '#7fd07a'], [0, GLOW2], [0.05, RED]] as const) v.box(x - 0.016, x + 0.016, 0.09, 0.115, 0.09, 0.13, c); v.box(-0.05, 0.05, 0.09, 0.11, -0.03, 0.0, IRON); for (const x of [-0.05, 0.05]) v.rod([x, 0.03, -0.34], [x, 0.03, -0.12], 0.015, x < 0 ? RED : NAVY); },
  // ── window ──
  'window': (v, m) => pane(v, WOOD, GLASS[m] ?? GLOW),
  'gold frame': (v, m) => pane(v, m in GLASS || !m ? GOLD : m, GLASS[m] ?? GLOW),
  'steel frame': (v, m) => pane(v, m in GLASS || !m ? IRON2 : m, GLASS[m] ?? GLOW),
  'white frame': (v, m) => pane(v, m in GLASS || !m ? WHITE : m, GLASS[m] ?? GLOW),
  'flower box pink': (v) => flowerBox(v, '#ee9fbd', '#f6c9d8'),
  'flower box white': (v) => flowerBox(v, WHITE, '#f5eed2'),
  'flower box red': (v) => flowerBox(v, '#d6564e', '#ee8a70'),
  'flower box blue': (v) => flowerBox(v, '#6c9be0', '#a5c4f0'),
  // ── garden left ──
  'ball lamp': (v, m) => { v.rod([0, 0, 0], [0, 0, 0.06], 0.075, m); v.rod([0, 0, 0], [0, 0, 0.62], 0.032, m); v.ring(0, 0, 0.62, 0.035, 0.022, GOLD); lit(v, () => v.ball(0, 0, 0.74, 0.115, (x, y, z) => (z + y - x > 0.8 ? '#fff6cf' : GLOW))); },
  'lamp post': (v) => { v.box(-0.05, 0.05, -0.05, 0.05, 0, 1.1, WOOD); v.box(-0.08, 0.08, -0.08, 0.08, 0, 0.12, WOOD3); v.box(-0.05, 0.3, -0.035, 0.035, 0.98, 1.05, WOOD); v.rod([0, 0, 0.76], [0.2, 0, 0.99], 0.024, WOOD3); v.rod([0.24, 0, 0.9], [0.24, 0, 1], 0.014, IRON); lamp(v, 0.24, 0, 0.66, 0.078, '#4b8f8d'); },
  'star lamp': (v, m) => { v.box(-0.045, 0.045, -0.045, 0.045, 0, 1.12, '#5f5470'); v.box(-0.05, 0.3, -0.03, 0.03, 1.02, 1.08, '#5f5470'); v.rod([0.24, 0, 0.88], [0.24, 0, 1.03], 0.013, IRON); lit(v, () => { v.plate(star(4, 0.19, 0.07, 0.24, 0.73), -0.05, 0.05, GLOW2); v.frame(v.sub(0.24, 0, 0, 90)); v.plate(star(4, 0.19, 0.07, 0, 0.73), -0.05, 0.05, GLOW2); v.ball(0, 0, 0.73, 0.085, '#fff3bf'); }); void m; },
  'quest board': (v, m) => { for (const s of [1, -1]) v.box(s * 0.27 - 0.03, s * 0.27 + 0.03, -0.03, 0.03, 0, 0.78, WOOD3); v.box(-0.3, 0.3, -0.03, 0.03, 0.26, 0.72, boards(m, 0.115, true)); v.fill([-0.36, -0.1, 0.7], [0.36, 0.1, 0.86], (x, _y, z) => Math.abs(z - 0.84 + Math.abs(x) * 0.3) < 0.03, WOOD3); for (const [x, z, c] of [[-0.18, 0.58, CREAM], [0.02, 0.6, '#f4ead0'], [0.19, 0.57, CREAM], [-0.12, 0.38, '#f4ead0'], [0.12, 0.39, '#ecd3b0']] as const) for (const s of [1, -1]) { v.box(x - 0.07, x + 0.07, s > 0 ? 0.025 : -0.05, s > 0 ? 0.05 : -0.025, z - 0.075, z + 0.075, (_x, _y, q) => (Math.abs(((q - z) * 20) % 1) < 0.3 && Math.abs(q - z) < 0.045 ? '#b49b86' : c)); v.ball(x, s * 0.055, z + 0.055, 0.018, RED); } },
  'plan sign': (v, m) => { for (const s of [1, -1]) v.box(s * 0.2 - 0.025, s * 0.2 + 0.025, -0.03, 0.03, 0, 0.7, WOOD2); v.box(-0.26, 0.26, -0.035, 0.035, 0.24, 0.68, WOOD2); const house = (x: number, z: number): boolean => (Math.abs(x) < 0.1 && z > 0.33 && z < 0.48 && (Math.abs(x) > 0.078 || z < 0.352)) || Math.abs(z - 0.6 + Math.abs(x) * 0.9) < 0.018 && Math.abs(x) < 0.14; for (const s of [1, -1]) v.box(-0.23, 0.23, s > 0 ? 0.02 : -0.05, s > 0 ? 0.05 : -0.02, 0.27, 0.65, (x, _y, z) => (house(x, z) ? '#e6f0fb' : m)); },
  'planter': (v) => { v.box(-0.19, 0.19, -0.13, 0.13, 0, 0.19, boards(WOOD2, 0.095, true)); v.box(-0.21, 0.21, -0.15, 0.15, 0.16, 0.2, WOOD); v.leaves(-0.09, 0, 0.25, 0.12, GREEN); v.leaves(0.09, 0.01, 0.25, 0.12, GREEN); flowers(v, 0, 0, 0.27, 0.15, 7, ['#ef9a8e', '#f6d2a0', '#efb0c8'], 0.036); },
  'small fir': (v, m) => firTree(v, 0.95, 0.31, m === 'frost' ? FROST : FIR),
  'white flowers': (v) => { v.leaves(0, 0, 0.17, 0.27, DEEP, 0.21); flowers(v, 0, 0, 0.17, 0.25, 13, [WHITE, '#f7f4ea'], 0.055); },
  // ── garden right ──
  'snowman': (v) => { v.ball(0, 0, 0.18, 0.21, '#f0f2f8', 0.21, 0.19); v.ball(0, 0, 0.45, 0.15, '#f5f7fb'); v.ball(0, 0, 0.66, 0.115, '#f7f9fc'); v.ring(0, 0, 0.565, 0.105, 0.035, RED); v.box(0.03, 0.09, 0.1, 0.15, 0.4, 0.57, RED); v.rod([0, 0.1, 0.66], [0, 0.24, 0.645], 0.028, '#e8934a', 0.008); for (const s of [1, -1]) { v.ball(s * 0.045, 0.1, 0.7, 0.02, '#3b3a52'); v.rod([s * 0.13, 0, 0.47], [s * 0.31, 0.03, 0.6], 0.016, WOOD3); } for (const z of [0.4, 0.49]) v.ball(0, 0.145, z, 0.018, '#3b3a52'); },
  'fishing rod': (v) => { v.box(-0.09, 0.09, -0.09, 0.09, 0, 0.05, STONE3); v.rod([0, 0, 0], [0.26, 0.02, 0.88], 0.026, WOOD2, 0.012); v.ball(0.07, 0.03, 0.2, 0.04, IRON2); v.rod([0.26, 0.02, 0.88], [0.34, 0.06, 0.45], 0.008, '#dfe6ef'); fish(v, 0.34, 0.06, 0.34, 0.1, '#74a8dc', true); fish(v, -0.12, 0.12, 0.05, 0.12, '#8cb8e4'); },
  'bonfire': (v) => { for (let i = 0; i < 8; i++) { const a = i * 0.785; v.ball(Math.cos(a) * 0.23, Math.sin(a) * 0.23, 0.04, 0.085, i % 2 ? STONE : STONE3, 0.085, 0.07); } for (const a of [0.3, 1.4, 2.4]) v.rod([Math.cos(a) * 0.17, Math.sin(a) * 0.17, 0.06], [-Math.cos(a) * 0.12, -Math.sin(a) * 0.12, 0.17], 0.035, WOOD3); lit(v, () => { for (const [x, y, h, r, c] of [[0, 0, 0.52, 0.13, '#ef8a3c'], [-0.08, 0.05, 0.36, 0.08, '#f5a83f'], [0.08, 0.02, 0.4, 0.085, '#f5a83f'], [0, 0.05, 0.34, 0.09, '#ffd86b'], [0, 0.09, 0.22, 0.06, '#fff0b0']] as const) v.fill([x - r, y - r, 0.08], [x + r, y + r, h], (a, b, z) => { const t = (z - 0.08) / (h - 0.08); return Math.hypot(a - x - 0.04 * Math.sin(t * 5), b - y) < r * Math.sin(Math.min(1, 0.25 + t * 0.8) * 3.1) ** 0.9 * (1.05 - t * 0.55); }, c); }); },
  'telescope': (v, m) => { legs(v, 0.46, 0.2, WOOD); v.ball(0, 0, 0.47, 0.05, IRON); spyglass(v, [0.24, -0.06, 0.38], [-0.27, 0.08, 0.68], 0.078, m, GOLD); },
  'star globe': (v, m) => { v.box(-0.16, 0.16, -0.16, 0.16, 0, 0.08, STONE2); v.box(-0.115, 0.115, -0.115, 0.115, 0.08, 0.3, STONE); v.box(-0.15, 0.15, -0.15, 0.15, 0.3, 0.36, STONE2); v.rod([0, 0, 0.36], [0, 0, 0.46], 0.03, m); v.ball(0, 0, 0.66, 0.1, (x, _y, z) => (grain(Math.round(x * 12), 1, Math.round(z * 12)) > 0.1 ? '#7fb98a' : '#5b9bd8')); v.hoop(0, 0, 0.66, 0.2, 0.022, m); v.ring(0, 0, 0.66, 0.2, 0.022, tone(m, 0.2)); v.frame(v.sub(0, 0, 0, 90)); v.hoop(0, 0, 0.66, 0.2, 0.022, m); },
  'axe and stump': (v) => { v.rod([0, 0, 0], [0, 0, 0.24], 0.2, spots(WOOD, WOOD3, 0.06, 0.3), 0.17); v.rod([0, 0, 0.235], [0, 0, 0.26], 0.165, (x, y) => (Math.floor(Math.hypot(x, y) * 26) % 2 ? '#c99c6c' : '#e0bd8f')); v.rod([-0.02, 0, 0.3], [0.28, 0.02, 0.62], 0.024, WOOD2); v.plate([[-0.1, 0.24], [0.06, 0.24], [0.08, 0.36], [0.02, 0.42], [-0.12, 0.36]], -0.03, 0.03, (_x, _y, z) => (z < 0.29 ? '#d9dce8' : IRON2)); },
  'rose bush': (v, m) => { v.leaves(-0.09, 0.02, 0.2, 0.22, DEEP, 0.2); v.leaves(0.1, -0.02, 0.21, 0.22, DEEP, 0.2); v.leaves(0, 0, 0.3, 0.2, DEEP, 0.17); flowers(v, 0, 0, 0.21, 0.28, 12, [m, tone(m, 0.35)], 0.05); },
  'crates': (v) => { crate(v, -0.12, -0.05, 0, 0.14); crate(v, 0.17, 0.08, 0, 0.115); crate(v, -0.08, -0.03, 0.29, 0.105); },
  // ── bed left ──
  'bucket': (v, m) => { v.rod([0, 0, 0], [0, 0, 0.23], 0.095, m, 0.13); v.ring(0, 0, 0.23, 0.13, 0.022, tone(m, 0.4)); v.ring(0, 0, 0.09, 0.106, 0.014, tone(m, -0.25)); v.rod([0, 0, 0.215], [0, 0, 0.236], 0.11, '#a9d6f2'); v.line([[-0.13, 0, 0.24], [-0.09, 0.05, 0.34], [0.09, 0.05, 0.34], [0.13, 0, 0.24]], 0.014, IRON2); },
  'bluebells': (v, m) => tuft(v, [m, tone(m, 0.3)], 0.18, 0.26),
  'mushroom seat': (v, m) => mushroom(v, 0, 0, 0.2, 0.2, m),
  'kettle': (v, m) => { v.ball(0, 0, 0.12, 0.13, m, 0.13, 0.12); v.rod([0, 0, 0], [0, 0, 0.05], 0.09, m); v.rod([0, 0, 0.22], [0, 0, 0.25], 0.07, tone(m, 0.25)); v.ball(0, 0, 0.27, 0.026, GOLD); v.rod([0.1, 0, 0.12], [0.22, 0, 0.23], 0.036, m, 0.022); v.line([[-0.1, 0, 0.21], [-0.07, 0, 0.35], [0.07, 0, 0.35], [0.1, 0, 0.21]], 0.018, IRON); },
  'berries': (v) => { v.leaves(0, 0, 0.09, 0.15, DEEP, 0.11); for (const [x, y, z] of [[0.06, 0.09, 0.14], [-0.07, 0.07, 0.15], [0, 0.02, 0.2], [0.11, -0.02, 0.12], [-0.12, -0.03, 0.12], [0.02, -0.1, 0.14]]) v.ball(x, y, z, 0.045, '#cf4a54'); },
  'stool': (v, m) => { for (const [x, y] of [[0.09, 0.09], [-0.09, 0.09], [0.09, -0.09], [-0.09, -0.09]]) v.rod([x * 1.2, y * 1.2, 0], [x, y, 0.2], 0.026, WOOD2); v.rod([0, 0, 0.17], [0, 0, 0.21], 0.15, WOOD); v.ball(0, 0, 0.23, 0.155, m, 0.155, 0.055); },
  // ── bed right ──
  'barrel': (v, m) => v.fill([-0.17, -0.17, 0], [0.17, 0.17, 0.4], (x, y, z) => Math.hypot(x, y) < 0.13 + 0.035 * Math.sin((z / 0.4) * 3.14) + (Math.abs(Math.abs(z - 0.2) - 0.12) < 0.024 ? 0.01 : 0), (x, y, z) => (Math.abs(Math.abs(z - 0.2) - 0.12) < 0.024 ? IRON : z > 0.385 ? tone(m, 0.25) : (Math.atan2(y, x) * 2.23 + 40) % 1 < 0.15 ? tone(m, -0.28) : m)),
  'watering can': (v, m) => { v.rod([0, 0, 0], [0, 0, 0.2], 0.12, m, 0.105); v.ring(0, 0, 0.2, 0.1, 0.018, tone(m, 0.35)); v.rod([0.1, 0, 0.07], [0.27, 0, 0.23], 0.028, m); v.rod([0.25, 0, 0.21], [0.29, 0, 0.255], 0.035, m, 0.055); v.line([[-0.1, 0, 0.05], [-0.2, 0, 0.12], [-0.17, 0, 0.24], [-0.05, 0, 0.27]], 0.018, tone(m, -0.2)); v.line([[-0.06, 0, 0.21], [0, 0, 0.3], [0.07, 0, 0.21]], 0.016, tone(m, -0.2)); },
  'stump seat': (v) => { v.rod([0, 0, 0], [0, 0, 0.21], 0.2, spots(WOOD, WOOD3, 0.06, 0.3), 0.165); v.rod([0, 0, 0.205], [0, 0, 0.23], 0.16, (x, y) => (Math.floor(Math.hypot(x, y) * 27) % 2 ? '#c99c6c' : '#e0bd8f')); for (const a of [0.6, 2.4, 4.4]) v.rod([Math.cos(a) * 0.24, Math.sin(a) * 0.24, 0.02], [Math.cos(a) * 0.13, Math.sin(a) * 0.13, 0.08], 0.03, WOOD, 0.05); },
  'cushion box': (v, m) => { v.box(-0.18, 0.18, -0.15, 0.15, 0, 0.17, (x) => (Math.abs((x * 8 + 40) % 1) < 0.14 ? '#c99a36' : '#e6bd55')); v.ball(0, 0, 0.18, 0.2, (x, y) => (Math.hypot(x, y) < 0.025 ? tone(m, -0.25) : m), 0.17, 0.09); },
  'apples': (v) => { v.fill([-0.19, -0.13, 0], [0.19, 0.13, 0.15], (x, y, z) => (x / (0.15 + z * 0.25)) ** 2 + (y / (0.1 + z * 0.2)) ** 2 < 1, (x, y, z) => ((Math.floor(z * 26) + Math.floor((x + y) * 16 + 80)) % 2 ? '#c99a5e' : '#e3bf85')); for (let i = 0; i < 9; i++) { const a = i * 2.4, q = Math.sqrt(i / 9); v.ball(Math.cos(a) * 0.14 * q, Math.sin(a) * 0.09 * q, 0.17 + 0.05 * (1 - q), 0.052, i % 4 === 2 ? '#8fbf5a' : '#cf4f48'); } },
  'chess knight': (v, m) => { v.rod([0, 0, 0], [0, 0, 0.055], 0.12, m); v.rod([0, 0, 0.05], [0, 0, 0.11], 0.095, tone(m, -0.1), 0.07); v.plate([[-0.08, 0.1], [0.08, 0.1], [0.07, 0.22], [0.075, 0.33], [0.03, 0.41], [0.015, 0.45], [-0.02, 0.41], [-0.1, 0.34], [-0.135, 0.28], [-0.1, 0.25], [-0.03, 0.27], [-0.06, 0.2]], -0.05, 0.05, (x) => (x > 0.035 ? tone(m, -0.15) : m)); for (const s of [1, -1]) v.ball(-0.035, s * 0.052, 0.345, 0.017, '#4a4660'); },
  'toy boat': (v, m) => { v.fill([-0.2, -0.09, 0], [0.2, 0.09, 0.13], (x, y, z) => Math.abs(y) < 0.085 * (1 - (x / 0.2) ** 2) * (0.5 + z * 4) && Math.abs(x) < 0.11 + z * 0.7, (_x, _y, z) => (z > 0.095 ? tone(m, 0.4) : m)); v.rod([0, 0, 0.1], [0, 0, 0.42], 0.013, WOOD); v.plate([[0.02, 0.15], [0.15, 0.15], [0.02, 0.4]], -0.014, 0.014, WHITE); v.plate([[-0.02, 0.17], [-0.11, 0.17], [-0.02, 0.36]], -0.014, 0.014, '#e98a7c'); },
  'dragon egg': (v, m) => { for (let i = 0; i < 9; i++) { const a = i * 0.7; v.rod([Math.cos(a) * 0.15, Math.sin(a) * 0.15, 0.03], [Math.cos(a + 0.9) * 0.15, Math.sin(a + 0.9) * 0.15, 0.05], 0.03, i % 2 ? '#d9b978' : '#b9945a'); } v.fill([-0.12, -0.12, 0.02], [0.12, 0.12, 0.33], (x, y, z) => { const t = (z - 0.02) / 0.31; return Math.hypot(x, y) < 0.125 * Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2)) * (1.12 - t * 0.3); }, (x, y, z) => ((Math.round(z / 0.05) + Math.round(Math.atan2(y, x) * 1.6)) % 2 ? tone(m, 0.35) : m)); },
  'ore block': (v, m) => { v.box(-0.14, 0.14, -0.14, 0.14, 0, 0.27, spots('#8b8e9e', '#a3a6b4', 0.07, 0.35)); for (const [x, y, z] of [[0.05, 0.14, 0.17], [-0.07, 0.14, 0.09], [0.14, 0.03, 0.12], [0.14, -0.07, 0.2], [-0.03, 0.03, 0.27], [0.07, -0.07, 0.27], [-0.14, 0, 0.15], [0, -0.14, 0.1]]) v.ball(x, y, z, 0.04, m); },
  'cat': cat,
  'bricks': (v, m) => { const b = (x: number, y: number, z: number, t: number, c: string): void => { const f = v.sub(0, 0, 0), k = v.sub(x, y, z, t); v.frame(k).box(-0.1, 0.1, -0.05, 0.05, 0, 0.075, c); v.frame(f); }; b(-0.09, 0, 0, 10, m); b(0.1, 0.05, 0, -20, tone(m, 0.12)); b(0, -0.1, 0, 5, tone(m, -0.12)); b(0.0, 0.01, 0.078, 35, tone(m, 0.18)); b(-0.02, -0.02, 0.155, -10, m); },
  'backpack': (v, m) => { v.ball(0, 0, 0.17, 0.14, m, 0.1, 0.18); v.box(-0.12, 0.12, -0.09, 0.07, 0, 0.2, m); v.ball(0, 0.03, 0.26, 0.135, tone(m, -0.16), 0.1, 0.07); v.box(-0.075, 0.075, 0.06, 0.125, 0.03, 0.14, tone(m, 0.15)); v.box(-0.018, 0.018, 0.09, 0.14, 0.1, 0.24, GOLD); v.rod([-0.15, 0, 0.37], [0.15, 0, 0.37], 0.05, '#d8c39a'); },
  // ── gate ──
  'mailbox': (v, m) => { v.box(-0.03, 0.03, -0.03, 0.03, 0, 0.35, WOOD); v.fill([-0.095, -0.14, 0.34], [0.095, 0.14, 0.55], (x, _y, z) => z < 0.45 || Math.hypot(x, z - 0.45) < 0.095, (_x, y, z) => (y > 0.115 ? tone(m, 0.18) : z < 0.36 ? tone(m, -0.2) : m)); v.box(-0.05, 0.05, 0.135, 0.15, 0.42, 0.45, tone(m, -0.4)); v.box(0.095, 0.12, -0.02, 0.02, 0.44, 0.6, WHITE); v.box(0.095, 0.12, -0.02, 0.07, 0.55, 0.61, GLOW2); },
  'small lamp': (v, m) => { v.rod([0, 0, 0], [0, 0, 0.05], 0.065, m); v.rod([0, 0, 0], [0, 0, 0.36], 0.026, m); lamp(v, 0, 0, 0.36, 0.062, m); },
  'flower pot': (v) => { pot(v, 0, 0, 0, 0.12, 0.16, '#c4694c'); v.leaves(0, 0, 0.21, 0.12, GREEN, 0.09); flowers(v, 0, 0, 0.21, 0.11, 6, ['#9db4ee', '#c6b2ee', '#f0c3d6'], 0.04); },
  'red toadstool': (v, m) => { mushroom(v, 0, 0, 0.15, 0.13, m); mushroom(v, 0.15, 0.06, 0.08, 0.075, m); },
  // ── open ground ──
  'broken pillar': (v) => column(v, 0.7, false),
  'tall pillar': (v) => column(v, 1.35, true),
  'old wall': (v) => { stoneWall(v, 0.5, 0.52); v.leaves(-0.3, 0.12, 0.08, 0.1, DEEP); v.leaves(0.38, -0.1, 0.07, 0.1, DEEP); },
  'hanging lamp': (v, m) => { v.line([[-0.05, 0, 0], [-0.08, 0, 0.5], [0.02, 0, 0.92], [0.24, 0, 0.98]], 0.045, spots(STONE, '#8c84a4', 0.08, 0.4), 0.026); v.rod([0.24, 0, 0.8], [0.24, 0, 0.98], 0.012, m); lamp(v, 0.24, 0, 0.56, 0.08, m); },
  'mine cart': (v, m) => { for (const s of [1, -1]) v.box(-0.45, 0.45, s * 0.14 - 0.02, s * 0.14 + 0.02, 0.03, 0.06, IRON2); for (let i = 0; i < 4; i++) v.box(-0.4 + i * 0.23, -0.32 + i * 0.23, -0.2, 0.2, 0, 0.035, WOOD3); for (const x of [-0.17, 0.17]) for (const s of [1, -1]) v.rod([x, s * 0.12, 0.12], [x, s * 0.17, 0.12], 0.07, IRON); v.fill([-0.29, -0.2, 0.15], [0.29, 0.2, 0.45], (x, y, z) => { const w = 0.2 + (z - 0.15) * 0.3, d = 0.12 + (z - 0.15) * 0.25; return Math.abs(x) < w && Math.abs(y) < d && (z < 0.2 || Math.abs(x) > w - 0.04 || Math.abs(y) > d - 0.04); }, (x, _y, z) => (z > 0.41 || Math.abs((x * 5 + 40) % 1) < 0.12 ? IRON2 : m)); for (const [x, y, c] of [[-0.12, 0, '#7fc3e6'], [0.07, 0.05, GOLD], [0.13, -0.06, '#b89ae0'], [-0.02, -0.07, STONE3], [0, 0.03, STONE]] as const) v.ball(x, y, 0.4, 0.1, c); },
  'big fossil': (v) => { v.fill([-0.38, -0.16, 0], [0.38, 0.16, 0.66], (x, y, z) => { const q = Math.hypot(x, z - 0.27) + 0.03 * grain(Math.round(x * 7), 1, Math.round(z * 7)); return q < 0.37 && Math.abs(y) < 0.13 - q * 0.1; }, spots('#a59a92', STONE, 0.08, 0.35)); v.fill([-0.3, -0.18, 0], [0.3, 0.18, 0.58], (x, y, z) => { const X = x, Z = z - 0.28, q = Math.hypot(X, Z), a = Math.atan2(Z, X) / 6.2832 + 0.5; const w = (q / 0.085 - a + 9) % 1; return q < 0.28 && w > 0.3 && w < 0.95 && Math.abs(y) < 0.165 - q * 0.12; }, (x, _y, z) => (Math.abs((Math.atan2(z - 0.28, x) * 3.4 + 40) % 1) < 0.2 ? '#b99b74' : '#e7d3ae')); },
  'rowing boat': (v, m) => { v.fill([-0.62, -0.24, 0], [0.62, 0.24, 0.32], (x, y, z) => { const t = Math.abs(x) / 0.62, w = 0.23 * (1 - t ** 2.6) * (0.55 + z * 1.4), H = 0.2 + 0.11 * t * t; return z < H && Math.abs(y) < w && Math.abs(x) < 0.45 + z * 0.55 && (z < 0.05 || Math.abs(y) > w - 0.045 || t > 0.9); }, (x, _y, z) => (z > 0.16 + 0.11 * (x / 0.62) ** 2 ? tone(m, 0.5) : (z * 12) % 1 < 0.2 ? tone(m, -0.22) : m)); for (const x of [-0.18, 0.18]) v.box(x - 0.05, x + 0.05, -0.18, 0.18, 0.14, 0.17, PALE); for (const s of [1, -1]) { v.rod([-0.25, s * 0.09, 0.2], [0.42, s * 0.24, 0.24], 0.016, WOOD2); v.ball(0.46, s * 0.25, 0.24, 0.08, WOOD2, 0.03, 0.045); } },
  'basket': (v) => { v.fill([-0.17, -0.14, 0], [0.17, 0.14, 0.18], (x, y, z) => (x / (0.13 + z * 0.2)) ** 2 + (y / (0.1 + z * 0.2)) ** 2 < 1, (x, y, z) => ((Math.floor(z * 26) + Math.floor((x + y) * 16 + 80)) % 2 ? '#b98a52' : '#dab57c')); v.line([[-0.16, 0, 0.17], [-0.1, 0, 0.33], [0.1, 0, 0.33], [0.16, 0, 0.17]], 0.017, WOOD2); v.ball(-0.05, 0.02, 0.19, 0.07, '#f3dcd0'); v.ball(0.07, -0.02, 0.19, 0.065, '#ec9c9a'); v.ball(0.01, -0.07, 0.19, 0.06, CREAM); },
  'plank pile': (v) => { for (let r = 0; r < 3; r++) for (let i = 0; i < 4 - r; i++) { const x = (i - (3 - r) / 2) * 0.155, c = (i + r) % 2 ? WOOD2 : PALE; v.box(x - 0.07, x + 0.07, -0.4 + ((i + r) % 3) * 0.02, 0.4 - ((i * 2 + r) % 3) * 0.02, r * 0.095, r * 0.095 + 0.085, (_x, y) => (Math.abs(y) > 0.38 ? tone(c, 0.3) : c)); } },
  // ── what grows, where no part has the picture ──
  'bed-mushroom-1': (v) => { for (const [x, y, h, r] of [[0, 0, 0.09, 0.06], [0.13, 0.08, 0.06, 0.045], [-0.12, 0.09, 0.07, 0.05]]) mushroom(v, x, y, h, r, '#79c9d8', false); },
  'bed-mushroom-2': (v) => { for (const [x, y, h, r] of [[0, 0, 0.2, 0.12], [0.18, 0.08, 0.12, 0.08], [-0.16, 0.1, 0.15, 0.09], [0.04, -0.17, 0.1, 0.07]]) mushroom(v, x, y, h, r, '#6fc4dc', false); },
  'bed-mushroom-3': (v) => { for (const [x, y, h, r, c] of [[0, 0, 0.4, 0.2, '#6fc4dc'], [0.24, 0.1, 0.22, 0.12, '#9ea6ec'], [-0.22, 0.12, 0.28, 0.14, '#84d6d0'], [0.06, -0.22, 0.17, 0.1, '#9ea6ec'], [0.05, 0.25, 0.1, 0.07, '#84d6d0']] as const) mushroom(v, x, y, h, r, c); },
  'bed-crystal-1': (v) => crystal(v, '#8d9fea', 0.55),
  'bed-crystal-2': (v) => { crystal(v, '#8d9fea', 1.15); v.frame(v.sub(0.22, -0.1, 0, 50)); crystal(v, '#b58fe0', 0.6); },
};

/** The colour a part has when nobody painted it. */
export const PLAIN: Record<string, string> = {
  'great telescope': GOLD, 'giant pickaxe': '#8e93a8', 'moon vane': GOLD2, 'compass': GOLD, 'moon sign': GOLD2, 'sun panels': '#47609e', 'clasp': GOLD, 'stove pipe': '#77768c', 'door round': WOOD2, 'door double': WOOD, 'door shed': WOOD2,
  'iron lantern': IRON, 'ladder': WOOD2, 'spade': IRON2, 'fuse box': '#8d93a6', 'star lamp': GLOW2, 'quest board': WOOD2, 'plan sign': '#5c8fd2', 'telescope': NAVY, 'star globe': GOLD, 'bucket': '#7fb0dc', 'kettle': '#5877b0', 'barrel': '#a06c45', 'watering can': '#8fb0c4',
  'chess knight': '#eee6d6', 'toy boat': '#c9724a', 'ore block': GOLD2, 'cat': '#d9935a', 'bricks': '#c96f50', 'backpack': '#5c9368', 'small lamp': IRON, 'red toadstool': '#d1534d', 'hanging lamp': IRON, 'mine cart': '#7a7488', 'rowing boat': '#9c6a48',
  'gold hem': GOLD, 'rope': RED, 'log rail': WOOD2, 'steel rail': IRON2, 'white pickets': WHITE, 'stone wall': STONE, 'ice wall': ICE, 'garden lights': NAVY, 'planks': WOOD2, 'checker': '#7480a4', 'carpet': '#b8434b', 'star path': NAVY, 'stones': STONE2,
};
/** The colours of the painted versions. Where one means something else in one part, that part has its own word for it. */
const COLOUR: Record<string, string> = {
  green: '#66a552', blossom: 'blossom', autumn: 'autumn', frost: 'frost', gold: '#d3a650', red: '#b65f54', blue: '#6688ba', violet: '#8674aa', steel: '#9aa3b8', copper: '#b57c58', white: '#eceaf0', pink: '#dba6b6', silver: '#c5cad8', sand: '#d2ab76', grey: '#a6a3a3',
  teal: '#558f8f', rose: '#d9a1b3', cream: CREAM, warm: 'warm', moon: 'moon', navy: '#40508c',
};
const OWN: Record<string, Record<string, string>> = { 'old tree': { green: 'green' }, 'window': { rose: 'rose', green: 'green' }, 'steel frame': { red: 'red' }, 'door steel': { steel: '#6d7088' }, 'brick chimney': { red: '#b3614c' }, 'door home': { teal: '#3f8f8b' } };
/** What was brought home, in the softer tones of things here. */
const MADE: Record<string, string> = { '#ec9fc0': '#dba6b6', '#5f8fe0': '#6c8dc2', '#b9743f': '#ad7852', '#6fae58': '#76985f', '#e8a83a': '#d3a650', '#8a62c0': '#8674aa' };
/** `colour`: a painted version's name; `made`: a colour instead, of the material it was made of. */
export function mainColour(part: string, first: string | undefined, colour?: string, made?: string): string {
  if (made) { const m = MADE[made] ?? made; return bright(m) ? tone(m, -0.04) : m; }
  const c = colour ?? first;
  return (c && (OWN[part]?.[c] ?? COLOUR[c])) ?? PLAIN[part] ?? '#a9744a';
}

// ── what follows a line ─────────────────────────────────────────────────

const along = (rim: Rim, d: number): { p: Vec3; o: [number, number] } => {
  const end = rim.d[rim.d.length - 1], t = Math.max(0, Math.min(end, d));
  let i = 1;
  while (i < rim.d.length - 1 && rim.d[i] < t) i++;
  const f = (t - rim.d[i - 1]) / (rim.d[i] - rim.d[i - 1] || 1), a = rim.at[i - 1], b = rim.at[i], u = rim.out[i - 1], w = rim.out[i];
  return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f], o: [u[0] + (w[0] - u[0]) * f, u[1] + (w[1] - u[1]) * f] };
};
const walk = (rim: Rim, step: number, f: (p: Vec3, o: [number, number], n: number, of: number, deg: number) => void): void => {
  const end = rim.d[rim.d.length - 1], n = Math.max(1, Math.round(end / step));
  for (let i = 0; i < n + (rim.closed ? 0 : 1); i++) { const { p, o } = along(rim, (i / n) * end); f(p, o, i, n, (Math.atan2(o[0], o[1]) * 180) / Math.PI); }
};
const world = (v: Vox): Vox => v.frame({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
const rope = (v: Vox, rim: Rim, r: number, p: Paint, down: (t: number) => number, out = 0.03): void => { let last: Vec3 | null = null; world(v); walk(rim, 0.045, (q, o, i, n) => { const at: Vec3 = [q[0] + o[0] * out, q[1] + o[1] * out, q[2] - down((i / n) * rim.d[rim.d.length - 1])]; if (last) v.rod(last, at, r, p); last = at; }); if (rim.closed && last) { const a = along(rim, 0); v.rod(last, [a.p[0] + a.o[0] * out, a.p[1] + a.o[1] * out, a.p[2] - down(0)], r, p); } };
/** Hangs in bows of `w` tiles. */
const bow = (w: number, deep: number) => (d: number): number => deep * Math.sin(((d / w) % 1) * Math.PI);
const facingOut = (v: Vox, p: Vec3, deg: number): Vox => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return v.frame({ o: p, x: [c, -s, 0], y: [s, c, 0], z: [0, 0, 1] }); };
const bunting = (cols: readonly string[]): Trim => (v, _m, rim) => { const w = 0.55; rope(v, rim, 0.012, WOOD, bow(w, 0.07), 0.05); walk(rim, 0.13, (p, o, i, n, deg) => { const d = (i / n) * rim.d[rim.d.length - 1]; facingOut(v, [p[0] + o[0] * 0.05, p[1] + o[1] * 0.05, p[2] - bow(w, 0.07)(d)], deg).plate([[-0.055, 0], [0.055, 0], [0, -0.13]], -0.012, 0.018, cols[i % cols.length]); }); };
const band = (a: string, b: string): Trim => (v, _m, rim) => { let n = 0; walk(rim, 0.04, (p, _o, i, _n, deg) => { n = i; facingOut(v, p, deg).fill([-0.035, -0.03, -0.09], [0.035, 0.05, 0.07], (_x, y, z) => y < 0.05 - ((z + 0.01) / 0.08) ** 2 * 0.02, (_x, _y, z) => (Math.floor(n / 5) % 3 === 2 ? b : (Math.floor((z + 0.09) * 30) + n) % 2 ? a : tone(a, 0.12))); }); };
const creeper = (bloom: boolean): Trim => (v, _m, rim) => { world(v); walk(rim, 0.07, (p, o, i) => { const g = grain(i, 7, 1); v.leaves(p[0] + o[0] * 0.02, p[1] + o[1] * 0.02, p[2] - 0.02 + 0.07 * g, 0.068 + 0.03 * grain(i, 1, 2), DEEP, 0.06); if (i % 4 === 1) for (let q = 1; q < 3 + (i % 3); q++) v.leaves(p[0] + o[0] * 0.025, p[1] + o[1] * 0.025, p[2] - q * 0.06, 0.045, DEEP, 0.045); if (bloom && i % 3 === 0) v.ball(p[0] + o[0] * 0.08, p[1] + o[1] * 0.08, p[2] - 0.01, 0.04, i % 2 ? '#f6d4df' : '#ef9dbb'); }); };
const hedge = (bloom: boolean): Trim => (v, _m, rim) => { world(v); walk(rim, 0.075, (p, _o, i) => { v.leaves(p[0], p[1], p[2] + 0.085, 0.085, DEEP, 0.115 + 0.025 * grain(i, 3, 3)); if (bloom && i % 3 === 0) v.ball(p[0], p[1], p[2] + 0.19, 0.04, i % 2 ? '#f6d4df' : '#ef9dbb'); }); };
const rail = (round: boolean): Trim => (v, m, rim) => { walk(rim, 0.34, (p) => { world(v); if (round) v.rod(p, [p[0], p[1], p[2] + 0.27], 0.042, tone(m, -0.15)); else v.box(p[0] - 0.03, p[0] + 0.03, p[1] - 0.03, p[1] + 0.03, p[2], p[2] + 0.28, tone(m, -0.12)); }); for (const z of [0.1, 0.2]) rope(v, rim, round ? 0.026 : 0.02, round ? m : tone(m, 0.2), () => -z, 0); };
const lowWall = (light: number): Trim => (v, m, rim) => { let n = 0; walk(rim, 0.05, (p, _o, i, _n, deg) => { n = i; facingOut(v, p, deg).box(-0.04, 0.04, -0.055, 0.055, 0, 0.17, (_x, y, z) => (z > 0.145 ? tone(m, light) : n % 6 === 0 && Math.abs(y) > 0.03 ? tone(m, -0.2) : grain(Math.floor(n / 6), 1, 4) > 0.1 ? tone(m, light * 0.5) : m)); }); };

export const TRIMS: Record<string, Trim> = {
  'snow brim': (v, _m, rim) => { world(v); walk(rim, 0.07, (p, o, i) => { const g = grain(i, 2, 2); v.ball(p[0] + o[0] * 0.015, p[1] + o[1] * 0.015, p[2] + 0.02, 0.095 + 0.025 * g, '#f4f6fb', 0.095, 0.075); if (i % 3 === 0) v.rod([p[0] + o[0] * 0.05, p[1] + o[1] * 0.05, p[2]], [p[0] + o[0] * 0.05, p[1] + o[1] * 0.05, p[2] - 0.12 - 0.07 * g], 0.032, '#e3ecf7', 0.008); }); },
  'gold hem': (v, m, rim) => { rope(v, rim, 0.042, m, () => 0, 0.02); walk(rim, 0.16, (p, o) => { world(v); v.ball(p[0] + o[0] * 0.04, p[1] + o[1] * 0.04, p[2] - 0.05, 0.036, tone(m, 0.35)); }); },
  'paper lanterns': (v, _m, rim) => { const w = 0.6; rope(v, rim, 0.012, WOOD3, bow(w, 0.06), 0.06); walk(rim, 0.2, (p, o, i, n) => { const z = p[2] - bow(w, 0.06)((i / n) * rim.d[rim.d.length - 1]), x = p[0] + o[0] * 0.07, y = p[1] + o[1] * 0.07; world(v); v.box(x - 0.03, x + 0.03, y - 0.03, y + 0.03, z - 0.045, z - 0.015, WOOD); lit(v, () => v.ball(x, y, z - 0.105, 0.062, (_a, _b, c) => (Math.floor((c - z) * 40) % 2 ? GLOW2 : GLOW), 0.062, 0.07)); }); },
  'bunting party': bunting([RED, WHITE, '#4f97ae', '#e8b04c', '#c98ab6']),
  'bunting sea': bunting([BLUE, WHITE, '#69bcc6', '#a8cdf0']),
  'bunting forest': bunting(['#6fa257', CREAM, '#dc8b3c', '#a5784f']),
  'ivy': creeper(false),
  'ivy in bloom': creeper(true),
  'knitted band': band('#c4454e', '#efe6da'),
  'knitted band blue': band('#4a78c0', '#efe6da'),
  'wisteria': (v, _m, rim) => { world(v); walk(rim, 0.085, (p, o, i) => { v.leaves(p[0] + o[0] * 0.02, p[1] + o[1] * 0.02, p[2] + 0.01, 0.07, DEEP, 0.055); const n = 3 + Math.round(3 * (grain(i, 5, 5) + 0.5)); for (let q = 0; q < n; q++) v.ball(p[0] + o[0] * 0.06, p[1] + o[1] * 0.06, p[2] - 0.05 - q * 0.048, 0.046 - q * 0.005, (i + q) % 3 ? '#b195de' : '#d5c3f0'); }); },
  'white pickets': (v, m, rim) => { for (const z of [0.09, 0.18]) rope(v, rim, 0.014, tone(m, -0.1), () => -z, 0); walk(rim, 0.115, (p, _o, _i, _n, deg) => facingOut(v, p, deg).plate([[-0.034, 0], [0.034, 0], [0.034, 0.22], [0, 0.275], [-0.034, 0.22]], -0.018, 0.018, m)); },
  'hedge': hedge(false),
  'rose hedge': hedge(true),
  'rope': (v, m, rim) => { walk(rim, 0.42, (p) => { world(v); v.rod(p, [p[0], p[1], p[2] + 0.27], 0.036, WOOD2); v.rod([p[0], p[1], p[2] + 0.24], [p[0], p[1], p[2] + 0.3], 0.044, m); }); const w = rim.d[rim.d.length - 1] / Math.max(1, Math.round(rim.d[rim.d.length - 1] / 0.42)); rope(v, rim, 0.016, '#e4cfa2', (d) => -0.21 + bow(w, 0.07)(d), 0); },
  'stone wall': lowWall(0.25),
  'ice wall': lowWall(0.45),
  'garden lights': (v, m, rim) => walk(rim, 0.36, (p) => { world(v); v.rod(p, [p[0], p[1], p[2] + 0.12], 0.028, m); lit(v, () => v.ball(p[0], p[1], p[2] + 0.17, 0.052, GLOW)); v.rod([p[0], p[1], p[2] + 0.205], [p[0], p[1], p[2] + 0.235], 0.055, m, 0.02); }),
  'log rail': rail(true),
  'steel rail': rail(false),
};

/** Lies on the ground from the door (0) to the plot's edge (`l`), `w` wide each way. */
export const PATHS: Record<string, (v: Vox, m: string, l: number) => void> = {
  'stones': (v, m, l) => { for (let i = 0; i * 0.24 < l - 0.1; i++) v.ball(i % 2 ? 0.05 : -0.05, 0.12 + i * 0.24, 0, 0.145, i % 2 ? m : tone(m, -0.08), 0.1, 0.05); },
  'planks': (v, m, l) => v.box(-0.19, 0.19, 0.02, l, 0, 0.045, (_x, y) => (((y * 9.5) % 1) < 0.17 ? tone(m, -0.3) : Math.floor(y * 9.5) % 2 ? tone(m, 0.12) : m)),
  'checker': (v, m, l) => v.box(-0.2, 0.2, 0.02, l, 0, 0.035, (x, y) => (Math.floor((x + 0.2) * 10) % 2 === Math.floor(y * 10) % 2 ? '#e9e7ef' : m)),
  'carpet': (v, m, l) => v.box(-0.18, 0.18, 0.02, l, 0, 0.035, (x, y) => (Math.abs(Math.abs(x) - 0.145) < 0.02 || Math.abs(y - l + 0.05) < 0.02 ? GOLD2 : m)),
  'star path': (v, m, l) => v.box(-0.18, 0.18, 0.02, l, 0, 0.035, (x, y) => { const q = ((y + 0.03) % 0.2) - 0.1; return Math.abs(x) + Math.abs(q) < 0.05 || Math.abs(x) * 5 + Math.abs(q) < 0.085 || Math.abs(x) + Math.abs(q) * 5 < 0.085 ? GOLD2 : Math.abs(x) > 0.155 ? GOLD : m; }),
  'shell path': (v, _m, l) => { v.fill([-0.2, 0.02, 0], [0.2, l, 0.03], (x, y) => Math.abs(x) < 0.18 + 0.02 * Math.sin(y * 17), '#ecdcb4'); for (let i = 0; i * 0.085 < l - 0.08; i++) v.ball(0.13 * Math.sin(i * 2.3), 0.07 + i * 0.085, 0.03, 0.032, ['#f3b6b0', WHITE, '#a9d3e8'][i % 3], 0.032, 0.022); },
  'ice stones': (v, _m, l) => { for (let i = 0; i * 0.24 < l - 0.1; i++) v.ball(i % 2 ? 0.05 : -0.05, 0.12 + i * 0.24, 0, 0.145, (x, y) => (x - y * 0.5 + i * 0.12 < -0.06 ? '#e6f5fd' : '#a9d8f2'), 0.1, 0.055); },
};
