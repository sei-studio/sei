/**
 * What the island remembers of a player's growth (T845). One plain object, saved as it is (main/town/growStore.ts).
 *
 * Reading is forgiving in one direction only: what makes no sense is left out, and everything else is kept, so a part that was earned
 * never disappears because something next to it is broken or unknown.
 */
import { DAY, dateOf, newClock, type Clock } from './clock';
import { FINDS, KINDS, PARTS, plantOf, SLOTS, standsOnGround, START_PARTS, type Find, type Kind, type Slot } from './parts';
import { isHex } from './taste';

export const GROWTH_VERSION = 1;

/** One thing in its place. */
export interface Put {
  part: string;
  colour?: string;
  /** Made of this. */
  find?: Find;
  /** The island's age when it was put there. */
  since: number;
  /** `self`: their own idea. `player`: put there by the player. */
  by: 'start' | 'self' | 'player';
}
export interface Home {
  slots: Partial<Record<Slot, Put>>;
  paint: { roof?: string; wall?: string; door?: string; ground?: 'snow' | 'sand' };
  /** On the ground beside their house. */
  yard: Put[];
  /** The island's age when they came, less what they had known each other before. */
  moved: number;
  /** When the next change is due, and how many there were. */
  next: number;
  turns: number;
  /** What stood here not long ago, newest last. */
  had: string[];
}
export interface Bond {
  /** Days on which the two of them did something. Never shown as a number. */
  days: number;
  date: string;
  did: Partial<Record<Kind, number>>;
  /** What they did lately, newest last. */
  lately: { kind: Kind; age: number }[];
}
export type QuestType = 'talk' | 'time' | 'finish' | 'win' | 'days' | 'friends' | 'pair' | 'make' | 'give' | 'wish' | 'plant' | 'new';
export interface Quest {
  id: number;
  /** The day of the island (clock.days) it was asked on. */
  day: number;
  type: QuestType;
  /** With whom; missing: with anybody. */
  who?: string;
  kind?: Kind;
  need: number;
  have: number;
  /** What was counted once and is not counted again: dates, companions. */
  marks: string[];
  /** A wish: this part, made of this. */
  part?: string;
  find?: Find;
  coins: number;
  /** Comes with it. */
  gives: { trophy?: string; find?: Find; finds?: number };
}
export interface Planted {
  plant: string;
  since: number;
}
export type News =
  | { kind: 'welcome'; coins: number; known: number }
  | { kind: 'basket'; coins: number; seeds: number }
  | { kind: 'home'; who: string; slot: Slot | 'yard' | 'roof' | 'wall' | 'door' | 'ground'; part?: string; find?: Find }
  | { kind: 'part'; part: string; find?: Find; why: 'age' | 'did' | 'winter' | 'quest' | 'land' }
  | { kind: 'gift'; who: string; part: string; find?: Find }
  | { kind: 'quest'; id: number }
  | { kind: 'grown'; spot: string; plant: string; stage: number }
  | { kind: 'moved_in'; who: string }
  | { kind: 'land'; land: string; stage: number };

export interface Today {
  /** Minutes together, without counting the same minute twice. */
  spans: [number, number][];
  /** Everything counted today, to see who was there at the same time. */
  who: { who: string; from: number; to: number }[];
  lines: number;
  paid: number;
  finds: number;
  /** Somebody was there today already. */
  met: boolean;
  swaps: number;
}
export interface Growth {
  v: number;
  seed: string;
  /** The coins of the first day were given, and what was before the island was counted. Only this says so. */
  welcomed: boolean;
  clock: Clock;
  coins: number;
  earned: number;
  /** Less than a whole coin, for next time. */
  rest: number;
  finds: Partial<Record<Find, number>>;
  today: Today;
  /** What was counted, by a short mark of its id, newest last. */
  seen: string[];
  /** Typed lines that were counted, by companion and date, newest last. */
  lines: Record<string, number>;
  /** Whose transcript could not be read lately, and from when on it still has to be. */
  late: Record<string, number>;
  did: Partial<Record<Kind, number>>;
  /** Island age when each was done last. */
  last: Partial<Record<Kind, number>>;
  bonds: Record<string, Bond>;
  /** Days with anybody at all, and presents given for them. */
  together: number;
  presents: number;
  /** Known parts and made things, with the island's age. They can be used as often as one likes. */
  owned: Record<string, number>;
  shelf: string[];
  /** Easy, together, longer; and something new to try. */
  board: (Quest | null)[];
  quests: { next: number; done: number; long: number; types: QuestType[]; who: string[]; tried: Kind[] };
  homes: Record<string, Home>;
  you: Pick<Home, 'slots' | 'paint'> & { with?: string };
  ground: Record<string, Put | Planted>;
  /** Finished lands, stages of the next one, and coins put towards its next stage. */
  lands: number;
  stage: number;
  paid: number;
  news: News[];
}

