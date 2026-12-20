import { describe, expect, it } from 'vitest';
import {
  createPopupWatch,
  detectPopups,
  planPopups,
  popupCropRect,
  popupWatchReady,
  pushPopupFrame,
  POPUP_H as H,
  POPUP_W as W,
  type PopupWatchState,
} from './popupWatch';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Text-like stripes on a plate when set, else a flat plate. */
  text?: boolean;
  /** Other words: the text lines sit lower. */
  alt?: boolean;
  v?: number;
}

/** A textured scene shifted `dx` px, with boxes painted on top. */
function frame(dx: number, boxes: Box[] = [], dy = 0, k = 1): Uint8Array {
  const f = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let v = 110 + 70 * Math.sin((x + dx) / (2.3 * k)) * Math.cos((y + dy) / (3.1 * k));
      for (const b of boxes)
        if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) {
          v = b.v ?? 40;
          const ly = (y - b.y + (b.alt ? 3 : 0)) % 6;
          if (b.text && ly >= 2 && ly <= 3 && (x - b.x) % 4 !== 0) v = 230;
        }
      f[y * W + x] = v;
    }
  return f;
}

/** Run `ms` of frames at 10 Hz from `t0`, the scene panning `speed` px a
 *  frame, `boxesAt(t)` drawn; detect every 500 ms. Returns the end time. */
function run(
  st: PopupWatchState,
  t0: number,
  ms: number,
  speed: number,
  boxesAt: (t: number) => Box[],
  start = 0,
): { t: number; last: Uint8Array } {
  let last = frame(0);
  let t = t0;
  for (; t < t0 + ms; t += 100) {
    last = frame(start + ((t - t0) / 100) * speed, boxesAt(t));
    pushPopupFrame(st, t, last);
    if (t % 500 === 0) detectPopups(st, t, last);
  }
  return { t, last };
}

