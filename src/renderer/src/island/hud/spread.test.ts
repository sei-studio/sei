import { describe, expect, it } from 'vitest';
import type { Point, Rect, Size } from '../follow';
import { spread, type Label } from './spread';

const rect = (p: Point, s: Size): Rect => ({ left: p.x, top: p.y, right: p.x + s.w, bottom: p.y + s.h });
const meet = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe('the labels of the town', () => {
  const town = { w: 1000, h: 560 };
  it('one alone stands over its place', () => {
    expect(spread(town, [{ w: 100, h: 40, at: { x: 500, y: 300 } }], [])).toEqual([{ x: 450, y: 244 }]);
  });
  it('never lie on each other, on the buttons or outside the window', () => {
    let n = 7;
    const rnd = (most: number): number => ((n = (n * 16807) % 2147483647), n % most);
    const taken = [{ left: 24, top: 24, right: 300, bottom: 92 }, { left: 700, top: 440, right: 976, bottom: 536 }];
    for (let run = 0; run < 60; run++) {
      const labels: Label[] = Array.from({ length: 13 }, () => ({ w: 90 + rnd(170), h: 39, at: { x: rnd(1000), y: rnd(560) } }));
      const all = spread(town, labels, taken).map((p, i) => rect(p, labels[i]));
      for (const [i, a] of all.entries()) {
        expect(a.left >= 24 && a.top >= 24 && a.right <= 976 && a.bottom <= 536).toBe(true);
        for (const b of [...all.slice(i + 1), ...taken]) expect(meet(a, b)).toBe(false);
      }
    }
  });
});
