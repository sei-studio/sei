/**
 * How the island has grown (shared/grow), saved to the account. It is a game with coins that are spent, so two of them cannot be added up:
 * the one that is farther goes on, and gets what the other has more of (known parts, houses, days together, land). Coins are never added,
 * so nothing is paid twice.
 */
import type { Growth } from '../grow';
import { copyOf, emptyDay, GROWTH_VERSION } from '../grow/state';
import { stable } from './book';

/** Only about this computer: what was read here of which transcript, and today's limits. */
type Here = 'today' | 'seen' | 'lines' | 'late';
export type SavedGrowth = Omit<Growth, Here>;
export function savedGrowth(g: Growth): SavedGrowth {
  const { today: _today, seen: _seen, lines: _lines, late: _late, ...rest } = g;
  return { ...rest, clock: { ...g.clock, low: null } };
}

const compare = (a: number | string, b: number | string): number => (a < b ? -1 : a > b ? 1 : 0);
function farther(a: Growth, b: Growth): boolean {
  const by = (g: Growth): (number | string)[] => [g.earned, g.clock.days, g.clock.last, g.quests.next, g.coins, g.rest, g.paid, g.seed, stable(g.board)];
  const x = by(a), y = by(b);
  return (x.map((v, i) => compare(v, y[i])).find((c) => c !== 0) ?? 0) >= 0;
}
const both = <T>(a: Record<string, T>, b: Record<string, T>, of: (x: T, y: T) => T): Record<string, T> => {
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = Object.hasOwn(a, k) ? of(a[k], b[k]) : b[k];
  return out;
};
const most = (a: number, b: number): number => Math.max(a, b);

/** `mine` with `theirs`. `sameComputer`: both counted transcripts of this computer (the island from before signing in). */
export function joinGrowth(mine: Growth, theirs: Growth, sameComputer = false): Growth {
  const [far, other] = farther(mine, theirs) ? [mine, theirs] : [theirs, mine];
  const g = copyOf(far);
  const o = copyOf(other);
  g.owned = both(g.owned, o.owned, Math.min);
  g.did = both(g.did as Record<string, number>, o.did as Record<string, number>, most);
  g.bonds = both(g.bonds, o.bonds, (x, y) => ({ ...(y.days > x.days ? y : x), date: x.date > y.date ? x.date : y.date, did: both(x.did as Record<string, number>, y.did as Record<string, number>, most) }));
  g.homes = both(g.homes, o.homes, (x) => x);
  g.shelf = [...g.shelf, ...o.shelf.filter((x) => !g.shelf.includes(x))].slice(0, 12);
  g.together = most(g.together, o.together);
  g.presents = most(g.presents, o.presents);
  g.quests.done = most(g.quests.done, o.quests.done);
  if ((compare(o.lands, g.lands) || compare(o.stage, g.stage) || compare(o.paid, g.paid)) > 0) Object.assign(g, { lands: o.lands, stage: o.stage, paid: o.paid });
  const here = copyOf(mine);
  g.seen = here.seen;
  g.lines = here.lines;
  g.late = here.late;
  if (sameComputer) {
    g.seen = [...new Set([...theirs.seen, ...here.seen])];
    g.lines = both(here.lines, theirs.lines, most);
    g.late = both(here.late, theirs.late, Math.min);
  }
  g.today = mine.clock.date === g.clock.date ? here.today : sameComputer && theirs.clock.date === g.clock.date ? copyOf(theirs.today) : emptyDay();
  if (far !== mine) g.clock.low = null;
  return g;
}

export const isNewerGrowth = (raw: unknown): boolean => Number((raw as { v?: unknown } | null)?.v) > GROWTH_VERSION;
