/**
 * Where a figure holds something: a point of its 32x48 picture, for the bottom middle of the thing. From the same numbers the arms are drawn
 * with (clothes.ts), so it moves with every breath and step. Facing left is the mirror of facing right.
 */
import { pose } from './body';
import { specOf, type Look } from './look';
import type { PoseKind } from './types';

export type Grip = 'hands' | 'hold' | 'lap' | 'side' | 'mouth';
type At = readonly [number, number];
/** Front, then the side facing right. */
const HANDS: Record<Grip, readonly [At, At]> = {
  hands: [[16, 30], [24, 30]], hold: [[21, 28], [23, 28]], lap: [[16, 29], [20, 29]], side: [[24, 32], [19, 32]], mouth: [[16, 24], [22, 24]],
};
/** Bodies without arms, and the two painted ones: the thing is drawn at the wing or over the lap. */
const NO_ARMS: Record<Grip, readonly [At, At]> = { hands: [[16, 34], [24, 34]], hold: [[24, 33], [24, 33]], lap: [[16, 37], [22, 37]], side: [[27, 36], [24, 36]], mouth: [[16, 28], [25, 28]] };
const PAINTED: Record<string, Record<Grip, readonly [At, At]>> = {
  sui: { hands: [[16, 31], [23, 31]], hold: [[22, 33], [20, 33]], lap: [[16, 40], [20, 40]], side: [[26, 34], [19, 34]], mouth: [[16, 30], [19, 30]] },
  lyra: { hands: [[16, 31], [23, 31]], hold: [[21, 33], [20, 34]], lap: [[16, 41], [21, 41]], side: [[27, 35], [20, 35]], mouth: [[16, 32], [21, 32]] },
};

const specs = new Map<string, { h: number; broad: number; whole: boolean }>();
function bodyOf(figure: string): { h: number; broad: number; whole: boolean } {
  let b = specs.get(figure);
  if (!b) {
    if (specs.size > 60) specs.clear();
    const s = specOf(figure.startsWith('{') ? (JSON.parse(figure) as Look) : {});
    specs.set(figure, (b = { h: s.h ?? 0, broad: s.build === 'broad' || s.build === 'stout' ? 1 : 0, whole: !!s.whole }));
  }
  return b;
}
/** The two that an artist painted have no other poses than those of their sheet. */
export const isPainted = (figure: string): boolean => figure in PAINTED;

/** `row` as in the sheet: 0 front, 1 left, 2 right. null: seen from behind. */
export function gripAt(figure: string, grip: Grip, kind: PoseKind, f: number, row: number): [number, number] | null {
  if (row > 2) return null;
  const own = PAINTED[figure], b = own ? null : bodyOf(figure), t = own ?? (b!.whole ? NO_ARMS : HANDS), [x0, y] = t[grip][row ? 1 : 0];
  const P = pose(kind, f), low = own ? (kind === 'idle' && f === 1 ? 1 : 0) : b!.whole ? (P.sit ? 0 : P.bob) : P.bob + b!.h, x = x0 + (b?.whole ? 0 : (b?.broad ?? 0) * (row ? 1 : grip === 'hold' || grip === 'side' ? 1 : 0));
  return [row === 1 ? 31 - x : x, y + low - (P.up ?? 0)];
}
