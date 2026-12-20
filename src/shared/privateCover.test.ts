import { describe, expect, it } from 'vitest';
import {
  clampRect,
  COVER_LEAD_MS,
  COVER_TRAIL_MS,
  coverPixels,
  coversAt,
  fittedBox,
  rectInCrop,
  sanitizeSpans,
  type CoverSpan,
} from './privateCover';

const R = { x0: 0.75, y0: 0.02, x1: 0.99, y1: 0.12 };

describe('coversAt', () => {
  const open: CoverSpan = { rect: R, from: 10_000, to: null };
  const closed: CoverSpan = { rect: R, from: 10_000, to: 15_000 };

  it('covers frames from LEAD before the first sighting, while it is up', () => {
    expect(coversAt([open], 10_000 - COVER_LEAD_MS - 1)).toEqual([]);
    expect(coversAt([open], 10_000 - COVER_LEAD_MS)).toEqual([R]);
    expect(coversAt([open], 99_999)).toEqual([R]);
  });

  it('stops TRAIL after the first poll that no longer saw it', () => {
    expect(coversAt([closed], 15_000 + COVER_TRAIL_MS)).toEqual([R]);
    expect(coversAt([closed], 15_000 + COVER_TRAIL_MS + 1)).toEqual([]);
  });

  it('no spans, no covers', () => {
    expect(coversAt([], 1)).toEqual([]);
  });
});

describe('geometry', () => {
  it('coverPixels rounds outward so no edge pixel of the window survives', () => {
    const px = coverPixels({ x0: 0.101, y0: 0.101, x1: 0.199, y1: 0.199 }, { x: 0, y: 0, w: 100, h: 100 })!;
    expect(px).toEqual({ x: 10, y: 10, w: 10, h: 10 });
  });

  it('coverPixels offsets into a cell box and clamps to the unit square', () => {
    const px = coverPixels({ x0: 0.5, y0: -0.2, x1: 1.4, y1: 0.5 }, { x: 600, y: 300, w: 200, h: 100 })!;
    expect(px).toEqual({ x: 700, y: 300, w: 100, h: 50 });
  });

  it('a rect with nothing left after clamping lands nowhere', () => {
    expect(clampRect({ x0: 1.2, y0: 0, x1: 1.5, y1: 1 })).toBeNull();
    expect(coverPixels({ x0: 1.2, y0: 0, x1: 1.5, y1: 1 }, { x: 0, y: 0, w: 10, h: 10 })).toBeNull();
  });

  it('fittedBox matches drawFitted: a 4:3 source is pillarboxed in a 16:9 cell', () => {
    const b = fittedBox(800, 600, 0, 0, 640, 360);
    expect(b.h).toBe(360);
    expect(b.w).toBe(480);
    expect(b.x).toBe(80);
    expect(b.y).toBe(0);
  });

  it('rectInCrop re-expresses a display rect inside the now crop', () => {
    const r = rectInCrop({ x0: 0.5, y0: 0.5, x1: 1, y1: 1 }, { x0: 0, y0: 0.25, x1: 1, y1: 0.75 });
    expect(r).toEqual({ x0: 0.5, y0: 0.5, x1: 1, y1: 1.5 });
    // Clamped by coverPixels: only the part inside the crop is painted.
    expect(coverPixels(r, { x: 0, y: 0, w: 100, h: 100 })).toEqual({ x: 50, y: 50, w: 50, h: 50 });
  });
});

describe('sanitizeSpans', () => {
  it('keeps well-formed spans and drops everything else', () => {
    const good = { rect: R, from: 1, to: null };
    const out = sanitizeSpans([
      good,
      { rect: R, from: 1, to: 2 },
      { rect: R, from: 'x', to: null },
      { rect: { x0: 0, y0: 0, x1: NaN, y1: 1 }, from: 1, to: null },
      { rect: R, from: 1, to: 'later' },
      { rect: { x0: 2, y0: 0, x1: 3, y1: 1 }, from: 1, to: null },
      null,
      7,
    ]);
    expect(out).toEqual([good, { rect: R, from: 1, to: 2 }]);
  });

  it('not an array is no spans', () => {
    expect(sanitizeSpans(undefined)).toEqual([]);
    expect(sanitizeSpans({})).toEqual([]);
  });
});
