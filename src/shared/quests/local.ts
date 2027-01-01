/**
 * What only this computer keeps for the quests (T904): up to where the transcripts were read, which player in a world is ours, and what
 * goes over several sittings. It lies beside the book in the same file, so both are written together, and it is never sent anywhere:
 * names of players are in here. Losing it costs nothing that is in the book.
 */
import { DAY } from '../grow';
import type { Proven } from './facts';

export interface Local {
  /** By companion: everything up to here was counted. */
  read: Record<string, number>;
  /** Minutes east of UTC, from when on. A trip does not move yesterday evening to another day. */
  zones: [from: number, offset: number][];
  draw: { last: number; run: number; guess3: { n: number; since: number }; shown3: { n: number; since: number } };
  /** Names in Minecraft: `me` was said by the player, `alone` was the only person there once, `others` are not the player. */
  names: { me: string[]; alone: string[]; others: string[] };
  /** Which one is you? With what waits for the answer. */
  ask: { names: string[]; deeds: { by: string; id: string; who: string; at: number }[] } | null;
  /** Winters we saw come, by world: the day, the last day somebody was there, whether the player died, and whether days are missing. */
  winters: Record<string, Winter>;
}
export interface Winter {
  at: number;
  day: number;
  seen?: number;
  died?: boolean;
  gap?: boolean;
}
export const emptyLocal = (): Local => ({
  read: {}, zones: [], draw: { last: 0, run: 0, guess3: { n: 0, since: 0 }, shown3: { n: 0, since: 0 } },
  names: { me: [], alone: [], others: [] }, ask: null, winters: {},
});

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const MOST_NAMES = 20, MOST_DEEDS = 40, MOST_WINTERS = 10;
/** A name in a game: short, on one line. */
export const isGameName = (v: unknown): v is string => typeof v === 'string' && /^[^\s\p{C}]{1,32}$/u.test(v);
const names = (v: unknown): string[] => list(v).filter(isGameName).slice(-MOST_NAMES);

export function readLocal(raw: unknown): Local {
  const l = rec(raw), draw = rec(l.draw), who = rec(l.names), ask = rec(l.ask);
  const part = (v: unknown): { n: number; since: number } => ({ n: num(rec(v).n), since: num(rec(v).since) });
  return {
    read: Object.fromEntries(Object.entries(rec(l.read)).filter(([, at]) => num(at) > 0)) as Record<string, number>,
    zones: list(l.zones).filter((z): z is [number, number] => Array.isArray(z) && z.length === 2 && z.every((n) => typeof n === 'number' && Number.isFinite(n))).slice(-20),
    draw: { last: num(draw.last), run: num(draw.run), guess3: part(draw.guess3), shown3: part(draw.shown3) },
    names: { me: names(who.me), alone: names(who.alone), others: names(who.others) },
    ask: names(ask.names).length
      ? {
          names: names(ask.names),
          deeds: list(ask.deeds).map(rec).filter((d) => isGameName(d.by) && typeof d.id === 'string' && typeof d.who === 'string' && num(d.at) > 0).slice(-MOST_DEEDS) as unknown as { by: string; id: string; who: string; at: number }[],
        }
      : null,
    winters: Object.fromEntries(
      Object.entries(rec(l.winters)).filter(([, w]) => num(rec(w).at) > 0).slice(-MOST_WINTERS).map(([k, w]) => [k, { at: num(rec(w).at), day: num(rec(w).day), ...(num(rec(w).seen) ? { seen: num(rec(w).seen) } : {}), ...(rec(w).died === true ? { died: true } : {}), ...(rec(w).gap === true ? { gap: true } : {}) }]),
    ),
  };
}

// ── days ────────────────────────────────────────────────────────────────