/** A copy to change. Only plain data in here, and by hand it is several times faster than structuredClone. */
export function copyOf<T>(v: T): T {
  if (Array.isArray(v)) return (typeof v[0] === 'object' ? v.map(copyOf) : v.slice()) as T;
  if (v === null || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v)) out[k] = copyOf((v as Record<string, unknown>)[k]);
  return out as T;
}
export const isPlanted = (p: Put | Planted | undefined): p is Planted => p !== undefined && 'plant' in p;
export const emptyDay = (): Today => ({ spans: [], who: [], lines: 0, paid: 0, finds: 0, met: false, swaps: 0 });
export const startSlots = (): Partial<Record<Slot, Put>> =>
  Object.fromEntries(
    (['sprout', 'boards', 'stove pipe', 'door home', 'window', 'stones', 'mailbox', 'bricks'] as const).map((part): [Slot, Put] => [
      PARTS.get(part)!.slot!,
      { part, since: 0, by: 'start' },
    ]),
  );

export function emptyGrowth(seed: string, now: number, tz: number): Growth {
  return {
    v: GROWTH_VERSION, seed, welcomed: false, clock: newClock(now, tz), coins: 0, earned: 0, rest: 0, finds: {}, today: emptyDay(), seen: [], lines: {}, late: {}, did: {}, last: {}, bonds: {},
    together: 0, presents: 0, owned: Object.fromEntries(START_PARTS.map((p) => [p, 0])), shelf: [], board: [null, null, null, null],
    quests: { next: 1, done: 0, long: 0, types: [], who: [], tried: [] }, homes: {}, you: { slots: startSlots(), paint: {} }, ground: {}, lands: 0, stage: 0, paid: 0, news: [],
  };
}

// ── reading ─────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const num = (v: unknown, or = 0, most = 1e9): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, most) : or);
const int = (v: unknown, or = 0, most = 1e9): number => Math.floor(num(v, or, most));
const arr = (v: unknown, most: number): unknown[] => (Array.isArray(v) ? v.slice(-most) : []);
const str = (v: unknown, most = 80): string => (typeof v === 'string' ? v.slice(0, most) : '');
const oneOf = <T extends string>(v: unknown, of: readonly T[]): T | undefined => (of as readonly unknown[]).includes(v) ? (v as T) : undefined;
const counts = <T extends string>(v: unknown, of: readonly T[]): Partial<Record<T, number>> =>
  Object.fromEntries(of.flatMap((k) => (num(rec(v)[k], -1) >= 0 ? [[k, num(rec(v)[k])]] : []))) as Partial<Record<T, number>>;
/** Names of parts and people come out of a file: never one that means something to an object. */
const key = (k: string): boolean => k.length > 0 && k.length <= 80 && !['__proto__', 'constructor', 'prototype'].includes(k);
const rows = (v: unknown, most: number): [string, unknown][] => Object.entries(rec(v)).filter(([k]) => key(k)).slice(-most);

export const partOf = (id: string): string => id.split('~')[0];
const isOwnable = (id: string): boolean => PARTS.has(partOf(id)) && (!id.includes('~') || oneOf(id.split('~')[1], FINDS) !== undefined);

