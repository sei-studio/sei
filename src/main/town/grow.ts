/**
 * The island's growth in the main process (T845). Two things can be asked:
 * `growLook` lets time pass and counts what happened, `growAct` does one thing
 * for the player. The rules are in shared/grow; this only reads the
 * transcripts, keeps the file, and does one thing after the other.
 *
 * Connected in townHost.ts. On the classic home nothing here runs: what the
 * two did together is in the transcripts, and is counted when the island opens
 * again. Only a transcript that is about to be wiped is counted before
 * (growBeforeWipe).
 */
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { act, advance, DAY, factsSince, newGrowth, PARTS, TUNING, type Action, type Code, type Fact, type Find, type Growth, type News, type Person, type Reaction } from '../../shared/grow';
import type { ChatMessage } from '../../shared/ipc';
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';
import { paths } from '../paths';
import { questsBeforeWipe } from '../quests/current';
import { factsInPieces } from './growFacts';
import { numbersOf } from './growNumbers';
import { readGrowthFile, writeGrowthFile, type GrowthProblem } from './growStore';

export interface GrowWorld {
  /** Everybody in the party, with the look and the words the taste is made from. */
  people(): Promise<Person[]>;
  /** On the disk, but not readable in the last look at the people: they are not deleted. */
  unread?(): readonly string[];
  /** Rows of a transcript, at least those from `from` on. */
  rows(characterId: string, from: number): Promise<ChatMessage[]>;
  /** Something changed on their houses: what they may know about it. */
  told?(news: News[], by: 'self' | 'player'): void;
  /** How the island is now. */
  grown?(g: Growth): void;
  report?(event: string, props: Record<string, unknown>): void;
  now?(): number;
  /** Minutes east of UTC. */
  tz?(): number;
}
export interface GrowSnapshot {
  growth: Growth | null;
  /** Said to the player, each once (renderer growth/newsLine.ts). */
  problem: GrowthProblem;
  /** The computer's clock is behind the island: nothing goes by until it has caught up. */
  held: boolean;
}

let world: GrowWorld | null = null;
let line: Promise<unknown> = Promise.resolve();

export function initGrow(w: GrowWorld | null): void {
  world = w;
  said.clear();
  restored.clear();
}

/** Islands that came back from the copy of an earlier day while nobody was looking (growBeforeWipe): the window is told with the next answer. */
const restored = new Set<string>();
function problemFor(file: string, problem: GrowthProblem): GrowthProblem {
  return restored.delete(file) ? (problem ?? 'restored') : problem;
}

/** What was reported of which file, so a broken one is one event and not one every time somebody looks. */
const said = new Set<string>();
function fault(w: GrowWorld, file: string, op: string, error_class: string): void {
  const key = `${file} ${op} ${error_class}`;
  if (said.has(key)) return;
  said.add(key);
  w.report?.('town_error', { op, error_class });
}
/** False: it could not be written now. What was counted is counted again next time. */
async function keep(w: GrowWorld, file: string, g: Growth): Promise<boolean | null> {
  try {
    return await writeGrowthFile(file, g);
  } catch (err) {
    console.warn(`[town] growth not saved: ${(err as Error).message}`);
    fault(w, file, 'growth_save', (err as NodeJS.ErrnoException).code ?? 'unknown');
    return null;
  }
}

/** One after the other, so two answers never start from the same coins. */
function inTurn<T>(fn: (w: GrowWorld, file: string) => Promise<T>): Promise<T> {
  const p = line.then(() => {
    if (!world) throw new Error('growth is not set up');
    return fn(world, paths.growthPath());
  });
  line = p.catch(() => {});
  return p;
}
const clock = (w: GrowWorld): { now: number; tz: number } => ({ now: w.now?.() ?? Date.now(), tz: w.tz?.() ?? -new Date().getTimezoneOffset() });

/** The two without a saved look are painted in these (renderer island/looks/looks.ts PAINTED). */
const PAINTED: Record<string, Record<string, unknown>> = {
  [DEFAULT_CHARACTER_UUIDS.sui]: { top: 'Robe', topColor: '#3a466d', topColor2: '#cacbdd', hairColor: '#dadeee', extras: ['Cloak'], extraColor: '#3a466d', trim: '#e8b84a', hat: 'Star clip', hatColor: '#e8b84a' },
  [DEFAULT_CHARACTER_UUIDS.lyra]: { topColor: '#795545', topColor2: '#4b3836', hairColor: '#794a3b' },
};
export const lookFor = (id: string, saved: Record<string, unknown> | null | undefined): Record<string, unknown> | null => saved ?? PAINTED[id] ?? null;

/** `unread`: whose transcript is there and could not be read. The island remembers from when on it has to be read. */
async function factsFor(w: GrowWorld, file: string, people: readonly Person[], g: Growth, now: number, tz: number): Promise<{ facts: Fact[]; unread: string[] }> {
  const all: Fact[][] = [], unread: string[] = [];
  for (const p of people) {
    const since = Math.min(factsSince(g, now), g.late[p.id] ?? Infinity);
    // A transcript nobody wrote to since has nothing new. A missing one says nothing.
    const s = since > 0 ? await stat(path.join(paths.memoryDir(p.id), 'chat.jsonl')).catch(() => undefined) : undefined;
    if (s && s.mtimeMs < since) continue;
    try {
      all.push(await factsInPieces(p.id, await w.rows(p.id, since > 0 ? since - DAY : 0), since, tz));
    } catch (err) {
      unread.push(p.id);
      fault(w, file, 'growth_rows', (err as NodeJS.ErrnoException).code ?? 'unknown');
    }
  }
  return { facts: all.flat(), unread };
}
/** Everybody, or null when that cannot be said now. */
async function peopleOf(w: GrowWorld, file: string): Promise<{ people: Person[]; unread: readonly string[] } | null> {
  try {
    const people = await w.people();
    return { people, unread: w.unread?.() ?? [] };
  } catch (err) {
    fault(w, file, 'growth_people', (err as NodeJS.ErrnoException).code ?? 'unknown');
    return null;
  }
}

