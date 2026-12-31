/**
 * Games we name in the Suggest-a-game form as ones your companion can watch
 * (261231, T886): exactly those with a page of their own on sei.gg that are not
 * in our catalog (games.ts), which has its own hint.
 *
 * A game goes in here WITH its page, never because players type it: the page is
 * where its terms were checked. When a page is taken down, its entry goes too.
 * Aliases are the short links of the site and usual short names. Matching is in knownGame.ts.
 */
export interface WatchGame {
  /** Analytics id, the page's address without "-ai-companion". Never shown. */
  id: string;
  /** Proper name, the same in every language. */
  name: string;
  aliases?: readonly string[];
  /** Words right after, or right before, the name that make it another game. */
  otherGameAfter?: readonly string[];
  otherGameBefore?: readonly string[];
}

export const WATCH_GAMES: readonly WatchGame[] = [
  { id: 'binding-of-isaac', name: 'The Binding of Isaac', aliases: ['Binding of Isaac', 'Isaac', 'TBOI'] },
  { id: 'counter-strike-2', name: 'Counter-Strike 2', aliases: ['Counter-Strike', 'CS2'], otherGameAfter: ['source', 'condition', 'online', 'nexon'] },
  { id: 'dead-by-daylight', name: 'Dead by Daylight', aliases: ['DBD'] },
  { id: 'deep-rock-galactic', name: 'Deep Rock Galactic', aliases: ['DRG'], otherGameAfter: ['survivor', 'survivors', 'rogue'] },
  { id: 'dota-2', name: 'Dota 2', aliases: ['Dota'], otherGameAfter: ['underlords', 'auto'] },
  { id: 'elden-ring', name: 'Elden Ring', otherGameAfter: ['nightreign'] },
  { id: 'escape-the-backrooms', name: 'Escape the Backrooms' },
  { id: 'factorio', name: 'Factorio' },
  { id: 'genshin-impact', name: 'Genshin Impact', aliases: ['Genshin'] },
  { id: 'hearts-of-iron-4', name: 'Hearts of Iron IV', aliases: ['Hearts of Iron 4', 'Hearts of Iron', 'HoI4', 'HOI IV'], otherGameAfter: ['ii', 'iii'] },
  { id: 'hytale', name: 'Hytale' },
  { id: 'icarus', name: 'Icarus', otherGameBefore: ['kid'] },
  { id: 'medieval-dynasty', name: 'Medieval Dynasty' },
  { id: 'palworld', name: 'Palworld' },
  { id: 'queens-domain', name: "Queen's Domain" },
  { id: 'repo', name: 'R.E.P.O.' },
  { id: 'satisfactory', name: 'Satisfactory' },
  { id: 'silksong', name: 'Hollow Knight: Silksong', aliases: ['Silksong'] },
  { id: 'spaceflight-simulator', name: 'Spaceflight Simulator' },
  { id: 'terraria', name: 'Terraria' },
  { id: 'valheim', name: 'Valheim' },
];
