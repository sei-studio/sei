/**
 * Draws the machine beside the window's own thread (T904): a picture of it takes up to a few tenths of a second. Every game's is kept, and
 * the ones nobody asked for yet are made in the pauses, so that choosing a game shows it at once.
 */
import { button, glow, layout, paint, PER_SECOND, STEPS, type Dots, type Machine, type Picture } from './machine';

export interface Setup {
  canvas: OffscreenCanvas;
  games: { screen: string; small: string; mid: number }[];
  /** Reduced motion: the lights stand still. */
  calm: boolean;
}
export interface Show {
  /** Of the page under its bar, in CSS pixels. */
  w: number;
  h: number;
  chosen: number;
  /** The button under the mouse, -1 for none. */
  over: number;
  /** The window can be seen. */
  live: boolean;
}
/** The game that is on the screen now. */
export interface Shown { chosen: number }

const post = self as unknown as { postMessage(m: Shown): void };
let setup: Setup | null = null;
let pictures: { screens: Picture[]; small: Picture[] } | null = null;
let want: Show | null = null;
let size = '';
let machine: Machine | null = null;
const kept = new Map<number, Dots>();
let still: Dots | null = null;
let to: Dots | null = null;
let step = 0;
let due = false;
let clock: ReturnType<typeof setInterval> | undefined;

async function read(url: string): Promise<Picture> {
  const r = await fetch(url);
  const b = await createImageBitmap(await r.blob()), g = new OffscreenCanvas(b.width, b.height).getContext('2d')!;
  g.drawImage(b, 0, 0);
  return { w: b.width, h: b.height, d: g.getImageData(0, 0, b.width, b.height).data };
}

function made(i: number): Dots {
  let d = kept.get(i);
  if (!d) kept.set(i, (d = paint(machine!, pictures!.screens, i, pictures!.small)));
  return d;
}
function light(): void {
  glow(machine!, still!, to!, step, want!.chosen, setup!.calm);
  setup!.canvas.getContext('2d')!.putImageData(new ImageData(to!, machine!.w, machine!.h), 0, 0);
}
function draw(): void {
  due = false;
  if (!want || !setup || !pictures) return;
  const { w, h, chosen, over, live } = want, n = setup.games.length;
  if (size !== `${w}x${h}`) {
    size = `${w}x${h}`;
    machine = layout(w, h, n);
    kept.clear();
    Object.assign(setup.canvas, { width: machine.w, height: machine.h });
    to = new Uint8ClampedArray(machine.w * machine.h * 4);
  }
  still = made(chosen);
  if (over >= 0 && over !== chosen) button(machine!, (still = still.slice()), over, pictures.small[over], 'over');
  light();
  post.postMessage({ chosen });
  clearInterval(clock);
  if (live && !setup.calm) clock = setInterval(() => { step = (step + 1) % STEPS; light(); }, 1000 / PER_SECOND);
  setTimeout(ahead, 0);
}
/** One more picture nobody asked for yet. */
function ahead(): void {
  if (due || !setup) return;
  const i = setup.games.findIndex((_, j) => !kept.has(j));
  if (i < 0) return;
  made(i);
  setTimeout(ahead, 0);
}
/** The last wish counts: a window that is being resized sends many. */
function soon(): void {
  if (due) return;
  due = true;
  setTimeout(draw, 0);
}

self.onmessage = (e: MessageEvent<Setup | Show>): void => {
  if ('canvas' in e.data) {
    setup = e.data;
    const { games } = setup;
    void Promise.all([Promise.all(games.map((g) => read(g.screen))), Promise.all(games.map(async (g) => ({ ...(await read(g.small)), mid: g.mid })))]).then(([screens, small]) => {
      pictures = { screens, small };
      soon();
    });
  } else {
    want = e.data;
    soon();
  }
};
