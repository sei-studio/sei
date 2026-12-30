/**
 * The town's file (T845): <profileRoot>/town/town.json, a few KB. Only what
 * cannot be worked out again: a running order, when they last talked, and the
 * few things worth telling. Checked on read, so a broken file is an empty town.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../../bot/brain/storage/atomicWrite.js';
import { withFileLock } from '../../bot/brain/storage/fileLock.js';
import { isTownPlace, plainTownName, TOWN_DOES, type TownDo, type TownNews } from '../../shared/town';
import { FINDS, isHousePlace, PARTS } from '../../shared/grow';
import { trackScopedWrite } from '../profile/scopeBarrier';
import { MOST_NEWS, type SavedBeing } from './townState';

const MAX_BYTES = 256 * 1024;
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

export type TownFileProblem = 'unreadable' | 'broken' | null;

/** The saved town, empty when there is none. */
export async function readTown(file: string): Promise<{ beings: Record<string, SavedBeing>; problem: TownFileProblem }> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    return { beings: {}, problem: (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable' };
  }
  try {
    if (text.length > MAX_BYTES) throw new Error('too big');
    const raw = rec(JSON.parse(text));
    if (raw.v !== 1) throw new Error('unknown version');
    return { beings: Object.fromEntries(Object.entries(rec(raw.beings)).slice(0, MAX_BEINGS).map(([id, b]) => [id, beingOf(b)])), problem: null };
  } catch {
    return { beings: {}, problem: 'broken' };
  }
}

export function writeTown(file: string, beings: Record<string, SavedBeing>): Promise<void> {
  return trackScopedWrite(
    withFileLock(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await atomicWrite(file, JSON.stringify({ v: 1, beings }));
    }),
  );
}
