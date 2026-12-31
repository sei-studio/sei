/** On the island every game is behind the Portal or on the machine of the Arcade (T904), and none is lost. */
import { describe, expect, it, vi } from 'vitest';
import { ARCADE } from './arcade/games';
import { PORTAL, WITH_STEPS } from './portal/games';
import { GAMES } from '../lib/games';

vi.mock('../lib/ipcClient', () => ({ sei: {} }));

describe('the two pages with games', () => {
  const arcade = ARCADE.map((g) => g.def.id);
  const portal = PORTAL.map((g) => g.id);
  it('the Arcade has our own games of this build, the Portal the others and Backseat last', () => {
    expect(arcade.slice(0, 2)).toEqual(['chess', 'draw']);
    expect(portal[0]).toBe('minecraft');
    expect(portal.at(-1)).toBe('backseat');
  });
  it('together with Suggest a game they have everything the picker can start, once', () => {
    const here = [...arcade, ...portal.slice(0, -1), ...WITH_STEPS.map((g) => g.id), 'suggest'];
    expect(here.sort()).toEqual(GAMES.filter((g) => g.available).map((g) => g.id).sort());
  });
});
