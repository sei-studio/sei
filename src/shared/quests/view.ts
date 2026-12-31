/** What the page of the quest book gets (T904). window.sei.quests; docs/agents/island-quests.md. */
import { daysHere, isFinished, type Book } from '../islandAccount';
import { canDoAgain, questDef, QUESTS, titleNeeds, titlesOf, TITLES, type Chapter, type Needs, type Rank, type TitleDef } from './defs';
import { titleProgress } from './engine';
import type { Local } from './local';

export interface QuestView {
  /** The wording is in words.ts. */
  id: string;
  chapter: Chapter;
  /** `needs`: nothing can prove it in this version. Do not show it as something one can do. */
  state: 'open' | 'done' | 'needs';
  needs?: Needs;
  points: number;
  /** When it was finished last. */
  at?: number;
  /** Finished before and opened again. */
  again?: true;
  canReset: boolean;
  /** Who got points for it, companion ids. */
  who: string[];
  /** Only while it is open and has several parts. */
  progress?: { have: number; of: number };
  /** Titles it leads to. */
  titles: string[];
}
export interface TitleView {
  id: string;
  set: TitleDef['set'];
  rank: Rank;
  state: 'won' | 'open' | 'needs';
  needs?: Needs;
  at?: number;
  progress: { have: number; of: number };
}
export interface QuestBookView {
  quests: QuestView[];
  titles: TitleView[];
  worn: string | null;
  days: number;
  /** Two or more people were in a world: which one is you? null: nothing to ask. The names never leave this computer. */
  ask: { game: 'minecraft'; names: string[] } | null;
}
export interface QuestsDone {
  quests: { id: string; who: string[] }[];
  titles: string[];
  /** From before the book was opened the first time: say it once for all of them. */
  past: boolean;
}
export type QuestCode = 'ok' | 'same' | 'not_finished' | 'not_owned' | 'unknown';

/** window.sei.quests. Everything is null while the island is not the home. */
export interface QuestsApi {
  look(): Promise<QuestBookView | null>;
  /** Opens a finished quest again. */
  reset(quest: string): Promise<{ code: QuestCode; view: QuestBookView } | null>;
  wear(title: string | null): Promise<{ code: QuestCode; view: QuestBookView } | null>;
  /** The answer to `ask`. null: none of these. */
  iAm(name: string | null): Promise<QuestBookView | null>;
  onDone(cb: (d: QuestsDone) => void): () => void;
}

function partsOf(b: Book, l: Local, id: string): number | null {
  const q = questDef(id)!;
  if (!q.of) return null;
  if (q.chapter === 'days') return daysHere(b);
  if (id === 'draw.guess3') return l.draw.guess3.n;
  if (id === 'draw.shown3') return l.draw.shown3.n;
  const since = Object.hasOwn(b.quests, id) ? b.quests[id].last : 0;
  const keys = Object.entries(b.counts).filter(([, at]) => at * 60_000 >= since).map(([key]) => key.split(':'));
  if (id === 'company.five_people') return keys.filter(([k]) => k === 'with').length;
  const games = keys.filter(([k]) => k === 'game');
  if (id === 'backseat.ten_games') return new Set(games.map(([, , game]) => game)).size;
  const each = new Map<string, number>();
  for (const [, who] of games) each.set(who, (each.get(who) ?? 0) + 1);
  return Math.max(0, ...each.values());
}

export function questView(b: Book, l: Local): QuestBookView {
  return {
    quests: QUESTS.map((q) => {
      const was = Object.hasOwn(b.quests, q.id) ? b.quests[q.id] : undefined;
      const done = isFinished(b, q.id);
      const parts = done || q.needs ? null : partsOf(b, l, q.id);
      return {
        id: q.id, chapter: q.chapter, points: q.points, who: Object.keys(was?.who ?? {}), titles: titlesOf(q), canReset: done && canDoAgain(q),
        state: done ? 'done' : q.needs ? 'needs' : 'open',
        ...(!done && q.needs ? { needs: q.needs } : {}), ...(done ? { at: was!.last } : {}), ...(was && !done ? { again: true as const } : {}),
        ...(parts !== null ? { progress: { have: Math.min(q.of!, parts), of: q.of! } } : {}),
      };
    }),
    titles: TITLES.map((t) => {
      const at = Object.hasOwn(b.titles, t.id) ? b.titles[t.id] : undefined, needs = titleNeeds(t);
      const p = titleProgress(b, t);
      return {
        id: t.id, set: t.set, rank: t.rank, state: at ? 'won' : needs ? 'needs' : 'open', ...(!at && needs ? { needs } : {}), ...(at ? { at } : {}),
        progress: at ? { have: p.of, of: p.of } : { have: Math.min(p.have, p.of), of: p.of },
      };
    }),
    worn: b.worn.is,
    days: daysHere(b),
    ask: l.ask && { game: 'minecraft', names: l.ask.names },
  };
}
