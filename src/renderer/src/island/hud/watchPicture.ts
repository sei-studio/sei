/**
 * The picture of Backseat (T904): the player and a companion in front of a game, 72 x 40, drawn by code from the figures they have on the
 * island. The player is seen from behind, she looks over at the screen.
 */
import type { Look } from '../figure/look';
import { sheetSoon } from '../figure/soon';
import { H as CELL_H, W as CELL_W } from '../figure/grid';
import { assetUrl } from '../scene/assets';

export const W = 72;
export const H = 40;
/** In a sheet: the column of the sitting pose, and the rows of the back and of the side that looks left. */
const SIT = 9;
const BACK = 3;
const LEFT = 1;

/** A figure of the island by its name, or a look. */
export type Who = string | Look;
type Ctx = CanvasRenderingContext2D;

function game(c: Ctx, ox: number, oy: number): void {
  const w = 44;
  const h = 24;
  /** From corner to corner, both in it. */
  const box = (x: number, y: number, x2: number, y2: number, fill: string): void => {
    c.fillStyle = fill;
    c.fillRect(ox + x, oy + y, Math.min(x2, w - 1) - x + 1, Math.min(y2, h - 1) - y + 1);
  };
  box(0, 0, w, h, '#74c4ee');
  box(0, h / 2, w, h, '#9bdaf0');
  for (const [x, y] of [[4, 3], [28, 5]]) {
    box(x, y, x + 7, y + 1, '#f4fbff');
    box(x + 2, y - 1, x + 5, y - 1, '#f4fbff');
  }
  box(0, h - 5, w, h, '#b9794a');
  box(0, h - 6, w, h - 5, '#6fbf4d');
  box(0, h - 6, w, h - 6, '#a5de6a');
  box(14, h - 8, 15, h - 7, '#3f5fa8');
  box(18, h - 8, 19, h - 8, '#3f5fa8');
  box(24, h - 13, 34, h - 11, '#c98a55');
  box(24, h - 13, 34, h - 13, '#e8b57a');
  for (const x of [25, 29, 33]) box(x, h - 17, x + 1, h - 15, '#ffd84a');
  box(15, h - 16, 18, h - 15, '#5b3f8f');
  box(15, h - 14, 18, h - 12, '#f2c9a0');
  box(15, h - 11, 18, h - 9, '#e79a3c');
  box(14, h - 12, 14, h - 12, '#f2c9a0');
  box(19, h - 14, 19, h - 14, '#f2c9a0');
  box(w - 5, h - 17, w - 5, h - 7, '#f4fbff');
  // The flag, a triangle.
  for (let i = 0; i < 5; i++) {
    const half = 2 - Math.abs(i - 2);
    box(w - 6 - half * 2, h - 17 + i, w - 6, h - 17 + i, '#e0605a');
  }
}

function room(c: Ctx): void {
  c.fillStyle = '#222a5c';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#1e2654';
  for (let x = 0; x < W; x += 12) c.fillRect(x, 0, 1, H);
  // The light of the screen on the wall.
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const r = ((x - 36) / 38) ** 2 + ((y - 14) / 26) ** 2;
      if (r >= 1 || (r >= 0.55 && (x + y) % 2 === 0)) continue;
      c.fillStyle = r > 0.55 ? '#34427c' : '#3e5092';
      c.fillRect(x, y, 1, 1);
    }
  c.fillStyle = '#0e1536';
  c.fillRect(11, 2, 50, 30);
  c.fillStyle = '#4b5590';
  c.fillRect(12, 3, 48, 28);
  game(c, 14, 5);
}

const images = new Map<string, Promise<CanvasImageSource>>();
function painted(name: string): Promise<CanvasImageSource> {
  const old = images.get(name);
  if (old) return old;
  const next = new Promise<CanvasImageSource>((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => {
      images.delete(name);
      no(new Error('no figure'));
    };
    i.src = assetUrl(`people/${name}.png`);
  });
  images.set(name, next);
  return next;
}

async function sitting(who: Who, row: number): Promise<CanvasImageSource> {
  const c = document.createElement('canvas');
  c.width = CELL_W;
  c.height = CELL_H;
  const to = c.getContext('2d');
  if (typeof who === 'string') to?.drawImage(await painted(who), -SIT * CELL_W, -row * CELL_H);
  else {
    const p = await sheetSoon(who);
    to?.putImageData(new ImageData(p.data, p.width, p.height), -SIT * CELL_W, -row * CELL_H);
  }
  return c;
}

/** Draws the room at once, and the two in it when they are there. Returns what stops it. */
export function drawWatch(canvas: HTMLCanvasElement, you: Who, she: Who | null): () => void {
  const c = canvas.getContext('2d');
  let gone = false;
  if (!c) return () => {};
  room(c);
  // Somebody who cannot be drawn is no reason to leave the other one out.
  const at = (who: Who, row: number, x: number): Promise<void> =>
    sitting(who, row)
      .then((i) => {
        if (!gone) c.drawImage(i, x, 6);
      })
      .catch(() => {});
  void at(you, BACK, 0);
  if (she) void at(she, LEFT, 42);
  return () => {
    gone = true;
  };
}
