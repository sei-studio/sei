/**
 * Every sentence of the quest book that is made of parts (T904): how a title is won, what the guild's ideas ask, what makes a quest count.
 * The names themselves are in shared/quests/words.ts, all translations in lib/i18n/quests.ts.
 */
import type { Quest as Idea } from '@shared/grow';
import { CHAPTER_NAMES, QUEST_NAMES, TITLE_NAMES, TITLES, type Chapter, type TitleRule } from '@shared/quests';
import { uiLocale } from '../../lib/i18n';
import type { GroupId } from './model';

export type T = (en: string, params?: Record<string, string | number>) => string;

const GROUP_NAMES: Record<GroupId, string> = { island: 'Island', minecraft: 'Minecraft', stardew: 'Stardew Valley', dst: "Don't Starve Together", arcade: 'Arcade' };
export const groupName = (t: T, g: GroupId): string => t(GROUP_NAMES[g]);
export const chapterName = (t: T, c: Chapter): string => t(CHAPTER_NAMES[c]);
export const questName = (t: T, id: string): string => t(QUEST_NAMES[id] ?? '');

/** What one could not guess and would be annoyed about: why it did not count. */
const HINTS: Readonly<Record<string, string>> = {
  'first.write': 'Three messages are enough.',
  'first.call': 'Two minutes are enough.',
  'first.play': 'Five minutes are enough.',
  'first.backseat': 'Share your screen while you play. Five minutes are enough.',
  'company.met': 'Two who were never in a call or a game at the same time.',
  'company.three_a_day': 'Three messages to each of them.',
  'company.full_party': 'Four companions in one world with you.',
  'backseat.come_back': 'On another day than the first time.',
  'backseat.not_a_game': 'A film or a video, for example.',
  'backseat.talking': 'Call them while you share your screen.',
  'backseat.then_play': 'Both on the same day.',
  'stardew.season': 'Play from one season into the next.',
  'chess.nobody': 'A stalemate, for example. A draw you agree on does not count.',
  'chess.again': 'Start the next game within a quarter of an hour.',
  'four.revenge': 'Start the next round within a quarter of an hour.',
};
const CHAPTER_HINTS: Partial<Record<Chapter, string>> = {
  minecraft: 'Counts in Survival, with a companion in the world.',
  dst: 'Counts in a world you opened yourself.',
};
/** These count in any world they can be played in. */
const ANYWHERE = ['minecraft.world', 'dst.wild'];
export function questHint(t: T, id: string, chapter: Chapter): string | null {
  const s = HINTS[id] ?? (ANYWHERE.includes(id) ? undefined : CHAPTER_HINTS[chapter]);
  return s ? t(s) : null;
}

/** The rare deeds, by what proves them. */
const DEEDS: Readonly<Record<string, string>> = {
  'star.wings': 'Find the wings at the far end of the End',
  'star.every_fish': 'Catch every kind of fish',
  'star.no_death': 'See day one hundred without dying once',
  'star.giant': 'Beat somebody who plays at 2000 or more',
  'star.ten_in_a_row': 'Guess ten drawings in a row',
  'star.five': 'Win with five in one line',
  'star.unhit': 'Win a battle without being hit once',
};
export const titleName = (t: T, id: string | null | undefined): string | null => (id && TITLE_NAMES[id] ? t(TITLE_NAMES[id]) : null);
export function titleHow(t: T, id: string, questsIn: (c: Chapter) => number): string {
  const r: TitleRule | undefined = TITLES.find((x) => x.id === id)?.rule;
  if (!r) return '';
  if ('chapter' in r) {
    const chapter = chapterName(t, r.chapter);
    return r.least >= questsIn(r.chapter) ? t('{chapter}: all {n} quests', { chapter, n: r.least }) : t('{chapter}: {n} quests', { chapter, n: r.least });
  }
  if ('days' in r) return t('{n} days on the island', { n: r.days });
  if ('ideas' in r) return t('{n} ideas from the guild', { n: r.ideas });
  if ('firsts' in r) return t('The first quest of every game');
  if ('golds' in r) return t('Every title in gold');
  return t(DEEDS[r.deed]);
}

const KIND_CHAPTER: Partial<Record<NonNullable<Idea['kind']>, Chapter>> = { world: 'minecraft', farm: 'stardew', wild: 'dst', chess: 'chess', draw: 'draw', four: 'four', fleet: 'fleet' };
/** What the guild asks for. Null: there is no page yet where one could do it. */
export function ideaText(t: T, q: Idea, name: string | null): string | null {
  const n = q.need;
  const chapter = q.kind && KIND_CHAPTER[q.kind];
  const game = chapter ? chapterName(t, chapter) : null;
  switch (q.type) {
    case 'talk':
      return name ? t('Write with {name} for a bit', { name }) : t('Write with somebody for a bit');
    case 'time':
      if (q.kind === 'call') return name ? t('Call {name} for {n} minutes', { name, n }) : t('Call somebody for {n} minutes', { n });
      if (q.kind === 'watch') return name ? t('Show {name} your screen for {n} minutes', { name, n }) : t('Share your screen for {n} minutes', { n });
      if (!game) return null;
      return name ? t('{game} with {name}, {n} minutes', { game, name, n }) : t('{game} together, {n} minutes', { game, n });
    case 'finish':
      return game && (n === 1 ? t('Finish a game: {game}', { game }) : t('Finish {n} games: {game}', { game, n }));
    case 'win':
      return game && t('Win a game: {game}', { game });
    case 'friends':
      return n > 1 ? t('Do something with {n} different companions', { n }) : t('Do something together');
    case 'days':
      return name ? t('Do something with {name} on {n} days', { name, n }) : t('Do something together on {n} days', { n });
    case 'pair':
      return t('Have two companions with you for {n} minutes', { n });
    case 'new':
      return q.kind === 'call' ? t('Something new: a call') : q.kind === 'watch' ? t('Something new: share your screen') : game && t('Something new: {game}', { game });
    default:
      return null;
  }
}

export const dateText = (at: number): string => new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(at));
export const listText = (names: readonly string[]): string => new Intl.ListFormat(uiLocale(), { type: 'conjunction' }).format(names);
/** "12 September 2026, with Lyra and Sui" */
export function whenText(t: T, at: number, names: readonly string[]): string {
  const date = dateText(at);
  return names.length ? t('{date}, with {names}', { date, names: listText(names) }) : date;
}
