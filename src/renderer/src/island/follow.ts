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

/** Her words, moved over when the field stands next to her and reaches as high. Pure. */
export function besideField(town: Size, say: Point, size: Size, field: Point, fieldSize: Size): Point {
  const gap = 8;
  if (say.y + size.h + gap <= field.y || say.x + size.w <= field.x || field.x + fieldSize.w <= say.x) return say;
  const x = say.x < field.x ? field.x - gap - size.w : field.x + fieldSize.w + gap;
  return x < EDGE || x + size.w > town.w - EDGE ? say : { ...say, x };
}
