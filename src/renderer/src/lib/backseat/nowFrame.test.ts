import { describe, expect, it } from 'vitest';
import { contentRect, FULL_RECT, NOW_AREA, nowSize } from './nowFrame';

function frame(w: number, h: number, lit: (x: number, y: number) => boolean): Uint8Array {
  const g = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = lit(x, y) ? 120 : 4;
  return g;
}

describe('the now image (261213d, QA4 should-fix 6)', () => {
  it('is about 800x450 in the source aspect, never upscaled (261213e)', () => {
    expect(nowSize(1920, 1080)).toEqual({ w: 800, h: 450 });
    expect(nowSize(1280, 720)).toEqual({ w: 800, h: 450 });
    const ultra = nowSize(2560, 1080);
    expect(ultra.w / ultra.h).toBeCloseTo(2560 / 1080, 1);
    expect(ultra.w * ultra.h).toBeLessThanOrEqual(NOW_AREA * 1.01);
    expect(nowSize(640, 480)).toEqual({ w: 640, h: 480 });
  });

  it('cuts the bars a game draws around itself', () => {
    // A 4:3 picture pillarboxed in a 16:9 source (48x27 grey copy).
    const pillar = frame(48, 27, (x) => x >= 6 && x < 42);
    expect(contentRect(pillar, 48, 27)).toEqual({ x0: 6 / 48, y0: 0, x1: 42 / 48, y1: 1 });
    // A letterboxed cutscene.
    const letter = frame(48, 27, (_x, y) => y >= 4 && y < 23);
    expect(contentRect(letter, 48, 27)).toEqual({ x0: 0, y0: 4 / 27, x1: 1, y1: 23 / 27 });
  });

  it('keeps the whole frame when there are no bars or the screen is mostly dark', () => {
    expect(contentRect(frame(48, 27, () => true), 48, 27)).toEqual(FULL_RECT);
    // A dark scene with one lit sign is not letterboxed.
    expect(contentRect(frame(48, 27, (x, y) => x > 20 && x < 26 && y > 10 && y < 14), 48, 27)).toEqual(FULL_RECT);
    expect(contentRect(frame(48, 27, () => false), 48, 27)).toEqual(FULL_RECT);
  });
});

describe('the now image only cuts real bars (261213e, QA5 nice-to-have 7)', () => {
  it('keeps dark game content at the edges: a thin dark strip is not a bar', () => {
    // A space shooter: black edge two rows/cols thick, then the picture.
    const space = frame(48, 27, (x, y) => x >= 1 && y >= 1 && y < 26);
    expect(contentRect(space, 48, 27)).toEqual(FULL_RECT);
  });

  it('keeps a dark edge that is not flat (a night sky)', () => {
    const w = 48;
    const h = 27;
    const g = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) g[y * w + x] = y < 5 ? (x * 7 + y * 3) % 15 : 120; // dim noise, then the picture
    expect(contentRect(g, w, h)).toEqual(FULL_RECT);
  });

  it('cuts only the side that has a bar', () => {
    // A window with the game anchored left and an empty band on the right.
    const right = frame(48, 27, (x) => x < 40);
    expect(contentRect(right, 48, 27)).toEqual({ x0: 0, y0: 0, x1: 40 / 48, y1: 1 });
  });
});
