/**
 * Fleet Battle service (261127): the character places its own fleet and
 * calls its own shots.
 *
 * Real boards, real fsm.js queue, real board-turn runner (persona prompt,
 * thread, tool_result blocks), real chat store in a temp profile. Only the
 * provider is scripted (the service's test seam), plus the character/config
 * reads, analytics and the usage-limit popup.
 *
 * What is pinned:
 *   - the 400 this replaces: every tool_use in every request is answered by a
 *     tool_result block, including multi-hop turns (a re-fired cell, a
 *     remember() before the shot);
 *   - placement is the character's validated place_fleet() call; a bad fleet
 *     goes back to it, a turn without one stops in aiTurnFailed;
 *   - every shot is its fire() call; a cell already fired at (miss, hit or
 *     sunk) is rejected; no engine shot or placement, ever;
 *   - the stale-turn race, resign during placement, rematch alternating the
 *     first shooter, history `by`, the character winning;
 *   - the prompt never shows the character the player's ships.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import * as chatStore from '../chat/chatStore';
import { observeVoiceLine } from '../chat/chatService';
import { drainScopedWrites } from '../profile/scopeBarrier';
import type { ChatMessage } from '../../shared/ipc';
import {
  BATTLESHIP_SHOTS_PER_TURN,
  battleshipCellName,
  battleshipFirstTurnShots,
  fleetProblem,
  parseBattleshipCell,
  type BATTLESHIPGameState,
  type BATTLESHIPPlacement,
} from '../../shared/battleshipIpc';
import type { LlmCallParams, LlmProvider, LlmResult } from '../llm/types';

const { getCharacterSpy, popupSpy, captureSpy, foldSpy } = vi.hoisted(() => ({
  getCharacterSpy: vi.fn(),
  popupSpy: vi.fn(),
  captureSpy: vi.fn(),
  foldSpy: vi.fn(),
}));
vi.mock('../characterStore', () => ({ getCharacter: getCharacterSpy }));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../chat/usageLimit', () => ({ raiseUsageLimitPopup: popupSpy }));
vi.mock('../analytics', () => ({
  capture: captureSpy,
  captureSurfaceError: vi.fn(),
  surfaceErrorClass: () => 'unknown',
}));
vi.mock('../chat/continuity', async (orig) => ({
  ...(await orig<typeof import('../chat/continuity')>()),
  foldIfDue: foldSpy,
}));

import {
  initBATTLESHIPService,
  startBATTLESHIP,
  placeFleet,
  playerMove,
  boardShown,
  retryAiTurn,
  resign,
  rematch,
  endBATTLESHIP,
  handlePlayerChat,
  getBATTLESHIPState,
  __setBattleshipTestHooks,
  __resetBattleshipForTests,
  openHitRuns,
  firedCellsText,
  roomCellsText,
  tableText,
  scoreText,
  shipLineText,
  placementLean,
  openingLean,
  readShots,
  lastShotsText,
} from './battleshipService';
import type { BATTLESHIPGrid, BATTLESHIPShip } from '../../shared/battleshipIpc';
import { loadConfig } from '../configStore';

const CHAR = '55555555-5555-4555-8555-555555555555';
let dir: string;
let chatPushed: ChatMessage[];
let calls: LlmCallParams[];
type FakeReply = { content: Array<Record<string, unknown>> };
type Reply = (p: LlmCallParams, i: number) => Promise<FakeReply> | FakeReply;
let reply: Reply;

function toolUse(name: string, input: unknown, id = `tu_${Math.random().toString(36).slice(2, 8)}`) {
  return { type: 'tool_use', id, name, input };
}
function text(t: string) {
  return { type: 'text', text: t, citations: null };
}

/** Her line after placing (sayOpening): a call of its own, kept out of `calls` so the scripts count turns. */
const isOpening = (p: LlmCallParams): boolean =>
  JSON.stringify(p.messages[p.messages.length - 1]).includes('one short line to them before the first shot');
let openings: LlmCallParams[];
const provider: LlmProvider = {
  kind: 'anthropic',
  model: 'test-model',
  backend: 'local' as LlmProvider['backend'],
  vision: 'no' as unknown as LlmProvider['vision'],
  streaming: false,
  async call(params) {
    if (isOpening(params)) {
      openings.push(JSON.parse(JSON.stringify(params)));
      return { content: [], toolUses: [], text: '', usage: {}, stopReason: 'end_turn' } as unknown as LlmResult;
    }
    calls.push(JSON.parse(JSON.stringify(params)));
    const r = await reply(params, calls.length - 1);
    return {
      content: r.content,
      toolUses: [],
      text: '',
      usage: { input_tokens: 1, output_tokens: 1 },
      stopReason: 'end_turn',
    } as unknown as LlmResult;
  },
};

async function waitFor<T>(fn: () => T | undefined | null | false, ms = 4000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v as T;
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** One shot of the player's, the classic turn. */
const playerFire = (row: number, col: number): ReturnType<typeof playerMove> => playerMove(CHAR, [{ row, col }]);

const state = (): BATTLESHIPGameState => getBATTLESHIPState(CHAR)!;
const events = (name: string): Array<Record<string, unknown>> =>
  captureSpy.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Record<string, unknown>);
const lastUserText = (p: LlmCallParams): string => JSON.stringify(p.messages[p.messages.length - 1]);
/** What her look at the table gave back, in the turn's last message. */
const tableOf = (p: LlmCallParams): string =>
  (p.messages[p.messages.length - 1].content as Array<{ type: string; content?: string }>).find((b) => b.type === 'tool_result')!.content!;
// The character owes its fleet while the game is in placement (no chat turns in these scripts).
const isPlaceTurn = (_p?: LlmCallParams): boolean => state()?.status === 'preparing';
/** The reaction hop after a sink: the tool_result carries the ask to speak (T568). */
const isReactionHop = (p: LlmCallParams): boolean => lastUserText(p).includes('a moment you can say one short line');

/** The character's fleet as a place_fleet() input: rows A, C, E, G, I from column 1. */
const AI_FLEET = {
  ships: [
    { ship: 'carrier', line: 'row A', cells: ['A1', 'A2', 'A3', 'A4', 'A5'] },
    { ship: 'battleship', line: 'row C', cells: ['C1', 'C2', 'C3', 'C4'] },
    { ship: 'cruiser', line: 'row E', cells: ['E1', 'E2', 'E3'] },
    { ship: 'submarine', line: 'row G', cells: ['G1', 'G2', 'G3'] },
    { ship: 'destroyer', line: 'row I', cells: ['I1', 'I2'] },
  ],
};
/** Its cells, for the player's winning shots. */
const AI_SHIP_CELLS: Array<[number, number]> = [
  ...[0, 1, 2, 3, 4].map((c) => [0, c] as [number, number]),
  ...[0, 1, 2, 3].map((c) => [2, c] as [number, number]),
  ...[0, 1, 2].map((c) => [4, c] as [number, number]),
  ...[0, 1, 2].map((c) => [6, c] as [number, number]),
  ...[0, 1].map((c) => [8, c] as [number, number]),
];
/** The player's fleet: down columns 10, 8, 6, 4, 2 from row A. */
const PLAYER_FLEET: BATTLESHIPPlacement[] = [
  { name: 'carrier', row: 0, col: 9, horizontal: false },
  { name: 'battleship', row: 0, col: 7, horizontal: false },
  { name: 'cruiser', row: 0, col: 5, horizontal: false },
  { name: 'submarine', row: 0, col: 3, horizontal: false },
  { name: 'destroyer', row: 0, col: 1, horizontal: false },
];
const PLAYER_SHIP_CELLS: string[] = PLAYER_FLEET.flatMap((p) =>
  Array.from({ length: { carrier: 5, battleship: 4, cruiser: 3, submarine: 3, destroyer: 2 }[p.name] }, (_, i) =>
    battleshipCellName(p.row + i, p.col),
  ),
);

/** Every tool_use in a request is answered by a tool_result in the next message. */
function assertToolResultsPaired(p: LlmCallParams): void {
  const msgs = p.messages as Array<{ role: string; content: unknown }>;
  msgs.forEach((m, i) => {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) return;
    const ids = (m.content as Array<{ type: string; id?: string }>).filter((b) => b.type === 'tool_use').map((b) => b.id);
    if (!ids.length) return;
    const next = msgs[i + 1];
    expect(next?.role).toBe('user');
    expect(Array.isArray(next?.content)).toBe(true);
    const resultIds = (next!.content as Array<{ type: string; tool_use_id?: string }>)
      .filter((b) => b.type === 'tool_result')
      .map((b) => b.tool_use_id);
    expect(resultIds).toEqual(ids);
  });
}

function lastToolResult(p: LlmCallParams): { tool_use_id: string; is_error?: boolean; content: string } {
  const msgs = p.messages as Array<{ role: string; content: unknown }>;
  const last = msgs[msgs.length - 1].content as Array<{ type: string; tool_use_id: string; is_error?: boolean; content: string }>;
  return last.find((b) => b.type === 'tool_result')!;
}

/** Start, let the character place AI_FLEET, place the player's fleet, wait for the battle. */
async function startBattle(opts?: { playerStarts?: boolean }): Promise<void> {
  await startBATTLESHIP(CHAR, opts);
  await placeFleet(CHAR, PLAYER_FLEET);
  await waitFor(() => state().status === 'active');
}

async function rmTemp(target: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rm(target, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i >= 20) throw err;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

let shots: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-bs-'));
  _setUserDataOverride(dir);
  chatPushed = [];
  openings = [];
  calls = [];
  initBATTLESHIPService({
    pushState: () => {},
    pushChatMessage: (_id, m) => chatPushed.push(m),
    isSummoned: () => false,
  });
  __setBattleshipTestHooks({ provider, shotsPerTurn: 1, sleep: async () => {} });
  getCharacterSpy.mockImplementation(async () => ({
    id: CHAR,
    name: 'Sui',
    persona: { source: 'teasing', expanded: 'PERSONA' },
    metadata: {},
  }));
  popupSpy.mockReset();
  popupSpy.mockImplementation(async () => null);
  captureSpy.mockReset();
  foldSpy.mockReset();
  foldSpy.mockImplementation(async () => {});
  // Default script: place AI_FLEET, then fire down a fixed list of cells.
  shots = ['J10', 'J9', 'J8', 'J7', 'J6', 'J5', 'J4', 'J3', 'J2', 'J1'];
  reply = (p) => {
    if (isPlaceTurn(p)) return { content: [toolUse('place_fleet', AI_FLEET)] };
    if (isReactionHop(p)) return { content: [text('(silence)')] };
    // After the list: the first cell (row by row) this scripted model has not tried.
    const next =
      shots.shift() ??
      state().playerGrid.cells.flatMap((row, r) => row.map((c, col) => (c === 'empty' || c === 'ship' ? battleshipCellName(r, col) : null))).find(Boolean)!;
    return { content: [toolUse('fire', { cell: next })] };
  };
});