function putOf(v: unknown): Put | null {
  const p = rec(v);
  const part = str(p.part);
  if (!PARTS.has(part)) return null;
  const colour = PARTS.get(part)!.colours.includes(str(p.colour)) ? str(p.colour) : undefined;
  const find = oneOf(p.find, FINDS);
  return { part, ...(colour ? { colour } : {}), ...(find ? { find } : {}), since: int(p.since), by: oneOf(p.by, ['start', 'self', 'player'] as const) ?? 'self' };
}
function slotsOf(v: unknown): Partial<Record<Slot, Put>> {
  const s = rec(v);
  return Object.fromEntries(SLOTS.flatMap((k) => {
    const p = putOf(s[k]);
    return p && PARTS.get(p.part)!.slot === k ? [[k, p]] : [];
  }));
}
function paintOf(v: unknown): Home['paint'] {
  const p = rec(v);
  const ground = oneOf(p.ground, ['snow', 'sand'] as const);
  return { ...Object.fromEntries((['roof', 'wall', 'door'] as const).flatMap((k) => (isHex(p[k]) ? [[k, p[k]]] : []))), ...(ground ? { ground } : {}) };
}
function homeOf(v: unknown): Home {
  const h = rec(v);
  return {
    slots: slotsOf(h.slots), paint: paintOf(h.paint), yard: arr(h.yard, 8).map(putOf).filter((p): p is Put => p !== null),
    // May lie before the island: they knew each other already.
    moved: typeof h.moved === 'number' && Number.isFinite(h.moved) ? Math.floor(h.moved) : 0,
    next: int(h.next), turns: int(h.turns), had: arr(h.had, 24).map((x) => str(x)).filter(isOwnable),
  };
}
function bondOf(v: unknown): Bond {
  const b = rec(v);
  return {
    days: int(b.days), date: str(b.date, 10), did: counts(b.did, KINDS),
    lately: arr(b.lately, 12).flatMap((x) => (oneOf(rec(x).kind, KINDS) ? [{ kind: rec(x).kind as Kind, age: int(rec(x).age) }] : [])),
  };
}
const TYPES: readonly QuestType[] = ['talk', 'time', 'finish', 'win', 'days', 'friends', 'pair', 'make', 'give', 'wish', 'plant', 'new'];
function questOf(v: unknown): Quest | null {
  const q = rec(v);
  const type = oneOf(q.type, TYPES);
  if (!type || int(q.id) < 1 || num(q.need) <= 0) return null;
  const g = rec(q.gives);
  const kind = oneOf(q.kind, KINDS);
  const find = oneOf(q.find, FINDS);
  const got = oneOf(g.find, FINDS);
  if ((type === 'finish' || type === 'win' || type === 'new') && !kind) return null;
  if (type === 'wish' && (!PARTS.has(str(q.part)) || !str(q.who))) return null;
  return {
    id: int(q.id), day: int(q.day), type, need: num(q.need), have: num(q.have), marks: arr(q.marks, 12).map((x) => str(x)).filter(Boolean), coins: int(q.coins, 0, 1000),
    ...(str(q.who) ? { who: str(q.who) } : {}), ...(kind ? { kind } : {}), ...(PARTS.has(str(q.part)) ? { part: str(q.part) } : {}), ...(find ? { find } : {}),
    gives: { ...(isOwnable(str(g.trophy)) ? { trophy: str(g.trophy) } : {}), ...(got ? { find: got, finds: int(g.finds, 1, 20) } : {}) },
  };
}
function groundOf(v: unknown): Put | Planted | null {
  const p = rec(v);
  if (plantOf(str(p.plant))) return { plant: str(p.plant), since: int(p.since) };
  const put = putOf(v);
  return put && standsOnGround(put.part) ? put : null;
}
function clockOf(v: unknown, now: number, tz: number): Clock {
  const c = rec(v);
  const fresh = newClock(now, tz);
  const age = int(c.age, 0, 100_000);
  const days = int(c.days, 1, 100_000);
  const low = rec(c.low);
  // Without a time to count from it counts from now on; how old the island is stays.
  if (num(c.anchor, 0, 1e14) < DAY || num(c.last, 0, 1e14) < DAY) return { ...fresh, base: age, age, days, daysBase: days };
  return {
    anchor: num(c.anchor, 0, 1e14), base: int(c.base), age, last: num(c.last, 0, 1e14), days, daysBase: int(c.daysBase, days),
    date: /^\d{4}-\d\d-\d\d$/.test(str(c.date)) ? str(c.date) : dateOf(num(c.last, 0, 1e14), tz), owed: int(c.owed), born: num(c.born, 0, 1e14) || num(c.anchor, 0, 1e14), hours: num(c.hours),
    low: num(low.from) || num(low.from, 0, 1e14) ? { from: num(low.from, 0, 1e14), last: num(low.last, 0, 1e14), date: str(low.date, 10), dates: int(low.dates, 1) } : null,
  };
}
function todayOf(v: unknown): Today {
  const t = rec(v);
  const pair = (x: unknown): [number, number][] => (Array.isArray(x) && typeof x[0] === 'number' && typeof x[1] === 'number' && x[1] >= x[0] ? [[x[0], x[1]]] : []);
  return {
    spans: arr(t.spans, 60).flatMap(pair),
    who: arr(t.who, 60).flatMap((x) => pair([rec(x).from, rec(x).to]).map(([from, to]) => ({ who: str(rec(x).who), from, to }))),
    lines: num(t.lines), paid: num(t.paid), finds: num(t.finds), met: t.met === true, swaps: int(t.swaps),
  };
}
function newsOf(v: unknown): News | null {
  const n = rec(v);
  const who = str(n.who);
  const part = str(n.part);
  const find = oneOf(n.find, FINDS);
  switch (n.kind) {
    case 'welcome': return { kind: 'welcome', coins: int(n.coins), known: int(n.known) };
    case 'basket': return { kind: 'basket', coins: int(n.coins), seeds: int(n.seeds) };
    case 'quest': return { kind: 'quest', id: int(n.id) };
    case 'land': return str(n.land) ? { kind: 'land', land: str(n.land), stage: int(n.stage) } : null;
    case 'moved_in': return who ? { kind: 'moved_in', who } : null;
    case 'grown': return plantOf(str(n.plant)) ? { kind: 'grown', spot: str(n.spot), plant: str(n.plant), stage: int(n.stage) } : null;
    case 'gift': return who && PARTS.has(part) ? { kind: 'gift', who, part, ...(find ? { find } : {}) } : null;
    case 'part': {
      const why = oneOf(n.why, ['age', 'did', 'winter', 'quest', 'land'] as const);
      return why && PARTS.has(part) ? { kind: 'part', part, ...(find ? { find } : {}), why } : null;
    }
    case 'home': {
      const slot = oneOf(n.slot, [...SLOTS, 'yard', 'roof', 'wall', 'door', 'ground'] as const);
      return who && slot ? { kind: 'home', who, slot, ...(PARTS.has(part) ? { part } : {}), ...(find ? { find } : {}) } : null;
    }
    default: return null;
  }
}

