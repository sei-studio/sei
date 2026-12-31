/**
 * Pure helpers for the Fleet Battle view (no three.js, no React).
 *
 * The authoritative game lives in main (src/main/battleship/). Until the game
 * ends, the player's view of the enemy (`aiVisibleGrid`) carries cell states
 * only, never ships, so a sunk enemy ship has to be found again from its
 * 'sunk' cells and the player's shot records before it can be drawn. At game
 * end main fills `aiVisibleGrid.ships` with the whole fleet (enemyShips).
 * Everything else here is draft and placement bookkeeping for the
 * drag-and-drop fleet setup.
 */

import {
  BATTLESHIP_COLS,
  BATTLESHIP_ROWS,
  SHIP_SIZES,
  placementCells,
  placementFits,
  type BATTLESHIPCell,
  type BATTLESHIPGameState,
  type BATTLESHIPPlacement,
  type BATTLESHIPShip,
  type BATTLESHIPShipName,
} from '@shared/battleshipIpc';

export interface GridPos {
  row: number;
  col: number;
}

export const ROW_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

/** "B7" style coordinate for a cell (rows are letters, columns numbers). */
export function coordName(p: GridPos): string {
  return `${ROW_LETTERS[p.row] ?? '?'}${p.col + 1}`;
}

/** A placed ship's placement (anchor + orientation) from its cell list. */
export function placementOfShip(ship: BATTLESHIPShip): BATTLESHIPPlacement {
  const cells = ship.cells;
  const row = Math.min(...cells.map((c) => c.row));
  const col = Math.min(...cells.map((c) => c.col));
  const horizontal = cells.length < 2 || cells[0].row === cells[1].row;
  return { name: ship.name, row, col, horizontal };
}

/**
 * Enemy ships the player has sunk, rebuilt from the visible grid (mid-game,
 * while main keeps the fleet hidden). Each of the player's shot records that
 * sank a ship names it; the ship is a straight run of 'sunk' cells of that
 * ship's length through the shot cell. Ships lying end to end make single
 * records ambiguous, so this picks the assignment of runs to records that
 * places the most ships without overlap, then the one with the most runs
 * that end exactly (no further 'sunk' cell beyond either end).
 */
export function enemySunkShips(game: BATTLESHIPGameState): BATTLESHIPPlacement[] {
  const grid = game.aiVisibleGrid.cells;
  const at = (r: number, c: number): BATTLESHIPCell | undefined => grid[r]?.[c];
  const seenNames = new Set<BATTLESHIPShipName>();
  const options: Array<Array<{ p: BATTLESHIPPlacement; cells: string[]; exact: boolean }>> = [];
  for (const rec of game.history) {
    if (rec.by !== 'player' || !rec.sunkShip || seenNames.has(rec.sunkShip)) continue;
    if (at(rec.row, rec.col) !== 'sunk') continue;
    const size = SHIP_SIZES[rec.sunkShip];
    const cands: Array<{ p: BATTLESHIPPlacement; cells: string[]; exact: boolean }> = [];
    for (const horizontal of [true, false]) {
      for (let k = 0; k < size; k++) {
        const p: BATTLESHIPPlacement = {
          name: rec.sunkShip,
          row: horizontal ? rec.row : rec.row - k,
          col: horizontal ? rec.col - k : rec.col,
          horizontal,
        };
        const cells = placementCells(p);
        if (!cells.every((c) => at(c.row, c.col) === 'sunk')) continue;
        const before = horizontal ? at(p.row, p.col - 1) : at(p.row - 1, p.col);
        const last = cells[cells.length - 1];
        const after = horizontal ? at(last.row, last.col + 1) : at(last.row + 1, last.col);
        const exact = before !== 'sunk' && after !== 'sunk';
        cands.push({ p, cells: cells.map((c) => `${c.row},${c.col}`), exact });
      }
    }
    if (!cands.length) continue;
    seenNames.add(rec.sunkShip);
    options.push(cands);
  }

  // Tiny search (at most five ships, ten runs each).
  let best: { placed: BATTLESHIPPlacement[]; exact: number } = { placed: [], exact: -1 };
  const used = new Set<string>();
  const chosen: BATTLESHIPPlacement[] = [];
  const walk = (i: number, exact: number): void => {
    if (i === options.length) {
      if (chosen.length > best.placed.length || (chosen.length === best.placed.length && exact > best.exact)) {
        best = { placed: chosen.slice(), exact };
      }
      return;
    }
    for (const cand of options[i]) {
      if (cand.cells.some((c) => used.has(c))) continue;
      for (const c of cand.cells) used.add(c);
      chosen.push(cand.p);
      walk(i + 1, exact + (cand.exact ? 1 : 0));
      chosen.pop();
      for (const c of cand.cells) used.delete(c);
    }
    walk(i + 1, exact);
  };
  walk(0, 0);
  return best.placed;
}

/**
 * The enemy ships to draw: at game end main reveals the whole fleet
 * (`aiVisibleGrid.ships`, afloat ones included); before that only the ones
 * the player sank, rebuilt by enemySunkShips.
 */
export function enemyShips(game: BATTLESHIPGameState): Array<{ placement: BATTLESHIPPlacement; sunk: boolean }> {
  const revealed = game.aiVisibleGrid.ships;
  if (revealed.length) return revealed.map((s) => ({ placement: placementOfShip(s), sunk: s.sunk }));
  return enemySunkShips(game).map((placement) => ({ placement, sunk: true }));
}

/** The fleet's placement with `name` removed. */
export function without(draft: BATTLESHIPPlacement[], name: BATTLESHIPShipName): BATTLESHIPPlacement[] {
  return draft.filter((p) => p.name !== name);
}

