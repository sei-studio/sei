/**
 * What an account remembers of its island (T845): finished quests, titles, the points with each companion, keepsakes, the look, the
 * player's card, and which letters were read. One plain object, kept on this computer and saved to the account (main/islandAccount).
 *
 * Two computers may both have gone on without the other. So everything in here can be joined in any order and as often as one likes, and
 * the result is the same (`mergeBooks`): what was finished, earned or read is a union, a number only goes up, and a choice (the worn
 * title, the theme, the name) is the one made last. That is why
 *   - points are never one number that is added to. They are written down as what they were for: the day they were talked or played for,
 *     and the quest they came from. The same day or the same quest twice is the same line, so nothing is ever counted twice.
 *   - nothing is ever taken out again.
 * docs/agents/island-account.md says how to add something.
 *
 * It can be faked by whoever owns it. It is for looks only.
 */
import { z } from 'zod';

/** Raise it for every new field: an older app drops what it does not know, so it leaves a newer book alone. */
export const BOOK_VERSION = 1;

/** A choice, and when it was made. */
export interface Choice<T> {
  is: T;
  at: number;
}
export interface QuestDone {
  first: number;
  /** When it was finished last. While it is open again: when it was opened, and only what is done after that finishes it. */
  last: number;
  /** How often it was opened again, and how often finished: it is finished now when `done` is more than `resets`. */
  resets: number;
  done: number;
  /** Who was there, with the points they got for it. Each gets them once, however often it is opened again. */
  who: Record<string, number>;
}
export interface Keep {
  /** What it is: a name of our own. */
  item: string;
  at: number;
  /** From whom. */
  who?: string;
  /** Taken from the island, or out of the letter. Until then it waits. */
  taken?: number;
  /** Where it stands; null: put away. */
  put?: Choice<string | null>;
}
/**
 * Days, a month in a line: "2027-01" -> "05k", one sign for each day from the first on, 0-9 and a-z. Short, because it grows for ever, and
 * two lines are joined sign by sign.
 */
export type Months = Record<string, string>;

export interface Book {
  v: number;
  quests: Record<string, QuestDone>;
  titles: Record<string, number>;
  /** Points of each day with each companion: for time together, and for the small ideas of the day. */
  talk: Record<string, Months>;
  today: Record<string, Months>;
  /** Days with something in the book. */
  here: Months;
  /** Things that have to happen several times: the highest count, or the minute something happened last ("saw this game with them"). At most 1000. */
  counts: Record<string, number>;
  keeps: Record<string, Keep>;
  letters: Record<string, { read?: number; took?: number }>;
  worn: Choice<string | null>;
  theme: Choice<string | null>;
  card: {
    /** First day, or 0. */
    since: number;
    show: Choice<'picture' | 'pixel'>;
    name: Choice<string>;
    look: Choice<Record<string, unknown> | null>;
    /** The hash of the picture. The picture itself is saved beside the book. */
    picture: Choice<string | null>;
  };
}

/** With each companion on one day. */
export const TALK_A_DAY = 20;
export const TODAY_A_DAY = 25;
const MOST_POINTS = 100;
const MOST_LOOK = 2000;

export const emptyBook = (): Book => ({
  v: BOOK_VERSION, quests: {}, titles: {}, talk: {}, today: {}, here: {}, counts: {}, keeps: {}, letters: {},
  worn: { is: null, at: 0 }, theme: { is: null, at: 0 },
  card: { since: 0, show: { is: 'picture', at: 0 }, name: { is: '', at: 0 }, look: { is: null, at: 0 }, picture: { is: null, at: 0 } },
});

