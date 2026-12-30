/**
 * Where the fifteen places of the art kit lie on each of the six houses (T845), in tiles from the plot's corner. Doors look towards +y;
 * the first view sees +y on its left and +x on its right. Heights and depths are felt for on the house itself (body.ts), so here is only
 * from which side, and how big things are made for a house of this size.
 */
import type { Slot } from '../../../../../shared/grow/parts';
import type { Vec3 } from '../math';
import type { Cube, Take } from './body';

/** On a wall or roof: felt for from outside, from the side `deg` (0 is +y, 90 is +x), towards `at`. */
export interface Side { deg: number; at: Vec3; s: number; tall?: number }
/** From above, or on the ground of the plot. */
export interface Spot { x: number; y: number; s: number; deg?: number }
/** Something the painting has that has to go when `slot` gets another thing. */
export interface Cut { slots: readonly Slot[]; take: Take; /** what fills the hole, each where the ones before left it open: the roof or wall as it is `spin` degrees round the middle, this far along, or on the other side. The ground closes by itself. */ from?: readonly ({ spin: number } | { by: number } | 'mirror')[]; of?: 'roof' | 'wall' | 'soil'; /** where the hole is */ hole?: Take }
export type Box = readonly [number, number, number, number, number, number];
export interface HomeFit {
  tiles: number;
  /** Middle of the house itself. */
  mid: [number, number];
  roof_top: Spot; chimney: Spot;
  roof_face: Side; door_top: Side; door: Side; wall: Side; window: Side;
  garden_left: Spot; garden_right: Spot; bed_left: Spot; bed_right: Spot; gate: Spot;
  /** Height the ring under the roof is felt for, or the line itself where there is no ring. */
  roof_edge: { z: number; s?: number } | { line: Vec3[] };
  /**
   * The doors and windows of the painting, x, y and z from and to. Nothing hangs over one (grow.test.ts looks from both sides). Only a new
   * door comes in place of `door` and a new window in place of `window`, and then the old one is gone.
   */
  open: Record<string, Box>;
  /** Its wall is one colour all round, so any of it can close a hole. */
  plain?: true;
  region: (c: Cube) => 'roof' | 'wall' | 'door' | 'ground' | 'soil' | null;
  cuts: readonly Cut[];
}

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, more: Take = () => true): Take => (c) => c.x >= x0 && c.x <= x1 && c.y >= y0 && c.y <= y1 && c.z >= z0 && c.z <= z1 && more(c);
const green: Take = (c) => c.a < -0.025;
const grey: Take = (c) => c.b < 0.022 && Math.abs(c.a) < 0.04;
const away = (x: number, y: number, r: number): Take => (c) => Math.hypot(c.x - x, c.y - y) > r;
const both = (...t: Take[]): Take => (c) => t.every((f) => f(c));
const teal: Take = (c) => c.a < -0.01 && c.b < 0.01;

