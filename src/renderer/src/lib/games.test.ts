/** Which games the picker shows from where (T845). */
import { afterEach, describe, expect, it, vi } from 'vitest';

const ids = (l: { id: string }[]): string[] => l.map((g) => g.id);
/** The app with and without the Arcade in the town. */
async function town(built: boolean): Promise<typeof import('./games')> {
  vi.resetModules();
  vi.doMock('@shared/arcade', () => ({ ARCADE_BUILT: built }));
  return import('./games');
}
afterEach(() => { vi.doUnmock('@shared/arcade'); });

describe('gamesShown', () => {
  it.each([true, false])('Play has every game, Arcade built: %s', async (built) => {
    const { GAMES, gamesShown } = await town(built);
    expect(gamesShown('all')).toEqual(GAMES);
  });
  it('the Portal has every game too while there is no Arcade', async () => {
    const { GAMES, gamesShown } = await town(false);
    expect(gamesShown('portal')).toEqual(GAMES);
  });
  it('with an Arcade, each game is behind one of the two and none is lost', async () => {
    const { GAMES, gamesShown } = await town(true);
    const portal = ids(gamesShown('portal'));
    const arcade = ids(gamesShown('arcade'));
    expect(arcade).toEqual(['chess', 'draw']);
    expect(portal).toContain('suggest');
    expect(portal.some((id) => arcade.includes(id))).toBe(false);
    expect([...portal, ...arcade].sort()).toEqual(ids(GAMES).sort());
  });
});
