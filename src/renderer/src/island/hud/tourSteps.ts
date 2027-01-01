/**
 * The tour of the island (T904): its steps, what counts as having done one, and where the box and the light go. Pure. Drawn by Tour.tsx.
 * The step is kept in `island_seen.tour`, so it goes on after a restart; "done" is the end of it, and Settings can start it again.
 */
import { TOUR_DONE, type IslandSeen } from '../../lib/stores/useIslandStore';
import { EDGE, type Rect, type Size, type Point } from '../follow';
import type { PlaceId } from '../sceneFactory';

export interface TourStep {
  id: string;
  /** Where Sui goes. */
  at: PlaceId;
  /** The buildings in the light. */
  lit: readonly string[];
  /** The buttons in the light, by their `data-key`. */
  keys?: readonly string[];
  /** Opening one of these (a box, a page or a window, by its kind) is the step itself: the next one follows after it. */
  doneBy?: readonly string[];
  /** The view keeps its middle: what is in the light is on two sides. */
  wide?: boolean;
}

export const STEPS: readonly TourStep[] = [
  { id: 'hello', at: 'yourHouse', lit: ['yourHouse'] },
  { id: 'talk', at: 'campfire', lit: ['campfire'], keys: ['chat', 'call'], doneBy: ['chat', 'call', 'voice-call'] },
  { id: 'terminal', at: 'terminal', lit: ['terminal'], doneBy: ['awaken', 'add-character', 'home', 'sui-meet'] },
  { id: 'workshop', at: 'workshop', lit: ['workshop'], doneBy: ['workshop', 'character'] },
  { id: 'backseat', at: 'tower', lit: ['tower'], keys: ['call'], doneBy: ['call', 'voice-call', 'share-screen'] },
  { id: 'play', at: 'portal', lit: ['portal', 'arcade'], keys: ['play'], doneBy: ['portal', 'arcade', 'games-picker'], wide: true },
  { id: 'guild', at: 'guild', lit: ['guild'], doneBy: ['quests'] },
  { id: 'end', at: 'yourHouse', lit: ['yourHouse'], keys: ['help'] },
];

/** Where the player is in the tour; null: it is over, or nothing is known yet. A step that no longer exists starts it again. */
export function tourStep(seen: IslandSeen | null): number | null {
  if (!seen || seen.tour === TOUR_DONE) return null;
  return Math.max(0, STEPS.findIndex((s) => s.id === seen.tour));
}

export function stepAfter(i: number): string {
  return STEPS[i + 1]?.id ?? TOUR_DONE;
}

const over = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/** Air between the box and what it is about. */
const AIR = 28;
const GRID = 32;

/**
 * The box goes next to the first thing in the light, on the side where it hides the least: never what is in the light, if there is any
 * other way. `before`: the side it is on now, kept unless another one is clearly better.
 */
export function tourSpot(town: Size, box: Size, lit: readonly Rect[], taken: readonly Rect[], before?: string): Point & { side: string } {
  const right = Math.max(EDGE, town.w - EDGE - box.w);
  const low = Math.max(EDGE, town.h - EDGE - box.h);
  const spot = (x: number, y: number): Point => ({ x: Math.min(right, Math.max(EDGE, x)), y: Math.min(low, Math.max(EDGE, y)) });
  const home = lit[0];
  const level = home ? (home.top + home.bottom) / 2 - box.h / 2 : 0;
  const middle = home ? (home.left + home.right) / 2 - box.w / 2 : 0;
  const sides: [string, Point][] = home
    ? [
        ['left', spot(home.left - AIR - box.w, level)],
        ['right', spot(home.right + AIR, level)],
        ['over', spot(middle, home.top - AIR - box.h)],
        ['under', spot(middle, home.bottom + AIR)],
        // A small window: a corner may be all there is.
        ['low-left', spot(EDGE, low)],
        ['high-left', spot(EDGE, EDGE)],
        ['high', spot((town.w - box.w) / 2, EDGE)],
      ]
    : [['low', spot((town.w - box.w) / 2, low)]];
  // Nothing of these is free: anywhere, the nearer the better.
  const far = sides.length;
  if (home) for (let y = EDGE; y <= low; y += GRID) for (let x = EDGE; x <= right; x += GRID) sides.push([`${x} ${y}`, { x, y }]);
  let best = sides[0];
  let least = Infinity;
  sides.forEach(([side, p], i) => {
    const r = { left: p.x, top: p.y, right: p.x + box.w, bottom: p.y + box.h };
    const hidden = lit.reduce((n, b) => n + 4 * over(r, b), 0) + taken.reduce((n, b) => n + 4 * over(r, b), 0);
    const away = i < far ? i * 0.01 : far * 0.01 + (Math.abs(p.x - sides[0][1].x) + Math.abs(p.y - sides[0][1].y)) / 10_000;
    const cost = hidden / (box.w * box.h) + away - (side === before ? 0.06 : 0);
    if (cost < least) [best, least] = [[side, p], cost];
  });
  return { ...best[1], side: best[0] };
}

/** The steps of the light's edge, as in a picture of large pixels. */
const STEP = 8;
const snap = (v: number): number => Math.round(v / STEP) * STEP;

/** A round light over `r`, as rows of rectangles. */
export function light(r: Rect, more = 0): string {
  const cx = snap((r.left + r.right) / 2);
  const cy = snap((r.top + r.bottom) / 2);
  const rx = snap(((r.right - r.left) / 2) * 1.2 + more);
  const ry = snap(((r.bottom - r.top) / 2) * 1.2 + more);
  let path = '';
  for (let y = -ry; y < ry; y += STEP) {
    const m = (y + STEP / 2) / ry;
    const w = snap(rx * Math.sqrt(Math.max(0, 1 - m * m)));
    if (w) path += `M${cx - w} ${cy + y}h${2 * w}v${STEP}h${-2 * w}z`;
  }
  return path;
}

/** A light with corners, for the buttons. */
export function boxLight(r: Rect, more = 0): string {
  const [l, t, w, h] = [snap(r.left) - more, snap(r.top) - more, snap(r.right - r.left) + 2 * more, snap(r.bottom - r.top) + 2 * more];
  return `M${l} ${t}h${w}v${h}h${-w}z`;
}
