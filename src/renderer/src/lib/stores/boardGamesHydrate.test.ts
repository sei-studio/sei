/**
 * Both board game panels ask main for the game once. After her turn stopped on
 * a model without tools they ask again each time they open: that is what lets
 * her play on once another model is picked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBattleshipStore } from './useBattleshipStore';
import { useConnect4Store } from './useConnect4Store';

const GAMES = [
  { name: 'Fleet Battle', store: useBattleshipStore, api: 'BATTLESHIPGetState' },
  { name: 'Four in a Row', store: useConnect4Store, api: 'CONNECT4GetState' },
] as const;

describe.each(GAMES)('$name hydrate', ({ store: s, api }) => {
  // The two stores have the same shape here; the union of their types cannot be called.
  const store = s as typeof useConnect4Store;
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [null, 1],
    [{ reason: 'timeout', attempts: 3 }, 1],
    [{ reason: 'no_tools', attempts: 1 }, 3],
  ])('her turn: %o, asked %i time(s) over three openings', async (aiTurnFailed, times) => {
    const get = vi.fn(async () => ({ characterId: 'c1', status: 'active', aiTurnFailed }));
    vi.stubGlobal('window', { sei: { [api]: get } });
    store.setState({ games: {}, panelIntent: { c1: true }, hydrated: {} } as never);
    for (let i = 0; i < 3; i++) await store.getState().hydrate('c1');
    expect(get).toHaveBeenCalledTimes(times);
  });
});
