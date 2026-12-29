/**
 * Boxes that stay at a figure or a building while the town moves under them
 * (T845). Written straight to the style: a state update every frame would
 * re-render the field under the player's typing.
 */
import { useLayoutEffect, useRef } from 'react';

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

/** Runs `place` after every render, and with every frame while `live`. */
export function useFollow(place: () => void, live: boolean): void {
  const ref = useRef(place);
  ref.current = place;
  useLayoutEffect(() => ref.current());
  useLayoutEffect(() => {
    if (!live) return;
    let raf = 0;
    const tick = (): void => {
      ref.current();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live]);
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