/** Rows older than two days are not asked for again (rules.ts factsSince), so this is plenty. */
export const MOST_SEEN = 300;
export const MOST_LINES = 120;
export const MOST_NEWS = 12;
export const MOST_HOMES = 300;

/** A saved island, or null when this is none. `now` and `tz` only matter when the file has lost its clock. */
export function readGrowth(raw: unknown, now: number, tz: number): Growth | null {
  const g = rec(raw);
  if (num(g.v) !== GROWTH_VERSION || typeof g.seed !== 'string') return null;
  const q = rec(g.quests);
  const you = rec(g.you);
  const lands = int(g.lands, 0, 2000);
  const board = arr(g.board, 4).map(questOf);
  return {
    // Without the mark: a file is only ever written after the first day began.
    v: GROWTH_VERSION, seed: str(g.seed), welcomed: g.welcomed !== false, clock: clockOf(g.clock, now, tz), coins: int(g.coins), earned: int(g.earned), rest: num(g.rest, 0, 1), finds: counts(g.finds, FINDS),
    today: todayOf(g.today), seen: arr(g.seen, MOST_SEEN).map((x) => str(x, 16)).filter(Boolean),
    lines: Object.fromEntries(rows(g.lines, MOST_LINES).map(([k, v]) => [k, int(v)])),
    late: Object.fromEntries(rows(g.late, MOST_HOMES).map(([k, v]) => [k, num(v, 0, 1e14)])), did: counts(g.did, KINDS), last: counts(g.last, KINDS),
    bonds: Object.fromEntries(rows(g.bonds, MOST_HOMES).map(([k, v]) => [k, bondOf(v)])), together: int(g.together), presents: int(g.presents),
    owned: { ...Object.fromEntries(START_PARTS.map((p) => [p, 0])), ...Object.fromEntries(rows(g.owned, 5000).filter(([k]) => isOwnable(k)).map(([k, v]) => [k, int(v)])) },
    shelf: arr(g.shelf, 12).map((x) => str(x)).filter(isOwnable), board: [0, 1, 2, 3].map((i) => board[i] ?? null),
    quests: {
      next: Math.max(1, int(q.next, 1), ...board.map((b) => (b?.id ?? 0) + 1)), done: int(q.done), long: int(q.long),
      types: arr(q.types, 6).flatMap((x) => oneOf(x, TYPES) ?? []), who: arr(q.who, 12).map((x) => str(x)), tried: arr(q.tried, 20).flatMap((x) => oneOf(x, KINDS) ?? []),
    },
    homes: Object.fromEntries(rows(g.homes, MOST_HOMES).map(([k, v]) => [k, homeOf(v)])),
    you: { slots: slotsOf(you.slots), paint: paintOf(you.paint), ...(str(you.with) ? { with: str(you.with) } : {}) },
    ground: Object.fromEntries(rows(g.ground, 20_000).flatMap(([k, v]) => (groundOf(v) ? [[k, groundOf(v)!]] : []))),
    lands, stage: Math.min(2, int(g.stage)), paid: int(g.paid), news: arr(g.news, MOST_NEWS).map(newsOf).filter((n): n is News => n !== null),
  };
}
