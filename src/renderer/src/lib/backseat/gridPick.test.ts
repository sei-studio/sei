import { describe, expect, it } from 'vitest';
import { THUMB_H, THUMB_W } from './signals';
import {
  NOW_GRID_GAP_MS,
  pickGridSamples,
  splitGridForNow,
  userGridAnchor,
  userTickGrid,
  USER_ANCHOR_MAX_AGE_MS,
  USER_FALLBACK_GRID_MAX_MS,
} from './gridPick';
import { BUFFER_MS } from '../../../../shared/backseatIpc';

const thumb = (v: number): Uint8ClampedArray => {
  const t = new Uint8ClampedArray(THUMB_W * THUMB_H * 4);
  for (let i = 0; i < t.length; i += 4) {
    t[i] = v;
    t[i + 1] = v;
    t[i + 2] = v;
    t[i + 3] = 255;
  }
  return t;
};

/** A 10 Hz ring ending at `now`, the picture given by `scene(at)`. */
function ring(now: number, scene: (at: number) => number): Array<{ at: number; thumb: Uint8ClampedArray }> {
  const out = [];
  for (let at = now - BUFFER_MS; at <= now; at += 100) out.push({ at, thumb: thumb(scene(at)) });
  return out;
}

describe('pickGridSamples (261213, QA R2)', () => {
  const now = 100_000;

  it('shows a still screen by its NEWEST frame, so the grid is never older than the screen', () => {
    const picked = pickGridSamples(ring(now, () => 80), now);
    expect(picked).toHaveLength(1);
    // The 0.1875 s offset is the newest cell; it used to be the 6 s one.
    expect(now - picked[0].at).toBeLessThan(300);
  });

  it('keeps the newest of each run and a cell per real change', () => {
    // trench until 3.5 s ago, field after
    const picked = pickGridSamples(ring(now, (at) => (at < now - 3_500 ? 40 : 200)), now);
    expect(picked).toHaveLength(2);
    expect(now - picked[0].at).toBeGreaterThan(3_500); // the trench, history
    expect(now - picked[1].at).toBeLessThan(300); // the field, now
  });

  it('opens on the anchor when the player started talking before the oldest offset', () => {
    const anchor = now - 8_000;
    const picked = pickGridSamples(ring(now, (at) => (at < now - 7_000 ? 40 : 200)), now, { anchorAt: anchor });
    expect(Math.abs(picked[0].at - anchor)).toBeLessThanOrEqual(100);
    expect(now - picked[picked.length - 1].at).toBeLessThan(300);
  });

  it('uses the pinned onset frame when the ring no longer reaches the anchor', () => {
    const anchor = now - 15_000;
    const pinned = { at: anchor + 50, thumb: thumb(10) };
    const picked = pickGridSamples(ring(now, () => 200), now, { anchorAt: anchor, pinned });
    expect(picked[0]).toBe(pinned);
    expect(now - picked[picked.length - 1].at).toBeLessThan(300);
  });

  it('ignores a pinned frame from some other moment', () => {
    const pinned = { at: now - 25_000, thumb: thumb(10) };
    const picked = pickGridSamples(ring(now, () => 200), now, { anchorAt: now - 15_000, pinned });
    expect(picked).not.toContain(pinned);
  });

  it('on a hard cut keeps only frames from after it (261213b, QA2 R2)', () => {
    // the chat app until 1.5 s ago, the game after
    const cut = now - 1_500;
    const r = ring(now, (at) => (at < cut ? 40 : 200 + Math.floor((at - cut) / 400) * 10));
    const picked = pickGridSamples(r, now, { notBefore: cut });
    expect(picked.length).toBeGreaterThan(1);
    for (const s of picked) expect(s.at).toBeGreaterThanOrEqual(cut);
    expect(now - picked[picked.length - 1].at).toBeLessThan(300);
    // Without it the chat app is the oldest cell.
    expect(pickGridSamples(r, now)[0].at).toBeLessThan(cut);
  });

  it('a hard cut with a still screen after it is one fresh cell', () => {
    const cut = now - 1_500;
    const picked = pickGridSamples(ring(now, (at) => (at < cut ? 40 : 200)), now, { notBefore: cut });
    expect(picked).toHaveLength(1);
    expect(now - picked[0].at).toBeLessThan(300);
  });

  // 261213e (QA5 must-fix 1): a source that repaints only on change.
  it('a source that stopped delivering frames still gives the newest frame, never an empty grid', () => {
    // The last repaint was 9 s ago (a board between moves, a paused game).
    const r = ring(now - 9_000, (at) => (at < now - 12_000 ? 40 : 200));
    const picked = pickGridSamples(r, now);
    expect(picked.length).toBeGreaterThan(0);
    expect(picked[picked.length - 1]).toBe(r[r.length - 1]);
  });

  it('sparse repaints: frames only on a move, the newest is the screen now', () => {
    // Repaints at 30 s, 45 s and 49.2 s; asked at 52 s.
    const t = 52_000;
    const r = [
      { at: 30_000, thumb: thumb(40) },
      { at: 45_000, thumb: thumb(120) },
      { at: 49_200, thumb: thumb(200) },
    ];
    const picked = pickGridSamples(r, t);
    expect(picked[picked.length - 1]).toBe(r[2]);
    // The 6 s offset (46 s) has nothing within tolerance and is left out,
    // as a capture hiccup always was.
    expect(picked).not.toContain(r[0]);
  });

  it('a gap inside the ring is still left out, not filled', () => {
    const r = ring(now, () => 80).filter((s) => s.at < now - 3_800 || s.at > now - 2_200);
    r.forEach((s, i) => (s.thumb = thumb(i * 3)));
    const picked = pickGridSamples(r, now);
    for (const s of picked) expect(Math.abs(s.at - (now - 3_000))).toBeGreaterThan(500);
  });
});

