/** The light round the usage button (T904): who has one, and how high it goes. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { glows, H, paintGlow, W } from './usageGlow';

vi.mock('../lib/ipcClient', () => ({ sei: {} }));

const paint = (plan: 'free' | 'quest' | 'party', cells: number, t: number | null = null): Uint8ClampedArray => {
  const d = new Uint8ClampedArray(W * H * 4);
  paintGlow(d, plan, cells, t);
  return d;
};
/** How many dots over the button's corner the light starts. */
const height = (d: Uint8ClampedArray): number => {
  for (let i = 3; i < d.length; i += 4) if (d[i]) return 84 - 22 - Math.floor(i / 4 / W);
  return 0;
};

describe('usage glow', () => {
  it('free, almost out, empty and unknown have none', () => {
    expect([glows('free', 12), glows('quest', 2), glows('party', 0), glows('party', null), glows('quest', 3)]).toEqual([false, false, false, false, true]);
    expect(paint('free', 12).some((v) => v > 0) || paint('party', 2).some((v) => v > 0)).toBe(false);
  });
  it('Party goes higher than Quest, and both get lower with what is left', () => {
    const [q, p] = [height(paint('quest', 12)), height(paint('party', 12))];
    expect(q).toBeGreaterThan(8);
    expect(p).toBeGreaterThan(q + 10);
    expect(height(paint('party', 4))).toBeLessThan(p);
  });
  it('breathes in a loop: the end meets the start', () => {
    expect(paint('quest', 12, 0.25)).not.toEqual(paint('quest', 12, 0.75));
    expect(paint('quest', 4, 1)).toEqual(paint('quest', 4, 0));
  });
  it('an almost empty star is grey: its colour sits on the icon, where the blue of every icon of the town would win', () => {
    const css = readFileSync(new URL('./Island.module.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.town svg,[^{]*\{[^}]*color: var\(--isl-blue\)/);
    expect(css).toMatch(/\.town \.lowStar > svg \{\s*color: #5b6c93;/);
  });
});
