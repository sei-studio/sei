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

export const viewOf = (yaw: number): number => ((Math.round(yaw / STEP) % VIEWS) + VIEWS) % VIEWS;

/** The next side of the wanted kind. Both neighbours are as near; this one swaps the first side with the one that shows all doors, and back. */
export function yawFor(view: 'flat' | 'diagonal', yaw: number): number {
  const n = Math.round(yaw / STEP), odd = Math.abs(n % 2) === 1;
  return ((view === 'flat') === odd ? n : odd ? n + 1 : n - 1) * STEP;
}

/** even curve from rest to rest, with the speed it had at the start */
export function ease(f: number): number {
  f = clamp(f, 0, 1);
  return f * f * (3 - 2 * f);
}
