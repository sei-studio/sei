/** Where the games of the Portal lie (T904). All numbers in CSS px inside the page under its bar. No gaps: every edge is shared. */
export interface Rect { x: number; y: number; w: number; h: number }

const line = (n: number, W: number, y: number, h: number): Rect[] => Array.from({ length: n }, (_, i) => { const x = Math.round((i * W) / n); return { x, y, w: Math.round(((i + 1) * W) / n) - x, h }; });
const stack = (rows: number[], W: number, H: number): Rect[] => rows.flatMap((n, r) => { const y = Math.round((r * H) / rows.length); return line(n, W, y, Math.round(((r + 1) * H) / rows.length) - y); });
/** n games in r rows, as even as it goes; the longer rows are below. 7 in 2 = [3, 4]. */
const split = (n: number, r: number): number[] => Array.from({ length: r }, (_, i) => Math.floor(n / r) + (i >= r - (n % r) ? 1 : 0));

/** First view: every game a tile, the page is full. Takes the rows whose tiles are most alike and closest to 4:3. */
export function tiles(n: number, W: number, H: number): Rect[] {
  let best = [n], least = Infinity;
  for (let r = 1; r <= n; r++) {
    const rows = split(n, r), alike = Math.log(Math.max(...rows) / Math.min(...rows));
    const cost = rows.reduce((s, c) => s + (c / n) * Math.abs(Math.log((W / c) / (H / r) / 1.35)), 0) + 1.2 * alike;
    if (cost < least - 1e-9) { least = cost; best = rows; }
  }
  return stack(best, W, H);
}

export interface Preview { big: Rect; shelf: number; spots: Rect[] }
/** A game is chosen: it fills the page down to the shelf, where the others lie. `spots` leaves the chosen one out and starts at the shelf's top. */
export function preview(n: number, W: number, H: number): Preview {
  const others = n - 1, row = Math.max(3, Math.floor(W / 160)), r = Math.max(1, Math.ceil(others / row));
  const one = Math.round(Math.min(r > 1 ? 128 : 176, (H * (r > 1 ? 0.36 : 0.26)) / r)), h = others ? one * r : 0;
  return { big: { x: 0, y: 0, w: W, h: H - h }, shelf: h, spots: others ? stack(split(others, r), W, h) : [] };
}

const part = (t: number, from: number, to: number): number => Math.max(0, Math.min(1, (t - from) / (to - from)));
const ease = (t: number): number => 1 - (1 - t) ** 3;

/** How long the way in and the way back take, in milliseconds. */
export const LAST = 360;
/**
 * The way in, t 0 to 1 over LAST ms (the way back is the same with t from 1 to 0): the tile grows over the others, which stay where they
 * are, then the shelf comes up and the words appear. `name`, `words`: how much of them is there; `shelf`: how far it is still down.
 */
export function opening(tile: Rect, big: Rect, t: number): { big: Rect; name: number; shelf: number; words: number } {
  const g = ease(part(t, 0, 0.75)), f = (a: number, b: number): number => a + (b - a) * g;
  return { big: { x: f(tile.x, big.x), y: f(tile.y, big.y), w: f(tile.w, big.w), h: f(tile.h, big.h) }, name: 1 - part(t, 0, 0.25), shelf: 1 - ease(part(t, 0.35, 1)), words: part(t, 0.6, 1) };
}
