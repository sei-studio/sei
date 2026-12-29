/** Where the boxes of the town go (T845). */
import { describe, expect, it } from 'vitest';
import { besideField, EDGE, fieldSpot, freeSpot, MIN_TOP, overSpot, type Point, type Rect, type Side, type Spot } from './follow';

const town = { w: 1280, h: 686 };
const field = { w: 440, h: 170 };
const inside = (p: { x: number; y: number }, b: { w: number; h: number }): boolean =>
  p.x >= EDGE && p.y >= EDGE && p.x + b.w <= town.w - EDGE && p.y + b.h <= town.h - EDGE;

describe('boxes in the town', () => {
  it('the field goes under her feet when there is room', () => {
    expect(fieldSpot(town, field, { x: 640, y: 300 }, { x: 640, y: 342 })).toEqual({ x: 420, y: 354 });
  });
  it('never covers the figure and never leaves the window, wherever she stands and however near the player looks', () => {
    for (const tall of [42, 84, 126]) for (let x = 0; x <= town.w; x += 40) for (let y = 40; y + tall <= town.h - 10; y += 20) {
      const p = fieldSpot(town, field, { x, y }, { x, y: y + tall });
      expect(inside(p, field)).toBe(true);
      const apart = p.y >= y + tall || p.x >= x + tall * 0.4 || p.x + field.w <= x - tall * 0.4;
      expect(apart, `${tall} at ${x},${y}`).toBe(true);
    }
  });
  it('her words stay in the window, over her head when there is room', () => {
    expect(overSpot(town, { w: 440, h: 100 }, { x: 640, y: 300 })).toEqual({ x: 420, y: 184 });
    expect(overSpot(town, { w: 440, h: 100 }, { x: 5, y: 20 })).toEqual({ x: EDGE, y: EDGE });
    expect(overSpot(town, { w: 380, h: 130 }, { x: 640, y: 150 }, 96).y).toBe(96);
  });
  it('her words and the field never touch, not even in the smallest window', () => {
    const small = { w: 1000, h: 526 }, box = { w: 400, h: 159 }, words = { w: 400, h: 108 };
    // She is kept near the middle across, and off the top.
    for (let y = 150; y <= 500; y += 10) {
      const head = { x: 500, y }, f = fieldSpot(small, box, head, { x: 500, y: y + 42 });
      const say = besideField(small, overSpot(small, words, head), words, f, box);
      expect(say.y + words.h <= f.y || say.x + words.w <= f.x || f.x + box.w <= say.x, `at ${y}`).toBe(true);
      expect(head.x > say.x + 12 && head.x < say.x + words.w - 12, `tail at ${y}`).toBe(true);
    }
  });
});

describe('her words and the roof next to her', () => {
  const wide = { w: 440, h: 120 }, narrow = { w: 300, h: 170 };
  const cover = (p: Spot, r: Rect): number => {
    const s = [wide, narrow][p.size];
    return Math.max(0, Math.min(p.x + s.w, r.right) - Math.max(p.x, r.left)) * Math.max(0, Math.min(p.y + s.h, r.bottom) - Math.max(p.y, r.top));
  };
  const spot = (head: Point, roofs: Rect[], before?: Side): Spot => {
    const f = fieldSpot(town, field, head, { x: head.x, y: head.y + 84 });
    return freeSpot(town, [wide, narrow], head, head.y + 42, roofs, {
      over: besideField(town, overSpot(town, wide, head), wide, f, field), aside: 34, before,
      taken: { left: f.x, top: f.y, right: f.x + field.w, bottom: f.y + field.h },
    });
  };
  const head = { x: 500, y: 330 }, house: Rect = { left: 420, top: 120, right: 580, bottom: 380 };
  it('stay over her head when no building is there', () => {
    expect(spot(head, [{ left: 900, top: 100, right: 1100, bottom: 400 }])).toMatchObject({ side: 'over', x: 280, y: 194 });
    expect(spot(head, [])).toMatchObject({ side: 'over' });
  });
  it('stand beside the building when there is free sky, in the town, off the faces and off the field', () => {
    const p = spot(head, [house]);
    expect(p.side).toBe('right');
    expect(cover(p, house)).toBe(0);
    expect(p.y).toBeGreaterThanOrEqual(MIN_TOP);
    expect(inside(p, [wide, narrow][p.size])).toBe(true);
    // The point is at her height.
    expect(Math.abs(p.y + p.tail - (head.y + 42))).toBeLessThan(2);
  });
  it('take the other side, or the narrow form, when that is where the sky is', () => {
    expect(spot({ x: 900, y: 330 }, [{ left: 800, top: 120, right: 1000, bottom: 380 }]).side).toBe('left');
    const between = spot({ x: 640, y: 330 }, [{ left: 440, top: 100, right: 840, bottom: 400 }]);
    expect(between).toMatchObject({ side: 'right', size: 1 });
  });
  it('a box about a building stands next to that one, not next to its neighbour', () => {
    const stall: Rect = { left: 600, top: 420, right: 700, bottom: 520 }, carrot: Rect = { left: 480, top: 180, right: 680, bottom: 400 };
    const p = freeSpot(town, [{ w: 380, h: 100 }], { x: 650, y: 420 }, 460, [stall, carrot], { over: { x: 460, y: 304 }, home: stall });
    expect(p.side).toBe('right');
    expect(p.x).toBe(714);
  });
  it('stay over her when both sides are full too', () => {
    const row = [house, { left: 0, top: 80, right: 420, bottom: 420 }, { left: 580, top: 80, right: 1280, bottom: 420 }];
    expect(spot(head, row).side).toBe('over');
  });
  it('do not jump back and forth at a border', () => {
    // As she walks past, the side changes at most once each way.
    let before: Side = 'over', changes = 0;
    for (let x = 200; x < 1000; x += 4) {
      const p = spot({ x, y: 330 }, [house], before);
      if (p.side !== before) changes++;
      before = p.side;
    }
    expect(changes).toBeLessThanOrEqual(3);
  });
});
