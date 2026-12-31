/**
 * The two rules on the board: the classic click that fires, and a turn of
 * several shots that is picked, taken back, fired with one button and shown
 * landing shot by shot. The scene is a stand-in: it reports the cell under the
 * pointer and records what it is told to draw.
 */
import React from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BATTLESHIPGameState, BATTLESHIPShotRecord } from '@shared/battleshipIpc';

const scene = vi.hoisted(() => ({
  under: null as { row: number; col: number } | null,
  picks: [] as Array<{ row: number; col: number }>,
  target: null as { row: number; col: number } | null,
}));
vi.mock('../../lib/ipcClient', () => ({ sei: {} }));
vi.mock('../tabletop/useWindowWatched', () => ({ useWindowWatched: () => true }));
vi.mock('./three/FleetScene', () => ({
  FleetScene: class {
    set onLayout(cb: () => void) {
      cb();
    }
    anchors = (): object => { const at = { x: 0, y: 0 }; return { player: at, enemy: { x: 300, y: 0 }, fire: at, top: 200, dock: [] }; };
    timing = (): null => null;
    wake(): void {}
    dispose(): void {}
    setView(): void {}
    setDock(): void {}
    setGhost(): void {}
    setEnded(): void {}
    setThinking(): void {}
    setTarget(_b: unknown, pos: typeof scene.target): void {
      scene.target = pos;
    }
    setPicks(cells: typeof scene.picks): void {
      scene.picks = cells;
    }
    pick(): unknown {
      return scene.under && { kind: 'cell', board: 'enemy', ...scene.under };
    }
  },
}));
vi.mock('../tabletop/SceneGuard', () => ({ watchWebglContext: () => () => {} }));
vi.mock('../tabletop/tableSounds', () => ({ playTableSound: () => {} }));

import { flatRender } from '../../lib/flatRender.testutil';
import { Button } from '../Button';
import { FleetBoard3D } from './FleetBoard3D';
import { SHOT_GAP_MS, useShotPlayback } from './useShotPlayback';

const water = (): BATTLESHIPGameState['playerGrid']['cells'] => Array.from({ length: 10 }, () => Array(10).fill('empty'));
const shot = (by: 'player' | 'ai', row: number, col: number, hit = false): BATTLESHIPShotRecord => ({ by, row, col, hit, sunkShip: null });

function battle(over: Partial<BATTLESHIPGameState> = {}): BATTLESHIPGameState {
  return {
    gameId: 'g1',
    status: 'active',
    playerStarts: true,
    playerFleetPlaced: true,
    shotsPerTurn: 3,
    shotsThisTurn: 3,
    turn: 'player',
    playerGrid: { cells: water(), ships: [] },
    aiVisibleGrid: { cells: water(), ships: [] },
    history: [],
    shotsFired: 0,
    playerShots: 0,
    aiShots: 0,
    result: null,
    aiThinking: false,
    aiTurnFailed: null,
    ...over,
  } as BATTLESHIPGameState;
}

type Div = React.HTMLAttributes<HTMLDivElement>;
const event = (over: object = {}): never =>
  ({ button: 0, clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {}, currentTarget: {}, ...over }) as never;

/** The board with a live game that tests can replace, and its hands. */
function board(first: BATTLESHIPGameState, onFire: (cells: unknown) => Promise<boolean> = async () => true) {
  const live = { game: first };
  let root: Div = {};
  const fired = vi.fn(onFire);
  const r = flatRender(() => {
    const el = FleetBoard3D({ game: live.game, companionName: 'Mira', onFire: fired }) as React.ReactElement<Div & { ref?: { current: unknown } }>;
    root = el.props;
    // No DOM: the container the scene mounts into only has to exist.
    if (el.props.ref) el.props.ref.current ??= { focus() {}, querySelector: () => null, addEventListener() {}, removeEventListener() {} };
    return el;
  });
  const text = (): string => {
    const out: string[] = [];
    const walk = (n: unknown): void => {
      if (typeof n === 'string' || typeof n === 'number') out.push(String(n));
      else if (Array.isArray(n)) n.forEach(walk);
      else if (React.isValidElement(n)) walk((n.props as { children?: unknown }).children);
    };
    walk(root.children);
    return out.join(' | ');
  };
  return {
    r,
    fired,
    live,
    text,
    click: async (row: number, col: number) => {
      scene.under = { row, col };
      root.onPointerMove!(event());
      await r.settle();
      root.onPointerDown!(event());
      await r.settle();
    },
    key: async (key: string) => {
      root.onKeyDown!(event({ key }));
      await r.settle();
    },
    root: () => root,
  };
}

// The callout and playback timers are window timers.
beforeAll(() => {
  vi.stubGlobal('window', globalThis);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  scene.under = null;
  scene.picks = [];
  scene.target = null;
});

