/** From the Arcade a game begins without a second click (T904), and an error of that start is on its own launch panel. */
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MiniElement, openPage, type Page } from '../../lib/miniDom.testutil';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let page: Page;
// Nothing is drawn here.
Object.assign(MiniElement.prototype, { getContext: () => null });
const refuse = (): ReturnType<typeof vi.fn> => vi.fn(async () => { throw new Error('busy'); });
const api = { CONNECT4Start: refuse(), BATTLESHIPStart: refuse(), chessStart: refuse(), drawStart: refuse(), drawOpen: vi.fn(async (characterId: string) => ({ characterId, phase: 'setup', aiName: 'Ann', chat: [], strokes: [] })) };
afterEach(async () => { await page.unmount(); vi.unstubAllGlobals(); });

it.each([
  ['CONNECT4', 'CONNECT4Start', async () => (await import('../connect4/Connect4Panel')).CONNECT4Panel],
  ['BATTLESHIP', 'BATTLESHIPStart', async () => (await import('../battleship/BattleshipPanel')).BattleshipPanel],
  ['chess', 'chessStart', async () => (await import('../chess/ChessPanel')).ChessPanel],
  ['draw', 'drawStart', async () => (await import('../draw/DrawScreen')).DrawScreen],
] as const)('%s', async (id, fn, load) => {
  for (const start of [false, true]) {
    vi.resetModules();
    page = await openPage(vi.stubGlobal, { track: vi.fn(), ...api });
    const Panel = (await load()) as React.ComponentType<{ characterId: string }>;
    const { playGame } = await import('../../lib/gameLaunch');
    const { useDataStore } = await import('../../lib/stores/useDataStore');
    useDataStore.setState({ characters: [{ id: 'a', name: 'Ann' }] } as never);
    playGame('a', { id, name: id }, undefined, start);
    await page.mount(<Panel characterId="a" />);
    await page.act();
    await page.act();
    expect(api[fn]).toHaveBeenCalledTimes(start ? 1 : 0);
    if (!start) await page.unmount();
  }
});