/** The placed ship covering a cell, if any. */
export function shipAt(draft: BATTLESHIPPlacement[], pos: GridPos): BATTLESHIPPlacement | null {
  return draft.find((p) => placementCells(p).some((c) => c.row === pos.row && c.col === pos.col)) ?? null;
}

/** Index of a cell along a placed ship (0 = anchor), or -1. */
export function segmentOf(p: BATTLESHIPPlacement, pos: GridPos): number {
  return placementCells(p).findIndex((c) => c.row === pos.row && c.col === pos.col);
}

/**
 * The placement for `name` held by segment `grab` with that segment over
 * `pos`. May fall off the board; check with placementFits.
 */
export function placementAt(
  name: BATTLESHIPShipName,
  pos: GridPos,
  horizontal: boolean,
  grab: number,
): BATTLESHIPPlacement {
  return {
    name,
    row: horizontal ? pos.row : pos.row - grab,
    col: horizontal ? pos.col - grab : pos.col,
    horizontal,
  };
}

/**
 * Same as placementAt, but slid back onto the board when the ship would hang
 * over an edge (dropping a long ship near the border should not just fail).
 */
export function clampedPlacementAt(
  name: BATTLESHIPShipName,
  pos: GridPos,
  horizontal: boolean,
  grab: number,
): BATTLESHIPPlacement {
  const p = placementAt(name, pos, horizontal, grab);
  const size = SHIP_SIZES[name];
  const maxRow = horizontal ? BATTLESHIP_ROWS - 1 : BATTLESHIP_ROWS - size;
  const maxCol = horizontal ? BATTLESHIP_COLS - size : BATTLESHIP_COLS - 1;
  return { ...p, row: Math.min(Math.max(p.row, 0), maxRow), col: Math.min(Math.max(p.col, 0), maxCol) };
}

/**
 * Rotate a placed ship in place: first about its grabbed segment, then about
 * its anchor. Null when neither fits.
 */
export function rotated(
  draft: BATTLESHIPPlacement[],
  p: BATTLESHIPPlacement,
  grab: number,
): BATTLESHIPPlacement | null {
  const others = placementCellsOf(without(draft, p.name));
  const pivot = placementCells(p)[Math.max(0, grab)] ?? { row: p.row, col: p.col };
  const candidates = [
    clampedPlacementAt(p.name, pivot, !p.horizontal, grab),
    { ...p, horizontal: !p.horizontal },
  ];
  return candidates.find((c) => placementFits(c, others)) ?? null;
}

export function placementCellsOf(draft: BATTLESHIPPlacement[]): GridPos[] {
  return draft.flatMap((p) => placementCells(p));
}

/** True when a player shot at `pos` on the enemy grid is still possible. */
export function canFireAt(game: BATTLESHIPGameState, pos: GridPos): boolean {
  return game.aiVisibleGrid.cells[pos.row]?.[pos.col] === 'empty';
}

export type Shooter = 'player' | 'ai';

/** The shots of `who`'s last turn, in order (one in the classic game): nobody else fires inside a turn. */
export function lastTurnBy(game: BATTLESHIPGameState, who: Shooter): GridPos[] {
  const h = game.history;
  let end = h.length;
  while (end > 0 && h[end - 1].by !== who) end--;
  let from = end;
  while (from > 0 && h[from - 1].by === who) from--;
  return h.slice(from, end).map(({ row, col }) => ({ row, col }));
}

/**
 * The game as it looked with only its first `count` shots landed. Main lands a
 * whole turn at once; the board shows it shot by shot (useShotPlayback), and
 * the result, the ships that surface at the end and the next turn wait for the
 * last one. `shotsThisTurn` is 0 meanwhile: there is nothing to fire yet.
 */
export function gameUpTo(game: BATTLESHIPGameState, count: number): BATTLESHIPGameState {
  if (count >= game.history.length) return game;
  const history = game.history.slice(0, count);
  const cellsOf = (by: Shooter, ships: Array<{ name: BATTLESHIPShipName; cells: GridPos[] }>, base: BATTLESHIPCell[][]): BATTLESHIPCell[][] => {
    const cells = base.map((r) => r.slice());
    const shots = history.filter((h) => h.by === by);
    for (const h of shots) cells[h.row][h.col] = h.hit ? 'hit' : 'miss';
    for (const s of ships) {
      if (shots.some((h) => h.sunkShip === s.name)) for (const c of s.cells) cells[c.row][c.col] = 'sunk';
    }
    return cells;
  };
  const water = (): BATTLESHIPCell[][] => Array.from({ length: BATTLESHIP_ROWS }, () => Array<BATTLESHIPCell>(BATTLESHIP_COLS).fill('empty'));
  const own = game.playerGrid.ships.map((s) => ({ ...s, sunk: history.some((h) => h.by === 'ai' && h.sunkShip === s.name) }));
  const ownBase = water();
  for (const s of own) for (const c of s.cells) ownBase[c.row][c.col] = 'ship';
  const theirs = enemyShips(game).map((e) => ({ name: e.placement.name, cells: placementCells(e.placement) }));
  const by = (who: Shooter): number => history.filter((h) => h.by === who).length;
  return {
    ...game,
    status: 'active',
    result: null,
    turn: game.history[count].by,
    aiThinking: false,
    aiTurnFailed: null,
    shotsThisTurn: 0,
    playerGrid: { cells: cellsOf('ai', own, ownBase), ships: own },
    aiVisibleGrid: { cells: cellsOf('player', theirs, water()), ships: [] },
    history,
    shotsFired: count,
    playerShots: by('player'),
    aiShots: by('ai'),
  };
}
