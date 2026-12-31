/** The Portal's own pictures and numbers (T845): what only shows as a wrong colour when a file is swapped. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { camera } from './camera';
import { cloudOf } from './cloud';
import { itemOf, MODELS } from './layout';
import { ARCADE_MODEL, bitsAt, LIT_BELOW, mark, MOVES, OWN, PART, PORTAL_MODEL, SHINES, stepAt, STEPS } from './portal';

const file = (n: string): Uint8Array => { const b = fs.readFileSync(path.join(__dirname, 'assets', n)); return new Uint8Array(b[0] === 31 ? zlib.gunzipSync(b) : b); };
/** Width and height from the head of a png. */
const size = (n: string): number[] => { const b = Buffer.from(file(n)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const plain = cloudOf(file(`models/${PORTAL_MODEL}.bin`)), marks = file('portal/marks.bin'), cloud = cloudOf(file(`models/${PORTAL_MODEL}.bin`));
mark(cloud, marks);

describe('what changes its colour', () => {
  const [w, h] = size('portal/colours.png');
  it('has a line and a column of the table for each cube that moves, and all of those shine', () => {
    expect(marks.length).toBe(cloud.n * 2);
    expect(w).toBe(STEPS);
    let moves = 0, shines = 0;
    for (let i = 0; i < cloud.n; i++) {
      const f = cloud.N[i * 4 + 3], o = i * 4;
      if (f & SHINES) shines++;
      if (!(f & MOVES)) { expect([...cloud.C.slice(o, o + 4)]).toEqual([...plain.C.slice(o, o + 4)]); continue; }
      moves++;
      expect(f & SHINES).toBe(SHINES);
      expect(cloud.C[o]).toBeGreaterThan(0); expect(cloud.C[o]).toBeLessThan(h);
      expect(cloud.C[o + 1]).toBeLessThan(STEPS);
      expect([...cloud.V.slice(o, o + 3)]).toEqual([0, 0, 0]); // light and shade would change the place in the table
    }
    expect(moves).toBeGreaterThan(5000);
    expect(shines).toBeGreaterThan(moves);
  });
  it('leaves the marks of the model as they are', () => {
    const all = MOVES | SHINES | OWN;
    for (let i = 3; i < cloud.N.length; i += 4) { expect(plain.N[i] & all).toBe(0); expect(cloud.N[i] & ~all).toBe(plain.N[i]); }
  });
  it('the metal keeps its indigo, stone and moss are the island\'s', () => {
    const own = Array.from({ length: cloud.n }, (_, i) => (cloud.N[i * 4 + 3] & OWN) !== 0), part = own.filter(Boolean).length / cloud.n;
    expect(part).toBeGreaterThan(0.1);
    expect(part).toBeLessThan(0.6);
  });
});

it('the Arcade has rows of its own in the same table, and what keeps its colour is not moved', () => {
  const own = file('arcade/marks.bin'), c = cloudOf(file(`models/${ARCADE_MODEL}.bin`)), h = size('portal/colours.png')[1];
  expect(own.length).toBe(c.n * 2);
  mark(c, own);
  const rows = (m: Uint8Array): Set<number> => new Set([...m.slice(0, m.length / 2)].map((v) => v & 127).filter(Boolean)), gate = rows(marks), here = rows(own);
  expect(here.size).toBeGreaterThan(20);
  expect(Math.min(...here)).toBeGreaterThan(Math.max(...gate));
  expect(Math.max(...here)).toBeLessThan(h);
  let kept = 0;
  for (let i = 0; i < c.n; i++) {
    const f = c.N[i * 4 + 3];
    if (own[i] & 127) { expect(f & (MOVES | SHINES)).toBe(MOVES | SHINES); expect(c.C[i * 4 + 1]).toBeLessThan(STEPS); } else { expect(f & MOVES).toBe(0); if (f & OWN) kept++; }
  }
  expect(kept / c.n).toBeGreaterThan(0.1);
});

describe('the parts over it', () => {
  const at = itemOf('portal').at, bits = (view: number, step: number) => bitsAt(at, view, step, camera(view * 45), [at[0], at[1], 0, 0]);
  it('their picture has a cell for each side, and what shines below', () => { expect(size('portal/parts.png')).toEqual([8 * PART, 2 * LIT_BELOW]); });
  it('go up and down by one pixel, never by two at once, and come round', () => {
    for (let i = 0; i < 6; i++) {
      const y = Array.from({ length: STEPS + 1 }, (_, s) => bits(0, s % STEPS)[i].y);
      expect(Math.max(...y) - Math.min(...y)).toBe(2);
      for (let s = 1; s <= STEPS; s++) expect(Math.abs(y[s] - y[s - 1])).toBeLessThanOrEqual(1);
    }
  });
  it('move eight times a second', () => {
    expect([0, 0.12, 0.13, 1, 10, 10.13].map(stepAt)).toEqual([0, 0, 1, 8, 0, 1]);
  });
  it('are within the Portal, and in the turn they go evenly', () => {
    const [a, b] = MODELS[PORTAL_MODEL].box;
    for (const q of bits(0, 0)) for (let i = 0; i < 3; i++) { expect(q.at[i] - at[i]).toBeGreaterThan(a[i]); expect(q.at[i] - at[i]).toBeLessThan(b[i]); }
    let was = bits(7, 0);
    for (let yaw = -45; yaw <= 0; yaw += 0.5) {
      const now = bitsAt(at, yaw < -22.5 ? 7 : 0, 0, camera(yaw), [at[0], at[1], 0, 0]);
      now.forEach((q, i) => expect(Math.hypot(q.x - was[i].x, q.y - was[i].y)).toBeLessThan(3));
      was = now;
    }
  });
});
