/**
 * Where a spot of the island lies in the picture, and back. Pure maths, shared by the drawing (the same formulas are in
 * shaders.ts), the click test and the unit tests.
 *
 * World: x and y in tiles, z up. The camera looks down along (+x, +y) at yaw 0. Even steps of 45 degrees show corners
 * ("diagonal"), odd steps show faces ("flat").
 */
import { clamp, type Vec3 } from './math';

export const STEP = 45;
export const VIEWS = 8;
/** The island turns round one fixed spot, this many art pixels above the foot of the pivot. Never frame it by its
 *  outline: that drifts and jerks while it turns. */
export const AXIS = -88;

/** cos, sin, scale */
export type Cam = readonly [number, number, number];
/** pivot x, pivot y, and where the pivot lies in the picture buffer */
export type Origin = readonly [number, number, number, number];

const r7 = (v: number): number => Math.round(v * 1e7) / 1e7;

export function camera(yaw: number): Cam {
  const a = (yaw * Math.PI) / 180;
  return [r7(Math.cos(a)), r7(Math.sin(a)), 1 + 0.00173 * Math.sin(2 * a) ** 2];
}

/** world to [buffer x, buffer y, depth]; a larger depth is farther away */
export function project(p: Vec3, [c, s, k]: Cam, o: Origin): Vec3 {
  const x = p[0] - o[0], y = p[1] - o[1], X = x * c - y * s, Y = x * s + y * c;
  return [(X - Y) * 24 * k + o[2], (X + Y) * 12 * k - p[2] * 29.3939 + o[3], -((X + Y) * 0.6124 + p[2] * 0.5)];
}

/** buffer point plus depth back to world */
export function unproject(px: number, py: number, depth: number, [c, s, k]: Cam, o: Origin): Vec3 {
  const A = (px - o[2]) / (24 * k);
  const S = (py - o[3] - 58.7878 * depth) / (12 * k + 36.00164872);
  const X = (S + A) / 2, Y = (S - A) / 2;
  return [X * c + Y * s + o[0], -X * s + Y * c + o[1], -2 * (depth + 0.6124 * S)];
}

/** Which row of a figure sheet shows someone who faces (hx, hy): 0 front, 1 left, 2 right, 3 back. */
export function facingRow(hx: number, hy: number, yaw: number, walking = false): 0 | 1 | 2 | 3 {
  const [c, s] = camera(yaw), X = hx * c - hy * s, Y = hx * s + hy * c;
  // On screen the ground is twice as wide as high. A walker looks where the feet go on screen; a person at rest turns by
  // the true angle, so all four sides come round evenly.
  const u = (X - Y) * (walking ? 2 : 1), v = X + Y, e = 1e-4;
  if (Math.abs(u) <= Math.abs(v) + e && v > 0) return 0;
  if (Math.abs(u) < Math.abs(v) - e && v < 0) return 3;
  return u < 0 ? 1 : 2;
}

/** The heading that looks at the viewer. */
export function toViewer(yaw: number): [number, number] {
  const [c, s] = camera(yaw), q = Math.SQRT1_2;
  return [(c + s) * q, (c - s) * q];
}

/** The shift of the island (world tiles) that brings `p` to (dx, dy) art pixels from the middle of the screen. */
export function panFor(p: Vec3, yaw: number, dx: number, dy: number, o: Origin): [number, number] {
  const cam = camera(yaw), q = project(p, cam, o);
  const a = (q[0] - o[2] - dx) / 24, b = (q[1] - o[3] - AXIS - dy) / 12, X = (a + b) / 2, Y = (b - a) / 2;
  return [X * cam[0] + Y * cam[1], -X * cam[1] + Y * cam[0]];
}

/** How much of the height a large window has to have room for: what is left out is the end of the rock below (the town itself stands lower, lowerBy). */
const ROCK_SEEN = 0.82;
/**
 * The steps the island starts with in a window of `w` x `h`, in whole numbers, so that pixels stay square. `reach`: left, right, top and bottom from each side.
 * `whole`: with room to spare all round. `near`: one that fills a large window, where `whole` would be a small island in a wide sky.
 */
export function startSteps(reach: readonly (readonly [number, number, number, number])[], w: number, h: number): { whole: number; near: number } {
  const most = (of: (e: readonly [number, number, number, number]) => number): number => Math.max(...reach.map(of));
  const iw = 2 * most((e) => Math.max(e[1], -e[0])), ih = 2 * most((e) => Math.max(e[3] - AXIS, AXIS - e[2]));
  const whole = Math.max(1, Math.floor(Math.min((w * 1.02) / iw, h / (ih * 1.02))));
  return { whole, near: Math.max(whole, Math.floor(Math.min(w / (iw * 1.08), h / (most((e) => e[3] - e[2]) * ROCK_SEEN)))) };
}

export const viewOf = (yaw: number): number => ((Math.round(yaw / STEP) % VIEWS) + VIEWS) % VIEWS;

/** The town is shown from two sides only: flat, with every door in front, and diagonal, as it opens. The others show its back,
 *  so no turn may leave the space between these two. */
export const FLAT = -STEP, DIAGONAL = 0;
export const yawFor = (view: 'flat' | 'diagonal'): number => (view === 'flat' ? FLAT : DIAGONAL);
export const inView = (yaw: number): number => clamp(yaw, FLAT, DIAGONAL);
/** The nearer of the two. */
export const nearest = (yaw: number): number => (yaw < (FLAT + DIAGONAL) / 2 ? FLAT : DIAGONAL);

/** Over the last degrees before either end a drag gives way less and less, so it ends softly and never beyond. */
const SOFT = 12;
export function dragged(from: number, by: number): number {
  const end = by > 0 ? DIAGONAL : FLAT, room = Math.abs(end - from), soft = Math.min(room, SOFT), late = Math.abs(by) - (room - soft);
  if (late <= 0) return from + by;
  return soft ? end - Math.sign(by) * soft * Math.exp(-late / soft) : end;
}

/** even curve from rest to rest, with the speed it had at the start */
export function ease(f: number): number {
  f = clamp(f, 0, 1);
  return f * f * (3 - 2 * f);
}
