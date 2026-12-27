/** The picker's tiles (261227): a game waiting for a yes has none at all. */
import { describe, expect, it } from 'vitest';
import { GAME_CATALOG, isGameHidden } from '@shared/games';
import { GAMES } from './games';

describe('picker tiles', () => {
  it('leaves out a hidden game and keeps every other one, SOON tiles included', () => {
    const ids = GAMES.map((g) => g.id);
    expect(ids).not.toContain('ktane');
    expect(ids).toEqual([...GAME_CATALOG.filter((g) => !isGameHidden(g)).map((g) => g.id), 'suggest']);
    expect(GAMES.filter((g) => g.soon).length).toBeGreaterThan(0);
  });
});