// ── reading ─────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
/** Ids of quests, titles, keepsakes, companions and letters. Never a name that means something to every object. */
export const isId = (k: unknown): k is string => typeof k === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(k) && !(k in {});
const TIME = 1e14;
const int = (v: unknown, most: number): number => (typeof v === 'number' && v > 0 ? Math.min(Math.floor(v), most) : 0);
function table<T>(v: unknown, one: (v: unknown) => T | null, most: number): Record<string, T> {
  const out: Record<string, T> = {};
  let n = 0;
  for (const [k, x] of Object.entries(rec(v))) {
    const t = isId(k) && n < most ? one(x) : null;
    if (t === null) continue;
    out[k] = t;
    n++;
  }
  return out;
}
const MONTH = /^20\d\d-(0[1-9]|1[0-2])$/;
const trim = (days: string): string => days.replace(/0+$/, '');
const monthsOf = (v: unknown): Months | null => {
  const rows = Object.entries(rec(v)).flatMap(([k, d]) => (MONTH.test(k) && typeof d === 'string' && /^[0-9a-z]{1,31}$/.test(d) && trim(d) ? [[k, trim(d)]] : []));
  return rows.length ? (Object.fromEntries(rows) as Months) : null;
};
const choice = <T>(v: unknown, is: (v: unknown) => v is T, or: T): Choice<T> => (is(rec(v).is) ? { is: rec(v).is as T, at: int(rec(v).at, TIME) } : { is: or, at: 0 });
const idOrNull = (v: unknown): v is string | null => v === null || isId(v);
const isLook = (v: unknown): v is Record<string, unknown> | null => v === null || (typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v).length <= MOST_LOOK);
const MOST_NAME = 64;
const isName = (v: unknown): v is string => typeof v === 'string' && v.length <= MOST_NAME;
/** Without halves of a sign (what is left when a text is cut in the middle of an emoji) and zeros: no database takes these. */
export const whole = (s: string): string => s.replace(/\p{Surrogate}|\0/gu, '');
/** The same for every text in it. */
export const wholeIn = <T>(v: T): T => JSON.parse(JSON.stringify(v), (_k, x: unknown) => (typeof x === 'string' ? whole(x) : x)) as T;
/** A name as the account keeps it: a long one ends before the sign that would not fit whole. */
export function shortName(name: string): string {
  const s = whole(name).trim();
  if (s.length <= MOST_NAME) return s;
  let out = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)) {
    if (out.length + segment.length > MOST_NAME) break;
    out += segment;
  }
  return out.trim();
}
const isShow = (v: unknown): v is 'picture' | 'pixel' => v === 'picture' || v === 'pixel';

/** A saved book, with everything left out that makes no sense. Null: this is none, or a newer one (`bookVersion`). */
export function readBook(raw: unknown): Book | null {
  const b = rec(raw);
  if (b.v !== BOOK_VERSION) return null;
  const card = rec(b.card);
  return {
    v: BOOK_VERSION,
    quests: table(b.quests, (x) => {
      const q = rec(x);
      const done = int(q.done, 1000), first = int(q.first, TIME);
      return done && first ? { first, last: Math.max(first, int(q.last, TIME)), resets: Math.min(int(q.resets, 1000), done), done, who: table(q.who, (p) => int(p, MOST_POINTS), 300) } : null;
    }, 1000),
    titles: table(b.titles, (x) => int(x, TIME) || null, 1000),
    talk: table(b.talk, monthsOf, 500), today: table(b.today, monthsOf, 500), here: monthsOf(b.here) ?? {},
    counts: table(b.counts, (x) => int(x, 1e9) || null, 1000),
    keeps: table(b.keeps, (x) => {
      const k = rec(x);
      if (!isId(k.item) || !int(k.at, TIME)) return null;
      const put = choice(k.put, idOrNull, null);
      return { item: k.item, at: int(k.at, TIME), ...(isId(k.who) ? { who: k.who } : {}), ...(int(k.taken, TIME) ? { taken: int(k.taken, TIME) } : {}), ...(put.at ? { put } : {}) };
    }, 2000),
    letters: table(b.letters, (x) => {
      const read = int(rec(x).read, TIME), took = int(rec(x).took, TIME);
      return read || took ? { ...(read ? { read } : {}), ...(took ? { took } : {}) } : null;
    }, 2000),
    worn: choice(b.worn, idOrNull, null), theme: choice(b.theme, idOrNull, null),
    card: {
      since: int(card.since, TIME), show: choice(card.show, isShow, 'picture'), name: choice(card.name, isName, ''),
      look: choice(card.look, isLook, null), picture: choice(card.picture, idOrNull, null),
    },
  };
}
/** The version of a saved book, or 0. More than BOOK_VERSION: hands off. */
export const bookVersion = (raw: unknown): number => int(rec(raw).v, 1000);

