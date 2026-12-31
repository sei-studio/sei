/**
 * Where activities take place (T845), looked for by hand in both views the town is seen from, the start and the front (acts.test.ts measures it):
 * nothing hides somebody there, and nobody stands in a door. Every place has more than one spot, so two activities can be there at once.
 */
import { WAY_SECONDS, type ActIcon, type TownPlay, type Where } from '../../../../../shared/townActs';
import type { Vec3 } from '../math';

/** Ways to look, as the player sees it: at them, to the left, to the right, away. In both views these are the same on the screen. */
export type Look = 'f' | 'l' | 'r' | 'b';
const c = Math.cos(Math.PI / 8), s = Math.sin(Math.PI / 8);
/** To the right on the screen in both views, a little up in one and down in the other; and towards the player. */
export const ACROSS: readonly [number, number] = [c, -s], NEARER: readonly [number, number] = [s, c];
export const headOf = (l: Look): readonly [number, number] => (l === 'f' ? NEARER : l === 'r' ? ACROSS : l === 'l' ? [-c, s] : [-s, -c]);

export interface Anchor {
  at: readonly [number, number];
  /** Standing there they look this way, sitting that way. */
  look: Look;
  sit?: Look;
  /** On which side a thing beside them stands. Missing: where there is room. */
  hand?: 'l' | 'r' | 'f';
  /** Room for one only. */
  narrow?: boolean;
  /** So many can be seen side by side here; missing: four. */
  most?: number;
  /** A few steps from here they would be out of sight. */
  stay?: boolean;
  /** Not for one alone: too far from what the place is about. */
  group?: boolean;
  /** One sees the water below the falls from here. */
  falls?: boolean;
  /** No level ground beside them to put a thing on. */
  bare?: boolean;
  /** No place to hold a fishing rod out from. */
  dry?: boolean;
  /** Two do not sit side by side but here. */
  seats?: readonly (readonly [number, number])[];
  /** Where a toy boat swims, or crumbs fall. */
  water?: Vec3;
}
const a = (x: number, y: number, look: Look = 'f', more: Partial<Anchor> = {}): Anchor => ({ at: [x, y], look, ...more });
const one = { narrow: true } as const;
/** Before the waterfall, and where the river runs slowly. */
export const POOL: Vec3 = [11.35, 1.55, 0.74], RIVER: Vec3 = [12.1, 6.95, 0.74], LOW: Vec3 = [12.3, 11.45, 0.74];
const HOMES: Record<string, readonly Anchor[]> = {
  yourHouse: [a(8.85, 11.45), a(10.35, 11.2)],
  house1: [a(2.75, 13.15, 'f', { most: 2 }), a(1.75, 12.75, 'f', one), a(3.5, 13.35), a(2.45, 14.15, 'f', one)],
  house2: [a(6.4, 14.85), a(4.95, 14.75), a(4.05, 14.8, 'f', one)],
  house3: [a(13.55, 6.4, 'f', { most: 2, stay: true }), a(15.95, 7.95, 'f', one), a(13.45, 5.6, 'f', { most: 1, stay: true })],
  house4: [a(5.05, 3.95), a(4.35, 1.65, 'f', one), a(4.55, 3.4, 'f', one)],
  house5: [a(13.5, 11.25)],
  guild: [a(6.05, 3.95), a(8.6, 3.85), a(7.35, 3.95), a(5.1, 3.95, 'r')],
};
export const ANCHORS: Readonly<Record<string, readonly Anchor[]>> = {
  ...HOMES,
  ...Object.fromEntries(Object.entries(HOMES).map(([k, l]) => [`garden ${k}`, [...l].reverse()])),
  clearing: [a(8.1, 6.1, 'f', { ...one, hand: 'l' }), a(7.45, 10.05, 'f', { hand: 'r', most: 3 }), a(6.2, 5.6, 'f', { hand: 'r' }), a(8.85, 6.5, 'f', { ...one, hand: 'l', stay: true }), a(7.2, 5.15, 'f', { hand: 'l', most: 1 }), a(8.25, 10.65, 'f', { group: true })],
  bigTree: [a(2.45, 9.65), a(1.75, 10.2, 'f', { most: 1, hand: 'r' }), a(3.3, 9.4, 'f', { most: 1, bare: true })],
  bridge: [a(11.85, 5.65, 'f', { water: RIVER, most: 3 }), a(11.1, 5.7, 'f', { ...one, water: RIVER }), a(12.65, 5.65, 'f', { ...one, water: RIVER })],
  river: [a(13.05, 11.1, 'l', { hand: 'r', water: LOW, seats: [[13.05, 11.2], [13.05, 10.35]] }), a(10.8, 4.75, 'r', { ...one, hand: 'l', water: [11.7, 4.9, 0.74] })],
  pool: [a(12.95, 1.75, 'l', { ...one, stay: true, hand: 'r', falls: true, water: [11, 1.45, 0.74] }), a(10.75, 4.6, 'r', { ...one, hand: 'l', water: [11.75, 3.9, 0.74] }), a(9.4, 3.95, 'r', { hand: 'l', falls: true, water: POOL, group: true })],
  jetty: [a(6.85, 16.05), a(6.6, 14.85, 'f', { dry: true })],
  /** For whoever does not sit on one of the logs. */
  campfire: [a(6.85, 9.65, 'l', { hand: 'f' }), a(6.95, 8.85, 'l', { ...one, stay: true, hand: 'f' }), a(6.75, 10.6, 'l', { ...one, hand: 'f' })],
  tower: [a(-2.4, 14.35, 'f', { most: 1 }), a(-2.05, 14.3, 'f', { group: true }), a(-1.7, 14.3, 'f', one), a(-4.75, 14.35, 'l', one)],
  terminal: [a(5.75, 6.4, 'l', { hand: 'r', most: 2 }), a(6.35, 5.7, 'l', { hand: 'r' })],
  arcade: [a(14.05, -2.35, 'f', { most: 2, hand: 'l' }), a(14.1, -1.7, 'f', one), a(10.65, -2.7, 'f', one)],
  workshop: [a(7.45, 14.2, 'r', { hand: 'l' }), a(6.75, 14.6, 'r', { ...one, hand: 'r' })],
  portal: [a(17.95, 4.05, 'l', { most: 1 }), a(13.35, 5.55, 'r', { hand: 'l', most: 1, stay: true })],
  stairs: [a(8.95, 5.15, 'f', one), a(8.95, 5.9, 'f', one), a(8.45, 5.95, 'f', { group: true })],
  lantern: [a(10.45, 4.75, 'l', one), a(14.05, 2.75, 'l', one)],
  stoneFace: [a(5.75, 5.6, 'r', { hand: 'l' }), a(7.4, 5.6, 'l', { hand: 'r', most: 2 })],
  stoneHand: [a(18.05, 1.3, 'l', one), a(17.95, 2.3, 'f', one)],
};
const keyOf = ({ place, spot }: Where): string => (spot === 'garden' ? `garden ${place}` : spot === 'path' ? 'clearing' : spot ?? place ?? 'clearing');
/** Empty: nobody has looked for a spot there. */
export const anchorsOf = (w: Where): readonly Anchor[] => ANCHORS[keyOf(w)] ?? [];

/** Shown this long at the start of a step, and in a long one again now and then. */
const ICON_S = 4, AGAIN_S = 15;
export function stepIcon(p: TownPlay, now: { step: number; into: number }): ActIcon | null {
  const s = p.steps[now.step], t = now.into - (s.to ? WAY_SECONDS : 0);
  return s.icon && t >= 0 && t % AGAIN_S < ICON_S ? s.icon : null;
}
