/**
 * Drawing without holding up the window. One sheet for the town takes about a tenth of a second and a tab of the maker shows up to 32 small
 * figures, so everything is drawn a few pictures at a time, one job after the other, and kept.
 */
import { columnsOf, drawCells, ROWS_OF_SHEET, type ExtraPose, type Pixels } from './sheet';
import type { Look } from './look';
import { H as CELL_H, W as CELL_W } from './grid';
import type { Dir, PoseKind } from './types';

/** How long the window waits for drawing at a time, in milliseconds. */
const SLICE_MS = 8;

interface Job {
  /** Draws one more part; true when done. */
  step: () => boolean;
}

/** Who stands in for a figure that cannot be drawn. */
export const PLAIN: Look = { hair: 'Side part', top: 'T-shirt', bottom: 'Trousers', shoes: 'Shoes' };

/** What the player looks at right now, then what the town needs. */
const now: Job[] = [];
const later: Job[] = [];
let running = false;

function run(): void {
  const until = performance.now() + SLICE_MS;
  do {
    const list = now.length ? now : later;
    if (!list.length) {
      running = false;
      return;
    }
    let done = true;
    try {
      done = list[0].step();
    } catch (err) {
      // One figure is no reason for the others to wait forever.
      console.warn('[sei] a figure could not be drawn', err);
    }
    if (done) list.shift();
  } while (performance.now() < until);
  setTimeout(run, 0);
}
function start(list: Job[], job: Job): void {
  list.push(job);
  if (running) return;
  running = true;
  setTimeout(run, 0);
}

/** The last pictures, the oldest go first. */
class Kept<T> {
  private readonly all = new Map<string, T>();
  constructor(private readonly most: number) {}
  get(key: string): T | undefined {
    const v = this.all.get(key);
    if (v !== undefined) {
      this.all.delete(key);
      this.all.set(key, v);
    }
    return v;
  }
  set(key: string, v: T): void {
    this.all.set(key, v);
    if (this.all.size > this.most) this.all.delete(this.all.keys().next().value!);
  }
  delete(key: string): void {
    this.all.delete(key);
  }
}

const sheets = new Kept<Promise<Pixels>>(24);
/** Sheets being drawn. */
const open = new Map<string, Job>();

/** The sheet the town walks with, or one of its other poses. Asking again for a look costs nothing. */
export function sheetSoon(look: Look, extra?: ExtraPose): Promise<Pixels> {
  const key = (extra ?? '') + JSON.stringify(look),
    COLUMNS = columnsOf(extra),
    old = sheets.get(key);
  if (old) return old;
  const next = new Promise<Pixels>((done, fail) => {
    const width = COLUMNS.length * CELL_W,
      data = new Uint8ClampedArray(width * ROWS_OF_SHEET.length * CELL_H * 4);
    let n = 0;
    const job: Job = {
      step: () => {
        if (!open.has(key)) return true;
        const row = Math.floor(n / COLUMNS.length),
          col = n % COLUMNS.length;
        try {
          const cell = drawCells(look, [[[ROWS_OF_SHEET[row], ...COLUMNS[col]] as [Dir, PoseKind, number]]]);
          for (let y = 0; y < CELL_H; y++) data.set(cell.data.subarray(y * CELL_W * 4, (y + 1) * CELL_W * 4), ((row * CELL_H + y) * width + col * CELL_W) * 4);
        } catch (err) {
          open.delete(key);
          if (JSON.stringify(look) === JSON.stringify(PLAIN)) {
            sheets.delete(key);
            fail(err as Error);
          } else {
            console.warn('[sei] a figure could not be drawn', err);
            sheetSoon(PLAIN, extra).then(done, fail);
          }
          return true;
        }
        if (++n < COLUMNS.length * ROWS_OF_SHEET.length) return false;
        open.delete(key);
        done({ data, width, height: ROWS_OF_SHEET.length * CELL_H });
        return true;
      },
    };
    open.set(key, job);
    start(later, job);
  });
  sheets.set(key, next);
  return next;
}

/** The same without waiting, at most a tenth of a second: the town is about to be seen with this figure in it. */
export function sheetNow(look: Look): void {
  void sheetSoon(look).catch(() => {});
  const job = open.get(JSON.stringify(look));
  while (job && !job.step());
}

const pictures = new Kept<Pixels>(500);
const nameOf = (look: Look, dir: Dir): string => dir + JSON.stringify(look);

/** One standing figure, if it was drawn before. */
export const pictureKept = (look: Look, dir: Dir = 'f'): Pixels | undefined => pictures.get(nameOf(look, dir));

/** Draws one standing figure and hands it over, unless the returned function was called first. */
export function pictureSoon(look: Look, dir: Dir, show: (p: Pixels) => void): () => void {
  const key = nameOf(look, dir);
  let wanted = true;
  start(now, {
    step: () => {
      if (!wanted) return true;
      let p = pictures.get(key);
      if (!p)
        try {
          pictures.set(key, (p = drawCells(look, [[[dir, 'stand', 0]]])));
        } catch (err) {
          console.warn('[sei] a figure could not be drawn', err);
          p = drawCells(PLAIN, [[[dir, 'stand', 0]]]);
        }
      show(p);
      return true;
    },
  });
  return () => {
    wanted = false;
  };
}