// ── joining two ─────────────────────────────────────────────────────────

function union<T>(a: Record<string, T>, b: Record<string, T>, both: (a: T, b: T) => T): Record<string, T> {
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = k in a ? both(a[k], b[k]) : b[k];
  return out;
}
/** The same for the same content, in whatever order the parts were written. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  return `{${Object.keys(v).filter((k) => (v as Rec)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Rec)[k])}`).join(',')}}`;
}
const later = <T>(a: Choice<T>, b: Choice<T>): Choice<T> => (a.at !== b.at ? (a.at > b.at ? a : b) : stable(a.is) >= stable(b.is) ? a : b);
/** The earlier time that is one. */
const earlier = (a: number | undefined, b: number | undefined): number => (a && b ? Math.min(a, b) : a || b || 0);
const max = (a: number, b: number): number => Math.max(a, b);
const days = (a: string, b: string): string =>
  Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ((a[i] ?? '0') > (b[i] ?? '0') ? a[i] : b[i] ?? '0')).join('');
const months = (a: Months, b: Months): Months => union(a, b, days);

export function mergeBooks(a: Book, b: Book): Book {
  return {
    v: BOOK_VERSION,
    quests: union(a.quests, b.quests, (x, y) => ({
      first: Math.min(x.first, y.first), last: max(x.last, y.last), resets: max(x.resets, y.resets), done: max(x.done, y.done), who: union(x.who, y.who, max),
    })),
    titles: union(a.titles, b.titles, Math.min),
    talk: union(a.talk, b.talk, months), today: union(a.today, b.today, months), here: months(a.here, b.here),
    counts: union(a.counts, b.counts, max),
    keeps: union(a.keeps, b.keeps, (x, y) => {
      const taken = earlier(x.taken, y.taken);
      const who = [x.who, y.who].filter(Boolean).sort()[0];
      const put = x.put && y.put ? later(x.put, y.put) : (x.put ?? y.put);
      return { item: x.item <= y.item ? x.item : y.item, at: Math.min(x.at, y.at), ...(who ? { who } : {}), ...(taken ? { taken } : {}), ...(put ? { put } : {}) };
    }),
    letters: union(a.letters, b.letters, (x, y) => {
      const read = earlier(x.read, y.read), took = earlier(x.took, y.took);
      return { ...(read ? { read } : {}), ...(took ? { took } : {}) };
    }),
    worn: later(a.worn, b.worn), theme: later(a.theme, b.theme),
    card: {
      since: earlier(a.card.since, b.card.since), show: later(a.card.show, b.card.show), name: later(a.card.name, b.card.name),
      look: later(a.card.look, b.card.look), picture: later(a.card.picture, b.card.picture),
    },
  };
}
/** Older than any choice somebody made in the account: for what was there before it was saved to one. */
export function asOldest(b: Book): Book {
  const old = <T>(c: Choice<T>): Choice<T> => ({ is: c.is, at: Math.min(c.at, 1) });
  return { ...b, worn: old(b.worn), theme: old(b.theme), card: { since: b.card.since, show: old(b.card.show), name: old(b.card.name), look: old(b.card.look), picture: old(b.card.picture) } };
}

/** A choice the account does not know yet, from before there was a book: any choice in the book beats it. */
export const asFound = <T>(was: Choice<T>, is: T): Choice<T> => later(was, { is, at: 1 });
export function markLetter(b: Book, id: string, what: 'read' | 'took', now: number): Book {
  const was = Object.hasOwn(b.letters, id) ? b.letters[id] : {};
  return was[what] ? b : { ...b, letters: { ...b.letters, [id]: { ...was, [what]: now } } };
}

// ── what the pages ask ──────────────────────────────────────────────────

