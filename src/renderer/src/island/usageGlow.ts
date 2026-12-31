/**
 * The light round the usage button (T904). Quest: blue. Party: violet and taller. It gets lower and paler with what is left, and free, almost
 * out and empty have none. Dots of 2 px like the town, 24 pictures in 4 seconds. A picture is painted the first time it is due and kept, so
 * after one round only a finished one is put on the canvas. No timer runs while the window is hidden or with reduced motion.
 */
import type { PlanTier } from '@shared/ipc';
import { LOW } from './plan/left';

export const W = 96, H = 112, FRAMES = 24;
const FPS = 6;
const CX = 48, CY = 84, HALF = 22; // middle of the button in the picture, and from there to its corner
type Lit = Exclude<PlanTier, 'free'>;
const LOOK: Record<Lit, { up: number; side: number; down: number; motes: number; col: number[][] }> = {
  quest: { up: 23, side: 11, down: 9, motes: 3, col: [[38, 92, 214], [84, 150, 255], [214, 237, 255]] },
  party: { up: 50, side: 14, down: 11, motes: 7, col: [[92, 52, 214], [150, 106, 255], [240, 230, 255]] },
};
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);
const hash = (n: number): number => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Is there a light at all? `cells`: what is left, 0 to 12; null while it is not known. */
export function glows(plan: PlanTier, cells: number | null): plan is Lit {
  return plan in LOOK && cells !== null && cells > LOW;
}

/** One frame. `t` 0 to 1 through the loop, null = the still picture. Pixels go into `d` (W x H, 4 bytes). */
export function paintGlow(d: Uint8ClampedArray, plan: PlanTier, cells: number, t: number | null): void {
  if (!glows(plan, cells)) return;
  const p = LOOK[plan];
  const full = Math.min(1, cells / 8), s = 0.32 + 0.68 * full, breath = t === null ? 0 : Math.sin(t * Math.PI * 2), up = p.up * s * (1 + 0.13 * breath), side = p.side * (0.6 + 0.4 * full) * (1 + 0.07 * breath), down = p.down * (0.6 + 0.4 * full), power = (0.5 + 0.5 * full) * (0.93 + 0.07 * breath);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x + 0.5 - CX, v = y + 0.5 - CY, out = (Math.abs(u) + Math.abs(v) - HALF) * 0.74; if (out < -0.8) continue;
    const c = -v / Math.hypot(u, v), reach = c > 0 ? mix(side, up * 0.74, c ** 3.2) : mix(side, down, -c);
    let e = 1 - Math.max(0, out) / reach; if (e <= 0) continue;
    e = Math.min(1, Math.round((e + (BAYER[(y & 3) * 4 + (x & 3)] * 0.55) / 7) * 7) / 7); if (e <= 0) continue; // seven clear steps, the edges between them mixed
    const k = e < 0.6 ? 0 : (e - 0.6) / 0.4, a = e < 0.6 ? 0 : 1, f = a ? k : e / 0.6, A = p.col[a], B = p.col[a + 1], o = (y * W + x) * 4;
    d[o] = mix(A[0], B[0], f); d[o + 1] = mix(A[1], B[1], f); d[o + 2] = mix(A[2], B[2], f); d[o + 3] = 255 * power * Math.min(1, e ** 1.02 * 1.2);
  }
  if (t === null || full < 0.6) return;
  for (let i = 0; i < p.motes; i++) { // small lights that rise in it
    const k = (t + i / p.motes + hash(i) * 0.2) % 1, high = (HALF * 0.5 + (p.up + 6) * 1.1 * k), x = Math.round(CX + (hash(i + 9) - 0.5) * 40 * (1 - 0.45 * k)), y = Math.round(CY - high - 4), big = k < 0.55 ? 2 : 1;
    if (k > 0.92) continue;
    for (let b = 0; b < big; b++) for (let a = 0; a < big; a++) { const o = ((y - b) * W + x + a) * 4, c = p.col[2]; if (y - b >= 0) { d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255 * (1 - k * 0.6); } }
  }
}

/** Draws on `c` until the returned function is called. */
export function usageGlow(c: HTMLCanvasElement, plan: PlanTier, cells: number): () => void {
  const g = c.getContext('2d');
  if (!g || !glows(plan, cells)) return () => {};
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const frames: ImageData[] = [];
  let still: ImageData | null = null, timer = 0, frame = 0;
  const make = (t: number | null): ImageData => { const im = g.createImageData(W, H); paintGlow(im.data, plan, cells, t); return im; };
  const show = (): void => g.putImageData(calm.matches ? (still ??= make(null)) : (frames[frame] ??= make(frame / FRAMES)), 0, 0);
  const update = (): void => {
    window.clearInterval(timer);
    show();
    if (!calm.matches && !document.hidden) timer = window.setInterval(() => { frame = (frame + 1) % FRAMES; show(); }, 1000 / FPS);
  };
  calm.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  update();
  return () => {
    window.clearInterval(timer);
    calm.removeEventListener('change', update);
    document.removeEventListener('visibilitychange', update);
  };
}