describe('popup watch', () => {
  it('is not ready before it has some history', () => {
    const st = createPopupWatch();
    pushPopupFrame(st, 1000, frame(0));
    expect(popupWatchReady(st, 1500)).toBe(false);
    expect(popupWatchReady(st, 3000)).toBe(true);
  });

  it('finds a toast that appears over a panning scene, in its corner', () => {
    const st = createPopupWatch();
    const toast: Box = { x: 280, y: 150, w: 96, h: 40, text: true };
    const { t, last } = run(st, 0, 6000, 1, (tt) => (tt >= 3000 ? [toast] : []));
    detectPopups(st, t, last);
    const boxes = st.boxes.filter((b) => b.goneAt === null);
    expect(boxes.length).toBe(1);
    const r = boxes[0].rect;
    expect(r.x0).toBeGreaterThan(0.65);
    expect(r.y0).toBeGreaterThan(0.6);
    expect(boxes[0].central).toBe(false);
  });

  it('finds nothing on a panning scene with a HUD that was always there', () => {
    const st = createPopupWatch();
    const hud: Box = { x: 300, y: 10, w: 70, h: 30, text: true };
    const { t, last } = run(st, 0, 12000, 1, () => [hud]);
    detectPopups(st, t, last);
    expect(st.boxes.length).toBe(0);
  });

  it('treats a scene that stops moving as the scene, not a popup', () => {
    const st = createPopupWatch();
    // Pans for 4 s, then holds still for 4 s.
    let last = frame(0);
    let t = 0;
    for (; t < 8000; t += 100) {
      last = frame(Math.min(t, 4000) / 100);
      pushPopupFrame(st, t, last);
      if (t % 500 === 0) detectPopups(st, t, last);
    }
    expect(st.boxes.length).toBe(0);
  });

  it('separates a toast that lands while the scene has settled', () => {
    const st = createPopupWatch();
    const toast: Box = { x: 10, y: 10, w: 110, h: 36, text: true };
    let last = frame(0);
    let t = 0;
    for (; t < 9000; t += 100) {
      last = frame(Math.min(t, 3000) / 100, t >= 5500 ? [toast] : []);
      pushPopupFrame(st, t, last);
      if (t % 500 === 0) detectPopups(st, t, last);
    }
    const boxes = st.boxes.filter((b) => b.goneAt === null);
    expect(boxes.length).toBe(1);
    expect(boxes[0].rect.x1).toBeLessThan(0.4);
  });

  it('keeps the same box (one id) while it stays, and marks it gone when it leaves', () => {
    const st = createPopupWatch();
    const toast: Box = { x: 280, y: 150, w: 96, h: 40, text: true };
    run(st, 0, 9000, 1, (tt) => (tt >= 2000 && tt < 7000 ? [toast] : []));
    expect(st.boxes.length).toBe(1);
    expect(st.boxes[0].goneAt).not.toBeNull();
    expect(st.boxes[0].goneAt!).toBeGreaterThanOrEqual(7000);
  });

  it('a second message in the same place is a new box', () => {
    const st = createPopupWatch();
    const a: Box = { x: 280, y: 150, w: 96, h: 40, text: true, v: 40 };
    const b: Box = { x: 280, y: 150, w: 96, h: 40, text: true, alt: true, v: 90 };
    run(st, 0, 10000, 1, (tt) => (tt < 2000 ? [] : tt < 5000 ? [a] : [b]));
    const ids = new Set(st.boxes.map((x) => x.id));
    expect(ids.size).toBe(2);
  });

  it('ignores a thing too narrow to hold a line of text', () => {
    const st = createPopupWatch();
    const sprite: Box = { x: 40, y: 160, w: 16, h: 30, v: 20 };
    run(st, 0, 6000, 1, (tt) => (tt >= 3000 ? [sprite] : []));
    expect(st.boxes.length).toBe(0);
  });

  it('marks a box in the middle of the screen central', () => {
    const st = createPopupWatch();
    const letter: Box = { x: 130, y: 60, w: 120, h: 90, text: true, v: 200 };
    run(st, 0, 6000, 1, (tt) => (tt >= 3000 ? [letter] : []));
    expect(st.boxes.length).toBe(1);
    expect(st.boxes[0].central).toBe(true);
  });

  it('plans: a corner box on a whole-screen share is covered, others asked, central ones neither', () => {
    const st = createPopupWatch();
    const corner: Box = { x: 280, y: 150, w: 96, h: 40, text: true };
    const side: Box = { x: 10, y: 180, w: 100, h: 20, text: true };
    const mid: Box = { x: 150, y: 50, w: 90, h: 70, text: true, v: 200 };
    run(st, 0, 7000, 1, (tt) => (tt >= 3000 ? [corner, mid, ...(tt >= 4000 ? [side] : [])] : []));
    const zone = { x0: 0.7, y0: 0.5, x1: 1, y1: 1 };
    const plan = planPopups(st, 0, zone);
    expect(plan.cover.length).toBe(1);
    expect(plan.ask.length).toBe(1);
    expect(plan.ask[0].rect.x1).toBeLessThan(0.4);
    // A window share has no corner: the corner box is asked about too.
    expect(planPopups(st, 0, null).ask.length).toBe(2);
  });

  it('a crop is the padded box at source resolution, scaled down only when big', () => {
    const small = popupCropRect({ x0: 0.8, y0: 0.85, x1: 0.99, y1: 0.95 }, 1920, 1080);
    expect(small.w).toBe(small.sw);
    expect(small.sx + small.sw).toBeLessThanOrEqual(1920);
    const big = popupCropRect({ x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.9 }, 1920, 1080);
    expect(big.w * big.h).toBeLessThanOrEqual(640 * 240 + 1000);
    expect(big.w).toBeLessThan(big.sw);
  });

  it('a cut to another scene that keeps moving is not a popup', () => {
    const st = createPopupWatch();
    let last = frame(0);
    let t = 0;
    for (; t < 9000; t += 100) {
      // Another scene from 4 s: a different texture, still panning.
      last = t < 4000 ? frame(t / 100) : frame(t / 100, [], 37, 1.7);
      pushPopupFrame(st, t, last);
      if (t % 500 === 0) detectPopups(st, t, last);
    }
    detectPopups(st, t, last);
    expect(st.boxes.length).toBe(0);
  });

  it('a flat patch the panning game slides an edge across is the game, not a popup', () => {
    const st = createPopupWatch();
    // A plain dark wall with one bright post, the camera panning slowly past it.
    const wall = (dx: number): Uint8Array => {
      const f = new Uint8Array(W * H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const sx = x + dx;
          f[y * W + x] = y < 120 ? (sx % 90 < 6 ? 220 : 50 + ((sx * 7 + y * 3) % 5)) : 110 + 70 * Math.sin(sx / 2.3) * Math.cos(y / 3.1);
        }
      return f;
    };
    let last = wall(0);
    let t = 0;
    for (; t < 9000; t += 100) {
      last = wall(t / 100);
      pushPopupFrame(st, t, last);
      if (t % 500 === 0) detectPopups(st, t, last);
    }
    detectPopups(st, t, last);
    expect(st.boxes.filter((b) => !b.central).length).toBe(0);
  });
});