const sum = (m: Months | undefined, of: (sign: string) => number): number => Object.values(m ?? {}).reduce((n, line) => [...line].reduce((k, s) => k + of(s), n), 0);
const worth = (sign: string): number => parseInt(sign, 36);
/** All points with one companion. Never less than before. */
export const pointsWith = (b: Book, who: string): number =>
  sum(b.talk[who], worth) + sum(b.today[who], worth) + Object.values(b.quests).reduce((n, q) => n + (Object.hasOwn(q.who, who) ? q.who[who] : 0), 0);
export const isFinished = (b: Book, quest: string): boolean => {
  const q = Object.hasOwn(b.quests, quest) ? b.quests[quest] : undefined;
  return q !== undefined && q.done > q.resets;
};
export const daysHere = (b: Book): number => sum(b.here, (s) => (s === '0' ? 0 : 1));

// ── changing it ─────────────────────────────────────────────────────────

const Id = z.string().refine(isId);
const At = z.number().int().positive().max(TIME);
const Day = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const Points = z.number().int().min(0).max(MOST_POINTS);

/** What the player does on a page. The window may ask for these, and for no others. */
export const playerActionSchema = z.discriminatedUnion('do', [
  /** Opens a finished quest again. */
  z.object({ do: z.literal('reset'), quest: Id }),
  z.object({ do: z.literal('wear'), title: Id.nullable() }),
  z.object({ do: z.literal('theme'), theme: Id.nullable() }),
  z.object({ do: z.literal('show'), show: z.enum(['picture', 'pixel']) }),
  /** Takes a keepsake that waits, or puts one somewhere. */
  z.object({ do: z.literal('take'), keep: Id }),
  z.object({ do: z.literal('put'), keep: Id, place: Id.nullable() }),
]);
export type PlayerAction = z.infer<typeof playerActionSchema>;

/** What the game found out. Only the main process says so. */
export const gameActionSchema = z.discriminatedUnion('do', [
  /** `points` for each who was there. What is finished already stays as it is. `day`: the player's calendar day. `at`: when it was, if not now. */
  z.object({ do: z.literal('finish'), quest: Id, who: z.array(Id).max(20), points: Points, day: Day, at: At.optional() }),
  /** Somebody else was there too when it was finished. */
  z.object({ do: z.literal('also'), quest: Id, who: z.array(Id).max(20), points: Points }),
  z.object({ do: z.literal('title'), title: Id }),
  /** Points for time together, or for a small idea of the day. They are added, up to the most of a day. */
  z.object({ do: z.enum(['talk', 'today']), who: Id, day: Day, points: Points }),
  /** What was before the book: every day has at least these points. Can be said again without counting twice. */
  z.object({ do: z.literal('past'), who: Id, day: Day, points: Points }),
  z.object({ do: z.literal('here'), day: Day }),
  /** The count is at least this. */
  z.object({ do: z.literal('count'), what: Id, to: z.number().int().min(1).max(1e9) }),
  z.object({ do: z.literal('keep'), keep: Id, item: Id, who: Id.optional() }),
  z.object({ do: z.literal('since'), at: At }),
]);
export type GameAction = z.infer<typeof gameActionSchema>;
export type BookCode = 'ok' | 'same' | 'not_finished' | 'not_owned';

/** Now, but always after the choice before it: a computer whose clock ran ahead would otherwise have the last word for years. */
export const choose = <T>(was: Choice<T>, is: T, now: number): Choice<T> => (stable(was.is) === stable(is) && was.at ? was : { is, at: Math.max(now, was.at + 1, 2) });

function onDay(m: Months | undefined, day: string, to: (was: number) => number): Months {
  const key = day.slice(0, 7), i = Number(day.slice(8)) - 1;
  const line = (m?.[key] ?? '').padEnd(i + 1, '0');
  const next = trim(line.slice(0, i) + to(worth(line[i])).toString(36) + line.slice(i + 1));
  return next ? { ...m, [key]: next } : (m ?? {});
}

