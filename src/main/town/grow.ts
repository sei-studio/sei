/**
 * The island's growth in the main process (T845). Two things can be asked:
 * `growLook` lets time pass and counts what happened, `growAct` does one thing
 * for the player. The rules are in shared/grow; this only reads the
 * transcripts, keeps the file, and does one thing after the other.
 *
 * Not connected yet: nothing calls initGrow. The screens need two channels and
 * the lines in docs/agents/island-home.md.
 */
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { act, advance, factsSince, newGrowth, type Action, type Code, type Fact, type Growth, type News, type Person, type Reaction } from '../../shared/grow';
import type { ChatMessage } from '../../shared/ipc';
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';
import { paths } from '../paths';
import { factsOf } from './growFacts';
import { readGrowthFile, writeGrowthFile, type GrowthProblem } from './growStore';

export interface GrowWorld {
  /** Everybody in the party, with the look and the words the taste is made from. */
  people(): Promise<Person[]>;
  rows(characterId: string): Promise<ChatMessage[]>;
  now?(): number;
  /** Minutes east of UTC. */
  tz?(): number;
}
export interface GrowSnapshot {
  growth: Growth | null;
  /** Said to the player only for `newer`, `unreadable` and `broken`. */
  problem: GrowthProblem;
  /** The computer's clock is behind the island: nothing goes by until it has caught up. */
  held: boolean;
}

let world: GrowWorld | null = null;
let line: Promise<unknown> = Promise.resolve();

export function initGrow(w: GrowWorld | null): void {
  world = w;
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

async function factsFor(w: GrowWorld, people: readonly Person[], since: number, tz: number): Promise<Fact[]> {
  const all: Fact[] = [];
  for (const p of people) {
    // A transcript nobody wrote to since has nothing new. A missing one says nothing.
    const s = since > 0 ? await stat(path.join(paths.memoryDir(p.id), 'chat.jsonl')).catch(() => undefined) : undefined;
    if (s && s.mtimeMs < since) continue;
    all.push(...factsOf(p.id, await w.rows(p.id).catch(() => []), since, tz));
  }
  return all;
}

/** Time passes. Asked when the island opens, when a game or a call ends, and when a day begins while it is open. */
export function growLook(): Promise<GrowSnapshot & { news: News[] }> {
  return inTurn(async (w, file) => {
    const { now, tz } = clock(w);
    const { growth: was, problem } = await readGrowthFile(file, now, tz);
    if (problem === 'newer' || problem === 'unreadable') return { growth: null, problem, held: false, news: [] };
    const people = await w.people();
    const from = was ?? newGrowth(randomUUID(), now, tz);
    const facts = await factsFor(w, people, factsSince(from, now), tz);
    // Somebody else signed in while this was read: their days do not belong here.
    if (paths.growthPath() !== file) return { growth: null, problem: null, held: false, news: [] };
    const { g, news } = advance(from, { now, tz, people, facts });
    if (!(await writeGrowthFile(file, g))) return { growth: null, problem: 'newer', held: false, news: [] };
    return { growth: g, problem, held: g.clock.low !== null, news };
  });
}

export function growAct(a: Action): Promise<GrowSnapshot & { code: Code | 'closed'; news: News[]; reaction?: Reaction }> {
  return inTurn(async (w, file) => {
    const { now, tz } = clock(w);
    const { growth: was, problem } = await readGrowthFile(file, now, tz);
    if (!was) return { growth: null, problem, held: false, code: 'closed', news: [] };
    const people = await w.people();
    if (paths.growthPath() !== file) return { growth: null, problem: null, held: false, code: 'closed', news: [] };
    const { g, code, news, reaction } = act(was, a, people);
    if (code === 'ok' && !(await writeGrowthFile(file, g))) return { growth: null, problem: 'newer', held: false, code: 'closed', news: [] };
    return { growth: g, problem, held: g.clock.low !== null, code, news, ...(reaction ? { reaction } : {}) };
  });
}