afterEach(async () => {
  await endBATTLESHIP(CHAR);
  __resetBattleshipForTests();
  __setBattleshipTestHooks({});
  await drainScopedWrites();
  _setUserDataOverride(null);
  await rmTemp(dir);
});

describe('Fleet Battle rules helpers', () => {
  it('reads cells the way people write them', () => {
    expect(parseBattleshipCell('B7')).toEqual({ row: 1, col: 6 });
    expect(parseBattleshipCell(' b 7 ')).toEqual({ row: 1, col: 6 });
    expect(parseBattleshipCell('7B')).toEqual({ row: 1, col: 6 });
    expect(parseBattleshipCell('J10')).toEqual({ row: 9, col: 9 });
    expect(parseBattleshipCell('K1')).toBeNull();
    expect(parseBattleshipCell('A11')).toBeNull();
    expect(parseBattleshipCell('A0')).toBeNull();
    expect(parseBattleshipCell(3)).toBeNull();
    expect(battleshipCellName(9, 9)).toBe('J10');
  });

  it('says why a fleet is not legal', () => {
    expect(fleetProblem(PLAYER_FLEET)).toBeNull();
    expect(fleetProblem(PLAYER_FLEET.slice(1))).toMatch(/carrier is missing/);
    expect(fleetProblem([...PLAYER_FLEET, PLAYER_FLEET[4]])).toMatch(/more than once/);
    const off = PLAYER_FLEET.map((p) => (p.name === 'carrier' ? { ...p, row: 7 } : p));
    expect(fleetProblem(off)).toMatch(/carrier runs off the board/);
    const overlap = PLAYER_FLEET.map((p) => (p.name === 'destroyer' ? { ...p, col: 3 } : p));
    expect(fleetProblem(overlap)).toMatch(/overlap at/);
  });
});