describe('userGridAnchor (261213, QA R1 latch)', () => {
  const now = 50_000;
  it('a spoken line opens on its own start, never an earlier arm', () => {
    // A junk blip armed at 24 s; the real question started at 40 s.
    expect(userGridAnchor({ t0: 40_000 }, 24_000, now)).toBe(40_000);
  });
  it('a typed line opens on the first keystroke while it is recent', () => {
    expect(userGridAnchor(undefined, now - 5_000, now)).toBe(now - 5_000);
  });
  it('drops a start that is too old to be about the same moment', () => {
    expect(userGridAnchor(undefined, now - USER_ANCHOR_MAX_AGE_MS - 1, now)).toBeNull();
    expect(userGridAnchor(undefined, null, now)).toBeNull();
  });
});

describe('userTickGrid (261213e, QA5 must-fix 1)', () => {
  const now = 80_000;
  const fresh = { capturedAt: now - 100 };
  const last = { capturedAt: now - 9_000 };
  it('uses the fresh grid when there is one', () => {
    expect(userTickGrid(fresh, last, now)).toBe(fresh);
  });
  it('falls back to the last grid when the composite came back empty', () => {
    expect(userTickGrid(null, last, now)).toBe(last);
  });
  it('sends no picture rather than a grid from long ago, and never refuses the turn', () => {
    expect(userTickGrid(null, { capturedAt: now - USER_FALLBACK_GRID_MAX_MS - 1 }, now)).toBeNull();
    expect(userTickGrid(null, null, now)).toBeNull();
  });
});

describe('splitGridForNow (261213f, round 6 cost)', () => {
  const now = 100_000;
  const at = (...ago: number[]) => ago.map((a) => ({ at: now - a * 1000, thumb: thumb(0) }));

  it('takes the newest sample out of the grid as the now image, with the cells right next to it', () => {
    const all = at(6, 3, 1.5, 0.75, 0.375, 0.1875);
    const { grid, now: n } = splitGridForNow(all, true);
    expect(n).toBe(all[5]);
    // 2x2, not 2x3: the 0.375 s cell was the same moment as the now image.
    expect(grid.map((s) => (now - s.at) / 1000)).toEqual([6, 3, 1.5, 0.75]);
    for (const s of grid) expect(n!.at - s.at).toBeGreaterThanOrEqual(NOW_GRID_GAP_MS);
  });

  it('keeps the whole grid when no now image is wanted', () => {
    const all = at(6, 3, 1.5, 0.75, 0.375, 0.1875);
    const { grid, now: n } = splitGridForNow(all, false);
    expect(n).toBeNull();
    expect(grid).toEqual(all);
  });

  it('sends no now image for a single sample or when every sample is next to the newest', () => {
    expect(splitGridForNow(at(0.1875), true)).toEqual({ grid: at(0.1875), now: null });
    const close = at(0.375, 0.1875);
    expect(splitGridForNow(close, true)).toEqual({ grid: close, now: null });
    expect(splitGridForNow([], true)).toEqual({ grid: [], now: null });
  });

  it('a still screen held to two samples still splits into one cell and the now image', () => {
    const { grid, now: n } = splitGridForNow(at(6, 0.1875), true);
    expect(grid).toHaveLength(1);
    expect(n).not.toBeNull();
  });
});