interface Did {
  book: Book;
  code: BookCode;
}
/** The book after it. The one before is left alone. */
export function doInBook(b: Book, a: PlayerAction | GameAction, now: number): Did {
  return step(b, a, now, (book) => (stable(book) === stable(b) ? { book: b, code: 'same' } : { book, code: 'ok' }));
}
/** Many at once, as years of days are: they are only looked over once. The book itself when none of them changed it. */
export function doAllInBook(b: Book, all: Iterable<GameAction>, now: number): Book {
  let book = b;
  for (const a of all) book = step(book, a, now, (next) => ({ book: next, code: 'ok' })).book;
  return stable(book) === stable(b) ? b : book;
}
function step(b: Book, a: PlayerAction | GameAction, now: number, done: (book: Book) => Did): Did {
  const here = (day: string): Months => onDay(b.here, day, () => 1);
  switch (a.do) {
    case 'finish': {
      if (isFinished(b, a.quest)) return { book: b, code: 'same' };
      const at = Math.min(a.at ?? now, now);
      const q = b.quests[a.quest] ?? { first: at, last: at, resets: 0, done: 0, who: {} };
      const who = { ...Object.fromEntries(a.who.map((id) => [id, a.points])), ...q.who };
      return done({ ...b, here: here(a.day), quests: { ...b.quests, [a.quest]: { ...q, last: Math.max(q.last, at), done: q.resets + 1, who } } });
    }
    case 'also': {
      const q = b.quests[a.quest];
      return q ? done({ ...b, quests: { ...b.quests, [a.quest]: { ...q, who: { ...Object.fromEntries(a.who.map((id) => [id, a.points])), ...q.who } } } }) : { book: b, code: 'not_finished' };
    }
    case 'reset': {
      if (!isFinished(b, a.quest)) return { book: b, code: 'not_finished' };
      const q = b.quests[a.quest];
      return done({ ...b, quests: { ...b.quests, [a.quest]: { ...q, resets: q.done, last: Math.max(q.last + 1, now) } } });
    }
    case 'title': return done(a.title in b.titles ? b : { ...b, titles: { ...b.titles, [a.title]: now } });
    case 'wear': return a.title !== null && !(a.title in b.titles) ? { book: b, code: 'not_owned' } : done({ ...b, worn: choose(b.worn, a.title, now) });
    case 'theme': return done({ ...b, theme: choose(b.theme, a.theme, now) });
    case 'show': return done({ ...b, card: { ...b.card, show: choose(b.card.show, a.show, now) } });
    case 'talk':
    case 'today': {
      const most = a.do === 'talk' ? TALK_A_DAY : TODAY_A_DAY;
      return a.points ? done({ ...b, here: here(a.day), [a.do]: { ...b[a.do], [a.who]: onDay(b[a.do][a.who], a.day, (was) => Math.max(was, Math.min(most, was + a.points))) } }) : { book: b, code: 'same' };
    }
    case 'past': return !a.points ? { book: b, code: 'same' } : done({ ...b, here: here(a.day), talk: { ...b.talk, [a.who]: onDay(b.talk[a.who], a.day, (was) => Math.max(was, Math.min(TALK_A_DAY, a.points))) } });
    case 'here': return done({ ...b, here: here(a.day) });
    case 'count': return done({ ...b, counts: { ...b.counts, [a.what]: Math.max(b.counts[a.what] ?? 0, a.to) } });
    case 'keep': return done(a.keep in b.keeps ? b : { ...b, keeps: { ...b.keeps, [a.keep]: { item: a.item, at: now, ...(a.who ? { who: a.who } : {}) } } });
    case 'take': {
      const k = b.keeps[a.keep];
      return k ? done(k.taken ? b : { ...b, keeps: { ...b.keeps, [a.keep]: { ...k, taken: now } } }) : { book: b, code: 'not_owned' };
    }
    case 'put': {
      const k = b.keeps[a.keep];
      if (!k) return { book: b, code: 'not_owned' };
      return done({ ...b, keeps: { ...b.keeps, [a.keep]: { ...k, taken: k.taken ?? now, put: choose(k.put ?? { is: null, at: 0 }, a.place, now) } } });
    }
    case 'since': return done({ ...b, card: { ...b.card, since: earlier(b.card.since, a.at) } });
  }
}
