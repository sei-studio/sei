/**
 * The town's file (T845): <profileRoot>/town/town.json, a few KB. Only what
 * cannot be worked out again: a running order, when they last talked, the few
 * things worth telling, who lived here yesterday and today and what they did,
 * and the note of what the player saw them do (30 days, four numbers for each
 * thing). Checked on read: a broken line is left out. As with growth.json:
 *
 *   - a broken file is put aside (town.broken.json) and the town starts anew;
 *   - a file that cannot be read right now is not an empty one: nothing is
 *     written over it (town.ts asks again);
 *   - a file from a newer Sei is left alone.
 */
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../../bot/brain/storage/atomicWrite.js';
import { withFileLock } from '../../bot/brain/storage/fileLock.js';
import { isTownPlace, plainTownName, TOWN_DOES, type TownDo, type TownNews } from '../../shared/town';
import { FINDS, isHousePlace, PARTS } from '../../shared/grow';
import { trackScopedWrite } from '../profile/scopeBarrier';
import { MOST_NEWS, MOST_SEEN, type SavedBeing, type SavedTown } from './townState';
import type { DayFact, DayPerson, KeptPlan, PlanRow, Seen, TownDay } from '../../shared/townDay';

const VERSION = 1;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_BEINGS = 200;

const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const time = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

function newsOf(v: unknown): TownNews | null {
  const n = rec(v);
  const at = time(n.at);
  if (!at) return null;
  if (n.kind === 'back' && typeof n.game === 'string') return { kind: 'back', game: plainTownName(n.game, 40), at };
  if (n.kind === 'together' && isTownPlace(n.place)) {
    const others = Array.isArray(n.with) ? n.with.filter((x): x is string => typeof x === 'string' && x.length <= 100).slice(0, MAX_BEINGS) : [];
    return { kind: 'together', place: n.place, sat: n.sat === true, ...(others.length ? { with: others } : {}), at };
  }
  if (n.kind === 'no_way' && isTownPlace(n.place)) return { kind: 'no_way', place: n.place, at };
  if ((n.kind === 'built' || n.kind === 'given') && isHousePlace(n.slot)) {
    const part = typeof n.part === 'string' && PARTS.has(n.part) ? n.part : undefined;
    const find = FINDS.find((f) => f === n.find);
    return { kind: n.kind, slot: n.slot, ...(part ? { part } : {}), ...(find ? { find } : {}), at };
  }
  return null;
}

function beingOf(v: unknown): SavedBeing {
  const b = rec(v);
  const o = rec(b.order);
  const order = (TOWN_DOES as readonly unknown[]).includes(o.do) && (o.by === 'player' || o.by === 'self') ? { do: o.do as TownDo, by: o.by as 'player' | 'self', touched: time(o.touched) } : null;
  return {
    at: isTownPlace(b.at) ? b.at : null,
    sit: b.sit === true,
    order,
    lastTalk: time(b.lastTalk),
    free: time(b.free) || null,
    news: Array.isArray(b.news) ? b.news.slice(-MOST_NEWS).map(newsOf).filter((n): n is TownNews => n !== null) : [],
  };
}

const text = (v: unknown, most = 100): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= most ? v : undefined);
const list = (v: unknown, most: number): unknown[] => (Array.isArray(v) ? v.slice(-most) : []);
const words = (v: unknown): string[] => list(v, 12).filter((x): x is string => text(x, 30) !== undefined);

function personOf(v: unknown): DayPerson[] {
  const p = rec(v);
  const id = text(p.id);
  if (!id) return [];
  const kind = (['person', 'animal', 'robot', 'ghost'] as const).find((k) => k === p.kind) ?? 'person';
  return [{ id, likes: words(p.likes), kind, arms: p.arms === true, housed: p.housed === true, ...(time(p.came) ? { came: time(p.came) } : {}), ...(time(p.left) ? { left: time(p.left) } : {}) }];
}
function factOf(v: unknown): DayFact[] {
  const f = rec(v);
  const need = text(f.need, 40);
  if (!need) return [];
  const [who, spot] = [text(f.who), text(f.spot, 40)];
  const name = typeof f.name === 'string' ? plainTownName(f.name, 60) : '';
  return [{
    need, ...(who ? { who } : {}), ...(name ? { name } : {}), ...(spot ? { spot } : {}), ...(f.fresh === true ? { fresh: true } : {}),
    ...(time(f.from) ? { from: time(f.from) } : {}), ...(time(f.to) ? { to: time(f.to) } : {}),
  }];
}
function dateOf(v: unknown): string | undefined {
  const date = text(v, 10);
  return date && /^\d{4}-\d\d-\d\d$/.test(date) && !Number.isNaN(Date.parse(date)) ? date : undefined;
}
function dayOf(v: unknown): TownDay[] {
  const d = rec(v);
  const date = dateOf(d.date);
  if (!date) return [];
  return [{ date, people: list(d.people, MAX_BEINGS).flatMap(personOf), facts: list(d.facts, 1000).flatMap(factOf) }];
}
const isSeen = (v: unknown): v is Seen => Array.isArray(v) && v.length === 4 && v.every((n) => Number.isSafeInteger(n) && n >= 0) && v[0] > 0;

