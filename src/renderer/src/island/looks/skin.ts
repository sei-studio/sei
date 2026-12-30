/**
 * Colours of a companion from their Minecraft skin (64x64, or the old 64x32). The layout of a skin is fixed, so this knows exactly where
 * hair, face, clothes, trousers and shoes are.
 */
import { lch2rgb, rgb2hex, rgb2lch } from '../figure/color';
import type { Picture, Seen } from './seen';

type Rgb = [number, number, number];

export function readSkin(pic: Picture): Seen {
  const k = pic.width / 64;
  if (pic.width < 64 || k !== Math.floor(k) || (pic.height !== pic.width && pic.height * 2 !== pic.width)) return {};
  const at = (x: number, y: number): Rgb | null => {
    const i = (y * k * pic.width + x * k) * 4;
    return i < pic.data.length && pic.data[i + 3] > 127 ? [pic.data[i], pic.data[i + 1], pic.data[i + 2]] : null;
  };
  /** Pixels of a rectangle as seen: the outer layer where it is painted. */
  const area = (x: number, y: number, w: number, h: number, dx = 0, dy = 0): Rgb[] => {
    const out: Rgb[] = [];
    for (let b = 0; b < h; b++)
      for (let a = 0; a < w; a++) {
        const c = ((dx || dy) && at(x + a + dx, y + b + dy)) || at(x + a, y + b);
        if (c) out.push(c);
      }
    return out;
  };
  const near = (p: Rgb, q: Rgb): boolean => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 52;
  const main = (px: Rgb[]): Rgb | null => {
    let best: Rgb[] = [];
    for (const p of px) {
      const g = px.filter((q) => near(p, q));
      if (g.length > best.length) best = g;
    }
    if (!best.length) return null;
    return [0, 1, 2].map((i) => Math.round(best.reduce((s, c) => s + c[i], 0) / best.length)) as Rgb;
  };
  const hex = (c: Rgb | null): string | undefined => (c ? rgb2hex(lch2rgb(...rgb2lch(...c))) : undefined);

  const face = area(9, 11, 6, 5),
    skin = main(face.filter((c) => c[0] > c[2] - 12)) ?? main(face);
  const hair = main(area(8, 0, 8, 8, 32)),
    body = area(20, 20, 8, 12, 0, 16),
    top = main(body),
    legs = main(area(4, 20, 4, 6)),
    feet = main(area(4, 29, 4, 3));
  const second = top && main(body.filter((c) => !near(c, top)));
  const seen: Seen = { skin: hex(skin), hairColor: hex(hair), topColor: hex(top), topColor2: hex(second), bottomColor: hex(legs), shoeColor: hex(feet) };
  if (hair && skin && near(hair, skin)) seen.hairLength = 'none';
  else if (hair) {
    // hair painted down the back of the body, or only on the back of the head
    const like = (px: Rgb[]): number => (px.length ? px.filter((c) => near(c, hair)).length / px.length : 0);
    const back = like(area(32, 20, 8, 6, 0, 16)),
      head = like(area(24, 13, 8, 3, 32));
    seen.hairLength = back > 0.45 && !(top && near(hair, top)) ? 'long' : head > 0.5 ? 'chin' : 'short';
  }
  if (skin) {
    // the eye is the colour in the eye rows that is neither skin, nor hair, nor white
    const eyes = area(9, 11, 6, 3).filter((c) => !near(c, skin) && !(hair && near(c, hair)) && Math.min(...c) < 215 && Math.max(...c) - Math.min(...c) > 24);
    if (eyes.length) seen.eyeColor = hex(main(eyes));
  }
  return seen;
}