/** Minutes east of UTC at this time: what this computer had then, as far as we saw it, else what it says now of that day. */
export function offsetAt(zones: Local['zones'], ms: number): number {
  const z = zones.filter(([from]) => from <= ms).at(-1);
  return z ? z[1] : -new Date(ms).getTimezoneOffset();
}
/** `offset`: of now. */
export function noteZone(l: Local, now: number, offset: number): Local {
  // A clock that was ahead: what it wrote down for later is not known any more.
  const zones = l.zones.filter(([from]) => from <= now);
  return zones.length && zones.at(-1)![1] === offset ? (zones.length === l.zones.length ? l : { ...l, zones }) : { ...l, zones: [...zones, [now, offset] as [number, number]].slice(-20) };
}

// ── who is who in a Minecraft world ─────────────────────────────────────

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const has = (all: readonly string[], name: string): boolean => all.some((x) => same(x, name));
const add = (all: readonly string[], more: readonly string[]): string[] => [...all.filter((x) => !has(more, x)), ...more].slice(-MOST_NAMES);

/** `you`: it was the player. `stranger`: it was not. `ask`: only the player can say. */
export function whoIs(l: Local, by: string, people: readonly string[]): { is: 'you' | 'stranger' } | { is: 'ask'; names: string[] } {
  const all = has(people, by) ? people : [...people, by];
  const { me, alone, others } = l.names;
  if (all.some((n) => has(me, n))) return { is: has(me, by) ? 'you' : 'stranger' };
  const maybe = all.filter((n) => !has(others, n));
  if (!has(maybe, by)) return { is: 'stranger' };
  // They told us their name, and it is not here: another account of theirs, or somebody else.
  if (me.length) return { is: 'ask', names: maybe };
  // Somebody else than the one who was the only person here before: a second account, or a friend on this computer.
  if (maybe.length === 1) return !alone.length || same(alone[0], by) ? { is: 'you' } : { is: 'ask', names: maybe };
  const known = maybe.filter((n) => has(alone, n));
  // Only the first one: whoever was alone here later may be the friend.
  return known.length === 1 && same(known[0], alone[0]) ? { is: same(known[0], by) ? 'you' : 'stranger' } : { is: 'ask', names: maybe };
}
/** Only one person in a world with companions. The first one stays the first. */
export function noteAlone(l: Local, name: string): Local {
  return l.names.alone.length >= MOST_NAMES || has(l.names.alone, name) || has(l.names.others, name) || l.names.me.length ? l : { ...l, names: { ...l.names, alone: add(l.names.alone, [name]) } };
}
export function waitForName(l: Local, names_: readonly string[], deed: { by: string; id: string; who: string; at: number }): Local {
  return { ...l, ask: { names: add(l.ask?.names ?? [], names_), deeds: [...(l.ask?.deeds ?? []), deed].slice(-MOST_DEEDS) } };
}
/** `name` null: none of these. Returns what was waiting and was the player's. */
export function answerName(l: Local, name: string | null): { local: Local; proven: Proven[] } | null {
  if (!l.ask || (name !== null && !has(l.ask.names, name))) return null;
  const { names: asked, deeds } = l.ask;
  const others = asked.filter((n) => name === null || !same(n, name));
  return {
    local: { ...l, ask: null, names: { me: name === null ? l.names.me : add(l.names.me, [name]), alone: l.names.alone.filter((n) => !has(others, n)), others: add(l.names.others, others) } },
    proven: name === null ? [] : deeds.filter((d) => same(d.by, name)).map((d) => ({ id: d.id, who: [d.who], from: d.at, at: d.at })),
  };
}
/** They said a name before the question with that name came here (signing in brings both together): then it is answered. */
export function answered(l: Local): ReturnType<typeof answerName> {
  const name = l.ask?.names.find((n) => has(l.names.me, n));
  return name === undefined ? null : answerName(l, name);
}

// ── a winter in Don't Starve Together ───────────────────────────────────