describe('three shots a turn on the board', () => {
  it('picks, takes back, and fires all squares in order with the button', async () => {
    const b = board(battle());
    await b.r.settle();
    expect(b.text()).toContain("Pick 3 squares in Mira's waters, then press Fire.");
    expect(b.r.find(Button)).toMatchObject({ disabled: true, children: 'Fire' });

    await b.click(0, 0);
    await b.click(1, 1);
    await b.click(0, 0); // taken back
    expect(scene.picks).toEqual([{ row: 1, col: 1 }]);
    expect(b.text()).toContain('1 of 3');
    await b.click(2, 2);
    await b.click(3, 3);
    await b.click(4, 4); // full: nothing more to pick
    expect(scene.picks).toEqual([{ row: 1, col: 1 }, { row: 2, col: 2 }, { row: 3, col: 3 }]);
    expect(scene.target).toBeNull();
    expect(b.fired).not.toHaveBeenCalled();

    expect(b.r.find(Button)!.disabled).toBe(false);
    b.r.find(Button)!.onClick!(undefined as never);
    await b.r.settle();
    expect(b.fired.mock.calls).toEqual([[[{ row: 1, col: 1 }, { row: 2, col: 2 }, { row: 3, col: 3 }]]]);
    expect(b.r.find(Button)).toBeNull();
    expect(scene.picks).toHaveLength(3);
  });

  it('keeps the picks when main turns the turn down, and unmarks each one as it lands', async () => {
    const b = board(battle({ shotsThisTurn: 2 }), async () => false);
    await b.r.settle();
    expect(b.text()).toContain('The first turn of a game has 2 shots, every turn after it has 3.');
    await b.click(0, 0);
    await b.click(0, 1);
    b.r.find(Button)!.onClick!(undefined as never);
    await b.r.settle();
    expect(b.r.find(Button)!.disabled).toBe(false);

    const cells = water();
    cells[0][0] = 'miss';
    b.live.game = battle({ shotsThisTurn: 0, history: [shot('player', 0, 0)], aiVisibleGrid: { cells, ships: [] } });
    await b.r.settle();
    expect(scene.picks).toEqual([{ row: 0, col: 1 }]);
    expect(b.r.find(Button)).toBeNull();
  });

  it('keyboard: Space and Enter pick, Space takes back, Enter fires once all are picked', async () => {
    const b = board(battle());
    await b.r.settle();
    await b.key('ArrowRight'); // E6
    await b.key('Enter');
    await b.key('ArrowRight');
    await b.key(' ');
    await b.key(' ');
    expect(scene.picks).toEqual([{ row: 4, col: 5 }]);
    await b.key(' ');
    await b.key('ArrowRight');
    await b.key('Enter');
    expect(b.fired).not.toHaveBeenCalled();
    expect(b.text()).toContain('All 3 squares picked. Enter fires.');
    await b.key('Enter');
    expect(b.fired.mock.calls).toEqual([[[{ row: 4, col: 5 }, { row: 4, col: 6 }, { row: 4, col: 7 }]]]);
  });

  it('a square that was fired at cannot be picked, and nothing can on her turn', async () => {
    const cells = water();
    cells[5][5] = 'miss';
    const b = board(battle({ aiVisibleGrid: { cells, ships: [] } }));
    await b.r.settle();
    await b.click(5, 5);
    expect(scene.picks).toEqual([]);
    b.live.game = battle({ turn: 'ai', aiThinking: true });
    await b.r.settle();
    await b.click(1, 1);
    expect(scene.picks).toEqual([]);
    expect(b.r.find(Button)).toBeNull();
  });
});

describe('one shot a turn on the board', () => {
  it('a click fires at once, there is no Fire button and the first hint is the classic one', async () => {
    const b = board(battle({ shotsPerTurn: 1, shotsThisTurn: 1 }));
    await b.r.settle();
    expect(b.r.find(Button)).toBeNull();
    expect(b.text()).toContain("Click a square in Mira's waters to fire.");
    expect(b.root()['aria-label']).toBe('Fleet Battle board. Arrow keys aim at the enemy waters, Enter fires.');
    await b.click(6, 2);
    expect(b.fired.mock.calls).toEqual([[[{ row: 6, col: 2 }]]]);
    expect(scene.picks).toEqual([]);
  });

  it('Space fires at the aimed square', async () => {
    const b = board(battle({ shotsPerTurn: 1, shotsThisTurn: 1 }));
    await b.r.settle();
    await b.key('ArrowUp');
    await b.key(' ');
    expect(b.fired.mock.calls).toEqual([[[{ row: 3, col: 4 }]]]);
  });
});

describe('useShotPlayback', () => {
  function playback(first: BATTLESHIPGameState) {
    const live = { game: first as BATTLESHIPGameState | null };
    let out: BATTLESHIPGameState | null = null;
    const r = flatRender(() => {
      out = useShotPlayback(live.game);
      return null;
    });
    return { r, live, shown: () => out! };
  }
  const three = [shot('player', 0, 0), shot('player', 0, 1), shot('player', 0, 2)];
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  it('lands a turn shot by shot and holds the next turn back until the last', async () => {
    const p = playback(battle());
    await p.r.settle();
    p.live.game = battle({ history: three, turn: 'ai', aiThinking: true });
    await p.r.settle();
    expect(p.shown()).toMatchObject({ turn: 'player', aiThinking: false, shotsThisTurn: 0 });
    expect(p.shown().history).toHaveLength(1);
    await wait(SHOT_GAP_MS);
    await p.r.settle();
    expect(p.shown().history).toHaveLength(2);
    await wait(SHOT_GAP_MS);
    await p.r.settle();
    expect(p.shown()).toBe(p.live.game);
    p.r.unmount();
  });

  it('shows a game opened again as it stands, a given-up game at once, and the classic game untouched', async () => {
    const again = playback(battle({ history: three }));
    expect(again.shown().history).toHaveLength(3);
    await again.r.settle();
    again.live.game = battle({ history: [...three, shot('ai', 1, 1), shot('ai', 1, 2)], status: 'ended', result: { winner: 'ai', reason: 'resign' } });
    await again.r.settle();
    expect(again.shown()).toBe(again.live.game);

    const classic = playback(battle({ shotsPerTurn: 1 }));
    await classic.r.settle();
    classic.live.game = battle({ shotsPerTurn: 1, history: three.slice(0, 2) });
    await classic.r.settle();
    expect(classic.shown()).toBe(classic.live.game);
  });
});
