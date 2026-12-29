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

export type Side = 'over' | 'left' | 'right';
/** `size`: which of the offered sizes; `tail`: how far down the side it points from. */
export interface Spot extends Point {
  side: Side;
  size: number;
  tail: number;
}

/** Room for the point on the side of a box, and from its corners. */
const POINT = 14;
const CORNER = 26;

function shared(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

/**
 * A box for someone, off the roofs. Over the head as long as nothing is hidden
 * there; otherwise beside the building, when there is free sky next to it.
 * `level` is the height a box beside it points to. `home`: the building the box
 * is about; without it, the one it would hide most of. Pure.
 */
export function freeSpot(
  town: Size,
  sizes: readonly Size[],
  head: Point,
  level: number,
  roofs: readonly Rect[],
  o: { over: Point; home?: Rect; aside?: number; taken?: Rect; before?: Side },
): Spot {
  const at = (p: Point, s: Size): Rect => ({ left: p.x, top: p.y, right: p.x + s.w, bottom: p.y + s.h });
  const hidden = (r: Rect, s: Size): number => roofs.reduce((sum, b) => sum + shared(r, b), 0) / Math.max(1, s.w * s.h);
  const over = at(o.over, sizes[0]);
  let best: Spot = { ...o.over, side: 'over', size: 0, tail: 0 };
  let least = hidden(over, sizes[0]);
  if (least < 0.03 || roofs.length === 0) return best;
  const home = o.home ?? roofs.reduce((a, b) => (shared(over, b) > shared(over, a) ? b : a));
  // Not back and forth with every step she takes.
  if (o.before && o.before !== 'over') least += 0.08;
  const aside = (o.aside ?? 0) + POINT;
  sizes.forEach((s, size) => {
    const right = Math.max(home.right + POINT, head.x + aside);
    const left = Math.min(home.left - POINT, head.x - aside) - s.w;
    for (const side of ['right', 'left'] as const) {
      const x = side === 'right' ? right : left;
      if (x < EDGE || x + s.w > town.w - EDGE) continue;
      for (const down of [s.h - CORNER, s.h / 2, CORNER]) {
        const y = clamp(level - down, MIN_TOP, Math.max(MIN_TOP, town.h - EDGE - s.h));
        const r = at({ x, y }, s);
        if (o.taken && shared(r, o.taken) > 0) continue;
        const far = Math.abs(side === 'right' ? x - head.x : head.x - (x + s.w));
        const cost = hidden(r, s) + 0.1 + far / 3000 + size * 0.02 - (o.before === side ? 0.08 : 0);
        if (cost >= least) continue;
        least = cost;
        best = { x, y, side, size, tail: clamp(level - y, POINT, s.h - POINT) };
      }
    }
  });
  return best;
}

/** Her words, moved over when the field stands next to her and reaches as high. Pure. */
export function besideField(town: Size, say: Point, size: Size, field: Point, fieldSize: Size): Point {
  const gap = 8;
  if (say.y + size.h + gap <= field.y || say.x + size.w <= field.x || field.x + fieldSize.w <= say.x) return say;
  const x = say.x < field.x ? field.x - gap - size.w : field.x + fieldSize.w + gap;
  return x < EDGE || x + size.w > town.w - EDGE ? say : { ...say, x };
}
