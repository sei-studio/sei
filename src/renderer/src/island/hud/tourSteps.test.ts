import { describe, expect, it, vi } from 'vitest';
import { TOUR_DONE } from '../../lib/stores/useIslandStore';
import { boxLight, light, stepAfter, STEPS, tourSpot, tourStep } from './tourSteps';

// The store behind it wants the bridge of a window.
vi.mock('../../lib/ipcClient', () => ({ sei: {} }));

const box = { w: 460, h: 240 };
const meets = (p: { x: number; y: number }, r: { left: number; top: number; right: number; bottom: number }): boolean =>
  p.x < r.right && r.left < p.x + box.w && p.y < r.bottom && r.top < p.y + box.h;

describe('the steps of the tour', () => {
  it('starts for whoever has not seen it, goes on where it was, and ends', () => {
    expect(tourStep(null)).toBeNull();
    expect(tourStep({})).toBe(0);
    expect(tourStep({ tour: 'guild' })).toBe(STEPS.findIndex((s) => s.id === 'guild'));
    expect(tourStep({ tour: 'a step of an old version' })).toBe(0);
    expect(tourStep({ tour: TOUR_DONE })).toBeNull();
    expect(STEPS.reduce((id) => stepAfter(STEPS.findIndex((s) => s.id === id)), STEPS[0].id)).toBe(TOUR_DONE);
  });
});

describe('where the box goes', () => {
  const buttons = (w: number, h: number) => ({ left: w - 330, top: h - 150, right: w - 24, bottom: h - 24 });
  it.each([
    [1000, 600],
    [1440, 900],
    [1920, 1080],
  ])('beside the place and off the buttons at %d x %d', (w, h) => {
    // In the smallest window nothing fits beside a place in the very middle: next test.
    for (const cx of w > 1000 ? [0.2, 0.5, 0.8] : [0.2, 0.8])
      for (const cy of [0.3, 0.5, 0.7]) {
        const place = { left: w * cx - 80, top: h * cy - 80, right: w * cx + 80, bottom: h * cy + 80 };
        const p = tourSpot({ w, h }, box, [place, buttons(w, h)], []);
        expect(meets(p, place), `${cx} ${cy}`).toBe(false);
        expect(meets(p, buttons(w, h)), `${cx} ${cy}`).toBe(false);
        expect(p.x).toBeGreaterThanOrEqual(24);
        expect(p.x + box.w).toBeLessThanOrEqual(w - 24);
        expect(p.y).toBeGreaterThanOrEqual(24);
        expect(p.y + box.h).toBeLessThanOrEqual(h - 24);
      }
  });
  it('covers the edge of a place at most when nothing fits beside it', () => {
    const place = { left: 420, top: 220, right: 580, bottom: 380 };
    const p = tourSpot({ w: 1000, h: 600 }, box, [place], []);
    const w = Math.min(p.x + box.w, place.right) - Math.max(p.x, place.left);
    const h = Math.min(p.y + box.h, place.bottom) - Math.max(p.y, place.top);
    expect((Math.max(0, w) * Math.max(0, h)) / (160 * 160)).toBeLessThan(0.3);
  });
  it('has a place without anything to point at', () => {
    expect(tourSpot({ w: 1000, h: 600 }, box, [], [])).toMatchObject({ x: 270, y: 336 });
  });
});

describe('the light', () => {
  it('is made of rows, and moves in whole steps', () => {
    const r = { left: 100, top: 100, right: 180, bottom: 180 };
    expect(light(r)).toMatch(/^(M\d+ \d+h\d+v8h-\d+z)+$/);
    expect(light({ left: 101, top: 101, right: 181, bottom: 181 })).toBe(light(r));
    expect(boxLight(r, 8)).toBe('M96 96h96v96h-96z');
  });
});
