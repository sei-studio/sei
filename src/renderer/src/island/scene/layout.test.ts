/** Is every building in the window, from both sides (T845)? */
import { describe, expect, it } from 'vitest';
import { AXIS, camera, DIAGONAL, FLAT, project } from './camera';
import { ITEMS, itemOf, lowerBy, PIVOT } from './layout';

describe('a town in a small window', () => {
  const top = (yaw: number, h: number): number => { const i = itemOf('arcade'); return project([...i.mid, i.top], camera(yaw), [...PIVOT, 0, 0])[1] - AXIS + h / 2 + lowerBy(ITEMS, yaw, h); };
  it('stands as always where all of it fits', () => {
    for (const yaw of [FLAT, DIAGONAL]) for (const h of [866, 1046]) expect(lowerBy(ITEMS, yaw, h)).toBe(0);
    expect(lowerBy(ITEMS, DIAGONAL, 686)).toBe(0);
  });
  it('stands lower when the Arcade would lose its roof', () => {
    expect(lowerBy(ITEMS, FLAT, 686)).toBeGreaterThan(0);
    expect(top(FLAT, 686)).toBeGreaterThan(30);
    expect(top(FLAT, 526)).toBeGreaterThan(0);
  });
  it('turns without a jump', () => {
    for (let yaw = FLAT, was = lowerBy(ITEMS, FLAT, 526); yaw <= DIAGONAL; yaw += 0.5) { const now = lowerBy(ITEMS, yaw, 526); expect(Math.abs(now - was)).toBeLessThan(3); was = now; }
  });
});
