/**
 * What moves on the Portal (T845). Its spiral, stars and light tube are cubes that only change their colour: each has a row and
 * a column of one table, and the column goes round. The small cubes and the crystal over it are pictures, drawn like figures.
 * Eight steps a second, the beat of the water, so a resting town draws no picture more for it. Everything comes round after 80 steps.
 */
import { project, type Cam, type Origin } from './camera';
import type { Cloud } from './cloud';
import type { Vec3 } from './math';
import data from './portal.json';

export const PORTAL_MODEL = 'gate';
/** Its screen, bulbs and buttons change by the same table, in the rows below the Portal's. */
export const ARCADE_MODEL = 'arcade';
/** steps until it is as it was, and the width of the table */
export const STEPS = data.steps;
/** side of one part's cell in its picture */
export const PART = data.cell;
/** A part's picture has one line per part, and below those as many for what shines of it at night. */
export const LIT_BELOW = data.parts.length * PART;
/** Marks of a cube, beside the ones in cloud.ts: its colour comes from the table; it shines at night; its colour is its own, not one of the island's. */
export const MOVES = 16, SHINES = 32, OWN = 64;
/** The island has no indigo: so much blue (math.ts lab, packed) or more would turn into the slate of its roofs. */
const INDIGO = (0.25 - 0.045) * 510;

export const stepAt = (seconds: number): number => Math.floor(seconds * data.perSecond) % STEPS;

/** `marks`: per cube its row (and 128: shines), then per cube its column; without a row, 1 there: its colour is its own. */
export function mark({ n, N, C, V }: Cloud, marks: Uint8Array): void {
  for (let i = 0; i < n; i++) {
    const o = i * 4, row = marks[i] & 127;
    if (marks[i] > 127) N[o + 3] |= SHINES;
    if (!row) { if (C[o + 2] < INDIGO || marks[n + i]) N[o + 3] |= OWN; continue; }
    N[o + 3] |= MOVES;
    C[o] = row; C[o + 1] = marks[n + i]; C[o + 2] = 0;
    V[o] = V[o + 1] = V[o + 2] = 0;
  }
}

/** One of the parts: its corner in the picture, its cell, and how far away its middle and its front are. */
export interface Bit { at: Vec3; x: number; y: number; u: number; v: number; depth: number; front: number; /** as if it stood on the ground, for what is drawn first */ order: number }

export function bitsAt([X, Y, Z]: Vec3, view: number, step: number, cam: Cam, origin: Origin): Bit[] {
  return data.parts.map((p, i) => {
    const at: Vec3 = [X + p.at[0], Y + p.at[1], Z + p.at[2]], q = project(at, cam, origin);
    return {
      at, x: Math.floor(q[0]) - PART / 2, y: Math.floor(q[1]) - PART / 2 - p.up[step], u: view * PART, v: i * PART,
      depth: q[2], front: q[2] - p.near, order: project([at[0], at[1], Z], cam, origin)[2],
    };
  });
}
