/** Where the boxes of the town go (T845). */
import { describe, expect, it } from 'vitest';
import { EDGE, fieldSpot, freeSpot, MIN_TOP, overSpot, saySpot, type Point, type Rect, type Side } from './follow';

const town = { w: 1280, h: 686 };
const field = { w: 408, h: 52 };
const inside = (p: { x: number; y: number }, b: { w: number; h: number }): boolean =>
  p.x >= EDGE && p.y >= EDGE && p.x + b.w <= town.w - EDGE && p.y + b.h <= town.h - EDGE;

describe('boxes in the town', () => {
  it('the field goes under her feet when there is room', () => {
    expect(fieldSpot(town, field, { x: 640, y: 300 }, { x: 640, y: 342 })).toEqual({ x: 436, y: 354 });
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
});

describe('her words', () => {
  const words = { w: 440, h: 82 };
  const at = (town: { w: number; h: number }, say: { w: number; h: number }, head: Point, tall: number, box = field) => {
    const foot = { x: head.x, y: head.y + tall };
    const f = fieldSpot(town, box, head, foot);
    return { f, p: saySpot(town, say, head, foot, f, box) };
  };
  it('are right over her head, the point at her, she between them and the field', () => {
    const { f, p } = at(town, words, { x: 640, y: 330 }, 42);
    expect(p).toEqual({ x: 420, y: 232, side: 'over', tail: 220 });
    expect(p.y + words.h).toBeLessThan(330);
    expect(f.y).toBeGreaterThan(330 + 42);
  });
  it('move only as far as the window asks, with the point still at her', () => {
    expect(at(town, words, { x: 150, y: 330 }, 42).p).toEqual({ x: EDGE, y: 232, side: 'over', tail: 126 });
    expect(at(town, words, { x: 1200, y: 330 }, 42).p).toEqual({ x: 816, y: 232, side: 'over', tail: 384 });
  });
  it('stand next to her when there is no room over her', () => {
    const { p } = at(town, words, { x: 640, y: 60 }, 42);
    expect(p.side).toBe('right');
    expect(p.x).toBeGreaterThan(640);
    expect(p.x).toBeLessThan(690);
    expect(at(town, words, { x: 1100, y: 60 }, 42).p.side).toBe('left');
  });
  it('go under the field when there is no room next to her either', () => {
    const { f, p } = at(town, words, { x: 640, y: 30 }, 42);
    expect(p).toMatchObject({ side: 'under', y: f.y + field.h + 8 });
  });
  it('never cover her or the field and never leave the window, wherever she stands', () => {
    // The text scrolls at 18 % of the window: these are the tallest boxes.
    const windows = [{ w: 1280, h: 686, says: [words, { w: 440, h: 190 }] }, { w: 1000, h: 526, says: [{ w: 400, h: 82 }, { w: 400, h: 155 }] }];
    for (const { w, h, says } of windows) for (const say of says) for (const tall of [42, 84, 126]) {
      for (let x = 40; x <= w - 40; x += 40) for (let y = 40; y + tall <= h - 10; y += 10) {
        const { f, p } = at({ w, h }, say, { x, y }, tall);
        const what = `${w}: ${say.h} high, ${tall} at ${x},${y}`;
        expect(p.x >= EDGE && p.y >= EDGE && p.x + say.w <= w - EDGE && p.y + say.h <= h - EDGE, `window ${what}`).toBe(true);
        expect(p.y + say.h <= y || p.x >= x + tall * 0.4 || p.x + say.w <= x - tall * 0.4 || p.y >= y + tall, `her ${what}`).toBe(true);
        expect(p.y + say.h <= f.y || p.y >= f.y + field.h || p.x + say.w <= f.x || p.x >= f.x + field.w, `field ${what}`).toBe(true);
      }
    }
  });
});

describe('a box about a building', () => {
  const wide = { w: 300, h: 120 };
  const spot = (head: Point, roofs: Rect[], before?: Side) => freeSpot(town, wide, head, head.y + 40, roofs, { over: overSpot(town, wide, head, MIN_TOP), before });
  const head = { x: 500, y: 330 }, house: Rect = { left: 420, top: 120, right: 580, bottom: 380 };
  it('stays over it when nothing is hidden there', () => {
    expect(spot(head, [{ left: 900, top: 100, right: 1100, bottom: 400 }])).toEqual({ side: 'over', x: 350, y: 194 });
    expect(spot(head, []).side).toBe('over');
  });
  it('stands beside it when there is free sky, in the town and off the faces', () => {
    const p = spot(head, [house]);
    expect(p).toMatchObject({ side: 'right', x: 594 });
    expect(p.y).toBeGreaterThanOrEqual(MIN_TOP);
    expect(inside(p, wide)).toBe(true);
    expect(spot({ x: 1100, y: 330 }, [{ left: 1000, top: 120, right: 1200, bottom: 380 }]).side).toBe('left');
  });
  it('stands next to its own building, not next to the neighbour', () => {
    const stall: Rect = { left: 600, top: 420, right: 700, bottom: 520 }, carrot: Rect = { left: 480, top: 180, right: 680, bottom: 400 };
    const p = freeSpot(town, { w: 380, h: 100 }, { x: 650, y: 420 }, 460, [stall, carrot], { over: { x: 460, y: 304 }, home: stall });
    expect(p).toMatchObject({ side: 'right', x: 714 });
  });
  it('would sooner hide the neighbour than the building it is about', () => {
    // The Arcade: high up, near the right edge, the guild to the left of it.
    const arcade: Rect = { left: 975, top: 130, right: 1085, bottom: 295 }, guild: Rect = { left: 690, top: 80, right: 840, bottom: 300 }, box = { w: 305, h: 170 }, tip = { x: 1030, y: 125 };
    const p = freeSpot(town, box, tip, 165, [arcade, guild], { over: overSpot(town, box, tip, MIN_TOP), home: arcade });
    expect(p.side).toBe('left');
    expect(p.x + box.w).toBeLessThan(arcade.left);
  });
  it('stays over it when both sides are full too', () => {
    const row = [house, { left: 0, top: 80, right: 420, bottom: 600 }, { left: 580, top: 80, right: 1280, bottom: 600 }];
    expect(spot(head, row).side).toBe('over');
  });
  it('does not jump back and forth at a border', () => {
    let before: Side = 'over', changes = 0;
    for (let x = 200; x < 1000; x += 4) {
      const p = spot({ x, y: 330 }, [house], before);
      if (p.side !== before) changes++;
      before = p.side;
    }
    expect(changes).toBeLessThanOrEqual(3);
  });
});