/** There is no page yet to make, plant or give things, so the guild asks for none of it. Take this out with the page, and `needs` off `first.give` (shared/quests/defs.ts). */
const NOW = { ...TUNING, hands: false };

/** How it was saved last, for who only looks: no time passes and nothing is written. */
export function growSaved(): Promise<Growth | null> {
  return inTurn(async (w, file) => {
    const { now, tz } = clock(w);
    return (await readGrowthFile(file, now, tz)).growth;
  });
}

/** Time passes. Asked when the island opens, when a game or a call ends, and when a day begins while it is open. */
export function growLook(shown = true): Promise<GrowSnapshot & { news: News[] }> {
  return inTurn(async (w, file) => {
    const { now, tz } = clock(w);
    const { growth: was, problem } = await readGrowthFile(file, now, tz);
    if (problem) fault(w, file, 'growth_load', problem);
    if (problem === 'newer' || problem === 'unreadable') return { growth: null, problem, held: false, news: [] };
    const all = await peopleOf(w, file);
    // Nobody knows who is here: the island stays as it was, and nothing is written.
    if (!all) return { growth: was, problem, held: false, news: [] };
    const { people } = all;
    const from = was ?? newGrowth(randomUUID(), now, tz);
    const { facts, unread } = await factsFor(w, file, people, from, now, tz);
    // Somebody else signed in while this was read: their days do not belong here.
    if (paths.growthPath() !== file) return { growth: null, problem: null, held: false, news: [] };
    const { g, news } = advance(from, { now, tz, people, facts, unread: [...all.unread, ...unread] }, NOW);
    const held = g.clock.low !== null;
    if (held) fault(w, file, 'growth_clock', 'behind');
    const kept = await keep(w, file, g);
    if (kept === false) return { growth: null, problem: 'newer', held: false, news: [] };
    // Not on the disk: it is what it was, and nothing of it is told.
    if (kept === null) return { growth: was, problem, held, news: [] };
    for (const [name, props] of numbersOf(was, g, news)) w.report?.(name, props);
    w.told?.(news, 'self');
    w.grown?.(g);
    if (problem === 'restored') restored.add(file);
    return { growth: g, problem: shown ? problemFor(file, problem) : problem, held, news };
  });
}

export function growAct(a: Action): Promise<GrowSnapshot & { code: Code | 'closed'; news: News[]; reaction?: Reaction }> {
  return inTurn(async (w, file) => {
    const { now, tz } = clock(w);
    const { growth: was, problem } = await readGrowthFile(file, now, tz);
    if (!was) return { growth: null, problem, held: false, code: 'closed', news: [] };
    const people = (await peopleOf(w, file))?.people;
    if (paths.growthPath() !== file) return { growth: null, problem: null, held: false, code: 'closed', news: [] };
    if (!people) return { growth: was, problem, held: false, code: 'closed', news: [] };
    const { g, code, news, reaction } = act(was, a, people);
    const held = g.clock.low !== null;
    if (code === 'ok') {
      const kept = await keep(w, file, g);
      if (kept === false) return { growth: null, problem: 'newer', held: false, code: 'closed', news: [] };
      if (kept === null) return { growth: was, problem, held, code: 'closed', news: [] };
    }
    for (const [name, props] of numbersOf(was, g, news, a, code)) w.report?.(name, props);
    if (code === 'ok' && a.do === 'give') {
      const [part, find] = a.id.split('~') as [string, Find | undefined];
      w.told?.([{ kind: 'home', who: a.who, slot: PARTS.get(part)!.slot ?? 'yard', part, ...(find ? { find } : {}) }], 'player');
    }
    if (code === 'ok') w.grown?.(g);
    return { growth: g, problem: problemFor(file, problem), held, code, news, ...(reaction ? { reaction } : {}) };
  });
}

/** The island as it is saved, and as `fn` leaves it: it comes together with the account's here (main/islandAccount). Null: not now, or a newer Sei wrote it. */
export function growJoin(fn: (mine: Growth | null, now: number, tz: number) => Growth | null): Promise<{ growth: Growth | null } | null> {
  return inTurn(async (w, file) => {
    const { now, tz } = clock(w);
    const { growth: was, problem } = await readGrowthFile(file, now, tz);
    if (problem === 'newer' || problem === 'unreadable') return null;
    const g = fn(was, now, tz);
    if (!g || g === was) return { growth: was };
    if (!(await keep(w, file, g))) return null;
    w.grown?.(g);
    return { growth: g };
  });
}

/**
 * A transcript is about to be wiped (memory reset, companion deleted): what is
 * in it is counted now, so the days together are not lost with it. Only for
 * who has an island already. Never throws.
 */
export async function growBeforeWipe(): Promise<void> {
  if (!world) return;
  try {
    await stat(paths.growthPath());
    await growLook(false);
  } catch {
    /* no island yet, or not now */
  }
  await questsBeforeWipe();
}
