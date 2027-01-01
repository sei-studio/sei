/**
 * The game's sound button is there while a game runs and on its result screen
 * (the end tune plays there), in both board games. Resign is not.
 */
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const h = vi.hoisted(() => ({ game: null as unknown }));
vi.mock('../../lib/ipcClient', () => ({ sei: {} }));
vi.mock('../battleship/FleetBoard3D', () => ({ FleetBoard3D: () => null }));
vi.mock('../connect4/Connect4Board3D', () => ({ Connect4Board3D: () => null }));
const store = vi.hoisted(() => () => (pick: (s: unknown) => unknown) =>
  pick({ games: { c1: h.game }, starting: {}, panelIntent: { c1: true }, hydrated: {}, hydrate: async () => undefined }));
vi.mock('../../lib/stores/useBattleshipStore', () => ({ useBattleshipStore: store() }));
vi.mock('../../lib/stores/useConnect4Store', () => ({ useConnect4Store: store() }));
vi.mock('../../lib/stores/useDataStore', () => ({ useDataStore: (pick: (s: unknown) => unknown) => pick({ characters: [{ id: 'c1', name: 'Sui' }] }) }));

import { BattleshipPanel } from '../battleship/BattleshipPanel';
import { CONNECT4Panel } from '../connect4/Connect4Panel';

const board = { characterId: 'c1', playerColor: 'r', history: [], board: [], aiTurnFailed: null };
const GAMES = [
  { name: 'Four in a Row', Panel: CONNECT4Panel, win: { winner: 'y', reason: 'four' } },
  { name: 'Fleet Battle', Panel: BattleshipPanel, win: { winner: 'ai', reason: 'all-ships-sunk' } },
];

describe.each(GAMES)('$name', ({ Panel, win }) => {
  const html = (game: object): string => {
    h.game = { ...board, ...game };
    return renderToStaticMarkup(React.createElement(Panel, { characterId: 'c1' }));
  };

  it('running: sound and Resign', () => {
    const out = html({ status: 'active', result: null });
    expect(out).toContain('Mute game sounds');
    expect(out).toContain('aria-label="Resign"');
  });

  it('over: sound, no Resign', () => {
    const out = html({ status: 'ended', result: win });
    expect(out).toContain('Rematch');
    expect(out).toContain('Mute game sounds');
    expect(out).not.toContain('aria-label="Resign"');
  });
});