const whole = (v: unknown, most: number): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= most;
const isRow = (v: unknown): v is PlanRow =>
  Array.isArray(v) && v.length >= 5 && v.length <= 7 && whole(v[0], 9999) && whole(v[1], 9999) && whole(v[2], 3000) && whole(v[3], 3000) &&
  Array.isArray(v[4]) && v[4].length <= MAX_BEINGS && v[4].every((i) => whole(i, MAX_BEINGS)) && v.slice(5).every((t) => text(t, 60) !== undefined);
/** All of it or nothing: a day with a hole in it is worked out anew. */
function planOf(v: unknown): KeptPlan[] {
  const p = rec(v);
  const date = dateOf(p.date);
  const ids = p.ids, scenes = p.scenes, done = p.done;
  if (!date || !Array.isArray(ids) || ids.length > MAX_BEINGS || !ids.every((i) => text(i) !== undefined)) return [];
  if (!Array.isArray(scenes) || scenes.length > 1000 || !scenes.every(isRow)) return [];
  if (!Array.isArray(done) || done.length !== ids.length || !done.every((d) => Array.isArray(d) && d.length <= 1000 && d.every(isRow))) return [];
  const name = (r: PlanRow): PlanRow => (r[5] === undefined ? r : ([...r.slice(0, 5), plainTownName(r[5], 60), ...r.slice(6)] as unknown as PlanRow));
  return [{ date, ids, scenes: scenes.map(name), done: done.map((d: PlanRow[]) => d.map(name)), ...(p.over === true ? { over: true as const } : {}) }];
}

/** `newer` and `unreadable`: hands off. */
export type TownFileProblem = 'unreadable' | 'broken' | 'newer' | null;

/** The file as text and as JSON, and what is wrong with it. */
async function look(file: string): Promise<{ all: Record<string, unknown> | null; problem: TownFileProblem }> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    return { all: null, problem: (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable' };
  }
  try {
    if (raw.length > MAX_BYTES) throw new Error('too big');
    const all = rec(JSON.parse(raw));
    if (typeof all.v === 'number' && all.v > VERSION) return { all: null, problem: 'newer' };
    if (all.v === VERSION) return { all, problem: null };
  } catch {
    /* below */
  }
  return { all: null, problem: 'broken' };
}
/** Without a copy of it a broken file is not written over either. */
const aside = (file: string): Promise<TownFileProblem> =>
  copyFile(file, file.replace(/\.json$/, '') + '.broken.json').then(
    () => 'broken',
    () => 'unreadable',
  );

/** The saved town, empty when there is none. */
export async function readTown(file: string): Promise<SavedTown & { problem: TownFileProblem }> {
  const { all, problem } = await look(file);
  if (!all) return { beings: {}, days: [], plans: [], note: {}, problem: problem === 'broken' ? await aside(file) : problem };
  const rows = (v: unknown): [string, unknown][] => Object.entries(rec(v)).filter(([id]) => id !== '__proto__').slice(0, MAX_BEINGS);
  const days = list(all.days, 2).flatMap(dayOf);
  return {
    beings: Object.fromEntries(rows(all.beings).map(([id, b]) => [id, beingOf(b)])),
    // One after the other: anything else is the record of another file.
    days: days.length === 2 && days[0].date >= days[1].date ? days.slice(1) : days,
    plans: list(all.plans, 2).flatMap(planOf),
    note: Object.fromEntries(
      rows(all.note)
        .map(([id, v]): [string, Seen[]] => [id, list(v, MOST_SEEN).filter(isSeen).map(([a, b, c, d]): Seen => [a, b, c, d]).sort((a, b) => a[3] - b[3])])
        .filter(([, v]) => v.length > 0),
    ),
    problem: null,
  };
}

/** Not null: there is something in the file now that must not be written over, and nothing was written. */
export function writeTown(file: string, town: SavedTown): Promise<'newer' | 'unreadable' | null> {
  // As it is now, not as it is when the disk gets to it.
  let body = JSON.stringify({ v: VERSION, ...town });
  // Never more than is read again. The plans can be worked out anew.
  if (body.length > MAX_BYTES) body = JSON.stringify({ v: VERSION, ...town, plans: [] });
  return trackScopedWrite(
    withFileLock(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      let { problem } = await look(file);
      if (problem === 'broken') problem = await aside(file);
      if (problem === 'newer' || problem === 'unreadable') return problem;
      await atomicWrite(file, body);
      return null;
    }) as Promise<'newer' | 'unreadable' | null>,
  );
}
