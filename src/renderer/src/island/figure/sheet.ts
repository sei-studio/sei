/** A look -> the sheet the town walks with: 13 columns (stand, two idle, six walking, sit, three carrying), 4 rows (front, left, right, back). */
import { pose } from './body';
import { figure } from './figure';
import { H as CELL_H, W as CELL_W } from './grid';
import { specOf, type Look } from './look';
import { palette } from './palette';
import { toneCells } from './tone';
import type { Dir, PoseKind } from './types';

export const COLUMNS: [PoseKind, number][] = [
  ['stand', 0],
  ['idle', 1],
  ['idle', 2],
  ...[0, 1, 2, 3, 4, 5].map((f): [PoseKind, number] => ['walk', f]),
  ['sit', 0],
  ['carry', 0],
  ['carry', 1],
  ['carry', 2],
];
/** Poses the town needs only now and then, each a small sheet of its own with the same rows. */
export const EXTRA_POSES = {
  hands: [0, 1, 2],
  sithold: [0, 1],
  hold: [0, 1, 2, 3, 4, 5],
} as const satisfies Partial<Record<PoseKind, readonly number[]>>;
export type ExtraPose = keyof typeof EXTRA_POSES;
export const columnsOf = (extra?: ExtraPose): [PoseKind, number][] => (extra ? EXTRA_POSES[extra].map((f) => [extra, f]) : COLUMNS);
export const ROWS_OF_SHEET: Dir[] = ['f', 'l', 'r', 'b'];

/** RGBA pixels, top row first. */
export interface Pixels {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

/** Draws the given poses (rows of [side, pose]) with the island's colours and lines. */
export function drawCells(look: Look, rows: [Dir, PoseKind, number][][], toned = true): Pixels {
  const spec = specOf(look),
    pal = palette(spec.c, {}, spec.print === 'check');
  const cells = rows.flatMap((row) => row.map(([dir, kind, f]) => figure(spec, dir, pose(kind, f), { pal }).px));
  if (toned) toneCells(cells);
  const cols = Math.max(...rows.map((r) => r.length)),
    width = cols * CELL_W,
    data = new Uint8ClampedArray(width * rows.length * CELL_H * 4);
  let n = 0;
  rows.forEach((row, r) =>
    row.forEach((_, c) => {
      const px = cells[n++];
      for (let y = 0; y < CELL_H; y++) data.set(px.subarray(y * CELL_W * 4, (y + 1) * CELL_W * 4), ((r * CELL_H + y) * width + c * CELL_W) * 4);
    }),
  );
  return { data, width, height: rows.length * CELL_H };
}

export const drawSheet = (look: Look, toned = true): Pixels =>
  drawCells(
    look,
    ROWS_OF_SHEET.map((dir) => COLUMNS.map(([kind, f]): [Dir, PoseKind, number] => [dir, kind, f])),
    toned,
  );

/** One standing figure. */
export const drawOne = (look: Look, dir: Dir = 'f'): Pixels => drawCells(look, [[[dir, 'stand', 0]]]);
