/**
 * What the quest book shows, worked out from what the app says (T904). Pure, and without a word or a colour: every layout (layouts.ts) is
 * built on this. A quest that nothing can prove yet (`needs`) is left out everywhere.
 */
import { TITLES, type Chapter, type QuestBookView, type QuestView, type TitleDef, type TitleView } from '@shared/quests';

/** The five places of the book. What belongs to the island itself is one of them, and our own games are another. */
export type GroupId = 'island' | 'minecraft' | 'stardew' | 'dst' | 'arcade';
export const GROUPS: readonly { id: GroupId; chapters: readonly Chapter[] }[] = [
  { id: 'island', chapters: ['first', 'company', 'backseat', 'days'] },
  { id: 'minecraft', chapters: ['minecraft'] },
  { id: 'stardew', chapters: ['stardew'] },
  { id: 'dst', chapters: ['dst'] },
  { id: 'arcade', chapters: ['chess', 'draw', 'four', 'fleet'] },
];
export const groupOf = (c: Chapter): GroupId => GROUPS.find((g) => g.chapters.includes(c))!.id;

const shown = (v: QuestBookView): QuestView[] => v.quests.filter((q) => q.state !== 'needs');
export const questIn = (v: QuestBookView, id: string | undefined): QuestView | undefined => (id ? shown(v).find((q) => q.id === id) : undefined);
/** It was finished once, whatever is open now: that is what titles count. */
export const everDone = (q: QuestView): boolean => q.state === 'done' || q.again === true;

export interface Count {
  have: number;
  of: number;
}
export function countOf(v: QuestBookView, chapters: readonly Chapter[]): Count {
  const all = shown(v).filter((q) => chapters.includes(q.chapter));
  return { have: all.filter(everDone).length, of: all.length };
}

/** A chapter as a list: what was opened again, what is open in the order of the book, and what is done, newest first. */
export function listOf(v: QuestBookView, chapter: Chapter): QuestView[] {
  const all = shown(v).filter((q) => q.chapter === chapter);
  const done = all.filter((q) => q.state === 'done').sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return [...all.filter((q) => q.again), ...all.filter((q) => q.state === 'open' && !q.again), ...done];
}

/** With these three a newcomer has met everything there is. */
const FIRST = ['first.write', 'first.call', 'first.play'];
/** What the book opens with: what was opened again, then where the player was last. Days come by themselves. Null: all of it is done. */
export function nextQuest(v: QuestBookView): QuestView | null {
  const open = shown(v).filter((q) => q.state === 'open' && q.chapter !== 'days');
  const again = open.find((q) => q.again);
  if (again) return again;
  const done = shown(v).filter((q) => q.state === 'done' && q.chapter !== 'days');
  const start = open.find((q) => FIRST.includes(q.id));
  if (start && done.length < FIRST.length + 1) return start;
  const last = done.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  return (last && open.find((q) => q.chapter === last.chapter)) ?? open[0] ?? null;
}

const view = (v: QuestBookView, t: TitleDef): TitleView | undefined => v.titles.find((x) => x.id === t.id && x.state !== 'needs');

/** The next title this quest counts for, and how many quests it still takes, this one among them. Null: none, or the quest counted already. */
export function titleAhead(v: QuestBookView, q: QuestView): { title: TitleView; left: number } | null {
  if (everDone(q)) return null;
  for (const t of TITLES) {
    if (!('chapter' in t.rule) || t.rule.chapter !== q.chapter) continue;
    const at = view(v, t);
    if (at?.state === 'open') return { title: at, left: at.progress.of - at.progress.have };
  }
  return null;
}

export interface Step {
  /** Quests this part of the way has, and how many of them are done. */
  quests: number;
  have: number;
  /** What waits at its end. Null: the quests after the last title. */
  title: TitleView | null;
  /** How many of the chapter it takes. */
  need: number;
}
/** The titles of a chapter on the way through its quests. Empty when none of them can be won yet. */
export function ladderOf(v: QuestBookView, chapter: Chapter): Step[] {
  const all = shown(v).filter((q) => q.chapter === chapter);
  const done = all.filter(everDone).length;
  const stops = TITLES.flatMap((t) => {
    const at = view(v, t);
    if (!at) return [];
    if ('chapter' in t.rule && t.rule.chapter === chapter) return [{ title: at, need: t.rule.least }];
    const r = t.rule;
    if ('days' in r && chapter === 'days') return [{ title: at, need: all.filter((q) => dayOf(q.id) <= r.days).length }];
    return [];
  });
  if (!stops.length) return [];
  const out: Step[] = [];
  let from = 0;
  for (const s of [...stops, { title: null, need: all.length }]) {
    if (s.need > from) out.push({ quests: s.need - from, have: Math.min(s.need, Math.max(from, done)) - from, title: s.title, need: s.need });
    from = Math.max(from, s.need);
  }
  return out;
}
const dayOf = (id: string): number => Number(id.slice('days.d'.length));

const ROWS: readonly TitleDef['set'][] = ['minecraft', 'stardew', 'dst', 'chess', 'draw', 'four', 'fleet', 'backseat', 'island', 'together', 'all'];
/** Titles one can win in this version, and those already won: bronze, silver and gold of a set side by side, the stars after them. */
export function titlesShown(v: QuestBookView): TitleView[] {
  const all = ROWS.flatMap((set) => v.titles.filter((t) => t.set === set && t.state !== 'needs'));
  const row = (set: string): number => all.filter((t) => t.set === set && t.rank !== 'star').length;
  const ladders = all.filter((t) => t.rank !== 'star' && row(t.set) === 3);
  const rest = all.filter((t) => t.rank !== 'star' && row(t.set) !== 3);
  return [...ladders, ...rest, ...all.filter((t) => t.rank === 'star')];
}
/** Won titles, the newest first. */
export const titlesWon = (v: QuestBookView): TitleView[] => v.titles.filter((t) => t.state === 'won').sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
/** The title the page shows large when nobody pressed one: the one that is worn, the newest, or the one that is closest. */
export function titleFirst(v: QuestBookView): TitleView | null {
  const all = titlesShown(v);
  const near = all.filter((t) => t.state === 'open').sort((a, b) => b.progress.have / b.progress.of - a.progress.have / a.progress.of || a.progress.of - b.progress.of);
  return all.find((t) => t.id === v.worn) ?? titlesWon(v)[0] ?? near[0] ?? null;
}
/** Who was there when a title was won: everybody of the quest that was finished last before it. */
export function wonWith(v: QuestBookView, t: TitleView): string[] {
  const rule = TITLES.find((x) => x.id === t.id)?.rule;
  if (!t.at || !rule || !('chapter' in rule)) return [];
  return v.quests.filter((q) => q.chapter === rule.chapter && q.state === 'done' && q.at! <= t.at!).sort((a, b) => b.at! - a.at!)[0]?.who ?? [];
}

/** What this companion would get for it: nothing when they have it already. */
export const pointsFor = (q: QuestView, who: string | undefined): number => (who && !q.who.includes(who) ? q.points : 0);
