/**
 * The quest book as data (T904): which quests and titles there are, what proves them, and what they are worth. Every wording is in
 * words.ts. docs/agents/island-quests.md says how to add one.
 *
 * The app proves a quest, never the AI: every proof is something the app wrote down itself (a call, a game, a move on the board) or the
 * game said (Minecraft's own message). What nothing can prove today is `needs`, with the reason, and is never shown as open.
 *
 * Nothing in here opens or closes a feature. Points and titles are for looks.
 */

export type Chapter = 'first' | 'company' | 'days' | 'minecraft' | 'stardew' | 'dst' | 'chess' | 'draw' | 'four' | 'fleet' | 'backseat';
/**
 * What proves it. `talk`: lines and calls. `session`: how long, with whom, in which game. `board`: the moves of a game of ours. `game`:
 * what the game itself says while it runs. `island`: what is on the island. `days`: days with something in the book.
 */
export type Proof = 'talk' | 'session' | 'board' | 'game' | 'island' | 'days';
/** `stardew_mod`: our farm mod does not say it yet. `game_missing`: the game is not in the app yet. `not_proven`: nothing the game sends proves it. */
export type Needs = 'stardew_mod' | 'game_missing' | 'not_proven';

export interface QuestDef {
  id: string;
  chapter: Chapter;
  proof: Proof;
  /** For each companion who was there, once. */
  points: number;
  needs?: Needs;
  /** Has several parts: how many. */
  of?: number;
}

const rows = (chapter: Chapter, list: readonly (readonly [id: string, proof: Proof, points: number, more?: Pick<QuestDef, 'needs' | 'of'>])[]): QuestDef[] =>
  list.map(([id, proof, points, more]) => ({ id: `${chapter}.${id}`, chapter, proof, points, ...more }));
const mod = { needs: 'stardew_mod' } as const, missing = { needs: 'game_missing' } as const;

export const QUESTS: readonly QuestDef[] = [
  ...rows('first', [
    ['write', 'talk', 10], ['call', 'talk', 10], ['play', 'session', 10], ['backseat', 'session', 10],
    ['companion', 'island', 10], ['house', 'island', 10], ['give', 'island', 10], ['look', 'island', 10],
  ]),
  ...rows('company', [
    ['call', 'talk', 15], ['world', 'session', 15], ['met', 'session', 15], ['backseat', 'session', 15],
    ['three_a_day', 'talk', 10], ['five_people', 'session', 20, { of: 5 }], ['full_party', 'session', 20],
  ]),
  ...rows('days', [3, 7, 14, 30, 60, 100, 365].map((n) => [`d${n}`, 'days', 0, { of: n }] as const)),
  ...rows('minecraft', [
    ['world', 'session', 10], ['sleep', 'game', 10], ['iron_pick', 'game', 10], ['tame', 'game', 10],
    ['diamond', 'game', 20], ['nether', 'game', 20], ['end', 'game', 30], ['dragon', 'game', 40],
  ]),
  ...rows('stardew', [
    ['farm', 'session', 10], ['harvest', 'game', 10, mod], ['fish', 'game', 10, mod], ['hearts', 'game', 10, mod],
    ['tool', 'game', 15, mod], ['season', 'game', 20], ['floor40', 'game', 20, mod], ['floor120', 'game', 40, mod],
  ]),
  ...rows('dst', [
    ['wild', 'session', 10], ['fire', 'game', 10], ['machine', 'game', 10], ['meal', 'game', 10],
    ['winter', 'game', 20], ['back', 'game', 20], ['whole_winter', 'game', 30], ['day100', 'game', 40],
  ]),
  ...rows('chess', [
    ['end', 'board', 10], ['win', 'board', 10], ['castle', 'board', 10], ['queen', 'board', 10],
    ['black', 'board', 15], ['nobody', 'board', 15], ['again', 'board', 10], ['without_queen', 'board', 20],
  ]),
  ...rows('draw', [
    ['end', 'board', 10], ['guess3', 'board', 10, { of: 3 }], ['shown3', 'board', 10, { of: 3 }], ['fast', 'board', 10],
    ['win', 'board', 10], ['riddle', 'board', 10], ['all', 'board', 20], ['one_line', 'board', 30],
  ]),
  ...rows('four', [
    ['end', 'board', 10, missing], ['win', 'board', 10, missing], ['slanted', 'board', 15, missing], ['revenge', 'board', 10, missing],
    ['stop_three', 'board', 15, missing], ['six_discs', 'board', 15, missing], ['twice', 'board', 15, missing], ['full_board', 'board', 30, missing],
  ]),
  ...rows('fleet', [
    ['end', 'board', 10, missing], ['win', 'board', 10, missing], ['first_shot', 'board', 10, missing], ['three_hits', 'board', 15, missing],
    ['smallest_first', 'board', 15, missing], ['last_boats', 'board', 20, missing], ['one_left', 'board', 20, missing], ['none_lost', 'board', 40, missing],
  ]),
  ...rows('backseat', [
    ['new_game', 'session', 10], ['come_back', 'session', 10], ['moment', 'session', 10], ['not_a_game', 'session', 10],
    ['talking', 'session', 10], ['then_play', 'session', 15], ['three_games', 'session', 15, { of: 3 }], ['ten_games', 'session', 30, { of: 10 }],
  ]),
];

