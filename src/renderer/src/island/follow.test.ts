/** Where the boxes of the town go (T845). */
import { describe, expect, it } from 'vitest';
import { besideField, EDGE, fieldSpot, overSpot } from './follow';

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
