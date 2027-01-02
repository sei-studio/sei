/**
 * The two rules on the board: the classic click that fires, and a turn of
 * several shots that is picked, taken back, fired with one button and shown
 * landing shot by shot. The scene is a stand-in: it reports the cell under the
 * pointer and records what it is told to draw.
 */
import React from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BATTLESHIP_SHOT_GAP_MS as SHOT_GAP_MS,
  BATTLESHIP_TURN_GAP_MS as TURN_GAP_MS,
  type BATTLESHIPGameState,
  type BATTLESHIPShotRecord,
} from '@shared/battleshipIpc';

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
    anchors = (): object => { const at = { x: 0, y: 0 }; return { player: at, enemy: { x: 300, y: 0 }, enemyEdge: { left: 200, right: 400, bottom: -15 }, top: 200, dock: [] }; };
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
import hud from '../tabletop/TabletopHud.module.css';
import { FleetBoard3D } from './FleetBoard3D';
import { PEG_LANDS_MS, useShotPlayback } from './useShotPlayback';
import { gameUpTo } from './fleetUtil';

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
  const now = { game: first };
  let root: Div = {};
  const fired = vi.fn(onFire);
  const r = flatRender(() => {
    const el = FleetBoard3D({ game: now.game, companionName: 'Mira', onFire: fired }) as React.ReactElement<Div & { ref?: { current: unknown } }>;
    root = el.props;
    // No DOM: the container the scene mounts into only has to exist.
    if (el.props.ref) el.props.ref.current ??= { focus() {}, querySelector: () => null, addEventListener() {}, removeEventListener() {} };
    return el;
  });
  /** Every element, with its props. */
  const all = (): Array<Div & { size?: string }> => {
    const out: Array<Div & { size?: string }> = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) n.forEach(walk);
      else if (React.isValidElement(n)) {
        out.push(n.props as Div);
        walk((n.props as Div).children);
      }
    };
    walk(root.children);
    return out;
  };
  const textOf = (from: unknown): string => {
    const out: string[] = [];
    const walk = (n: unknown): void => {
      if (typeof n === 'string' || typeof n === 'number') out.push(String(n));
      else if (Array.isArray(n)) n.forEach(walk);
      else if (React.isValidElement(n)) walk((n.props as { children?: unknown }).children);
    };
    walk(from);
    return out.join(' | ');
  };
  const text = (): string => textOf(root.children);
  /** What a screen reader hears of the shots, and of the aim and the picks. */
  const status = (): string => textOf(all().find((p) => p.role === 'status')?.children);
  const live = (cls: string): string => textOf(all().find((p) => p['aria-live'] === 'polite' && String(p.className).includes(cls))?.children);
  const withClass = (cls: string): Div | undefined => all().find((p) => String(p.className).split(' ').includes(hud[cls]));
  return {
    all,
    textOf,
    status,
    withClass,
    turnLine: () => live('turnChip'),
    hint: () => live('srOnly'),
    r,
    fired,
    live: now,
    text,
    click: async (row: number, col: number) => {
      scene.under = { row, col };
      root.onPointerMove!(event());
      await r.settle();
      root.onPointerDown!(event());
      await r.settle();
    },
    key: async (key: string, repeat = false) => {
      root.onKeyDown!(event({ key, repeat }));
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
    expect(b.turnLine()).toBe('Your first turn: only 2 shots');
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

describe('a turn of several shots while it lands', () => {
  const sunk = (row: number, col: number, by: 'player' | 'ai' = 'player'): BATTLESHIPShotRecord => ({ by, row, col, hit: true, sunkShip: 'destroyer' });
  /** The board with the first shots of a turn down (gameUpTo). */
  const midway = (history: BATTLESHIPShotRecord[], turn: 'player' | 'ai' = 'player'): BATTLESHIPGameState => battle({ history, turn, shotsThisTurn: 0 });

  it('a sink on the first shot stays while the others land, and the turn is announced once, square by square', async () => {
    const b = board(battle());
    await b.r.settle();
    const turn = [sunk(1, 6), shot('player', 2, 3), shot('player', 3, 0, true)];
    b.live.game = midway(turn.slice(0, 1));
    await b.r.settle();
    expect(b.text()).toContain('You sank their destroyer');
    expect(b.status()).toBe('');
    b.live.game = midway(turn.slice(0, 2));
    await b.r.settle();
    expect(b.text()).toContain('You sank their destroyer');
    expect(b.status()).toBe('');
    b.live.game = battle({ history: turn, turn: 'ai', aiThinking: true });
    await b.r.settle();
    expect(b.textOf(b.withClass('turnShots')?.children)).toBe('Your shots | B7 |   | You sank their destroyer | C4 |   | Miss | D1 |   | Hit');
    expect(b.status()).toBe('Your shots: B7 You sank their destroyer, C4 Miss, D1 Hit');
  });

  it('her turn is told the same way, and the last shot of a game is announced too', async () => {
    const b = board(battle({ history: [shot('player', 0, 0)], turn: 'ai' }));
    await b.r.settle();
    const turn = [shot('player', 0, 0), sunk(1, 6, 'ai'), shot('ai', 2, 3), shot('ai', 3, 0)];
    b.live.game = midway(turn.slice(0, 2), 'ai');
    await b.r.settle();
    expect(b.turnLine()).toBe("Mira's turn");
    b.live.game = battle({ history: turn });
    await b.r.settle();
    expect(b.status()).toBe("Mira's shots: B7 Mira sank your destroyer, C4 Miss, D1 Miss");

    b.live.game = battle({ history: [...turn, sunk(9, 9)], status: 'ended', result: { winner: 'player', reason: 'all-ships-sunk' } });
    await b.r.settle();
    expect(b.status()).toBe('Your shots: J10 You sank their destroyer');
  });

  it('a turn is announced when its last shot is down, also when the answer to it is already in', async () => {
    const b = board(battle());
    await b.r.settle();
    const turn = [shot('player', 0, 0), shot('player', 2, 3), shot('player', 3, 0, true)];
    const full = battle({ history: [...turn, shot('ai', 1, 1), shot('ai', 1, 2), shot('ai', 1, 3)] });
    b.live.game = gameUpTo(full, 2);
    await b.r.settle();
    expect(b.status()).toBe('');
    b.live.game = gameUpTo(full, 3);
    await b.r.settle();
    expect(b.status()).toBe('Your shots: A1 Miss, C4 Miss, D1 Hit');
    b.live.game = gameUpTo(full, 4);
    await b.r.settle();
    expect(b.status()).toBe('');
    b.live.game = full;
    await b.r.settle();
    expect(b.status()).toBe("Mira's shots: B2 Miss, B3 Miss, B4 Miss");
  });

  it("the turn line does not say it is the player's turn while their shots come down", async () => {
    const b = board(battle(), () => new Promise(() => {}));
    await b.r.settle();
    expect(b.turnLine()).toBe('Your turn');
    for (const c of [0, 1, 2]) await b.click(0, c);
    b.r.find(Button)!.onClick!(undefined as never);
    await b.r.settle();
    expect(b.turnLine()).toBe('Your shots');
    b.live.game = midway([shot('player', 0, 0)]);
    await b.r.settle();
    expect(b.turnLine()).toBe('Your shots');
    b.live.game = battle({ history: [shot('player', 0, 0)] });
    await b.r.settle();
    expect(b.turnLine()).toBe('Your turn');
  });

  it('a click on open water that cannot count shakes the counter, or the turn line while shots land', async () => {
    const b = board(battle());
    await b.r.settle();
    const nudged = (): string => {
      const cls = ['nudgeA', 'nudgeB'].find((c) => b.withClass(c));
      return cls ? `${cls} ${b.textOf(b.withClass(cls)!.children)}` : '';
    };
    for (const c of [0, 1, 2]) await b.click(0, c);
    expect(nudged()).toBe('');
    await b.click(5, 5);
    expect(nudged()).toBe('nudgeA 3 of 3');
    await b.click(5, 6);
    expect(nudged()).toBe('nudgeB 3 of 3');
    expect(scene.picks).toHaveLength(3);

    b.live.game = midway([shot('player', 0, 0)]);
    await b.r.settle();
    expect(nudged()).toBe('');
    await b.click(5, 5);
    expect(nudged()).toBe('nudgeA Your shots');
    b.live.game = battle({ turn: 'ai', aiThinking: true });
    await b.r.settle();
    await b.click(5, 5);
    expect(nudged()).toBe('');
  });
});

describe('the Fire button', () => {
  it('is a normal size button that says how many squares are picked; picks with the pointer are heard', async () => {
    const b = board(battle());
    await b.r.settle();
    expect(b.r.find(Button)).toMatchObject({ 'aria-label': 'Fire, 0 of 3' });
    expect(b.r.find(Button)!.size ?? 'md').toBe('md');
    await b.click(0, 0);
    await b.click(0, 1);
    expect(b.r.find(Button)).toMatchObject({ 'aria-label': 'Fire, 2 of 3' });
    expect(b.hint()).toBe('2 of 3');
  });

  it('shares one row under the board with the name of the waters, at least as wide as the board and never past the panel', async () => {
    const b = board(battle());
    await b.r.settle();
    const row = b.withClass('boardRow')!;
    const foot = b.withClass('boardFoot')!;
    expect(foot.style).toMatchObject({ left: 200, minWidth: 200, maxWidth: 'min(280px, 100% - 200px - var(--foot-clear))' });
    expect(b.textOf(row.children)).toBe("Mira's waters | Fire | 0 of 3");
    b.live.game = battle({ turn: 'ai', aiThinking: true });
    await b.r.settle();
    expect(b.withClass('boardFoot')!.style).toEqual(foot.style);
    expect(b.textOf(b.withClass('boardRow')!.children)).toBe("Mira's waters");
  });
});

describe('a held key', () => {
  it('counts once: it neither takes a pick back nor fires', async () => {
    const b = board(battle());
    await b.r.settle();
    await b.key('ArrowRight');
    await b.key(' ');
    await b.key(' ', true);
    expect(scene.picks).toEqual([{ row: 4, col: 5 }]);
    await b.key('ArrowRight', true); // arrows still run
    await b.key('Enter');
    await b.key('ArrowRight');
    await b.key('Enter');
    await b.key('Enter', true);
    expect(b.fired).not.toHaveBeenCalled();
    await b.key('Enter');
    expect(b.fired).toHaveBeenCalledTimes(1);
  });

  it('does not fire in the classic game either', async () => {
    const b = board(battle({ shotsPerTurn: 1, shotsThisTurn: 1 }));
    await b.r.settle();
    await b.key('ArrowUp');
    await b.key('Enter', true);
    expect(b.fired).not.toHaveBeenCalled();
  });
});

describe('one shot a turn on the board', () => {
  it('keeps the short callout and the name label of the classic game', async () => {
    const b = board(battle({ shotsPerTurn: 1, shotsThisTurn: 1 }));
    await b.r.settle();
    b.live.game = battle({ shotsPerTurn: 1, shotsThisTurn: 1, turn: 'ai', aiThinking: true, history: [shot('player', 1, 1)] });
    await b.r.settle();
    expect(b.textOf(b.withClass('callout')?.children)).toBe('Miss');
    expect(b.withClass('turnShots')).toBeUndefined();
    expect(b.withClass('boardFoot')).toBeUndefined();
    await b.click(5, 5);
    expect(b.withClass('nudgeA')).toBeUndefined();
  });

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
    const told: string[] = [];
    let out: BATTLESHIPGameState | null = null;
    const r = flatRender(() => {
      out = useShotPlayback(live.game, (id, shots) => told.push(`${id} ${shots}`));
      return null;
    });
    return { r, live, told, shown: () => out! };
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

  it('tells main what has been seen only once each peg is down, and holds her first shot a moment longer', async () => {
    const p = playback(battle());
    await p.r.settle();
    p.live.game = battle({ history: [...three.slice(0, 2), shot('ai', 1, 1)], turn: 'player' });
    await p.r.settle();
    expect(p.told).toEqual([]);
    await wait(PEG_LANDS_MS + 40);
    expect(p.told).toEqual(['g1 1']);
    await wait(SHOT_GAP_MS - PEG_LANDS_MS);
    await p.r.settle();
    await wait(PEG_LANDS_MS + 40);
    expect(p.told).toEqual(['g1 1', 'g1 2']);
    await wait(SHOT_GAP_MS - PEG_LANDS_MS + 40);
    await p.r.settle();
    expect(p.shown().history).toHaveLength(2); // the player's turn is still being read
    await wait(TURN_GAP_MS - SHOT_GAP_MS);
    await p.r.settle();
    expect(p.shown().history).toHaveLength(3);
    await wait(PEG_LANDS_MS + 40);
    expect(p.told.at(-1)).toBe('g1 3');
    p.r.unmount();
  });

  it('a board that goes away while shots land reports them all, for its own game', async () => {
    const p = playback(battle({ history: three.slice(0, 1) }));
    await p.r.settle();
    p.live.game = battle({ history: three, turn: 'ai' });
    await p.r.settle();
    p.r.unmount();
    expect(p.told).toEqual(['g1 3']);

    // Another game takes its place in the same panel.
    const q = playback(battle({ history: three.slice(0, 1) }));
    await q.r.settle();
    q.live.game = battle({ history: three, turn: 'ai' });
    await q.r.settle();
    q.live.game = battle({ gameId: 'g2' });
    await q.r.settle();
    expect(q.told).toEqual(['g1 3']);
    q.r.unmount();
  });

  it('the classic game reports nothing', async () => {
    const p = playback(battle({ shotsPerTurn: 1, history: three.slice(0, 1) }));
    await p.r.settle();
    await wait(PEG_LANDS_MS + 40);
    expect(p.told).toEqual([]);
    p.r.unmount();
  });
});