export function winterCame(l: Local, world: string, day: number, at: number): Local {
  if (!world) return l;
  return { ...l, winters: Object.fromEntries([...Object.entries(l.winters).filter(([k]) => k !== world), [world, { at, day, seen: day }]].slice(-MOST_WINTERS)) };
}
/** A day of winter with somebody there. Nobody knows what happened on a day that is missing. */
export function winterDay(l: Local, world: string, day: number): Local {
  const w = Object.hasOwn(l.winters, world) ? l.winters[world] : undefined;
  if (!w) return l;
  const was = w.seen ?? w.day;
  return day <= was ? l : { ...l, winters: { ...l.winters, [world]: { ...w, seen: day, ...(day > was + 1 ? { gap: true } : {}) } } };
}
export const diedIn = (l: Local, world: string): Local => (Object.hasOwn(l.winters, world) ? { ...l, winters: { ...l.winters, [world]: { ...l.winters[world], died: true } } } : l);
/** Spring: whether it was one whole winter that we saw begin, were there on every day of, and nobody died in. */
export function winterWent(l: Local, world: string, day: number): { local: Local; whole: boolean } {
  const w = Object.hasOwn(l.winters, world) ? l.winters[world] : undefined;
  if (!w) return { local: l, whole: false };
  const { [world]: _gone, ...winters } = l.winters;
  // More days than any winter has: this is another one, and we did not see it begin.
  return { local: { ...l, winters }, whole: !w.died && !w.gap && day <= (w.seen ?? w.day) + 1 && day > w.day && day - w.day <= 45 };
}

// ── signing in ──────────────────────────────────────────────────────────

/**
 * What was kept signed out, for the account of the same player. Can be done twice. How far the transcripts were read is not taken over:
 * they came along as well, and are read again from the beginning.
 */
export function joinLocal(mine: Local, old: Local): Local {
  const me = add(old.names.me, mine.names.me), not = (n: string): boolean => !has(me, n);
  const others = add(old.names.others, mine.names.others).filter(not);
  const alone = [...mine.names.alone, ...old.names.alone.filter((n) => !has(mine.names.alone, n))].filter((n) => !has(others, n)).slice(0, MOST_NAMES);
  const names_ = add(old.ask?.names ?? [], mine.ask?.names ?? []).filter((n) => !has(others, n));
  const deeds = new Map([...(old.ask?.deeds ?? []), ...(mine.ask?.deeds ?? [])].map((d) => [`${d.by} ${d.id} ${d.who} ${d.at}`, d]));
  const winters = { ...old.winters };
  for (const [world, a] of Object.entries(mine.winters)) {
    const b = Object.hasOwn(winters, world) ? winters[world] : a;
    const first = a.at <= b.at ? a : b;
    winters[world] = { at: first.at, day: first.day, seen: Math.max(a.seen ?? a.day, b.seen ?? b.day), ...(a.died || b.died ? { died: true } : {}), ...(a.gap || b.gap ? { gap: true } : {}) };
  }
  const part = (k: 'guess3' | 'shown3'): { n: number; since: number } => {
    const [a, b] = [mine.draw[k], old.draw[k]];
    return a.since === b.since ? { n: Math.max(a.n, b.n), since: a.since } : a.since > b.since ? a : b;
  };
  return {
    ...mine,
    zones: mine.zones.length ? mine.zones : old.zones,
    draw: { last: Math.max(mine.draw.last, old.draw.last), run: mine.draw.last >= old.draw.last ? mine.draw.run : old.draw.run, guess3: part('guess3'), shown3: part('shown3') },
    names: { me, alone, others },
    ask: names_.length ? { names: names_, deeds: [...deeds.values()].sort((a, b) => a.at - b.at).slice(-MOST_DEEDS) } : null,
    winters: Object.fromEntries(Object.entries(winters).sort((a, b) => a[1].at - b[1].at).slice(-MOST_WINTERS)),
  };
}

/** Rows this far back are read again: two that belong together are not always written in the same moment. */
export const LOOK_BACK = 2 * DAY;