export const HOMES: Record<string, HomeFit> = {
  home: {
    tiles: 2, mid: [0.99, 0.95],
    roof_top: { x: 0.99, y: 0.93, s: 0.95 }, chimney: { x: 1.5, y: 0.6, s: 0.85, deg: 60 },
    roof_face: { deg: 40, at: [0.99, 0.95, 1.72], s: 0.95 }, door: { deg: 0, at: [1.07, 1, 0.72], s: 1, tall: 1.2 }, door_top: { deg: 0, at: [1.07, 1, 1.12], s: 0.75 },
    wall: { deg: 45, at: [0.99, 0.95, 0.75], s: 0.8 }, window: { deg: 90, at: [1, 0.96, 0.86], s: 1 },
    garden_left: { x: 0.24, y: 1.62, s: 0.85 }, garden_right: { x: 1.76, y: 0.24, s: 0.85, deg: 90 }, bed_left: { x: 0.62, y: 1.8, s: 0.8 }, bed_right: { x: 1.8, y: 0.8, s: 0.8, deg: 90 }, gate: { x: 1.72, y: 1.72, s: 0.95, deg: 20 },
    roof_edge: { z: 1.47 },
    open: { door: [0.8, 1.4, 1.5, 2, 0.17, 0.98], window: [1.55, 1.9, 0.7, 1.2, 0.6, 1.12] }, plain: true,
    region: (c) => { const r = Math.hypot(c.x - 0.99, c.y - 0.95); return c.z > 1.3 ? (c.L < 0.62 && c.a > 0 && c.b > 0.02 ? 'roof' : null) : c.z > 0.12 && r < 0.86 ? (teal(c) && c.y > 1.4 ? 'door' : c.b > 0.05 && c.L > 0.45 ? 'wall' : null) : c.z < 0.16 && green(c) ? 'ground' : null; },
    cuts: [
      { slots: ['roof_top'], take: box(0.2, 1.8, 0.6, 1.2, 1.95, 4, (c) => green(c) || (c.z > 2.16 && Math.hypot(c.x - 1.5, c.y - 0.6) > 0.26)) },
      { slots: ['chimney'], take: box(1.2, 2, 0.2, 0.95, 1.45, 4, grey), from: [{ spin: 90 }, { spin: 150 }, { spin: 210 }], of: 'roof', hole: box(1.2, 2, 0.2, 0.95, 1.45, 2.05) },
      { slots: ['roof_face'], take: box(0.85, 1.75, 1.15, 2, 1.4, 2.05, (c) => c.L > 0.58 || c.L < 0.36), from: [{ spin: 120 }, { spin: 180 }, { spin: 240 }, { spin: 200 }], of: 'roof', hole: box(0.8, 1.8, 0.95, 2, 1.4, 2.1) },
      { slots: ['gate'], take: box(1.2, 1.98, 1.2, 1.97, 0.12, 1.1, (c) => Math.hypot(c.x - 0.99, c.y - 0.95) > 0.8 || c.a > 0.085 || c.L < 0.42), from: [{ spin: 90 }, { spin: 180 }, { spin: 220 }], of: 'wall', hole: box(1.2, 1.98, 1.2, 1.97, 0.12, 1.1) },
      { slots: ['garden_left', 'bed_left'], take: both(box(0.03, 0.72, 1.2, 1.97, 0.12, 0.9), away(0.99, 0.95, 0.83)), from: [{ spin: 180 }, { spin: 220 }], of: 'wall', hole: box(0.2, 0.72, 1.2, 1.7, 0.1, 1) },
    ],
  },
  pot: {
    tiles: 2.54, mid: [1.6, 1.5],
    roof_top: { x: 1.6, y: 1.5, s: 1.05 }, chimney: { x: 2.2, y: 1.1, s: 0.9, deg: 60 },
    roof_face: { deg: 12, at: [1.6, 1.5, 1.82], s: 0.78 }, door: { deg: 0, at: [1.36, 1.5, 0.4], s: 1.5 }, door_top: { deg: 0, at: [1.46, 1.5, 1.3], s: 0.82 },
    wall: { deg: 0, at: [2.0, 1.5, 1.05], s: 0.85 }, window: { deg: 50, at: [1.6, 1.5, 1.48], s: 1.05 },
    garden_left: { x: 0.35, y: 1.6, s: 1 }, garden_right: { x: 2.25, y: 0.28, s: 0.95, deg: 90 }, bed_left: { x: 0.86, y: 2.42, s: 0.85 }, bed_right: { x: 2.3, y: 2.3, s: 0.9, deg: 45 }, gate: { x: 0.45, y: 2.25, s: 1.05 },
    roof_edge: { z: 2.08 },
    open: { door: [0.8, 1.94, 2.2, 2.7, 0.17, 1.2], window: [2.05, 2.5, 1.8, 2.3, 1.22, 1.74], left: [0.82, 1.2, 1.9, 2.4, 1.25, 1.72] }, plain: true,
    region: (c) => { const r = Math.hypot(c.x - 1.6, c.y - 1.5); return c.b > 0.015 && c.a > -0.012 && r < 1.2 && c.z > 0.12 && c.L > 0.36 && !(c.L > 0.86 && c.b > 0.07) ? (c.z > 1.9 ? (r > 0.44 ? 'roof' : c.z < 2.33 ? 'soil' : null) : c.y > 2.3 && Math.abs(c.x - 1.36) < 0.5 && c.L < 0.6 ? 'door' : c.x > 2.2 && Math.abs(c.y - 1.27) < 0.4 && c.z > 0.85 && c.z < 1.5 && c.a < 0.06 ? null : 'wall') : c.z < 0.16 && green(c) ? 'ground' : null; },
    cuts: [
      { slots: ['roof_top'], take: box(0.4, 2.9, 0.7, 2.3, 2.1, 5, (c) => c.z > 2.34 || (green(c) && Math.hypot(c.x - 1.6, c.y - 1.5) < 0.62)), from: [{ by: 0.2 }, { by: -0.2 }, { spin: 90 }], of: 'soil', hole: box(1.3, 1.9, 1.2, 1.8, 2, 2.35) },
      { slots: ['gate'], take: box(0.03, 0.72, 1.75, 2.5, 0.14, 1.1, away(1.6, 1.5, 1.0)), from: [{ spin: 90 }, { spin: 130 }, { spin: 180 }], of: 'wall', hole: box(0.4, 1.0, 1.6, 2.5, 0.1, 1.1) },
      { slots: ['bed_right'], take: box(1.75, 2.54, 1.7, 2.54, 0.14, 0.9, away(1.6, 1.5, 0.98)), from: [{ spin: 180 }, { spin: 220 }, { spin: 150 }, { spin: 250 }], of: 'wall', hole: box(1.75, 2.7, 1.5, 2.6, 0.1, 1.0) },
      { slots: ['garden_right'], take: box(1.6, 2.8, 0, 0.75, 0.14, 1.2, away(1.6, 1.5, 1.0)), from: [{ spin: 90 }, { spin: 60 }, { spin: 130 }], of: 'wall', hole: box(1.5, 2.8, 0.3, 1.1, 0.1, 1.2) },
    ],
  },
  penguin: {
    tiles: 2, mid: [1.05, 0.95],
    roof_top: { x: 1.1, y: 0.95, s: 0.9 }, chimney: { x: 0.62, y: 0.75, s: 0.8, deg: 0 },
    roof_face: { deg: 45, at: [1.05, 0.9, 2.3], s: 0.85 }, door: { deg: 0, at: [1.31, 1, 0.6], s: 0.85 }, door_top: { deg: 0, at: [1.31, 1, 0.85], s: 0.65 },
    wall: { deg: 0, at: [0.62, 1, 0.8], s: 0.7 }, window: { deg: 90, at: [1.05, 0.85, 0.95], s: 0.85 },
    garden_left: { x: 0.24, y: 1.6, s: 0.8 }, garden_right: { x: 1.84, y: 1.3, s: 0.8, deg: 90 }, bed_left: { x: 0.62, y: 1.82, s: 0.75 }, bed_right: { x: 1.8, y: 0.85, s: 0.75, deg: 90 }, gate: { x: 1.76, y: 1.76, s: 0.85, deg: 20 },
    roof_edge: { z: 1.95 },
    open: { door: [1.1, 1.52, 1.5, 1.9, 0.25, 0.78], left: [0.85, 1.12, 1.5, 1.7, 1.3, 1.6], right: [1.43, 1.64, 1.35, 1.7, 1.33, 1.6] },
    region: (c) => (c.z > 1.45 && c.a > 0.06 && c.b < 0.05 ? 'roof' : c.z > 0.25 && c.z < 1.7 && c.b < -0.012 && c.L < 0.62 && Math.hypot(c.x - 1.05, c.y - 0.9) < 0.98 ? 'wall' : c.z > 0.1 && c.z < 0.75 && c.y > 1.5 && Math.abs(c.x - 1.31) < 0.24 && c.b > 0.03 && c.L < 0.55 ? 'door' : null),
    cuts: [
      { slots: ['garden_left', 'bed_left'], take: box(-0.05, 0.7, 1.3, 2.05, 0.3, 1.6, away(1.05, 0.9, 0.86)) },
      { slots: ['gate'], take: box(1.35, 2.1, 1.35, 2.1, 0.22, 0.8, away(1.05, 0.9, 0.92)) },
    ],
  },
  'stone-cottage': {
    tiles: 2.72, mid: [1.14, 0.93],
    roof_top: { x: 0.8, y: 0.88, s: 1 }, chimney: { x: 1.68, y: 0.56, s: 1.15, deg: 0 },
    roof_face: { deg: 0, at: [1.0, 1, 2.45], s: 1.1 }, door: { deg: 0, at: [0.85, 1, 0.4], s: 1.35, tall: 1.12 }, door_top: { deg: 0, at: [0.85, 1, 1.26], s: 1.1 },
    wall: { deg: 0, at: [1.28, 1, 1.05], s: 0.85 }, window: { deg: 0, at: [1.68, 1, 0.92], s: 1 },
    garden_left: { x: 0.28, y: 2.35, s: 1 }, garden_right: { x: 2.48, y: 0.35, s: 0.95, deg: 90 }, bed_left: { x: 1.75, y: 2.12, s: 1 }, bed_right: { x: 2.45, y: 1.75, s: 1, deg: 45 }, gate: { x: 1.5, y: 2.45, s: 1.05, deg: 0 },
    roof_edge: { z: 1.66, s: 1.1 },
    open: { door: [0.58, 1.12, 1.6, 2, 0.17, 1.1], window: [1.46, 1.9, 1.7, 1.95, 0.66, 1.18], side: [2.1, 2.45, 0.62, 1.22, 0.7, 1.25], gable: [2.1, 2.4, 0.7, 1.15, 1.9, 2.45] },
    region: (c) => (!green(c) && c.b < 0.04 && c.z > 1.62 && (c.z > 3.42 - Math.abs(c.y - 0.95) * 1.6 - 0.28 || c.x > 2.24 || c.x < 0.04) && !(c.z > 2.7 && c.b > 0.012 && c.x > 1.36 && c.y < 0.88) ? 'roof' : c.z > 0.14 && c.z < 3.2 && c.x < 2.25 && c.y < 1.85 ? (c.y > 1.6 && Math.abs(c.x - 0.85) < 0.26 && c.z < 0.95 && c.b > 0.06 && c.L < 0.68 ? 'door' : c.L > 0.42 && c.b < 0.06 && c.a > -0.02 && c.a < 0.05 && !(c.b < -0.02 && c.z > 1.9) ? 'wall' : null) : c.z < 0.16 && green(c) ? 'ground' : null),
    cuts: [
      { slots: ['chimney'], take: box(1.38, 2.0, 0.25, 0.86, 2.7, 5, (c) => c.b > -0.005 || c.z > 3.5), from: [{ by: -0.66 }, { by: -0.9 }], of: 'roof', hole: box(1.36, 2.02, 0.22, 0.88, 2.4, 3.6) },
      { slots: ['garden_left'], take: box(-0.1, 0.62, 1.9, 2.7, 0.14, 1), from: [{ by: 0.6 }], of: 'wall', hole: box(0, 0.62, 1.6, 1.95, 0.1, 1) },
    ],
  },
  'timber-house': {
    tiles: 2, mid: [1, 0.95],
    roof_top: { x: 1, y: 0.95, s: 0.85 }, chimney: { x: 1.22, y: 0.42, s: 0.8, deg: 90 },
    roof_face: { deg: 90, at: [1, 1.0, 2.1], s: 0.85 }, door: { deg: 0, at: [1.0, 1, 0.3], s: 0.92 }, door_top: { deg: 0, at: [1.0, 1, 0.9], s: 0.66 },
    wall: { deg: 0, at: [0.6, 1, 0.45], s: 0.62 }, window: { deg: 90, at: [1, 0.91, 1.07], s: 0.9 },
    garden_left: { x: 0.2, y: 1.82, s: 0.8 }, garden_right: { x: 1.84, y: 0.2, s: 0.75, deg: 90 }, bed_left: { x: 0.6, y: 1.86, s: 0.7 }, bed_right: { x: 1.86, y: 1.35, s: 0.7, deg: 90 }, gate: { x: 1.78, y: 1.8, s: 0.9, deg: 20 },
    roof_edge: { line: [[0.26, 1.74, 1], [0.51, 1.74, 1.8], [0.98, 1.74, 3], [1.49, 1.74, 1.8], [1.74, 1.74, 1]] },
    open: { door: [0.78, 1.22, 1.5, 1.75, 0.17, 0.86], window: [1.7, 2, 0.68, 1.12, 0.72, 1.42], gable: [0.75, 1.25, 1.45, 1.75, 1.15, 1.75] },
    region: (c) => (c.z > 0.14 && c.a > 0.035 && c.b > 0.03 && c.L > 0.42 && c.y < 1.8 ? 'roof' : c.y > 1.5 && c.z < 0.85 && c.z > 0.1 && Math.abs(c.x - 1) < 0.24 && teal(c) ? 'door' : c.z > 0.14 && c.L > 0.6 && c.b > 0.02 && c.b < 0.085 && c.a < 0.03 && c.a > -0.012 ? 'wall' : c.z < 0.16 && green(c) ? 'ground' : null),
    cuts: [
      { slots: ['garden_left', 'bed_left'], take: box(0.02, 0.76, 1.62, 1.98, 0.14, 0.62), from: ['mirror', { by: 0.14 }, { by: -0.14 }, { by: 0.28 }, { by: -0.28 }], of: 'wall', hole: box(0.02, 0.76, 1.5, 1.98, 0.1, 0.7) },
      { slots: ['gate', 'bed_right'], take: box(1.4, 1.99, 1.3, 1.98, 0.14, 0.62, green), from: ['mirror'], of: 'roof', hole: box(1.4, 1.99, 1.2, 1.98, 0.1, 0.7) },
      { slots: ['gate', 'bed_right'], take: () => false, from: [{ by: 0.14 }, { by: -0.14 }, { by: 0.28 }], of: 'wall', hole: box(1.2, 1.99, 1.3, 1.98, 0.1, 0.7) },
      { slots: ['chimney'], take: box(1.05, 1.6, 0.1, 0.75, 1.9, 3.2, grey), from: ['mirror'], of: 'roof', hole: box(1.05, 1.6, 0.1, 0.75, 1.85, 2.9) },
    ],
  },
  sui: {
    tiles: 3, mid: [1.55, 1.35],
    roof_top: { x: 1.5, y: 1.3, s: 1 }, chimney: { x: 0.95, y: 1.0, s: 1.1, deg: 0 },
    roof_face: { deg: 30, at: [1.6, 1.35, 4.5], s: 1 }, door: { deg: 0, at: [1.85, 1.4, 0.5], s: 1.75, tall: 1.28 }, door_top: { deg: 0, at: [1.85, 1.4, 1.84], s: 1.25 },
    wall: { deg: 0, at: [1.22, 1.4, 1.25], s: 1.1 }, window: { deg: 90, at: [1.5, 1.35, 1.3], s: 1.1 },
    garden_left: { x: 0.4, y: 2.62, s: 1.05 }, garden_right: { x: 2.78, y: 2.1, s: 0.9, deg: 90 }, bed_left: { x: 1.15, y: 2.72, s: 1.05 }, bed_right: { x: 2.35, y: 2.75, s: 1, deg: 0 }, gate: { x: 2.72, y: 2.72, s: 1.1, deg: 20 },
    roof_edge: { z: 2.42, s: 1.2 },
    open: { door: [1.4, 2.3, 2.15, 2.7, 0.17, 1.72], round: [1.58, 2.26, 2.1, 2.7, 3.08, 3.9] },
    region: (c) => (c.b < -0.018 && c.L < (c.y > 2.2 && Math.abs(c.x - 1.85) < 0.36 && c.z < 1.4 ? 0.72 : 0.6) && c.z > 0.14 ? (c.z > 2.35 ? 'roof' : c.y > 1.4 && Math.abs(c.x - 1.85) < 0.36 && c.z < 1.4 ? 'door' : 'wall') : c.z < 0.16 && green(c) ? 'ground' : null),
    cuts: [
      { slots: ['garden_left'], take: both(box(0.05, 0.75, 2.3, 2.97, 0.12, 1.75), away(1.55, 1.35, 1.24)), from: [{ spin: -8 }, { spin: 8 }, { spin: -16 }, { spin: 16 }, { spin: 25 }, { spin: -25 }], of: 'wall', hole: box(0.3, 1.05, 1.9, 2.7, 0.12, 1.4) },
    ],
  },
};
