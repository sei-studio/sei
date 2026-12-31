/** Which games the picker shows from where (T845). */
import { describe, expect, it } from 'vitest';
import { GAMES, gamesShown } from './games';

const ids = (l: { id: string }[]): string[] => l.map((g) => g.id);

describe('gamesShown', () => {
  it('Play has every game', () => expect(gamesShown('all')).toEqual(GAMES));
  it('each game is behind the Portal or the Arcade, and none is lost', () => {
    const portal = ids(gamesShown('portal'));
    const arcade = ids(gamesShown('arcade'));
    expect(arcade).toEqual(['chess', 'draw']);
    expect(portal).toContain('suggest');
    expect(portal.some((id) => arcade.includes(id))).toBe(false);
    expect([...portal, ...arcade].sort()).toEqual(ids(GAMES).sort());
  });
});
