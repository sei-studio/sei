/** Which games the picker shows from where (T845). */
import { describe, expect, it } from 'vitest';
import { GAMES, gamesShown } from './games';

const ids = (l: { id: string }[]): string[] => l.map((g) => g.id);

describe('gamesShown', () => {
  it('Play has every game', () => expect(gamesShown('all')).toEqual(GAMES));
  it('the Portal has every game too while there is no Arcade', () => expect(gamesShown('portal')).toEqual(GAMES));
  it('with an Arcade, each game is behind one of the two and none is lost', () => {
    const portal = ids(gamesShown('portal', true));
    const arcade = ids(gamesShown('arcade', true));
    expect(arcade).toEqual(['chess', 'draw']);
    expect(portal.some((id) => arcade.includes(id))).toBe(false);
    expect([...portal, ...arcade].sort()).toEqual(ids(GAMES).sort());
  });
});
