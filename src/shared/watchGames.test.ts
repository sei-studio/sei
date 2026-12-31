import { describe, it, expect } from 'vitest';
import { matchKnownGame, matchWatchGame } from './knownGame';
import { WATCH_GAMES } from './watchGames';
import { GAME_CATALOG } from './games';

const id = (text: string): string | null => matchWatchGame(text)?.id ?? null;

describe('matchWatchGame', () => {
  it('finds every game by its name and its aliases, and none of them is one of our catalog', () => {
    const catalog = GAME_CATALOG.map((g) => g.id as string);
    for (const g of WATCH_GAMES) {
      expect(catalog).not.toContain(g.id);
      for (const n of [g.name, ...(g.aliases ?? [])]) {
        for (const t of [n, n.toUpperCase(), n.toLowerCase(), `please add ${n}!`]) {
          expect(id(t), t).toBe(g.id);
          expect(matchKnownGame(t), t).toBeNull();
        }
      }
    }
    expect(new Set(WATCH_GAMES.map((g) => g.id)).size).toBe(WATCH_GAMES.length);
  });

  it.each([
    ['cs2', 'counter-strike-2'],
    ['CS 2', 'counter-strike-2'],
    ['counter strike', 'counter-strike-2'],
    ['CounterStrike 2', 'counter-strike-2'],
    ['Dota 2', 'dota-2'],
    ['dota2', 'dota-2'],
    ['dota', 'dota-2'],
    ['repo', 'repo'],
    ['R.E.P.O', 'repo'],
    ['queens domain', 'queens-domain'],
    ['hollow knight silksong', 'silksong'],
    ['silk song', 'silksong'],
    ['dead by day light', 'dead-by-daylight'],
    // Small slips, in the longer names only.
    ['counter strke 2', 'counter-strike-2'],
    ['valhiem', 'valheim'],
    ['terarria', 'terraria'],
    ['palword', 'palworld'],
    ['elden rng', 'elden-ring'],
    ['genshin impct', 'genshin-impact'],
    ['medival dinasty', 'medieval-dynasty'],
  ])('%s', (text, game) => expect(id(text)).toBe(game));

  it.each([
    // Not a game on the list, or no game at all.
    '', 'game', 'drawing', 'rust', 'trust', 'rusty', 'unlimited usage', 'free play', 'more voices please',
    'apex', 'valorant', 'fortnite', 'league of legends', 'hollow knight', 'the backrooms', 'flight simulator',
    // Inside a longer word, or a short name with a slip.
    'report', 'repos', 'depot', 'cs3', 'css', 'dota underlords', 'dota auto chess', 'dbz', 'drag', 'dota3', 'unsatisfactory',
    'factory', 'factorial', 'terrarium', 'terraform', 'valhalla', 'silkroad', 'palace', 'world',
    // Another game with one of the names in it.
    'Counter-Strike 1.6', 'counter strike 16', 'Counter-Strike: Source', 'counterstrke source', 'Counter Strike Condition Zero',
    'Elden Ring Nightreign', 'Deep Rock Galactic: Survivor', 'DRG survivor', 'Deep Rock Galactic Rogue Core', 'Kid Icarus',
    'Valheim 2', 'valheim2', 'Spaceflight Simulator 2',
  ])('nothing for "%s"', (text) => expect(id(text)).toBeNull());

  it('the game named first wins', () => {
    expect(id('valheim or terraria')).toBe('valheim');
    expect(id('terraria or valheim')).toBe('terraria');
  });
});
