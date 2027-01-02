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
    ['hearts of iron', 'hearts-of-iron-4'],
    ['Hearts of Iron 4 with mods', 'hearts-of-iron-4'],
    ['hoi 4', 'hearts-of-iron-4'],
    // The number written the other way.
    ['Counter-Strike II', 'counter-strike-2'],
    ['Dota II', 'dota-2'],
    // Small slips, in the longer names only.
    ['hearts of iorn iv', 'hearts-of-iron-4'],
    ['heart of iron 4', 'hearts-of-iron-4'],
    ['counter strke ii', 'counter-strike-2'],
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
    // A sequel number is exact, in digits and in roman, also beside a slip.
    'Hearts of Iron II', 'Hearts of Iron III', 'hearts of iron 2', 'hearts of iron 3', 'Hearts of Iron V',
    'hearts of iorn iii', 'heart of iron ii', 'heart of iron 3', 'heartsofironiii', 'hoi3', 'hoi 3', 'HOI III', 'iron heart',
    'Counter-Strike III', 'counter strke iii', 'Dota III', 'Valheim II', 'valhiem ii', 'Terraria II', 'terarria 2', 'Palworld III',
    'Elden Ring II', 'elden rng ii', 'Factorio II', 'Spaceflight Simulator II', 'Medieval Dynasty II', 'medival dinasty 2',
  ])('nothing for "%s"', (text) => expect(id(text)).toBeNull());

  it('the game named first wins', () => {
    expect(id('valheim or terraria')).toBe('valheim');
    expect(id('terraria or valheim')).toBe('terraria');
  });
});
