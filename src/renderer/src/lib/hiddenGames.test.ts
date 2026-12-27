/** A hidden game (hiddenUntilAvailable) has no picker tile; the rest: src/main/chat/hiddenGames.test.ts. */
import { describe, expect, it } from 'vitest';
import { GAME_CATALOG, isGameHidden } from '@shared/games';
import { GAMES } from './games';

describe('hidden games', () => {
  it('have no tile, and every other game keeps its own, SOON ones included', () => {
    expect(GAME_CATALOG.filter((g) => isGameHidden(g)).map((g) => g.id)).toContain('terraria');
    expect(GAMES.map((g) => g.id)).toEqual([...GAME_CATALOG.filter((g) => !isGameHidden(g)).map((g) => g.id), 'suggest']);
    expect(GAMES).toContainEqual(expect.objectContaining({ id: 'focus', soon: true }));
  });
});
