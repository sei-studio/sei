/** The Portal's tiles (T904): whatever the number of games and the window, the page is full and nothing overlaps. */
import { describe, expect, it } from 'vitest';
import { opening, preview, tiles, type Rect } from './tiles';

const WINDOWS = [[1000, 496], [1440, 836], [1920, 1016], [2560, 1376]] as const;
const COUNTS = [2, 3, 4, 5, 6, 7, 9, 12];
const rows = (l: Rect[]): number[] => [...new Set(l.map((r) => r.y))].map((y) => l.filter((r) => r.y === y).length);

describe('tiles', () => {
  it.each(WINDOWS)('fill %i x %i without a gap', (W, H) => {
    for (const n of COUNTS) {
      const l = tiles(n, W, H);
      expect(l).toHaveLength(n);
      expect(l.reduce((s, r) => s + r.w * r.h, 0)).toBe(W * H);
      for (const [i, a] of l.entries()) for (const b of l.slice(i + 1)) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    }
  });
  it('the longer row is below', () => {
    expect([4, 5, 7, 12].map((n) => rows(tiles(n, 1440, 836)))).toEqual([[2, 2], [2, 3], [3, 4], [4, 4, 4]]);
  });
});

describe('preview', () => {
  it('the picture and the shelf share the page, and every other game is on the shelf', () => {
    for (const [W, H] of WINDOWS) for (const n of COUNTS) {
      const p = preview(n, W, H);
      expect(p.big.h + p.shelf).toBe(H);
      expect(p.big.h).toBeGreaterThan(H / 2);
      expect(p.spots).toHaveLength(n - 1);
      expect(p.spots.reduce((s, r) => s + r.w * r.h, 0)).toBe(W * p.shelf);
    }
  });
  it('the way starts at the tile and ends at the picture', () => {
    const p = preview(4, 1440, 836), from = tiles(4, 1440, 836)[2];
    expect(opening(from, p.big, 0)).toEqual({ big: from, name: 1, shelf: 1, words: 0 });
    expect(opening(from, p.big, 1)).toEqual({ big: p.big, name: 0, shelf: 0, words: 1 });
  });
});
