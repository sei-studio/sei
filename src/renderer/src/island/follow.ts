/**
 * Boxes that stay at a figure or a building while the town moves under them
 * (T845). Written straight to the style: a state update every frame would
 * re-render the field under the player's typing.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';

/** Room between a box and the edge of the town. */
export const EDGE = 24;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where it is on screen now: over its head or roof, or at its foot. Null when it is not there. */
export type Anchor = (spot?: 'over' | 'foot') => Point | null;

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function moveTo(el: HTMLElement, x: number, y: number): void {
  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

/** Calls back after each picture of the town. */
export type Drawn = (f: () => void) => () => void;

/** Runs `place` after every render and after every picture of the town. */
export function useFollow(place: () => void, drawn: Drawn): void {
  const ref = useRef(place);
  ref.current = place;
  useLayoutEffect(() => ref.current());
  useEffect(() => drawn(() => ref.current()), [drawn]);
}

export interface Size {
  w: number;
  h: number;
}

/**
 * Where the quick-chat field goes: under her feet, or next to her when the
 * window ends too soon below. Pure.
 */
export function fieldSpot(town: Size, box: Size, head: Point, foot: Point): Point {
  const x = clamp(head.x - box.w / 2, EDGE, Math.max(EDGE, town.w - EDGE - box.w));
  const low = town.h - EDGE - box.h;
  const under = foot.y + 12;
  if (under <= low) return { x, y: under };
  // Half a figure and some air, whatever the zoom.
  const aside = Math.max(36, (foot.y - head.y) * 0.6) + 12;
  const right = head.x + aside;
  const y = Math.max(EDGE, low);
  if (right + box.w <= town.w - EDGE) return { x: right, y };
  return { x: Math.max(EDGE, head.x - aside - box.w), y };
}

/** What stands over a head or roof, kept in the town. Pure. */
export function overSpot(town: Size, box: Size, at: Point, minTop = EDGE): Point {
  return {
    x: clamp(at.x - box.w / 2, EDGE, Math.max(EDGE, town.w - EDGE - box.w)),
    y: clamp(at.y - 16 - box.h, minTop, Math.max(minTop, town.h - EDGE - box.h)),
  };
}

/** The faces in the top left corner stay free. */
export const MIN_TOP = 96;
/** The same when a title stands under the player's name. */
const TITLED_TOP = 140;
export const topOf = (town: ParentNode): number => (town.querySelector('[data-titled]') ? TITLED_TOP : MIN_TOP);

export type Side = 'over' | 'left' | 'right';
/** Room for the point on the side of a box, and from its corners. */
const POINT = 14;
const CORNER = 26;
/** Air between her words and the field. */
const GAP = 8;

export interface SaySpot extends Point {
  /** `under`: under the field, without a point. */
  side: Side | 'under';
  /** Where the point is, along the bottom or down the side. */
  tail: number;
}

/**
 * Her words: over her head, moved only as far as the window asks, with her in
 * plain sight between them and the field. Next to her when the window ends too
 * soon above, or under the field when there is no room there either. The roof behind them is hidden for that long. Pure.
 */
export function saySpot(town: Size, say: Size, head: Point, foot: Point, field: Point, fieldSize: Size): SaySpot {
  const off = (x: number, y: number): number =>
    x < field.x + fieldSize.w && field.x < x + say.w && y + say.h + GAP > field.y && y < field.y + fieldSize.h + GAP ? field.y - GAP - say.h : y;
  const over = overSpot(town, say, head);
  const y = off(over.x, over.y);
  if (y >= EDGE && y + say.h <= head.y) return { x: over.x, y, side: 'over', tail: clamp(head.x - over.x, POINT, say.w - POINT) };
  const aside = Math.max(18, (foot.y - head.y) * 0.4) + POINT;
  const side = head.x + aside + say.w <= town.w - EDGE ? 'right' : 'left';
  const x = side === 'right' ? head.x + aside : head.x - aside - say.w;
  const level = (head.y + foot.y) / 2;
  const beside = off(x, clamp(level - say.h / 2, EDGE, Math.max(EDGE, town.h - EDGE - say.h)));
  if (beside < EDGE || x < EDGE) return { x: over.x, y: field.y + fieldSize.h + GAP, side: 'under', tail: 0 };
  return { x, y: beside, side, tail: clamp(level - beside, POINT, say.h - POINT) };
}

function shared(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

/**
 * A box about a building, off the roofs. Over it as long as nothing is hidden
 * there; otherwise beside it, when there is free sky. `level` is the height a
 * box beside it is at. `home`: the building the box is about, the last one to
 * hide; without it, the one it would hide most of. Pure.
 */
export function freeSpot(
  town: Size,
  s: Size,
  head: Point,
  level: number,
  roofs: readonly Rect[],
  o: { over: Point; home?: Rect; before?: Side; minTop?: number },
): Point & { side: Side } {
  const at = (p: Point): Rect => ({ left: p.x, top: p.y, right: p.x + s.w, bottom: p.y + s.h });
  const hidden = (r: Rect): number => (roofs.reduce((sum, b) => sum + shared(r, b), 0) + (o.home ? 2 * shared(r, o.home) : 0)) / Math.max(1, s.w * s.h);
  const over = at(o.over);
  let best: Point & { side: Side } = { ...o.over, side: 'over' };
  let least = hidden(over);
  if (least < 0.03 || roofs.length === 0) return best;
  const minTop = o.minTop ?? MIN_TOP;
  const home = o.home ?? roofs.reduce((a, b) => (shared(over, b) > shared(over, a) ? b : a));
  // Not back and forth while the town turns.
  if (o.before && o.before !== 'over') least += 0.08;
  const right = Math.max(home.right, head.x) + POINT;
  const left = Math.min(home.left, head.x) - POINT - s.w;
  for (const side of ['right', 'left'] as const) {
    const x = side === 'right' ? right : left;
    if (x < EDGE || x + s.w > town.w - EDGE) continue;
    for (const down of [s.h - CORNER, s.h / 2, CORNER]) {
      const y = clamp(level - down, minTop, Math.max(minTop, town.h - EDGE - s.h));
      const far = Math.abs(side === 'right' ? x - head.x : head.x - (x + s.w));
      const cost = hidden(at({ x, y })) + 0.1 + far / 3000 - (o.before === side ? 0.08 : 0);
      if (cost >= least) continue;
      least = cost;
      best = { x, y, side };
    }
  }
  return best;
}
