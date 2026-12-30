/**
 * The town's file (T845): <profileRoot>/town/town.json, a few KB. Only what
 * cannot be worked out again: a running order, when they last talked, the few
 * things worth telling, who lived here yesterday and today, and the note of what
 * the player saw them do (30 days, four numbers for each thing). Checked on
 * read, so a broken file is an empty town, and a broken line is left out.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../../bot/brain/storage/atomicWrite.js';
import { withFileLock } from '../../bot/brain/storage/fileLock.js';
import { isTownPlace, plainTownName, TOWN_DOES, type TownDo, type TownNews } from '../../shared/town';
import { FINDS, isHousePlace, PARTS } from '../../shared/grow';
import { trackScopedWrite } from '../profile/scopeBarrier';
import { MOST_NEWS, MOST_SEEN, type SavedBeing, type SavedTown } from './townState';
import type { DayFact, DayPerson, Seen, TownDay } from '../../shared/townDay';

const MAX_BYTES = 512 * 1024;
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
function dayOf(v: unknown): TownDay[] {
  const d = rec(v);
  const date = text(d.date, 10);
  if (!date || !/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date))) return [];
  return [{ date, people: list(d.people, MAX_BEINGS).flatMap(personOf), facts: list(d.facts, 1000).flatMap(factOf) }];
}
const isSeen = (v: unknown): v is Seen => Array.isArray(v) && v.length === 4 && v.every((n) => Number.isSafeInteger(n) && n >= 0) && v[0] > 0;

export type TownFileProblem = 'unreadable' | 'broken' | null;

/** The saved town, empty when there is none. */
export async function readTown(file: string): Promise<SavedTown & { problem: TownFileProblem }> {
  const nothing = { beings: {}, days: [], note: {} };
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    return { ...nothing, problem: (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable' };
  }
  try {
    if (raw.length > MAX_BYTES) throw new Error('too big');
    const all = rec(JSON.parse(raw));
    if (all.v !== 1) throw new Error('unknown version');
    const rows = (v: unknown): [string, unknown][] => Object.entries(rec(v)).filter(([id]) => id !== '__proto__').slice(0, MAX_BEINGS);
    const days = list(all.days, 2).flatMap(dayOf);
    return {
      beings: Object.fromEntries(rows(all.beings).map(([id, b]) => [id, beingOf(b)])),
      // One after the other: anything else is the record of another file.
      days: days.length === 2 && days[0].date >= days[1].date ? days.slice(1) : days,
      note: Object.fromEntries(
        rows(all.note)
          .map(([id, v]): [string, Seen[]] => [id, list(v, MOST_SEEN).filter(isSeen).map(([a, b, c, d]): Seen => [a, b, c, d]).sort((a, b) => a[3] - b[3])])
          .filter(([, v]) => v.length > 0),
      ),
      problem: null,
    };
  } catch {
    return { ...nothing, problem: 'broken' };
  }
}

export function writeTown(file: string, town: SavedTown): Promise<void> {
  return trackScopedWrite(
    withFileLock(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await atomicWrite(file, JSON.stringify({ v: 1, ...town }));
    }),
  );
}