export type Rank = 'bronze' | 'silver' | 'gold' | 'star';
/** What a title is for. Everything counts what was ever done, so doing a quest again never takes one away. */
export type TitleRule =
  | { chapter: Chapter; least: number }
  | { days: number }
  /** This level or higher, with so many companions. */
  | { level: number; with: number }
  | { ideas: number }
  /** The first quest of each of these chapters. */
  | { firsts: readonly Chapter[] }
  /** Every title of rank gold. */
  | { golds: true }
  /** One rare deed, said by a proof of this id. */
  | { deed: string; needs?: Needs };
export interface TitleDef {
  id: string;
  set: Chapter | 'island' | 'together' | 'all';
  rank: Rank;
  rule: TitleRule;
}

export const GAMES: readonly Chapter[] = ['minecraft', 'stardew', 'dst', 'chess', 'draw', 'four', 'fleet'];
const STARS: Partial<Record<Chapter, TitleRule>> = {
  minecraft: { deed: 'star.wings' },
  stardew: { deed: 'star.every_fish', needs: 'stardew_mod' },
  dst: { deed: 'star.no_death', needs: 'not_proven' },
  chess: { deed: 'star.giant' },
  draw: { deed: 'star.ten_in_a_row' },
  four: { deed: 'star.five', needs: 'game_missing' },
  fleet: { deed: 'star.unhit', needs: 'game_missing' },
};
const LADDER = [['bronze', 3], ['silver', 6], ['gold', 8]] as const;
const title = (set: TitleDef['set'], rank: Rank, rule: TitleRule): TitleDef => ({ id: `${set}.${rank}`, set, rank, rule });

export const TITLES: readonly TitleDef[] = [
  ...([...GAMES, 'backseat'] as const).flatMap((c) => [
    ...LADDER.map(([rank, least]) => title(c, rank, { chapter: c, least })),
    ...(STARS[c] ? [title(c, 'star', STARS[c])] : []),
  ]),
  title('island', 'bronze', { chapter: 'first', least: 6 }), title('island', 'silver', { days: 30 }), title('island', 'gold', { days: 100 }), title('island', 'star', { days: 365 }),
  title('together', 'bronze', { chapter: 'company', least: 3 }), title('together', 'silver', { level: 6, with: 1 }), title('together', 'gold', { level: 4, with: 5 }), title('together', 'star', { level: 10, with: 1 }),
  title('all', 'silver', { ideas: 50 }), title('all', 'gold', { firsts: GAMES }), title('all', 'star', { golds: true }),
];

const byId = new Map(QUESTS.map((q) => [q.id, q]));
const titleById = new Map(TITLES.map((t) => [t.id, t]));
export const questDef = (id: string): QuestDef | undefined => byId.get(id);
export const titleDef = (id: string): TitleDef | undefined => titleById.get(id);
/** A stamp for days is not something one does again. */
export const canDoAgain = (q: QuestDef): boolean => q.chapter !== 'days';
/** The titles a quest leads to, for the page. */
export const titlesOf = (q: QuestDef): string[] =>
  TITLES.filter((t) => ('chapter' in t.rule && t.rule.chapter === q.chapter) || ('firsts' in t.rule && isFirst(q)) || ('days' in t.rule && q.chapter === 'days' && t.rule.days === q.of)).map((t) => t.id);
/** The first quest of a game: "a first quest in every game". */
export const isFirst = (q: QuestDef): boolean => GAMES.includes(q.chapter) && QUESTS.find((x) => x.chapter === q.chapter) === q;

/** Why a title cannot be won with this version, or null. It follows from the quests, so it is right again when one of them can be proven. */
export function titleNeeds(t: TitleDef): Needs | null {
  const r = t.rule;
  if ('deed' in r) return r.needs ?? null;
  if ('golds' in r) return TITLES.filter((x) => x.rank === 'gold' && x !== t).map(titleNeeds).find((n) => n) ?? null;
  const of = 'chapter' in r ? QUESTS.filter((q) => q.chapter === r.chapter) : 'firsts' in r ? QUESTS.filter((q) => r.firsts.includes(q.chapter) && isFirst(q)) : [];
  const least = 'chapter' in r ? r.least : of.length;
  return of.filter((q) => !q.needs).length >= least ? null : (of.find((q) => q.needs)?.needs ?? null);
}
