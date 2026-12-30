/**
 * Plays what companions do by themselves (T845): which step runs now, on which spot of the ground it is, and which way they look. Pure maths on
 * the walk map; crowd.ts moves the figures.
 *
 * Nothing is remembered from picture to picture. The clock says which step it is (`stepAt`), and from the step follows the spot. So whoever
 * opens the island in the middle sees the middle, and two who do something together need not be told about each other.
 */
import { stepAt, WAY_SECONDS, type TownPlay, type Where } from '../../../../../shared/townActs';
import { DOORS } from '../layout';
import type { Vec3 } from '../math';
import type { Spot, WalkMap } from '../walkmap';
import { isFishing, roomOf, standsAt, watches } from './kinds';
import { ACROSS, anchorsOf, headOf, NEARER, type Anchor } from './places';

/** Tiles a second for a few steps about, and how far those go. */
export const STROLL_SPEED = 1.15;
const FEW = 1.15;
/** From this many seconds on a walk goes to the next spot of the same place and back. */
const FAR_S = 8;

export interface Now {
  step: number;
  round: number;
  /** Seconds since this step began, its way too. */
  into: number;
  /** Where that is, and whether they are a few steps off (1) or at the next spot (2). */
  where: Where;
  off: 0 | 1 | 2;
}

const moves = (p: TownPlay, i: number): boolean => { const s = p.steps[i]; return !s.to && s.pose === 'walk'; };

/** It begins with a few steps and has no steps back: those lead up to the thing, and there they stay. */
const comesUp = (p: TownPlay): boolean => moves(p, 0) && p.steps.filter((_, i) => moves(p, i)).length === 1;

/** Each next one of a group is this much later, so they walk one behind the other, never in the same spot. */
const LATER_MS = 450;

export function nowOf(p: TownPlay, ms: number): Now {
  const { step, round, left } = stepAt(p, ms - p.role * LATER_MS), s = p.steps[step], long = s.seconds + (s.to ? WAY_SECONDS : 0) || 1;
  // Back to where they last went, over the start of this round if need be.
  const before: number[] = [], first = round ? p.again : 0;
  for (let i = step; i >= first; i--) before.push(i);
  const here = before.findIndex((i) => p.steps[i].to), n = before.slice(0, here < 0 ? undefined : here).filter((i) => moves(p, i));
  if (round) { for (let i = p.steps.length - 1; i > step; i--) before.push(i); for (let i = first - 1; i >= 0; i--) before.push(i); }
  const at = before.find((i) => p.steps[i].to), far = n.some((i) => p.steps[i].seconds >= FAR_S);
  return { step, round, into: long - left, where: at === undefined ? p.where : p.steps[at].to!, off: n.length % 2 && !comesUp(p) ? (far ? 2 : 1) : 0 };
}

/** The same for everybody in it. The one who leads stands first in `with` of the others. */
export const groupOf = (p: TownPlay, self: string): string => `${p.role ? p.with[0] : self} ${p.key}`;

const hash = (s: string): number => { let n = 7; for (let i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) % 99991; return n; };

/** Where each of a group stands, from its middle: across the screen, and back. Nobody hides anybody. */
export function seatIn(role: number, n: number, room: number): [number, number] {
  if (n < 2) return [0, 0];
  if (n === 2) return [(role ? 0.5 : -0.5) * room, 0];
  if (n === 3) return [[-0.92, 0.92, 0][role] ?? 0, role === 2 ? 0.42 : 0];
  return [[-1.2, 1.2, -0.42, 0.42][role % 4], role % 4 > 1 ? 0.5 : 0];
}

/** The door somebody is busy with. */
export const doorOf = (p: TownPlay, w: Where): readonly [number, number] | undefined => (p.id === 'door_paint' && w.place && !w.spot ? DOORS[w.place as keyof typeof DOORS] : undefined);

/** Its thing is in the water below the falls, so they go where one sees that. */
const AT_FALLS = new Set(['pool_rainbow', 'toy_boat_watch']);

/** One place for a group: an anchor nobody else has. `off` 2: the next one. */
export function anchorFor(p: TownPlay, group: string, w: Where, off: 0 | 1 | 2, taken: (a: Anchor) => boolean): Anchor | null {
  const { role } = p, n = p.with.length + 1, puts = p.things.some((t) => t.at === 'ground' && standsAt(t.what) !== 'water');
  const list = anchorsOf(w).filter((a) => (!isFishing(p) || !a.dry) && (!puts || !a.bare) && (w.spot !== 'pool' || !AT_FALLS.has(p.id) || a.falls)), side = list.filter((a) => (n > 1 ? !a.narrow && a.most !== 1 : !a.group)), room = side.filter((a) => (a.most ?? 4) >= n), fit = room.length ? room : side, use = fit.length ? fit : list;
  if (!use.length) return null;
  if (n > 1 && !fit.length) return use[role % use.length]; // no room side by side: one each
  const door = doorOf(p, w), toDoor = (a: Anchor): number => (door ? Math.hypot(a.at[0] - door[0], a.at[1] - door[1]) : 0);
  const from = hash(group) % use.length, turn = use.map((_, i) => use[(from + i) % use.length]).sort((a, b) => (isFishing(p) ? 0 : +!!b.dry - +!!a.dry) || toDoor(a) - toDoor(b)), first = turn.find((a) => !taken(a)) ?? turn[0];
  return off === 2 ? use[(use.indexOf(first) + 1) % use.length] : first;
}

