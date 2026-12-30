/**
 * Red and grey eyes in a portrait. By their colour alone they pass for a blush and for shade, so these are looked for by their shape: a spot
 * of one colour, as large as an iris, between the dark of the lashes and the white of the eye. Only close portraits show that much.
 */
import { lch2rgb, rgb2hex, rgb2lch } from '../figure/color';
import type { Picture } from './seen';

type Lch = [number, number, number];
export type Kind = 'red' | 'grey';
const IS: Record<Kind, (p: Lch) => boolean> = {
  red: ([l, c, h]) => c > 0.13 && l > 0.33 && l < 0.68 && (h < 42 || h > 350),
  grey: ([l, c]) => c < 0.028 && l > 0.42 && l < 0.78,
};
/** A grey spot can be so many things that a small one does not count. In pixels of a picture 288 wide, as `portrait.ts` hands it over. */
const LEAST: Record<Kind, number> = { red: 6, grey: 55 };

/** `left`, `right` and `brow` say where the face is, in pixels. */
export function irisIn(pic: Picture, left: number, right: number, brow: number, kind: Kind): string | null {
  const w = pic.width,
    wide = right - left,
    // The brow is where the skin starts, and under a fringe that is below the eyes.
    over = kind === 'red' ? 0.4 : -0.1,
    side = kind === 'red' ? 0.05 : -0.05,
    x0 = Math.max(0, Math.round(left - wide * side)),
    x1 = Math.min(w, Math.round(right + wide * side)),
    y0 = Math.max(0, Math.round(brow - wide * over)),
    y1 = Math.min(pic.height, Math.round(brow + wide * 0.55)),
    done = new Uint8Array(w * pic.height),
    at = (i: number): Lch => rgb2lch(pic.data[i * 4], pic.data[i * 4 + 1], pic.data[i * 4 + 2]) as Lch,
    is = IS[kind],
    size = (v: number): boolean => v > wide * 0.03 && v < wide * 0.24;
  let best: { n: number; l: number; c: number; h: number } | null = null;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      if (done[y * w + x] || !is(at(y * w + x))) continue;
      const stack = [y * w + x],
        rgb = [0, 0, 0];
      let [a, b, c, d, n] = [w, 0, pic.height, 0, 0];
      done[y * w + x] = 1;
      while (stack.length) {
        const i = stack.pop()!,
          u = i % w,
          v = (i / w) | 0;
        n++;
        for (let k = 0; k < 3; k++) rgb[k] += pic.data[i * 4 + k];
        [a, b, c, d] = [Math.min(a, u), Math.max(b, u), Math.min(c, v), Math.max(d, v)];
        for (let q = Math.max(y0, v - 1); q <= Math.min(y1 - 1, v + 1); q++)
          for (let p = Math.max(x0, u - 1); p <= Math.min(x1 - 1, u + 1); p++) {
            const j = q * w + p;
            if (done[j] || !is(at(j))) continue;
            done[j] = 1;
            stack.push(j);
          }
      }
      const bw = b - a + 1,
        bh = d - c + 1;
      if (n < LEAST[kind] || (best && n < best.n) || !size(bw) || !size(bh) || bw < bh * 0.5 || bw > bh * 2.6 || n < bw * bh * 0.4) continue;
      let dark = 0,
        white = 0,
        round = 0;
      for (let v = Math.max(0, c - 2); v <= Math.min(pic.height - 1, d + 2); v++)
        for (let u = Math.max(0, a - 3); u <= Math.min(w - 1, b + 3); u++) {
          const p = at(v * w + u);
          if (is(p)) continue;
          round++;
          if (p[0] < 0.38) dark++;
          else if (p[0] > 0.8 && p[1] < 0.045) white++;
        }
      if (dark < round * 0.12 || white < round * 0.05) continue;
      const [l, ch, h] = rgb2lch(rgb[0] / n, rgb[1] / n, rgb[2] / n);
      best = { n, l, c: ch, h };
    }
  // Grey without the tint of the light, as it is done for grey hair.
  return best && rgb2hex(lch2rgb(best.l, kind === 'grey' ? 0 : best.c, best.h));
}
