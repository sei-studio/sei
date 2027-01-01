/**
 * Four in a Row and Fleet Battle for the quest book and the island (T904). Each keeps its moves in the row of a finished game
 * (`event.four`, `event.fleet`), written down by the rules in the main process (connect4Service.ts, battleshipService.ts). What is read
 * out of them here is played again from the first move, and no result is believed that the moves do not show. Rows from before have
 * nothing of this and prove nothing.
 */
import type { BATTLESHIPShipName, BATTLESHIPShotRecord } from '../battleshipIpc';
import { SHIP_SIZES } from '../battleshipIpc';
import type { CONNECT4Color, CONNECT4MoveRecord } from '../connect4Ipc';

/** Not played to its end: the player gave up, or it was left, closed or cut off. */
export type Left = 'resign' | 'abandoned';
export interface FourGame {
  /** Columns from 1 to 7, in order. Red begins. */
  moves: string;
  player: CONNECT4Color;
  left?: Left;
}
export interface FleetGame {
  starts: 'player' | 'ai';
  /** Turn by turn, both sides in order: 0 missed, 1 hit, or the first letter of the ship it sank (r: cruiser). */
  turns: string;
  left?: Left;
}
export interface FourDone {
  /** Played until the rules ended it. */
  over: boolean;
  left?: Left;
  /** null: nobody. Giving up is a loss only when the board was lost already. */
  won: boolean | null;
  /** No room left and no line. */
  full: boolean;
  /** The line that ended it runs slanted, or has five or more. */
  slanted: boolean;
  five: boolean;
  /** Of the player. */
  discs: number;
  /** The companion had three and the fourth place was open, and the player took it. */
  stopped: boolean;
}
export interface FleetDone {
  over: boolean;
  left?: Left;
  /** null: nobody. */
  won: boolean | null;
  /** Of the player. */
  turns: number;
  /** The player's very first shot hit. */
  first: boolean;
  /** Three shots of the player's in a row hit, also over two turns. */
  three: boolean;
  /** The first ship they lost was the destroyer, the only one with two places. */
  smallest: boolean;
  /** Both had one ship left at the same time. */
  last: boolean;
  /** The player's ships that are left. */
  ships: number;
  /** Not one of the player's ships was ever hit. */
  unhit: boolean;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
/** undefined: it was played to its end. null: something else is written there. */
const leftOf = (v: unknown): Left | undefined | null => (v === undefined || v === 'resign' || v === 'abandoned' ? v : null);

// ── Four in a Row ───────────────────────────────────────────────────────

const ROWS = 6, COLS = 7;
const WAYS = [[0, 1], [1, 0], [1, 1], [1, -1]] as const;
/** Column by column, from the bottom up. */
type Board = CONNECT4Color[][];

/** The longest line through the top disc of this column, and whether four or more of them run slanted. */
function lineAt(b: Board, col: number): { most: number; slanted: boolean } {
  const row = b[col].length - 1, color = b[col][row];
  let most = 1, slanted = false;
  for (const [dr, dc] of WAYS) {
    let n = 1;
    for (const way of [1, -1]) for (let r = row + dr * way, c = col + dc * way; b[c]?.[r] === color; r += dr * way, c += dc * way) n += 1;
    most = Math.max(most, n);
    if (n >= 4 && dr && dc) slanted = true;
  }
  return { most, slanted };
}
const open = (b: Board): number[] => b.flatMap((c, i) => (c.length < ROWS ? [i] : []));
/** With this disc on the board. */
function trying<T>(b: Board, col: number, color: CONNECT4Color, f: () => T): T {
  b[col].push(color);
  try {
    return f();
  } finally {
    b[col].pop();
  }
}
/** Columns where this colour would have its four now. */
const wins = (b: Board, color: CONNECT4Color): number[] => open(b).filter((c) => trying(b, c, color, () => lineAt(b, c).most >= 4));
/** Whether `player` has lost for certain: the other one has four with the next disc, whatever the player does. */
function lost(b: Board, player: CONNECT4Color, turn: CONNECT4Color): boolean {
  const other = player === 'r' ? 'y' : 'r';
  if (turn === other) return wins(b, other).length > 0;
  const mine = open(b);
  return mine.length > 0 && wins(b, player).length === 0 && mine.every((c) => trying(b, c, player, () => wins(b, other).length > 0));
}

export const fourGame = (history: readonly Pick<CONNECT4MoveRecord, 'column'>[], player: CONNECT4Color, left?: Left): FourGame =>
  ({ moves: history.map((m) => m.column + 1).join(''), player, ...(left ? { left } : {}) });

/** null: this is no game, or the moves do not end where the row says. */
export function fourDone(raw: unknown): FourDone | null {
  const g = rec(raw), left = leftOf(g.left), { player, moves } = g;
  if (left === null || (player !== 'r' && player !== 'y') || typeof moves !== 'string' || !/^[1-7]{1,42}$/.test(moves)) return null;
  const b: Board = Array.from({ length: COLS }, () => []);
  const out: FourDone = { over: false, ...(left ? { left } : {}), won: null, full: false, slanted: false, five: false, discs: 0, stopped: false };
  const other = player === 'r' ? 'y' : 'r';
  for (let i = 0; i < moves.length; i++) {
    const col = Number(moves[i]) - 1, color = i % 2 ? 'y' : 'r';
    if (out.over || b[col].length >= ROWS) return null;
    const stops = color === player && wins(b, other).includes(col);
    b[col].push(color);
    if (color === player) out.discs += 1;
    const line = lineAt(b, col);
    if (line.most >= 4) Object.assign(out, { over: true, won: color === player, slanted: line.slanted, five: line.most >= 5 });
    else if (stops) out.stopped = true;
  }
  if (!out.over && moves.length === ROWS * COLS) out.over = out.full = true;
  if (out.over === (left !== undefined)) return null;
  if (left === 'resign' && lost(b, player, moves.length % 2 ? 'y' : 'r')) out.won = false;
  return out;
}

// ── Fleet Battle ────────────────────────────────────────────────────────

const LETTER: Readonly<Record<BATTLESHIPShipName, string>> = { carrier: 'c', battleship: 'b', cruiser: 'r', submarine: 's', destroyer: 'd' };
const SIZE: Readonly<Record<string, number>> = Object.fromEntries(Object.entries(LETTER).map(([ship, l]) => [l, SHIP_SIZES[ship as BATTLESHIPShipName]]));
const SHIPS = Object.keys(SIZE).length, CELLS = 100;
/** More hits than this on ships that still float cannot be: the last place of each is missing. */
const floating = (sunk: string): number => Object.entries(SIZE).reduce((n, [l, size]) => n + (sunk.includes(l) ? 0 : size - 1), 0);

export function fleetGame(history: readonly Pick<BATTLESHIPShotRecord, 'by' | 'hit' | 'sunkShip'>[], left?: Left): FleetGame {
  let turns = '', by = history[0]?.by;
  for (const s of history) {
    if (s.by !== by) turns += ',';
    by = s.by;
    turns += s.sunkShip ? LETTER[s.sunkShip] : s.hit ? '1' : '0';
  }
  return { starts: history[0]?.by ?? 'player', turns, ...(left ? { left } : {}) };
}

/** null: this is no game, or the shots do not end where the row says. */
export function fleetDone(raw: unknown): FleetDone | null {
  const g = rec(raw), left = leftOf(g.left), { starts, turns } = g;
  if (left === null || (starts !== 'player' && starts !== 'ai') || typeof turns !== 'string' || turns.length > 4 * CELLS || !/^[01cbrsd]+(,[01cbrsd]+)*$/.test(turns)) return null;
  /** What each of them did to the other one. */
  const did = { player: { shots: 0, hits: 0, sunk: '' }, ai: { shots: 0, hits: 0, sunk: '' } };
  const out: FleetDone = { over: false, ...(left ? { left } : {}), won: null, turns: 0, first: false, three: false, smallest: false, last: false, ships: SHIPS, unhit: true };
  let run = 0;
  for (const [i, turn] of turns.split(',').entries()) {
    const mine = (i % 2 === 0) === (starts === 'player'), d = mine ? did.player : did.ai;
    if (mine) out.turns += 1;
    for (const shot of turn) {
      if (out.over) return null;
      const hit = shot !== '0', ship = hit && shot !== '1';
      d.shots += 1;
      if (hit) d.hits += 1;
      if (ship) {
        if (d.sunk.includes(shot)) return null;
        d.sunk += shot;
        // All of its places were hit, and none of them was of another one.
        d.hits -= SIZE[shot];
      }
      if (d.shots > CELLS || d.hits < 0 || d.hits > floating(d.sunk)) return null;
      if (mine) {
        if (d.shots === 1) out.first = hit;
        run = hit ? run + 1 : 0;
        if (run === 3) out.three = true;
        if (ship && d.sunk.length === 1) out.smallest = shot === LETTER.destroyer;
      } else if (hit) out.unhit = false;
      if (did.player.sunk.length === SHIPS - 1 && did.ai.sunk.length === SHIPS - 1) out.last = true;
      if (d.sunk.length === SHIPS) Object.assign(out, { over: true, won: mine });
    }
  }
  out.ships = SHIPS - did.ai.sunk.length;
  return out.over === (left !== undefined) ? null : out;
}