/** The spot of one of them. */
export function spotIn(map: WalkMap, p: TownPlay, a: Anchor, off: 0 | 1 | 2): Spot {
  const n = p.with.length + 1, [x, back] = a.narrow ? [0, 0] : seatIn(p.role, n, roomOf(p.id)), z = map.heightAt(...nearestTo(map, a.at));
  const at = (dx: number, dy: number): Spot => ({ x: a.at[0] + ACROSS[0] * dx - NEARER[0] * dy, y: a.at[1] + ACROSS[1] * dx - NEARER[1] * dy });
  const seat = n === 2 && a.seats?.[p.role], own = (seat ? map.nearest(seat[0], seat[1], z, 0.3) : null) ?? map.nearest(...xy(at(x, back)), z, 0.5) ?? map.nearest(...xy(at(0, 0)), z, 1) ?? at(0, 0);
  if (off !== 1 || a.stay) return own;
  const middle = map.nearest(a.at[0], a.at[1], z, 0.5) ?? own;
  for (const d of [FEW, FEW * 0.6]) for (const side of a.hand === 'r' ? [-1, 1] : [1, -1]) {
    if (!map.clear(middle, at(d * side, 0))) continue;
    const q = at(x + d * side, back);
    return map.clear(own, q) ? q : own;
  }
  return own;
}
const xy = (s: Spot): [number, number] => [s.x, s.y];
const nearestTo = (map: WalkMap, at: readonly [number, number]): [number, number] => { const s = map.nearest(at[0], at[1]); return s ? [s.x, s.y] : [at[0], at[1]]; };

/** Which way they look at rest, on the ground. */
export function headIn(p: TownPlay, a: Anchor, sitting: boolean): readonly [number, number] {
  const n = p.with.length + 1, look = headOf((sitting && a.sit) || (isFishing(p) && a.look === 'f' ? 'l' : a.look));
  if (n < 2 || watches(p.id)) return look;
  const [x] = seatIn(p.role, n, 1);
  return x < -0.45 ? headOf('r') : x > 0.45 ? headOf('l') : NEARER;
}

/** Where a thing on the ground is. null: nowhere to put it. */
export function groundOf(map: WalkMap, p: TownPlay, what: string, at: Spot, a: Anchor | null, head: readonly [number, number], big = false): Vec3 | null {
  const n = p.with.length + 1, how = big ? 'side' : standsAt(what), z = map.heightAt(at.x, at.y);
  if ((how === 'water') && a?.water) return a.water;
  const put = (x: number, y: number): Vec3 | null => { const h = map.heightAt(x, y), s = map.nearest(x, y, z, 0.12); return s && Number.isFinite(h) && Math.abs(h - z) < 0.15 ? [x, y, h] : null; };
  if (n > 1 && !big && what !== 'easel' && what !== 'fishing rod' && what !== 'ball of wool' && a) {
    const [x, y] = [a.at[0] + NEARER[0] * 0.18, a.at[1] + NEARER[1] * 0.18];
    return put(x, y) ?? put(a.at[0], a.at[1]) ?? [a.at[0], a.at[1], z];
  }
  if (how === 'feet' || (a?.hand === 'f' && how === 'side')) return put(at.x + NEARER[0] * 0.5, at.y + NEARER[1] * 0.5) ?? put(at.x + NEARER[0] * 0.3, at.y + NEARER[1] * 0.3) ?? [at.x + NEARER[0] * 0.18, at.y + NEARER[1] * 0.18, z];
  if (how === 'under') return [at.x + NEARER[0] * 0.06, at.y + NEARER[1] * 0.06, z];
  if (how === 'pushed') {
    // Beside the feet rather than below them when they go across the screen, so that the hands reach the shaft.
    const x = head[0] * ACROSS[0] + head[1] * ACROSS[1], y = head[0] * NEARER[0] + head[1] * NEARER[1], far = Math.abs(x) > 0.4 ? [Math.sign(x) * 0.6, y * 0.12] : [x * 0.6, y * 0.6];
    return [at.x + ACROSS[0] * far[0] + NEARER[0] * far[1], at.y + ACROSS[1] * far[0] + NEARER[1] * far[1], z];
  }
  // Looking at it: on the side they turn to; seen from the front it stands beside them.
  const side = Math.abs(head[0] * ACROSS[0] + head[1] * ACROSS[1]) > 0.6 ? Math.sign(head[0] * ACROSS[0] + head[1] * ACROSS[1]) : a?.hand === 'l' ? -1 : 1, far = how === 'face' ? (what === 'flower pot' || what === 'pot of soup' ? 0.66 : 0.78) : 0.62;
  if (n > 1 && what === 'easel') { const s = p.role ? -1 : 1; return put(at.x + ACROSS[0] * 0.62 * s, at.y + ACROSS[1] * 0.62 * s) ?? [at.x + ACROSS[0] * 0.5 * s, at.y + ACROSS[1] * 0.5 * s, z]; }
  const sides = how === 'face' ? [side, -side] : a?.hand ? [a.hand === 'l' ? -1 : 1, a.hand === 'l' ? 1 : -1] : [-side, side];
  for (const s of sides) {
    for (const d of a?.hand === 'f' ? [0.36] : [far, far * 0.8]) { const near = a?.hand === 'f' ? 0.3 : 0, q = put(at.x + ACROSS[0] * d * s + NEARER[0] * near, at.y + ACROSS[1] * d * s + NEARER[1] * near); if (q) return q; }
    // Nobody can walk there, but it is ground and not water or the edge.
    if ([0.45, 0.75].every((d) => Math.abs(map.heightAt(at.x + ACROSS[0] * d * s, at.y + ACROSS[1] * d * s) - z) < 0.15)) return [at.x + ACROSS[0] * 0.6 * s, at.y + ACROSS[1] * 0.6 * s, z];
  }
  return [at.x + ACROSS[0] * 0.4 * sides[0] + NEARER[0] * 0.1, at.y + ACROSS[1] * 0.4 * sides[0] + NEARER[1] * 0.1, z];
}
