/**
 * T742 r3 (261220): private windows kept out of the pictures, by the OS's own
 * window list instead of by a model.
 *
 * On a whole-screen share, main reads where the OS is drawing a notification
 * right now (macOS: Notification Center's windows, from the bundled
 * sei-mac-input helper; see main/backseat/privateWindows.ts) and hands the
 * renderer a short list of "cover spans": a rectangle of the shared display
 * and the time it was on screen. The capture worker paints every span that
 * overlaps a frame's capture time over that frame when it builds a look, so
 * the toast's pixels never reach the grid, the "right now" image, or the
 * small copy main sends back as the previous look.
 *
 * Pure geometry and timing, shared by main (tests) and the worker.
 */

/** A rectangle as fractions of the shared display, end exclusive. */
export interface CoverRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One private window, while it was on screen. Times are epoch ms (Date.now()
 *  in main and in the worker read the same clock). */
export interface CoverSpan {
  rect: CoverRect;
  /** The first poll that saw it. */
  from: number;
  /** The first poll that no longer saw it; null while it is still up. */
  to: number | null;
}

/**
 * Covered this long before the first poll that saw the window. It pays for
 * the poll interval and the banner's slide-in, which starts before the window
 * reaches the bounds the window list reports. Retroactive covering is free:
 * a look is composited from the ring when it is taken, so a frame captured
 * just before the poll noticed the banner is still covered.
 */
export const COVER_LEAD_MS = 1500;
/** Covered this long after the first poll that no longer saw it (fade-out). */
export const COVER_TRAIL_MS = 400;
/** Spans that ended longer ago than this can no longer touch any frame in the
 *  ring (BUFFER_MS plus slack), so they are dropped. */
export const COVER_KEEP_MS = 30_000;

/** The fill painted over a private window: flat, mid-dark, and named in the
 *  look's note so the companion knows what it is. */
export const COVER_FILL = '#3c3c3c';

/** Spans that touch a frame captured at `at`. */
export function coversAt(spans: readonly CoverSpan[], at: number): CoverRect[] {
  const out: CoverRect[] = [];
  for (const s of spans) {
    if (at < s.from - COVER_LEAD_MS) continue;
    if (s.to !== null && at > s.to + COVER_TRAIL_MS) continue;
    out.push(s.rect);
  }
  return out;
}

/** Clamp to the unit square; null when nothing of it is left. */
export function clampRect(r: CoverRect): CoverRect | null {
  const x0 = Math.max(0, Math.min(1, r.x0));
  const y0 = Math.max(0, Math.min(1, r.y0));
  const x1 = Math.max(0, Math.min(1, r.x1));
  const y1 = Math.max(0, Math.min(1, r.y1));
  if (!(x1 > x0) || !(y1 > y0)) return null;
  return { x0, y0, x1, y1 };
}

/**
 * Where a cover lands in pixels, for a picture drawn at (dx, dy, dw, dh).
 * Rounded OUTWARD, so a half pixel of the window is never left at an edge.
 */
export function coverPixels(
  r: CoverRect,
  box: { x: number; y: number; w: number; h: number },
): { x: number; y: number; w: number; h: number } | null {
  const c = clampRect(r);
  if (!c || box.w <= 0 || box.h <= 0) return null;
  const x0 = Math.floor(box.x + c.x0 * box.w);
  const y0 = Math.floor(box.y + c.y0 * box.h);
  const x1 = Math.ceil(box.x + c.x1 * box.w);
  const y1 = Math.ceil(box.y + c.y1 * box.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Where a source of srcW x srcH lands when drawn fitted (aspect kept, centred)
 * into a dw x dh box at (dx, dy). The same arithmetic as the worker's
 * drawFitted, so a cover lands on the picture and not on its bars.
 */
export function fittedBox(
  srcW: number,
  srcH: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): { x: number; y: number; w: number; h: number } {
  if (!srcW || !srcH) return { x: dx, y: dy, w: 0, h: 0 };
  const scale = Math.min(dw / srcW, dh / srcH);
  const w = srcW * scale;
  const h = srcH * scale;
  return { x: dx + (dw - w) / 2, y: dy + (dh - h) / 2, w, h };
}

/**
 * A rect inside the shared display expressed in the coordinates of a crop of
 * it (the "right now" image is cut inside the picture's bars). Fractions of
 * the crop; may fall outside [0,1], which coverPixels clamps away.
 */
export function rectInCrop(r: CoverRect, crop: CoverRect): CoverRect {
  const w = crop.x1 - crop.x0 || 1;
  const h = crop.y1 - crop.y0 || 1;
  return {
    x0: (r.x0 - crop.x0) / w,
    y0: (r.y0 - crop.y0) / h,
    x1: (r.x1 - crop.x0) / w,
    y1: (r.y1 - crop.y0) / h,
  };
}

/** Validate spans that crossed IPC (the worker trusts nothing it is handed). */
export function sanitizeSpans(raw: unknown): CoverSpan[] {
  if (!Array.isArray(raw)) return [];
  const out: CoverSpan[] = [];
  for (const s of raw.slice(0, 64)) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    const r = o.rect as Record<string, unknown> | undefined;
    const from = o.from;
    const to = o.to;
    if (!r || typeof from !== 'number' || !Number.isFinite(from)) continue;
    if (to !== null && (typeof to !== 'number' || !Number.isFinite(to))) continue;
    const nums = [r.x0, r.y0, r.x1, r.y1];
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    const rect = clampRect({ x0: r.x0 as number, y0: r.y0 as number, x1: r.x1 as number, y1: r.y1 as number });
    if (!rect) continue;
    out.push({ rect, from, to: to as number | null });
  }
  return out;
}