describe('Fleet Battle placement', () => {
  it('the character places its own fleet; a bad one goes back to it as a tool error', async () => {
    let placeCalls = 0;
    reply = (p) => {
      if (!isPlaceTurn(p)) return { content: [toolUse('fire', { cell: 'J10' })] };
      placeCalls++;
      if (placeCalls === 1) {
        const bad = { ships: AI_FLEET.ships.map((sh) => (sh.ship === 'destroyer' ? { ...sh, cells: ['A4', 'B4'] } : sh)) };
        return { content: [text('Hiding my boats.'), toolUse('place_fleet', bad, 'tu_bad')] };
      }
      return { content: [toolUse('place_fleet', AI_FLEET)] };
    };
    await startBATTLESHIP(CHAR);
    expect(state().status).toBe('preparing');
    await waitFor(() => state().aiFleet === 'ready');
    expect(calls).toHaveLength(2);
    const tr = lastToolResult(calls[1]);
    expect(tr.tool_use_id).toBe('tu_bad');
    expect(tr.is_error).toBe(true);
    expect(tr.content).toMatch(/destroyer and the carrier overlap at A4/);
    for (const c of calls) assertToolResultsPaired(c);
    // The battle waits for the player's fleet.
    expect(state().status).toBe('preparing');
    // The character's ships are never in the player's view before the end.
    expect(state().aiVisibleGrid.ships).toHaveLength(0);
    expect(state().aiVisibleGrid.cells.flat().every((c) => c === 'empty')).toBe(true);
    await placeFleet(CHAR, PLAYER_FLEET);
    expect(state().status).toBe('active');
    expect(state().turn).toBe('player');
    await expect(placeFleet(CHAR, PLAYER_FLEET)).rejects.toThrow();
    expect(events('battleship_fleet_placed').map((e) => e.by).sort()).toEqual(['ai', 'player']);
  });

  it('ships that are legal stand, and only the others are asked for, with their free room (T829)', async () => {
    const swap = (over: Record<string, string[]>) => ({
      ships: AI_FLEET.ships.map((sh) => (over[sh.ship] ? { ...sh, cells: over[sh.ship] } : sh)),
    });
    const inputs = [
      swap({ submarine: ['A5', 'B5', 'C5'], destroyer: ['J10', 'K10'] }),
      { ships: [{ ship: 'submarine', line: 'column 9', cells: ['F9', 'G9', 'H9'] }, { ship: 'destroyer', line: 'row A', cells: ['A5', 'A6'] }] },
      { ships: [{ ship: 'destroyer', line: 'row J', cells: ['J9', 'J10'] }] },
    ];
    let n = 0;
    reply = (p) =>
      isPlaceTurn(p) ? { content: [toolUse('place_fleet', inputs[n], `tu_${n++}`)] } : { content: [toolUse('fire', { cell: 'J10' })] };
    await startBATTLESHIP(CHAR);
    await waitFor(() => state().aiFleet === 'ready');
    expect(calls).toHaveLength(3);
    const first = String(lastToolResult(calls[1]).content);
    expect(first).toMatch(/submarine and the carrier overlap at A5/);
    expect(first).toMatch(/destroyer's "K10" is not a cell on the board/);
    expect(first).toContain('These ships stand where you put them: carrier A1 to A5, battleship C1 to C4, cruiser E1 to E3.');
    expect(first).toContain('Free room for the submarine (3 cells): row A: 6 to 10; row B: 1 to 10; row C: 5 to 10;');
    expect(first).toContain('column 1: F to J;');
    expect(first).toMatch(/again with only the submarine and the destroyer\.$/);
    expect(String(lastToolResult(calls[2]).content)).toMatch(/submarine F9 to H9\. .*again with only the destroyer\.$/);
    // Every ship lies where she put it; nothing was moved or placed for her.
    await placeFleet(CHAR, PLAYER_FLEET);
    await resign(CHAR);
    const at = Object.fromEntries(state().aiVisibleGrid.ships.map((sh) => [sh.name, sh.cells.map((c) => battleshipCellName(c.row, c.col)).join(' ')]));
    expect(at).toEqual({
      carrier: 'A1 A2 A3 A4 A5', battleship: 'C1 C2 C3 C4', cruiser: 'E1 E2 E3', submarine: 'F9 G9 H9', destroyer: 'J9 J10',
    });
  });

  it('a new try keeps the ships that stand; one she sends again moves (T829)', async () => {
    const bad = { ships: AI_FLEET.ships.map((sh) => (sh.ship === 'destroyer' ? { ...sh, cells: ['A4', 'B4'] } : sh)) };
    let n = 0;
    reply = (p) => {
      if (!isPlaceTurn(p)) return { content: [toolUse('fire', { cell: 'J10' })] };
      if (n++ < 4) return { content: [toolUse('place_fleet', bad, `tu_${n}`)] };
      return { content: [toolUse('place_fleet', { ships: [{ ship: 'destroyer', line: 'row I', cells: ['I1', 'I2'] }, { ship: 'carrier', line: 'row J', cells: ['J10', 'J9', 'J8', 'J7', 'J6'] }] })] };
    };
    await startBATTLESHIP(CHAR);
    await waitFor(() => state().aiFleet === 'ready');
    expect(calls).toHaveLength(5);
    const again = lastUserText(calls[4]);
    expect(again).toContain('Your fleet is not whole yet. These ships stand where you put them: carrier A1 to A5');
    expect(again).toMatch(/with only the destroyer\./);
    expect(again).not.toContain('all five ships');
    await placeFleet(CHAR, PLAYER_FLEET);
    await resign(CHAR);
    const carrier = state().aiVisibleGrid.ships.find((sh) => sh.name === 'carrier')!;
    expect(battleshipCellName(carrier.cells[0].row, carrier.cells[0].col)).toBe('J6');
  });

  it('a whole legal fleet counts even with a stray entry; a ship listed twice does not stand', async () => {
    const twice = { ships: [...AI_FLEET.ships, { ship: 'destroyer', line: 'row J', cells: ['J1', 'J2'] }] };
    const stray = { ships: [...AI_FLEET.ships, { ship: 'kayak', line: 'row J', cells: ['J1'] }] };
    let n = 0;
    reply = (p) => (isPlaceTurn(p) ? { content: [toolUse('place_fleet', n++ ? stray : twice)] } : { content: [toolUse('fire', { cell: 'J10' })] });
    await startBATTLESHIP(CHAR);
    await waitFor(() => state().aiFleet === 'ready');
    expect(calls).toHaveLength(2);
    expect(String(lastToolResult(calls[1]).content)).toMatch(/^The destroyer is in the list more than once\. .*again with only the destroyer\.$/);
  });

  it.each([
    [['C1', 'C2', 'C3'], /battleship has 4 cells, not 3/],
    [['C1', 'C2', 'D2', 'E2'], /battleship does not lie straight/],
    [['C1', 'C2', 'C4', 'C5'], /battleship does not lie straight/],
    [['C1', 'C2', 'C3', 'x'], /battleship's "x" is not a cell on the board/],
    [undefined, /battleship has 4 cells, not 0/],
  ])('says why a ship cannot lie on %j', async (cells, why) => {
    let n = 0;
    reply = (p) =>
      !isPlaceTurn(p)
        ? { content: [toolUse('fire', { cell: 'J10' })] }
        : { content: [toolUse('place_fleet', n++ ? AI_FLEET : { ships: AI_FLEET.ships.map((sh) => (sh.ship === 'battleship' ? { ...sh, cells } : sh)) })] };
    await startBATTLESHIP(CHAR);
    await waitFor(() => state().aiFleet === 'ready');
    expect(String(lastToolResult(calls[1]).content)).toMatch(why);
    expect(String(lastToolResult(calls[1]).content)).toMatch(/again with only the battleship\.$/);
  });

  it('no fleet from the model stops in a clear failed state; Try again places it', async () => {
    reply = () => ({ content: [text('Let me think about where to hide them.')] });
    await startBATTLESHIP(CHAR);
    await placeFleet(CHAR, PLAYER_FLEET);
    await waitFor(() => state().aiTurnFailed);
    expect(state().aiFleet).toBe('failed');
    expect(state().aiTurnFailed).toEqual({ reason: 'no_move', attempts: 3 });
    expect(state().status).toBe('preparing'); // no fleet was made up for it
    expect(events('battleship_turn_failed')[0]).toMatchObject({ turn_kind: 'place', reason: 'no_move' });

    reply = (p) =>
      isPlaceTurn(p) ? { content: [toolUse('place_fleet', AI_FLEET)] } : { content: [toolUse('fire', { cell: 'J10' })] };
    await retryAiTurn(CHAR);
    await waitFor(() => state().status === 'active');
    expect(state().aiTurnFailed).toBeNull();
    expect(state().aiFleet).toBe('ready');
  });

  it('a config read that throws fails the placement (then Try again), never a turn stuck on thinking', async () => {
    vi.mocked(loadConfig).mockRejectedValue(new Error('config unreadable'));
    try {
      await startBATTLESHIP(CHAR);
      await placeFleet(CHAR, PLAYER_FLEET);
      await waitFor(() => state().aiTurnFailed);
      expect(state().aiFleet).toBe('failed');
      expect(state().aiThinking).toBe(false);
    } finally {
      vi.mocked(loadConfig).mockImplementation(async () => ({ preferred_name: 'Player' }) as never);
    }
  });

  it('a chat reply after a failed turn knows it failed and points at Try again', async () => {
    reply = () => ({ content: [text('Let me think.')] });
    await startBATTLESHIP(CHAR);
    await placeFleet(CHAR, PLAYER_FLEET);
    await waitFor(() => state().aiTurnFailed);
    calls = [];
    reply = () => ({ content: [text('Ugh, something broke.')] });
    await handlePlayerChat({ characterId: CHAR, text: 'ready?' });
    const sent = JSON.stringify(calls[0].messages);
    expect(sent).toContain('they can press Try again');
  });

  it('resign is allowed during placement', async () => {
    await startBATTLESHIP(CHAR);
    await resign(CHAR);
    expect(state().status).toBe('ended');
    expect(state().result).toMatchObject({ winner: 'ai', reason: 'resign' });
    expect(events('battleship_game_ended')[0]).toMatchObject({ ended_in: 'preparing', outcome: 'ai' });
  });
});

describe('Fleet Battle shots', () => {
  it('a re-fired cell and a remember() hop both answer with tool_result blocks (the old 400)', async () => {
    await startBattle();
    calls = [];
    let n = 0;
    reply = (p) => {
      if (isReactionHop(p)) return { content: [text('Fine, fine.')] };
      n++;
      if (n === 1) return { content: [toolUse('fire', { cell: 'J10' })] };
      // Second turn: remember first, then the same cell again, then a new one.
      if (n === 2) return { content: [toolUse('remember', { text: 'They opened in the corner.' }, 'tu_mem')] };
      if (n === 3) return { content: [text('Again!'), toolUse('fire', { cell: 'J10' }, 'tu_dup')] };
      return { content: [text('J10 is used, H5 then.'), toolUse('fire', { cell: 'H5', talk: true })] };
    };
    await playerFire(9, 9);
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    await playerFire(9, 8);
    await waitFor(() => state().aiShots === 2 && state().turn === 'player' && !state().aiThinking);
    await waitFor(() => calls.length === 5);
    for (const c of calls) assertToolResultsPaired(c);
    const dup = lastToolResult(calls[3]);
    expect(dup.tool_use_id).toBe('tu_dup');
    expect(dup.is_error).toBe(true);
    expect(dup.content).toMatch(/already fired at J10/);
    const aiShots = state().history.filter((h) => h.by === 'ai').map((h) => battleshipCellName(h.row, h.col));
    expect(aiShots).toEqual(['J10', 'H5']);
    expect(state().history.map((h) => h.by)).toEqual(['player', 'ai', 'player', 'ai']);
    await waitFor(() => chatPushed.find((m) => m.text === 'Fine, fine'));
    // Private working-out and the rejected call's text never reach the player.
    expect(chatPushed.filter((m) => m.role === 'companion').map((m) => m.text)).toEqual(['Fine, fine']);
  });

  it('a quiet shot gets no words; a sink gets one hop that knows the result (T568), and a say made up next to a shot is not said (T829)', async () => {
    const seen: Array<{ text: string; aiShots: number }> = [];
    initBATTLESHIPService({
      pushState: () => {},
      pushChatMessage: (_id, m) => {
        chatPushed.push(m);
        if (m.role === 'companion') seen.push({ text: m.text, aiShots: state().aiShots });
      },
      isSummoned: () => false,
    });
    await startBattle();
    calls = [];
    let n = 0;
    reply = (p) => {
      if (isReactionHop(p)) return { content: [text('Down goes your destroyer')] };
      n++;
      return { content: [toolUse('fire', { cell: n === 1 ? 'A2' : 'B2', say: n === 1 ? 'Here goes' : 'Again' })] };
    };
    await playerFire(9, 9);
    await waitFor(() => state().aiShots === 1 && state().turn === 'player' && !state().aiThinking);
    // A plain hit: no reaction hop.
    expect(calls).toHaveLength(1);
    await playerFire(9, 8);
    await waitFor(() => state().aiShots === 2 && state().turn === 'player' && !state().aiThinking);
    // The comment is written after the turn has passed (T829).
    await waitFor(() => seen.length === 1);
    expect(calls).toHaveLength(3);
    const ask = JSON.stringify(calls[2].messages[calls[2].messages.length - 1]);
    expect(ask).toMatch(/What just happened: Player fired at J9 and (missed|hit one of your ships|sank your \w+)\. Then you fired at B2 and sank Player's destroyer\./);
    expect(ask).toContain("- You are ahead: you sank 1 ship of Player's, and Player sank 0 ships of yours.");
    expect(ask).toContain("- Player's ships: 4 of 5 afloat: ");
    // T577: the sunk count as a number and the sunk ship's line.
    expect(ask).toMatch(/You sank 1 of them: destroyer \([A-J]\d+ to [A-J]\d+, (across row [A-J]|down column \d+)\)\./);
    expect(ask).toContain('- Your ships: 5 of 5 afloat: ');
    expect(calls[2].maxTokens).toBeLessThan(calls[1].maxTokens);
    const turn = JSON.stringify(calls[1].messages[calls[1].messages.length - 1]);
    // The table from her chair, in two parts (T829).
    const sys = JSON.stringify(calls[1].system);
    expect(sys).toContain('At the start of each of your turns you look at the table with look_at_table().');
    expect(sys).toContain('Out loud to Player it turns round');
    expect(sys).toContain('is hidden from Player');
    expect(turn).toContain('YOUR FLEET, the one Player shoots at.');
    expect(turn).toContain("PLAYER'S FLEET, the one you shoot at.");
    expect(turn).toContain("- Player's ships: 5 of 5 afloat: ");
    expect(turn).toContain('You sank none of them yet.');
    expect(turn).toContain("- You fired 1 shot at Player's fleet: 1 hit, 0 misses. Your last shot: a hit.");
    expect(turn).toMatch(/Player's last shot: J9, (a miss|a hit|it sank your)/);
    expect(turn).toContain("- Your open hits, on a ship of Player's that still floats: A2 alone");
    expect(turn).toContain('Set talk to true only when you want to say something after it lands.');
    expect(seen).toEqual([
      { text: 'Down goes your destroyer', aiShots: 2 },
    ]);
  });

  it('sinking the last ship ends the game without a reaction hop (the game-over turn speaks)', async () => {
    shots = [...PLAYER_SHIP_CELLS];
    await startBattle({ playerStarts: false });
    const misses: Array<[number, number]> = [
      ...Array.from({ length: 10 }, (_, c) => [9, c] as [number, number]),
      ...Array.from({ length: 10 }, (_, c) => [7, c] as [number, number]),
    ].slice(0, PLAYER_SHIP_CELLS.length - 1);
    for (const [r, c] of misses) {
      await waitFor(() => state().turn === 'player' && !state().aiThinking);
      await playerFire(r, c);
    }
    await waitFor(() => state().status === 'ended');
    const asks = calls.filter((c) => isReactionHop(c));
    // Five sinks, the last one ends the game.
    expect(asks).toHaveLength(4);
  });

  it('a sunk cell cannot be fired at again', async () => {
    // Sink the player's destroyer (B2..A2 = col 1, rows 0-1), then aim at it once more.
    shots = ['A2', 'B2'];
    await startBattle();
    for (let i = 0; i < 2; i++) {
      await playerFire(9, 9 - i);
      await waitFor(() => state().turn === 'player' && !state().aiThinking);
    }
    expect(state().playerGrid.cells[0][1]).toBe('sunk');
    calls = [];
    reply = (_p, i) =>
      i === 0 ? { content: [toolUse('fire', { cell: 'A2' }, 'tu_sunk')] } : { content: [toolUse('fire', { cell: 'E5' })] };
    await playerFire(9, 7);
    await waitFor(() => state().aiShots === 3 && state().turn === 'player' && !state().aiThinking);
    const tr = lastToolResult(calls[1]);
    expect(tr.tool_use_id).toBe('tu_sunk');
    expect(tr.is_error).toBe(true);
    expect(state().playerGrid.cells[4][4]).toBe('miss');
  });

  it('the shot prompt shows the player board without their ships', async () => {
    await startBattle();
    calls = [];
    await playerFire(9, 9);
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    const block = lastUserText(calls[0]);
    // Grid rows look like "A   . . S"; only the player's board is shown (T573:
    // her own ship cells were only ever a way to give them away), no ship letter.
    const rows = block.split('\\n').filter((l) => /^[A-J]  /.test(l));
    expect(rows).toHaveLength(10);
    expect(rows.join('')).not.toMatch(/S/);
    expect(block).toContain("The board with Player's fleet");
    expect(block).not.toContain('Your own board');
  });

  it('the player cannot fire during the character turn or at a cell twice', async () => {
    let release!: () => void;
    await startBattle();
    reply = (_p, i) =>
      i === 0
        ? new Promise((res) => {
            release = () => res({ content: [toolUse('fire', { cell: 'J10' })] });
          })
        : { content: [toolUse('fire', { cell: 'J9' })] };
    calls = [];
    await playerFire(0, 9);
    await waitFor(() => calls.length === 1);
    expect((await playerFire(1, 9)).ok).toBe(false);
    release();
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    expect((await playerFire(0, 9)).error).toBe('already fired there');
  });

  it('no shot from the model means a failed state, never an engine shot; Try again fires', async () => {
    await startBattle();
    reply = () => ({ content: [text('Hmm, where are they hiding...')] });
    await playerFire(9, 9);
    await waitFor(() => state().aiTurnFailed);
    expect(state().aiTurnFailed!.reason).toBe('no_move');
    expect(state().aiShots).toBe(0);
    expect(state().playerGrid.cells.flat().filter((c) => c === 'miss' || c === 'hit')).toHaveLength(0);
    expect(chatPushed.filter((m) => m.role === 'companion')).toHaveLength(0);
    reply = () => ({ content: [toolUse('fire', { cell: 'D4' })] });
    await retryAiTurn(CHAR);
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    expect(state().aiShots).toBe(1);
  });

  it('auth errors stop after one attempt', async () => {
    await startBattle();
    calls = [];
    reply = () => {
      throw Object.assign(new Error('401 invalid x-api-key'), { status: 401 });
    };
    await playerFire(9, 9);
    await waitFor(() => state().aiTurnFailed);
    expect(state().aiTurnFailed).toEqual({ reason: 'auth', attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  it('a dead own key: the failure names it, the chat says so, and resigning asks the model nothing more (T823)', async () => {
    await startBattle();
    chatPushed.length = 0;
    calls = [];
    reply = () => {
      throw Object.assign(new Error('OWN_KEY_FAILED[openai:refused]: 401 invalid api key'), { status: 401 });
    };
    await playerFire(9, 9);
    await waitFor(() => state().aiTurnFailed);
    expect(state().aiTurnFailed).toEqual({ reason: 'auth', attempts: 1, ownKey: { kind: 'openai', reason: 'refused' } });
    // Not silence: the reply rejects like any chat turn, and the chat store names the reason.
    await expect(handlePlayerChat({ characterId: CHAR, text: 'hello?' })).rejects.toThrow(/OWN_KEY_FAILED\[openai:refused\]/);
    calls = [];
    await resign(CHAR);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toHaveLength(0);
    expect(foldSpy).not.toHaveBeenCalled();
  });

  it('a line that starts with her own name tag is said without it (T775)', async () => {
    await startBattle();
    chatPushed.length = 0;
    reply = (p) =>
      isReactionHop(p) ? { content: [text('Sui: Bold opening.')] } : { content: [toolUse('fire', { cell: 'A10', talk: true })] };
    await playerFire(9, 9);
    await waitFor(() => chatPushed.find((m) => m.role === 'companion' && m.text.startsWith('Bold')));
    expect(chatPushed.filter((m) => m.role === 'companion').map((m) => m.text)).toEqual(['Bold opening']);
  });

  it('a shot the game ended under never lands', async () => {
    let release!: () => void;
    await startBattle();
    reply = (p, i) =>
      i === 0
        ? new Promise((res) => {
            release = () => res({ content: [toolUse('fire', { cell: 'A10', talk: true })] });
          })
        : { content: [text(isReactionHop(p) ? 'Gotcha.' : 'Gg.')] };
    calls = [];
    await playerFire(9, 9);
    await waitFor(() => calls.length === 1);
    await resign(CHAR);
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(state().aiShots).toBe(0);
    expect(state().playerGrid.cells[0][9]).toBe('ship');
    expect(chatPushed.find((m) => m.text.startsWith('Gotcha'))).toBeUndefined();
  });

  it('fire() in a chat reply does nothing', async () => {
    await startBattle();
    reply = () => ({ content: [text('Watch this'), toolUse('fire', { cell: 'B2' })] });
    const res = await handlePlayerChat({ characterId: CHAR, text: 'nervous?' });
    expect(res?.streamed).toBe(true);
    expect(res?.replies.map((m) => m.text)).toEqual(['Watch this']);
    expect(state().aiShots).toBe(0);
    expect(state().turn).toBe('player');
  });

  it('the character wins by sinking every ship; the ended event counts only its own moves', async () => {
    shots = [...PLAYER_SHIP_CELLS];
    await startBattle({ playerStarts: false });
    // The player only misses: rows J and H hold no ships.
    const misses: Array<[number, number]> = [
      ...Array.from({ length: 10 }, (_, c) => [9, c] as [number, number]),
      ...Array.from({ length: 10 }, (_, c) => [7, c] as [number, number]),
    ].slice(0, PLAYER_SHIP_CELLS.length - 1);
    for (const [r, c] of misses) {
      await waitFor(() => state().turn === 'player' && !state().aiThinking);
      expect((await playerFire(r, c)).ok).toBe(true);
    }
    await waitFor(() => state().status === 'ended');
    expect(state().result).toEqual({ winner: 'ai', reason: 'all-ships-sunk' });
    expect(state().aiShots).toBe(PLAYER_SHIP_CELLS.length);
    // The end reveals the character's fleet to the player.
    expect(state().aiVisibleGrid.ships).toHaveLength(5);
    const ended = events('battleship_game_ended')[0];
    // llm_moves = its placement + every shot.
    expect(ended).toMatchObject({ outcome: 'ai', engine_moves: 0, llm_moves: PLAYER_SHIP_CELLS.length + 1, failed_turns: 0 });
    const row = await waitFor(() => chatPushed.find((m) => m.role === 'system' && m.event?.kind === 'play'));
    expect((row.event as { game: string }).game).toBe('Fleet Battle');
  });

  it('the player wins by sinking every ship; rematch flips who fires first', async () => {
    await startBattle();
    for (const [r, c] of AI_SHIP_CELLS) {
      await waitFor(() => state().turn === 'player' && !state().aiThinking);
      expect((await playerFire(r, c)).ok).toBe(true);
    }
    expect(state().result).toEqual({ winner: 'player', reason: 'all-ships-sunk' });
    expect(state().playerShots).toBe(AI_SHIP_CELLS.length);
    expect(state().aiShots).toBe(AI_SHIP_CELLS.length - 1);
    const next = await rematch(CHAR);
    expect(next.playerStarts).toBe(false);
    expect(next.status).toBe('preparing');
    expect(events('battleship_game_started').at(-1)).toMatchObject({ rematch: true, player_starts: false });
    await placeFleet(CHAR, PLAYER_FLEET);
    await waitFor(() => state().status === 'active' && state().aiShots === 1);
    expect(state().history[0].by).toBe('ai');
  });
});

// ── 261128 eval fixes: what the character is shown (display only, never a move) ──

function gridWith(marks: Record<string, 'hit' | 'miss' | 'sunk' | 'ship'>): BATTLESHIPGrid {
  const cells = Array.from({ length: 10 }, () => Array<BATTLESHIPGrid['cells'][number][number]>(10).fill('empty'));
  for (const [name, v] of Object.entries(marks)) {
    const c = parseBattleshipCell(name)!;
    cells[c.row][c.col] = v;
  }
  return { cells, ships: [] };
}

/** The grid rows ("A  . . X") of a JSON-encoded prompt text. */
const gridRows = (json: string): string[] => json.split('\\n').filter((l) => /^[A-J]  /.test(l));

const REN = { player: 'Ren', me: 'Sui' };

describe('Fleet Battle prompt facts', () => {
  it('open hits are runs of unsunk hits, each with the neighbours not fired at', () => {
    const g = gridWith({ A2: 'hit', A1: 'miss', E5: 'hit', E6: 'hit', E4: 'miss', H8: 'sunk', H9: 'sunk' });
    expect(openHitRuns(g)).toEqual([
      'A2 alone (next to it, not fired at yet: B2, A3)',
      'E5 to E6, 2 hits in a line across row E (the ends of the line not fired at yet: E7)',
    ]);
    expect(openHitRuns(gridWith({ C3: 'miss' }))).toEqual([]);
    // A line down a column, and one closed at both ends (more than one ship).
    expect(openHitRuns(gridWith({ B3: 'hit', C3: 'hit', D3: 'hit' }))).toEqual([
      'B3 to D3, 3 hits in a line down column 3 (the ends of the line not fired at yet: A3, E3)',
    ]);
    expect(openHitRuns(gridWith({ A1: 'hit', A2: 'hit', A3: 'miss' }))[0]).toContain(
      'A1 to A2, 2 hits in a line across row A (both ends of the line are already fired at or off the board, so ' +
        'these hits are more than one ship side by side; next to them, not fired at yet: B1, B2)',
    );
    expect(openHitRuns(gridWith({ C3: 'hit', C4: 'hit', D4: 'hit' }))[0]).toContain(
      'C3, C4, D4, touching but not in one straight line, so more than one ship',
    );
  });

  it('the fired set is listed, and past half the board the open cells instead', () => {
    expect(firedCellsText(gridWith({}))).toBe('');
    expect(firedCellsText(gridWith({ C3: 'miss', A1: 'hit', J10: 'sunk' }))).toBe(
      'Cells you already fired at (never again): A1, C3, J10.',
    );
    const marks: Record<string, 'miss'> = {};
    for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) if (!(r === 9 && c >= 7)) marks[battleshipCellName(r, c)] = 'miss';
    expect(firedCellsText(gridWith(marks))).toBe('The only cells you have not fired at: J8, J9, J10.');
  });

  it('room cells: only the cells not fired at where the smallest ship afloat still fits (T573)', () => {
    const afloat = (name: 'destroyer' | 'cruiser', size: number) => ({ name, size, cells: [], sunk: false });
    const sunk = { name: 'carrier' as const, size: 5, cells: [], sunk: true };
    // A1 is walled in by misses at A2 and B1: no room for a destroyer there.
    const g = gridWith({ A2: 'miss', B1: 'miss' });
    g.ships = [afloat('destroyer', 2), sunk];
    expect(roomCellsText(g, 'Ren')).toMatch(/^Ren's smallest ship still afloat is the destroyer \(2 cells\)\. .*room for it: A3, A4,/);
    // Every open cell still has room: nothing to say.
    const open = gridWith({ C3: 'miss' });
    open.ships = [afloat('destroyer', 2)];
    expect(roomCellsText(open, 'Ren')).toBe('');
    // A cruiser needs three in a line: A1 and A2 next to a miss at A3 and B1, B2 misses.
    const c = gridWith({ A3: 'miss', B1: 'miss', B2: 'miss' });
    c.ships = [afloat('cruiser', 3)];
    expect(roomCellsText(c, 'Ren')).toMatch(/room for it: A4,/);
  });

  describe('the table she sees (T829)', () => {
    const ship = (name: BATTLESHIPShip['name'], sunk: boolean, cells: BATTLESHIPShip['cells'] = []): BATTLESHIPShip => ({ name, size: 2, cells, sunk });
    const table = () => {
      const playerGrid = gridWith({ A1: 'miss', B2: 'sunk', B3: 'sunk', E8: 'hit', F8: 'hit' });
      playerGrid.ships = [ship('carrier', false), ship('destroyer', true, [{ row: 1, col: 1 }, { row: 1, col: 2 }])];
      const aiGrid = gridWith({ E5: 'hit', F5: 'sunk', G5: 'sunk', J1: 'miss' });
      aiGrid.ships = [ship('battleship', true, [{ row: 5, col: 4 }, { row: 6, col: 4 }]), ship('cruiser', false)];
      const shot = (by: 'player' | 'ai', cell: string, hit: boolean, sunkShip: BATTLESHIPShip['name'] | null = null) => ({
        by, row: cell.charCodeAt(0) - 65, col: Number(cell.slice(1)) - 1, hit, sunkShip,
      });
      return {
        names: REN,
        playerGrid,
        aiGrid,
        history: [
          shot('ai', 'A1', false), shot('player', 'J1', false), shot('ai', 'B2', true), shot('player', 'E5', true),
          shot('ai', 'B3', true, 'destroyer'), shot('player', 'F5', true), shot('ai', 'E8', true),
          shot('player', 'G5', true, 'battleship'), shot('ai', 'F8', true),
        ],
      };
    };

    it('is in two parts, her fleet and the player\'s, with counts, last shots and who is ahead', () => {
      const [head, mine, theirs, ...rest] = tableText(table(), 'chat').split('\n\n');
      expect(rest).toHaveLength(0);
      expect(head).toContain("- It is even: you sank 1 ship of Ren's, and Ren sank 1 ship of yours.");
      expect(mine).toMatch(/^YOUR FLEET, the one Ren shoots at\. Ren cannot see where your ships are\./);
      expect(mine).toContain('- Your ships: 1 of 2 afloat: cruiser (2 cells). Ren sank 1 of them: battleship (F5 to G5, down column 5).');
      expect(mine).toContain('- Ren fired 4 shots at your fleet: 3 hits, 1 miss. Ren\'s last shot: G5, it sank your battleship. Before that: F5, a hit; E5, a hit.');
      expect(mine).toContain("- Ren's open hits, on a ship of yours that still floats: E5 alone (next to it, not fired at yet: D5, E4, E6).");
      expect(mine).toContain("- All of Ren's shots: misses J1; open hits E5; cells of your sunk ships F5, G5.");
      expect(theirs).toMatch(/^REN'S FLEET, the one you shoot at\./);
      expect(theirs).toContain("- Ren's ships: 1 of 2 afloat: carrier (2 cells). You sank 1 of them: destroyer (B2 to B3, across row B).");
      expect(theirs).toContain("- You fired 5 shots at Ren's fleet: 4 hits, 1 miss. Your last shot: a hit. Before that: a hit; it sank Ren's destroyer.");
      // Her open hits are the X marks on the player's own board (T573).
      expect(theirs).toContain("- Your open hits, on a ship of Ren's that still floats: E8 to F8, 2 hits in a line down column 8 (the ends of the line not fired at yet: D8, G8). They are on Ren's own board, where Ren never shoots.");
      // Her own misses are never given with their cell (T567): she tipped the player toward them.
      expect(theirs).not.toMatch(/\bA1\b/);
      expect(gridRows(JSON.stringify(theirs))).toHaveLength(0);
    });

    it('a shot turn adds the grid and the fired cells, and never where her own ships float', () => {
      const text = tableText(table(), 'move');
      expect(gridRows(JSON.stringify(text))).toHaveLength(10);
      expect(text).toContain('- Cells you already fired at (never again): A1, B2, B3, E8, F8.');
      expect(text).not.toContain("All of Ren's shots");
    });

    it('says who is ahead for each side, and fits the start of a game', () => {
      const t = table();
      t.aiGrid.ships[0].sunk = false;
      expect(scoreText(t)).toBe("You are ahead: you sank 1 ship of Ren's, and Ren sank 0 ships of yours.");
      const u = table();
      u.playerGrid.ships[1].sunk = false;
      expect(scoreText(u)).toBe("Ren is ahead: you sank 0 ships of Ren's, and Ren sank 1 ship of yours.");
      const start = tableText({ names: REN, playerGrid: gridWith({}), aiGrid: gridWith({}), history: [] }, 'chat');
      expect(start).toContain('- Ren has not fired yet.');
      expect(start).toContain('- You have not fired yet.');
      expect(start).not.toContain('All of');
    });
  });

  it('a ship is named by its line: a row is a letter, a column a number (T577)', () => {
    expect(shipLineText({ cells: [{ row: 0, col: 2 }, { row: 0, col: 0 }, { row: 0, col: 1 }] })).toBe('A1 to A3, across row A');
    expect(shipLineText({ cells: [{ row: 5, col: 7 }, { row: 7, col: 7 }, { row: 6, col: 7 }] })).toBe('F8 to H8, down column 8');
    expect(shipLineText({ cells: [] })).toBe('');
  });

  it('the per-game nudges vary game to game and follow the injected randomness', () => {
    const places = new Set(Array.from({ length: 2000 }, () => placementLean()));
    const said = [...places].map((t) => /your carrier runs (across|down) somewhere in (the [a-z ]+?) \(.*your battleship runs (across|down) somewhere in (the [a-z ]+?) \(/.exec(t)!);
    // Five parts for the carrier, four left for the battleship, both ways each.
    expect(new Set(said.map((m) => m[2])).size).toBe(5);
    expect(places.size).toBe(5 * 4 * 2 * 2);
    expect(said.every((m) => m[2] !== m[4])).toBe(true);
    const openings = new Set(Array.from({ length: 300 }, () => openingLean()));
    expect(openings.size).toBe(9);
    // Deterministic for a given source; the first and last region of each list.
    expect(placementLean(() => 0)).toBe(
      'So they cannot guess your layout, this game your carrier runs across somewhere in the top left (rows A to E, columns 1 to 5) ' +
        'and your battleship runs across somewhere in the top right (rows A to E, columns 6 to 10). ' +
        'The other three go wherever you like on the rest of the board, some across and some down.',
    );
    expect(placementLean(() => 0.999)).toMatch(/carrier runs down somewhere in the middle .* battleship runs down somewhere in the bottom right /);
    expect(openingLean(() => 0)).toBe(
      'This is your first shot of the game. Pick a cell somewhere in the top left (rows A to C, columns 1 to 3) of their board.',
    );
    expect(openingLean(() => 0.5)).toContain('the center (rows D to G, columns 4 to 7)');
  });
});

describe('Fleet Battle turns after the 261128 eval', () => {
  it('placement carries the per-game lean; the log names no cells; chat hides its ships and gets the facts', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 1, sleep: async () => {}, random: () => 0.999 });
    await startBattle();
    const placeCall = calls[0];
    expect(lastUserText(placeCall)).toContain('your carrier runs down somewhere in the middle');
    calls = [];
    reply = () => ({ content: [text('nice try')] });
    await handlePlayerChat({ characterId: CHAR, text: 'where are your ships?' });
    const sent = JSON.stringify(calls[0].messages);
    expect(sent).toContain("(game) Sui placed Sui's fleet.");
    expect(sent).not.toMatch(/carrier A1|A1 to A5/);
    const block = lastUserText(calls[0]);
    // No grids on a chat reply (T567): the facts are the board.
    expect(gridRows(block)).toHaveLength(0);
    expect(block).not.toContain('Their ships you sank');
    expect(block).toContain('What you see on the table');
    expect(block).toMatch(/- Your ships: 5 of 5 afloat: .*Player sank none of them yet\./);
    expect(block).toContain("The next shot is Player's.");
    expect(block).toContain('Player just said to you: \\"where are your ships?\\"');
  });

  it("chat facts carry the player's open hits on its board", async () => {
    await startBattle();
    await playerFire(0, 0); // A1: its carrier
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    calls = [];
    reply = () => ({ content: [text('lucky')] });
    await handlePlayerChat({ characterId: CHAR, text: 'where next?' });
    const block = lastUserText(calls[0]);
    // As runs with their direction and open ends (T573), like her own on a move turn.
    expect(block).toContain("- Player's open hits, on a ship of yours that still floats: A1 alone (next to it, not fired at yet: ");
    expect(block).toContain("- Player fired 1 shot at your fleet: 1 hit, 0 misses. Player's last shot: A1, a hit.");
    expect(block).toContain("- You fired 1 shot at Player's fleet: 0 hits, 1 miss. Your last shot: a miss.");
    expect(block).toContain('Answer with answer(): facts first, then line.');
    expect(block).not.toContain('Everything you write now is said out loud');
  });

  it('a line sent while its shot runs is quoted and placed after the shot', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    reply = async (p) => {
      if (isPlaceTurn(p)) return { content: [toolUse('place_fleet', AI_FLEET)] };
      if (lastUserText(p).includes('Player just said to you')) return { content: [text('sure, watch me')] };
      await gate;
      return { content: [toolUse('fire', { cell: 'J10' })] };
    };
    await startBattle({ playerStarts: false });
    await waitFor(() => calls.length >= 2); // its first shot is in flight
    const chat = handlePlayerChat({ characterId: CHAR, text: 'can you teach me?' });
    await new Promise((r) => setTimeout(r, 20));
    release();
    const res = await chat;
    expect(res?.replies.map((m) => m.text)).toEqual(['sure, watch me']);
    const chatCall = calls.find((c) => lastUserText(c).includes('Player just said to you'))!;
    const msgs = chatCall.messages as Array<{ role: string; content: unknown }>;
    // The player's line, then her look at the table, then what the table showed.
    const [player, look, seen] = msgs.slice(-3).map((m) => JSON.stringify(m));
    expect(player).toContain('can you teach me?');
    expect(look).toContain('look_at_table');
    expect(seen).toContain('What you see on the table');
    // In time order the line sat before the shot.
    const whole = JSON.stringify(msgs);
    // Its own shot in the log: named, no cell (T567).
    expect(whole.indexOf("fired at Player's ships: miss.")).toBeGreaterThan(-1);
    expect(whole.indexOf("fired at Player's ships: miss.")).toBeLessThan(whole.indexOf('can you teach me?'));
    expect(whole).not.toContain('fired at J10');
    expect(whole.split('can you teach me?')).toHaveLength(3); // once in the thread, once quoted
  });

  it('move turns show the opening nudge first, then open hits and the fired set', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 1, sleep: async () => {}, random: () => 0 });
    shots = ['A2', 'C9'];
    await startBattle({ playerStarts: false });
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    const first = lastUserText(calls[calls.length - 1]);
    expect(first).toContain('This is your first shot of the game. Pick a cell somewhere in the top left');
    expect(first).toContain("- Your open hits, on a ship of Player's that still floats: none.");
    await playerFire(9, 9);
    await waitFor(() => state().turn === 'player' && !state().aiThinking);
    const second = lastUserText(calls[calls.length - 1]);
    expect(second).not.toContain('first shot of the game');
    expect(second).toContain("- Your open hits, on a ship of Player's that still floats: A2 alone (next to it, not fired at yet: B2, A1, A3).");
    expect(second).toContain('- Cells you already fired at (never again): A2.');
    expect(state().aiShots).toBe(2); // C9 was its own call, nothing chosen for it
  });

  it('in every fact "you" is always her and the player is always named (T829)', async () => {
    shots = ['A2', 'B2', 'C9'];
    await startBattle();
    for (const col of [0, 1, 9]) {
      await waitFor(() => state().turn === 'player' && !state().aiThinking);
      await playerFire(0, col);
    }
    await waitFor(() => state().aiShots === 3 && state().turn === 'player' && !state().aiThinking);
    const shot = tableOf(calls[calls.length - 1]);
    calls = [];
    reply = () => ({ content: [text('hm')] });
    await handlePlayerChat({ characterId: CHAR, text: 'how is it going?' });
    const chat = tableOf(calls[0]);
    for (const block of [shot, chat]) {
      const facts = block.split('\n').filter((l) => l.startsWith('- '));
      expect(facts.length).toBeGreaterThan(6);
      expect(facts.join('\n')).not.toMatch(/\b(I|my|mine|me|they|their|theirs|them \()\b/i);
      expect(facts.join('\n')).not.toContain('Sui');
    }
  });

  it("a player with the character's own name is called the player, so no fact is about both (T829)", async () => {
    vi.mocked(loadConfig).mockImplementation(async () => ({ preferred_name: 'sui' }) as never);
    try {
      await startBattle({ playerStarts: false });
      await waitFor(() => state().turn === 'player' && !state().aiThinking);
      expect(lastUserText(calls[calls.length - 1])).toContain("THE PLAYER'S FLEET, the one you shoot at.");
      expect(lastUserText(calls[calls.length - 1])).toContain('- The player has not fired yet.');
    } finally {
      vi.mocked(loadConfig).mockImplementation(async () => ({ preferred_name: 'Player' }) as never);
    }
  });
});

describe('a group-call line with another name in it (T871)', () => {
  const rows = async (): Promise<string[]> => (await chatStore.readAll(CHAR)).filter((m) => m.role === 'user').map((m) => m.text);

  it('is in her transcript once, before what the other one said, and she answers it', async () => {
    await startBattle();
    await observeVoiceLine(CHAR, 'player', 'Lyra, who is winning', { stop: true });
    await observeVoiceLine(CHAR, 'Lyra', 'you are');
    calls = [];
    reply = () => ({ content: [text('hi back')] });
    const res = await handlePlayerChat({ characterId: CHAR, text: 'Lyra, who is winning', voiceCall: true, order: { asked: 'after', first: 'Lyra', answered: true } });
    expect(res?.replies.map((m) => m.text)).toEqual(['hi back']);
    expect(await rows()).toEqual(['Lyra, who is winning', '(Lyra, on the call): you are']);
    const sent = JSON.stringify(calls[0].messages);
    expect(sent.split('Lyra, who is winning')).toHaveLength(3); // the talk, and the quote in the ask
    expect(sent.indexOf('Lyra, who is winning')).toBeLessThan(sent.indexOf('you are'));
  });

  it('is saved here when she is asked first, or with everybody', async () => {
    await startBattle();
    reply = () => ({ content: [text('hi back')] });
    await handlePlayerChat({ characterId: CHAR, text: 'Sui, who is winning', voiceCall: true, order: { asked: 'first' } });
    await handlePlayerChat({ characterId: CHAR, text: 'and now', voiceCall: true });
    expect(await rows()).toEqual(['Sui, who is winning', 'and now']);
  });

  it('that overtakes one she is still answering: both are answered in turn, like in chess', async () => {
    await startBattle();
    let go!: () => void;
    const slow = new Promise<void>((r) => { go = r; });
    calls = [];
    reply = async (_p, i) => {
      if (i === 0) await slow;
      return { content: [text(i === 0 ? 'to the first' : 'to the second')] };
    };
    const one = handlePlayerChat({ characterId: CHAR, text: 'Sui, how do you like it', voiceCall: true, order: { asked: 'first' } });
    await waitFor(() => calls.length === 1);
    await observeVoiceLine(CHAR, 'player', 'Lyra, and you', { stop: true });
    const two = handlePlayerChat({
      characterId: CHAR, text: 'Lyra, and you', voiceCall: true,
      order: { asked: 'after', first: 'Lyra', open: [{ text: 'Sui, how do you like it', named: true }] },
    });
    go();
    expect((await one)?.replies.map((m) => m.text)).toEqual(['to the first']);
    expect((await two)?.replies.map((m) => m.text)).toEqual(['to the second']);
    expect(calls).toHaveLength(2);
    expect(await rows()).toEqual(['Sui, how do you like it', 'Lyra, and you']);
  });

  it('comes from chat:send with its order', async () => {
    const { readFile } = await import('node:fs/promises');
    const ipc = await readFile(new URL('../ipc.ts', import.meta.url), 'utf8');
    expect(/await battleship\.handlePlayerChat\(\{[^}]*\}\)/.exec(ipc)?.[0]).toContain('order: args.order,');
  });
});

describe('Fleet Battle with three shots a turn', () => {
  const at = (names: string): Array<{ row: number; col: number }> => names.split(' ').map((n) => parseBattleshipCell(n)!);
  const fire = (cells: string, more: Record<string, unknown> = {}): FakeReply => ({
    content: [toolUse('fire', { cells: cells.split(' '), ...more })],
  });
  const mine = (): boolean => state().turn === 'player' && !state().aiThinking && state().status === 'active';
  const fleetOr = (f: Reply): Reply => (p, i) => (isPlaceTurn(p) ? { content: [toolUse('place_fleet', AI_FLEET)] } : f(p, i));
  /** The character's shots so far, by cell. */
  const hers = (): string => state().history.filter((h) => h.by === 'ai').map((h) => battleshipCellName(h.row, h.col)).join(' ');
  /** A board that has shown every shot as soon as it hears of it; `watching` off = one that never reports. */
  let watching = true;
  const seenAll = (): void => boardShown(CHAR, state().gameId, state().history.length);
  beforeEach(() => {
    watching = true;
    initBATTLESHIPService({
      pushState: (g) => { if (watching) boardShown(CHAR, g.gameId, g.history.length); },
      pushChatMessage: (_id, m) => chatPushed.push(m),
      isSummoned: () => false,
    });
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {} });
  });

  it('the one constant decides the rule of a new game, and the game carries it', async () => {
    __setBattleshipTestHooks({ provider, sleep: async () => {} });
    reply = fleetOr(() => fire('A1 A3 A5'));
    await startBATTLESHIP(CHAR);
    expect(state().shotsPerTurn).toBe(BATTLESHIP_SHOTS_PER_TURN);
    expect(state().shotsThisTurn).toBe(battleshipFirstTurnShots(BATTLESHIP_SHOTS_PER_TURN));
    expect([1, 2, 3].map(battleshipFirstTurnShots)).toEqual([1, 1, 2]);
  });

  it('whoever starts has two shots in the first turn, then it is three each; she fires hers in one call', async () => {
    reply = fleetOr(() => fire('A1 C3 E5'));
    await startBattle();
    expect(state().shotsThisTurn).toBe(2);
    expect((await playerMove(CHAR, at('J1 J2 J3'))).ok).toBe(false);
    expect((await playerMove(CHAR, at('J1'))).ok).toBe(false);
    expect((await playerMove(CHAR, at('J1 J1'))).ok).toBe(false);
    expect(state().history).toHaveLength(0);
    calls = [];
    expect((await playerMove(CHAR, at('J1 A1'))).ok).toBe(true);
    await waitFor(mine);
    expect(calls).toHaveLength(1);
    expect(hers()).toBe('A1 C3 E5');
    expect(state()).toMatchObject({ playerShots: 2, aiShots: 3, shotsThisTurn: 3 });
    // The ask names how many, and the log has one line for the player's turn.
    expect(lastUserText(calls[0])).toContain('It is YOUR turn, Sui, and you have three shots.');
    expect(JSON.stringify(calls[0].messages)).toContain("(game) Player fired two shots at Sui's board: J1 miss, A1 hit.");
  });

  it('when she starts she has two shots, and the player answers with three', async () => {
    reply = fleetOr(() => fire('A1 C3'));
    await startBattle({ playerStarts: false });
    await waitFor(mine);
    expect(hers()).toBe('A1 C3');
    expect(state().shotsThisTurn).toBe(3);
    expect(lastUserText(calls[calls.length - 1])).toContain('you have two shots');
  });

  it('cells that do not count: the legal ones stand, only the missing ones are asked for, and nothing is filled in', async () => {
    const answers = ['A1 K4 A1', 'C3', 'C3 E5'];
    let n = 0;
    reply = fleetOr(() => fire(answers[n++]));
    await startBattle();
    calls = [];
    const before = state().history.length;
    let shotsAtSecondAsk = -1;
    const r = reply;
    reply = (p, i) => {
      if (i === 1) shotsAtSecondAsk = state().history.length;
      return r(p, i);
    };
    await playerMove(CHAR, at('J1 J2'));
    await waitFor(mine);
    expect(calls).toHaveLength(3);
    calls.forEach(assertToolResultsPaired);
    const first = lastToolResult(calls[1]);
    expect(first.is_error).toBe(true);
    expect(first.content).toBe(
      '"K4" is not a cell (row letter A to J and column 1 to 10, like B7). A1 is in the list more than once, and one shot is enough for a cell. ' +
        'This shot of yours stands: A1. Two are still to pick, so call fire() again with only two different cells you have not fired at.',
    );
    expect(lastToolResult(calls[2]).content).toBe(
      'These shots of yours stand: A1 and C3. One is still to pick, so call fire() again with only one cell you have not fired at.',
    );
    // Only the player's two shots were on the boards while hers were not whole.
    expect(shotsAtSecondAsk).toBe(before + 2);
    expect(hers()).toBe('A1 C3 E5');
  });

  it('reads her cells: a whole new turn replaces what stood, too many do not count, old cells are named', () => {
    const grid = { cells: Array.from({ length: 10 }, () => Array(10).fill('empty')), ships: [] } as unknown as BATTLESHIPGrid;
    grid.cells[1][6] = 'miss';
    grid.cells[2][6] = 'sunk';
    const read = (cells: unknown, standing = ''): string => {
      const r = readShots({ cells }, standing ? at(standing) : [], grid, 3);
      return `${r.kept.map((c) => battleshipCellName(c.row, c.col)).join(' ')} | ${r.problems.join(' ')}`;
    };
    expect(read(['D4', 'E5', 'F6'], 'A1 A2')).toBe('D4 E5 F6 | ');
    expect(read(['A1', 'A2', 'F6'], 'A1 A2')).toBe('A1 A2 F6 | ');
    expect(read(['D4', 'E5'], 'A1 A2')).toBe('A1 A2 | That is 4 cells for 3 shots.');
    expect(read(['D4', 'E5', 'F6', 'G7'])).toBe(' | That is 4 cells for 3 shots.');
    expect(read(['A1'], 'A1 A2')).toBe('A1 A2 | A1 already stands for this turn.');
    expect(read(['B7', 'C7', 'D4'])).toBe('D4 | You already fired at B7 (it was a miss). You already fired at C7 (it was a hit).');
    expect(read('D4, E5, F6')).toBe('D4 E5 F6 | ');
    expect(read(undefined)).toBe(' | Send "cells" as a list of cells.');
    expect(readShots({ cell: 'D4' }, [], grid, 1).kept).toEqual(at('D4'));
  });

  it('a new try after a failed one keeps the shots that stand; Try again too, and never an engine shot', async () => {
    let n = 0;
    reply = fleetOr(() => (n++ === 0 ? fire('A1 C3') : { content: [text('hm')] }));
    await startBattle();
    calls = [];
    await playerMove(CHAR, at('J1 J2'));
    await waitFor(() => state().aiTurnFailed);
    expect(state().aiShots).toBe(0);
    expect(lastUserText(calls[calls.length - 1])).not.toContain('did not count');
    reply = fleetOr(() => fire('E5'));
    calls = [];
    await retryAiTurn(CHAR);
    await waitFor(mine);
    expect(calls).toHaveLength(1);
    expect(lastUserText(calls[0])).toContain('Your turn is not whole yet. These shots of yours stand: A1 and C3.');
    expect(lastUserText(calls[0])).toContain('then call fire() with one cell you have not fired at.');
    expect(hers()).toBe('A1 C3 E5');
    // The next turn starts from nothing.
    reply = fleetOr(() => fire('G1 G3 G5'));
    calls = [];
    await playerMove(CHAR, at('J3 J4 J5'));
    await waitFor(mine);
    expect(lastUserText(calls[0])).not.toContain('not whole yet');
  });

  it('she speaks at most once for a turn, after all of it has landed, with every result in front of her', async () => {
    reply = fleetOr((p) => (isReactionHop(p) ? { content: [toolUse('answer', { facts: 'f', line: 'got you' })] } : fire('A2 B2 J10', { talk: true })));
    await startBattle();
    calls = [];
    await playerMove(CHAR, at('I1 I2'));
    await waitFor(() => chatPushed.some((m) => m.text.includes('got you')));
    const asks = calls.filter(isReactionHop);
    expect(asks).toHaveLength(1);
    const facts = lastToolResult(asks[0]).content;
    expect(facts).toContain("A2: hit. B2: hit, and it sank Player's destroyer. J10: miss. Your shots are done for this turn.");
    expect(facts).toContain(
      'What just happened: Player fired at I1 and hit one of your ships; at I2 and sank your destroyer. ' +
        "Then you fired at A2 and hit a ship of Player's; at B2 and sank Player's destroyer; at J10 and missed.",
    );
    expect(facts).toContain("the next turn is Player's");
    expect(chatPushed.filter((m) => m.role === 'companion')).toHaveLength(1);
    expect(state().turn).toBe('player');
  });

  it('a turn without talk and without a sink gets no words', async () => {
    reply = fleetOr(() => fire('A1 C3 E5'));
    await startBattle();
    calls = [];
    await playerMove(CHAR, at('J1 J2'));
    await waitFor(mine);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toHaveLength(1);
    expect(chatPushed).toHaveLength(0);
  });

  it('the last ship down ends the game: the rest of that turn is not fired, for either side', async () => {
    reply = fleetOr(() => fire('J1 J3 J5'));
    await startBattle();
    const cells = AI_SHIP_CELLS.map(([row, col]) => ({ row, col }));
    let used = 0;
    // The first turn misses once, so the last one has shots left over.
    cells.unshift({ row: 9, col: 0 });
    for (let col = 9; ; ) {
      const n = state().shotsThisTurn;
      const turn = cells.slice(used, used + n);
      used += turn.length;
      const last = used >= cells.length;
      // The last turn: its shots after the winning one go nowhere.
      while (turn.length < n) turn.push({ row: 9, col: col-- });
      const from = state().aiShots;
      reply = fleetOr(() => {
        const open = state().playerGrid.cells.flatMap((r, i) => r.map((c, k) => ({ c, i, k }))).filter((x) => x.c === 'empty').slice(-3);
        return fire(open.map((x) => battleshipCellName(x.i, x.k)).join(' '));
      });
      await playerMove(CHAR, turn);
      if (last) break;
      await waitFor(() => mine() && state().aiShots === from + 3);
    }
    expect(state()).toMatchObject({ status: 'ended', playerShots: 18, result: { winner: 'player', reason: 'all-ships-sunk' } });
    expect(events('battleship_game_ended').at(-1)).toMatchObject({ shots_per_turn: 3, player_moves: 18 });
    expect(events('battleship_game_started').at(-1)).toMatchObject({ shots_per_turn: 3 });

    // And hers, on the rematch: she needs 17 hits, the 18th cell is never fired.
    let k = 0;
    const list = [...PLAYER_SHIP_CELLS, 'J1', 'J2', 'J3'];
    reply = fleetOr((p) => {
      if (isReactionHop(p) || lastUserText(p).includes('The game is over')) return { content: [] };
      const n = state().shotsThisTurn;
      const turn = list.slice(k, k + n).join(' ');
      k += n;
      return fire(turn);
    });
    await rematch(CHAR);
    await placeFleet(CHAR, PLAYER_FLEET);
    for (let i = 0; i < 9; i++) {
      await waitFor(() => mine() || state().status === 'ended');
      if (state().status === 'ended') break;
      const open = state().aiVisibleGrid.cells[9].map((c, x) => ({ c, x })).filter((o) => o.c === 'empty').slice(0, 3);
      const more = state().aiVisibleGrid.cells[7].map((c, x) => ({ c, x })).filter((o) => o.c === 'empty').slice(0, 3);
      await playerMove(CHAR, open.length === 3 ? open.map((o) => ({ row: 9, col: o.x })) : more.map((o) => ({ row: 7, col: o.x })));
    }
    expect(state()).toMatchObject({ status: 'ended', aiShots: 17, result: { winner: 'ai' } });
  });

  it('the prompt states the rule of the game that is played, and only that one', async () => {
    reply = fleetOr(() => fire('A1 C3 E5'));
    await startBattle();
    await playerMove(CHAR, at('J1 J2'));
    await waitFor(mine);
    const many = calls[calls.length - 1];
    const sys = JSON.stringify(many.system);
    expect(sys).toContain('three shots a turn, each at its own cell');
    expect(sys).toContain('only the side that starts has two in the first turn of the game');
    expect(sys).toContain('you take turns firing three shots at cells on the other board');
    expect(sys).not.toMatch(/one shot|your shot has landed/);
    expect(JSON.stringify(many.tools)).toContain('"cells"');
    await endBATTLESHIP(CHAR);

    __setBattleshipTestHooks({ provider, shotsPerTurn: 1, sleep: async () => {} });
    reply = fleetOr(() => ({ content: [toolUse('fire', { cell: 'A1' })] }));
    await startBattle();
    await playerFire(9, 0);
    await waitFor(mine);
    const one = calls[calls.length - 1];
    expect(JSON.stringify(one.system)).toContain('one shot per turn');
    expect(JSON.stringify(one.system)).not.toMatch(/three shots|your shots have landed/);
    expect(events('battleship_game_started').at(-1)).toMatchObject({ shots_per_turn: 1 });
  });

  // ── the board shows a turn shot by shot: nothing tells how it ends before that ──

  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const companion = (): string[] => chatPushed.filter((m) => m.role === 'companion').map((m) => m.text);
  const playRows = (): ChatMessage[] => chatPushed.filter((m) => m.event?.kind === 'play');
  /** A game up to the player's last turn, which is fired with nobody reporting what the board shows. */
  async function winUnseen(slack?: number): Promise<number> {
    let over = 0;
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: slack });
    reply = fleetOr((p) => {
      if (lastUserText(p).includes('The game is over')) { over++; return { content: [text('Well played.')] }; }
      const open = state().playerGrid.cells.flatMap((r, i) => r.map((c, k) => ({ c, i, k }))).filter((x) => x.c === 'empty').slice(-3);
      return fire(open.map((x) => battleshipCellName(x.i, x.k)).join(' '));
    });
    await startBattle();
    const hits = AI_SHIP_CELLS.map(([row, col]) => ({ row, col }));
    for (let i = 0; i < hits.length; ) {
      const n = state().shotsThisTurn;
      const turn = hits.slice(i, i + n);
      i += n;
      if (i >= hits.length) watching = false;
      await playerMove(CHAR, turn);
      if (i < hits.length) await waitFor(mine);
    }
    expect(state().status).toBe('ended');
    await waitFor(() => over === 1); // she already thinks about her line
    return state().history.length;
  }

  it('the play row and her last line wait until the board has shown the last shot, the row first', async () => {
    const total = await winUnseen(60_000);
    boardShown(CHAR, state().gameId, total - 1);
    boardShown(CHAR, 'another-game', total);
    await pause(60);
    expect(playRows()).toHaveLength(0);
    expect(companion()).toEqual([]);
    boardShown(CHAR, state().gameId, total);
    await waitFor(() => companion().length === 1);
    expect(chatPushed.slice(-2).map((m) => m.event?.kind ?? m.text)).toEqual(['play', 'Well played']);
  });

  it('a board that never reports holds the row and the line only as long as the landing takes', async () => {
    await winUnseen(50);
    expect(playRows()).toHaveLength(0);
    await waitFor(() => companion().length === 1, 6000);
    expect(playRows()).toHaveLength(1);
  });

  it('closing the panel writes the row at once and says nothing more', async () => {
    await winUnseen(60_000);
    await endBATTLESHIP(CHAR);
    await waitFor(() => playRows().length === 1);
    await pause(30);
    expect(companion()).toEqual([]);
  });

  it('her comment on her turn and an answer in the chat wait for the board too, and the game goes on meanwhile', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: 60_000 });
    let asked = false;
    reply = fleetOr((p) => {
      if (isReactionHop(p)) { asked = true; return { content: [text('Got something there.')] }; }
      if (lastUserText(p).includes('nice weather')) { asked = true; return { content: [text('Very nice.')] }; }
      return fire('A2 C3 E5', { talk: true });
    });
    await startBattle();
    watching = false;
    await playerMove(CHAR, at('J1 A1'));
    await waitFor(mine);
    await waitFor(() => asked);
    await pause(40);
    expect(companion()).toEqual([]);
    seenAll();
    await waitFor(() => companion().length === 1);
    expect(companion()).toEqual(['Got something there']);

    asked = false;
    reply = fleetOr((p) => {
      if (lastUserText(p).includes('nice weather')) { asked = true; return { content: [text('Very nice.')] }; }
      return new Promise<FakeReply>((r) => setTimeout(() => r(fire('B3 D4 F5')), 30));
    });
    await playerMove(CHAR, at('I1 I2 I4'));
    const sent = handlePlayerChat({ characterId: CHAR, text: 'nice weather' });
    await waitFor(() => asked);
    await pause(40);
    expect(companion()).toHaveLength(1);
    seenAll();
    await sent;
    expect(companion().at(-1)).toBe('Very nice');
  });

  it('a message typed while the winning shots still land goes on to the normal chat after the play row, which is in the history at once', async () => {
    const total = await winUnseen(60_000);
    const rows = async (): Promise<ChatMessage[]> => (await chatStore.readAll(CHAR)).filter((m) => m.event?.kind === 'play');
    const typedAt = Date.now();
    let settled = false;
    const sent = handlePlayerChat({ characterId: CHAR, text: 'did I win?' }).then((r) => { settled = true; return r; });
    for (let i = 0; i < 100 && !(await rows()).length; i++) await pause(5);
    await pause(40);
    expect(settled).toBe(false);
    expect(await rows()).toHaveLength(1);
    expect(playRows()).toHaveLength(0);
    boardShown(CHAR, state().gameId, total);
    expect(await sent).toBeNull(); // the normal chat takes it
    expect(playRows()).toHaveLength(1);
    expect(playRows()[0].ts).toBeLessThanOrEqual(typedAt); // the chat puts the row above what was typed after it
    expect(await rows()).toEqual(playRows());
    // The chat had nothing to take over: it stores the message itself.
    expect((await chatStore.readAll(CHAR)).some((m) => m.text === 'did I win?')).toBe(false);
  });

  it('asked while she is choosing her shots: the answer knows them, so it waits until they are down', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: 60_000 });
    let shoot: ((r: FakeReply) => void) | null = null;
    let asked = false;
    reply = fleetOr((p) => {
      if (lastUserText(p).includes('how is it going')) { asked = true; return { content: [text('I just hit something.')] }; }
      return new Promise<FakeReply>((r) => { shoot = r; });
    });
    await startBattle();
    await playerMove(CHAR, at('J1 A1'));
    await waitFor(() => shoot);
    const sent = handlePlayerChat({ characterId: CHAR, text: 'how is it going' });
    await pause(20);
    watching = false;
    shoot!(fire('A2 C3 E5'));
    await waitFor(() => asked);
    await pause(40);
    expect(state().aiShots).toBe(3);
    expect(companion()).toEqual([]);
    seenAll();
    await sent;
    expect(companion()).toEqual(['I just hit something']);
  });

  it('an answer waits only for the shots that were fired when she began it, not for a later turn', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: 60_000 });
    let asked = false;
    let answer = (_: FakeReply): void => {};
    reply = fleetOr((p) =>
      lastUserText(p).includes('nice weather') ? new Promise<FakeReply>((r) => { answer = r; asked = true; }) : fire('A2 C3 E5'));
    await startBattle();
    const sent = handlePlayerChat({ characterId: CHAR, text: 'nice weather' });
    await waitFor(() => asked);
    watching = false;
    await playerMove(CHAR, at('J1 A1')); // nobody has seen these two land
    answer({ content: [text('Very nice.')] });
    await waitFor(() => companion().includes('Very nice'));
    await sent;
    await waitFor(mine); // and her turn is not held up
    expect(state().aiShots).toBe(3);
  });

  it('an answer that only waits for the board is said when the player gives up, before the play row and her last line', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: 60_000 });
    let asked = false;
    let last = '';
    reply = fleetOr((p) => {
      if (lastUserText(p).includes('The game is over')) { last = JSON.stringify(p.messages); return { content: [text('Good game.')] }; }
      if (lastUserText(p).includes('nice weather')) { asked = true; return { content: [text('Very nice.')] }; }
      return fire('A2 C3 E5');
    });
    await startBattle();
    watching = false;
    await playerMove(CHAR, at('J1 A1'));
    await waitFor(mine);
    const sent = handlePlayerChat({ characterId: CHAR, text: 'nice weather' });
    await waitFor(() => asked);
    await pause(40);
    expect(companion()).toEqual([]);
    await resign(CHAR);
    await sent;
    await waitFor(() => companion().length === 2);
    const order = ['Very nice', 'play', 'Good game'];
    expect(chatPushed.slice(-3).map((m) => m.event?.kind ?? m.text)).toEqual(order);
    expect((await chatStore.readAll(CHAR)).slice(-3).map((m) => m.event?.kind ?? m.text)).toEqual(order);
    expect(last).toContain('Very nice'); // she knows she has answered
  });

  it('each held line has the time of its own cause, not of the moment it is said (T888)', async () => {
    const dates = new Map<string, number | undefined>();
    initBATTLESHIPService({
      pushState: (g) => { if (watching) boardShown(CHAR, g.gameId, g.history.length); },
      pushChatMessage: (_id, m, speech) => { chatPushed.push(m); dates.set(m.text, speech?.causedAt); },
      isSummoned: () => false,
    });
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: 60_000 });
    let asked = '';
    reply = fleetOr((p) => {
      if (lastUserText(p).includes('The game is over')) return { content: [text('Good game.')] };
      if (isReactionHop(p)) { asked = 'comment'; return { content: [text('Got something there.')] }; }
      if (lastUserText(p).includes('nice weather')) { asked = 'chat'; return { content: [text('Very nice.')] }; }
      return fire(state().aiShots ? 'B3 D4 F5' : 'A2 C3 E5', { talk: !state().aiShots });
    });
    /** [before, after] what happened. */
    const during = async (what: () => Promise<unknown>): Promise<[number, number]> => {
      await pause(10);
      const from = Date.now();
      await what();
      const to = Date.now();
      await pause(10);
      return [from, to];
    };
    const inside = (line: string, [from, to]: [number, number]): void => {
      expect(dates.get(line), line).toBeGreaterThanOrEqual(from);
      expect(dates.get(line), line).toBeLessThanOrEqual(to);
    };
    await startBattle();
    watching = false;
    const volley = await during(() => playerMove(CHAR, at('J1 A1')));
    await waitFor(() => asked === 'comment');
    await pause(40);
    seenAll();
    await waitFor(() => companion().length === 1);
    inside('Got something there', volley);

    await playerMove(CHAR, at('I1 I2 I4'));
    await waitFor(mine);
    let answered: Promise<unknown> = Promise.resolve();
    const line = await during(async () => { answered = handlePlayerChat({ characterId: CHAR, text: 'nice weather' }); });
    await waitFor(() => asked === 'chat');
    await pause(40);
    const end = await during(() => resign(CHAR));
    await answered;
    await waitFor(() => companion().length === 3);
    inside('Very nice', line);
    inside('Good game', end);
  });

  it('a line that waited for the end of the game and meets a rematch keeps the time it was said (T888)', async () => {
    const total = await winUnseen(60_000);
    const spoken: Array<{ text: string; causedAt?: number }> = [];
    initBATTLESHIPService({
      pushState: () => {},
      pushChatMessage: (_id, m, speech) => { chatPushed.push(m); if (m.role === 'companion') spoken.push({ text: m.text, causedAt: speech?.causedAt }); },
      isSummoned: () => false,
    });
    const gameId = state().gameId;
    const sent = handlePlayerChat({ characterId: CHAR, text: 'one more?' });
    const saidBy = Date.now();
    await pause(30);
    const play = fleetOr(() => ({ content: [] }));
    reply = (p, i) => (lastUserText(p).includes('one more?') ? { content: [text('Sure.')] } : play(p, i));
    await rematch(CHAR);
    boardShown(CHAR, gameId, total);
    await sent;
    const answer = spoken.find((l) => l.text === 'Sure')!;
    expect(answer.causedAt).toBeLessThanOrEqual(saidBy);
  });

  it('closing the panel drops an answer that only waits for the board', async () => {
    __setBattleshipTestHooks({ provider, shotsPerTurn: 3, sleep: async () => {}, boardSlackMs: 60_000 });
    let asked = false;
    reply = fleetOr((p) => {
      if (lastUserText(p).includes('nice weather')) { asked = true; return { content: [text('Very nice.')] }; }
      return fire('A2 C3 E5');
    });
    await startBattle();
    watching = false;
    await playerMove(CHAR, at('J1 A1'));
    await waitFor(mine);
    const sent = handlePlayerChat({ characterId: CHAR, text: 'nice weather' });
    await waitFor(() => asked);
    await pause(40);
    await endBATTLESHIP(CHAR);
    await sent;
    await waitFor(() => playRows().length === 1);
    expect(companion()).toEqual([]);
  });

  it('one shot a turn: nothing waits for a report', async () => {
    watching = false;
    __setBattleshipTestHooks({ provider, shotsPerTurn: 1, sleep: async () => {}, boardSlackMs: 60_000 });
    let n = 0;
    reply = fleetOr((p) => {
      if (isReactionHop(p)) return { content: [text('Ha.')] };
      if (lastUserText(p).includes('The game is over')) return { content: [text('Good game.')] };
      return { content: [toolUse('fire', { cell: PLAYER_SHIP_CELLS[n++], talk: true })] };
    });
    await startBattle();
    for (let i = 0; i < 100 && state().status === 'active'; i++) {
      await playerFire(1 + 2 * Math.floor(i / 10), i % 10);
      const from = i + 1;
      await waitFor(() => state().status === 'ended' || (mine() && state().aiShots === from));
      if (i === 0) await waitFor(() => companion().includes('Ha'));
    }
    await waitFor(() => companion().includes('Good game'));
    expect(playRows()).toHaveLength(1);
  });

  it('the facts of a turn: the whole last turn of each side in the note and for the line check', () => {
    const grid = (): BATTLESHIPGrid => ({ cells: Array.from({ length: 10 }, () => Array(10).fill('empty')), ships: [] });
    const shot = (by: 'player' | 'ai', n: string, hit = false) => ({ by, ...parseBattleshipCell(n)!, hit, sunkShip: null });
    const s = {
      names: { player: 'Kai', me: 'Sui' }, playerGrid: grid(), aiGrid: grid(), shotsPerTurn: 3,
      history: [shot('player', 'A1'), shot('player', 'A2', true), shot('ai', 'B1'), shot('ai', 'B2', true), shot('ai', 'B3'),
        shot('player', 'C1'), shot('player', 'C2'), shot('player', 'C3', true)],
    };
    const note = tableText(s, 'chat');
    expect(note).toContain("Kai fired 5 shots at your fleet: 2 hits, 3 misses. Kai's last turn: C1, a miss; C2, a miss; C3, a hit.");
    expect(note).toContain("You fired 3 shots at Kai's fleet: 1 hit, 2 misses. Your last turn: a miss; a hit; a miss.");
    expect(lastShotsText({ names: s.names, history: s.history.slice(0, 5) })).toBe(
      "Kai fired at A1 on Sui's board and missed. Kai fired at A2 on Sui's board and hit a ship of Sui's. " +
        "Then Sui fired at B1 on Kai's board and missed. Sui fired at B2 on Kai's board and hit a ship of Kai's. Sui fired at B3 on Kai's board and missed.",
    );
  });
});
