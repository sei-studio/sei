/**
 * 261213d (QA4 should-fix 6): the "right now" image at a readable size.
 *
 * Since 261213 a player's turn showed the newest grid cell again on its own,
 * but that cell is 602x336, so a kill feed, a corner counter or a score was
 * a few grey pixels in it ("it only looks at parts of the screen"). The now
 * image is drawn from the source frame itself instead, at about NOW_AREA
 * pixels (800x450 for 16:9 since 261213e) in the source's own aspect, with black bars the
 * game draws around itself (a 4:3 game in a 16:9 window, a letterboxed
 * cutscene) cut off so the pixels go to the picture. Sent with the player's,
 * event and opening looks, not idle ones. Pure, so it is tested here.
 */

/** Pixels in the now image. 261213e (QA5 should-fix 6): 800x450, about 480
 *  image tokens against 691 at 960x540; small HUD text is still several
 *  pixels tall at this size, against 2-3 in the 602x336 cell. */
export const NOW_AREA = 800 * 450;
/** 261213e: the worker draws each source frame once, at this size, and cuts
 *  every other image (cell, HUD, now) from that copy. The now image is the
 *  largest of them, so this is its size. */
export const BASE_AREA = NOW_AREA;
/** A grey level at or under this is a bar. */
export const NOW_BAR_DARK = 16;
/** Bars are only cut while the picture left is at least this share of each side. */
export const NOW_MIN_CONTENT = 0.5;

export interface NowRect {
  /** Fractions of the source, end exclusive. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const FULL_RECT: NowRect = { x0: 0, y0: 0, x1: 1, y1: 1 };

/** 261213e (QA5 nice-to-have 7): a bar is at least this share of its side.
 *  Letterbox and pillarbox bars are 10% or more (4:3 in 16:9 is 12.5% a
 *  side, 2.39:1 is 12.7%); dark game content at the edge (space, a night
 *  sky) was trimmed by 1-3% and cut HUD text flush against the edge. */
export const NOW_MIN_BAR = 0.04;
/** ...and flat: every pixel in it within this many grey levels. */
export const NOW_BAR_FLAT = 6;

/** The picture inside any uniform dark bars, from a small grey copy of the
 *  whole source (w x h). Full frame when there are none or too much is dark.
 *  Each edge is cut only by a bar that is thick and flat (NOW_MIN_BAR,
 *  NOW_BAR_FLAT), so dark game content is never trimmed. */
export function contentRect(grey: Uint8Array, w: number, h: number, dark = NOW_BAR_DARK): NowRect {
  const rowLit = (y: number): boolean => {
    for (let x = 0; x < w; x++) if (grey[y * w + x] > dark) return true;
    return false;
  };
  const colLit = (x: number, y0: number, y1: number): boolean => {
    for (let y = y0; y < y1; y++) if (grey[y * w + x] > dark) return true;
    return false;
  };
  /** The band [a, b) of rows (or columns) is flat. */
  const flat = (xa: number, xb: number, ya: number, yb: number): boolean => {
    let lo = 255;
    let hi = 0;
    for (let y = ya; y < yb; y++)
      for (let x = xa; x < xb; x++) {
        const v = grey[y * w + x];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    return hi - lo <= NOW_BAR_FLAT;
  };
  const minRows = Math.ceil(h * NOW_MIN_BAR);
  const minCols = Math.ceil(w * NOW_MIN_BAR);
  let y0 = 0;
  while (y0 < h && !rowLit(y0)) y0++;
  let y1 = h;
  while (y1 > y0 && !rowLit(y1 - 1)) y1--;
  if (y0 < minRows || !flat(0, w, 0, y0)) y0 = 0;
  if (h - y1 < minRows || !flat(0, w, y1, h)) y1 = h;
  let x0 = 0;
  while (x0 < w && !colLit(x0, y0, y1)) x0++;
  let x1 = w;
  while (x1 > x0 && !colLit(x1 - 1, y0, y1)) x1--;
  if (x0 < minCols || !flat(0, x0, y0, y1)) x0 = 0;
  if (w - x1 < minCols || !flat(x1, w, y0, y1)) x1 = w;
  if (x1 - x0 < w * NOW_MIN_CONTENT || y1 - y0 < h * NOW_MIN_CONTENT) return FULL_RECT;
  return { x0: x0 / w, y0: y0 / h, x1: x1 / w, y1: y1 / h };
}

/** The now image's size for a source region of `w` x `h` pixels: its aspect,
 *  about `area` pixels, never larger than the region itself. */
export function nowSize(w: number, h: number, area = NOW_AREA): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 0, h: 0 };
  const k = Math.min(1, Math.sqrt(area / (w * h)));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
