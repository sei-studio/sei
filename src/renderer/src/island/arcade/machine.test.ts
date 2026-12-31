/** The machine of the Arcade (T904): there is room for every game at every size, and what is drawn is where the buttons are. */
import { describe, expect, it } from 'vitest';
import { button, glow, layout, paint, type Picture, type Rect } from './machine';

const plain = (r: number, g: number, b: number, w = 560, h = 134): Picture => ({ w, h, d: new Uint8ClampedArray(w * h * 4).map((_, i) => [r, g, b, 255][i % 4]) });
const inside = (a: Rect, W: number, H: number): boolean => a.x >= 0 && a.y >= 0 && a.x + a.w <= W && a.y + a.h <= H;
const apart = (a: Rect, b: Rect): boolean => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

describe('the machine', () => {
  it.each([[1000, 496], [1000, 936], [1440, 836], [1920, 1016], [2560, 1376]])('has a place for 2 to 10 games at %i x %i', (W, H) => {
    for (let n = 2; n <= 10; n++) {
      const m = layout(W, H, n), all = [...m.buttons, m.play, m.screen];
      expect(m.buttons).toHaveLength(n);
      for (const r of all) expect(inside(r, m.w * m.k, m.h * m.k)).toBe(true);
      for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) expect(apart(a, b)).toBe(true);
      // Room for two lines of 21 px, and for a word on Play.
      expect(Math.min(...m.buttons.map((b) => b.h))).toBeGreaterThanOrEqual(56);
      expect(Math.min(...m.buttons.map((b) => b.w))).toBeGreaterThanOrEqual(80);
      expect(m.play.w).toBeGreaterThanOrEqual(100);
    }
  });
  it('shows the chosen game on its screen and lights its button only', () => {
    const m = layout(1000, 496, 3), games = [plain(200, 0, 0), plain(0, 200, 0), plain(0, 0, 200)];
    const still = paint(m, games, 1, games), S = m.art.screen;
    const at = (d: Uint8ClampedArray, x: number, y: number): number[] => [...d.slice((Math.round(y) * m.w + Math.round(x)) * 4, (Math.round(y) * m.w + Math.round(x)) * 4 + 3)];
    const [r, g, b] = at(still, S.x + S.w / 2, S.y + S.h * 0.9);
    expect([r, g > 150, b]).toEqual([0, true, 0]);
    const edges = m.art.buttons.map((q) => at(still, q.x, q.y + q.h / 2).join());
    expect(edges[0] === edges[1]).toBe(false);
    // The mouse makes one button lighter and touches nothing else.
    const over = still.slice(), q = m.art.buttons[0], c = [q.x + q.w / 2, q.y + q.h / 2] as const;
    button(m, over, 0, games[0], 'over');
    expect(at(over, ...c)[0]).toBeGreaterThan(at(still, ...c)[0]);
    expect(at(over, S.x + 9, S.y + 9)).toEqual(at(still, S.x + 9, S.y + 9));
  });
  it('moves its lights, and not with reduced motion', () => {
    const m = layout(1000, 496, 3), p = [plain(90, 90, 90), plain(90, 90, 90), plain(90, 90, 90)], still = paint(m, p, 0, p);
    const lit = (step: number, calm: boolean): string => { const to = still.slice(); glow(m, still, to, step, 0, calm); return String(to.reduce((s, v, i) => (s * 31 + v * (i % 7)) % 1e9, 0)); };
    expect(lit(0, false)).not.toBe(lit(8, false));
    expect(lit(0, true)).toBe(lit(8, true));
  });
});
