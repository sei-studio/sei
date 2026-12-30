/**
 * Whether somebody smiles in their portrait. The line between the lips is looked for in the lower half of the face, and its middle is held
 * against its corners. A smile on somebody serious is worse than none on somebody cheerful, so anything unclear is no answer, and a serious
 * mouth is not told apart from one that was not found.
 */
import { rgb2lch } from '../figure/color';
import type { Picture } from './seen';

/** Where the face is, in pixels of the picture: the patch of skin between the hair, and where it starts. */
export interface FaceBox {
  left: number;
  right: number;
  brow: number;
}
/** A line that may be a mouth. Places and sizes in widths of the face, from its left and its brow. */
export interface MouthLine {
  kind: 'smile' | 'grin' | null;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** How far the middle hangs below the corners, in lengths of the line: its upper edge. */
  sag: number;
  /** How much of what is between the lips are teeth. */
  teeth: number;
  score: number;
}

/** The face is read at this width; a smaller one has no mouth to read. */
const FACE_W = 96,
  LEAST = 40;
/** What is read reaches a little over the sides of the face. */
const SIDE = 0.1,
  W = Math.round(FACE_W * (1 + 2 * SIDE)),
  H = Math.round(FACE_W * 1.3);
/** Teeth: this much of an open mouth is white. A half open, serious mouth shows up to 0.2. */
const TEETH = 0.38;

export function mouthIn(pic: Picture, box: FaceBox, skin: number): MouthLine | null {
  const wide = box.right - box.left;
  if (wide < LEAST) return null;
  const k = wide / FACE_W,
    n = Math.max(1, Math.round(k)),
    light = new Float32Array(W * H).fill(-1),
    chroma = new Float32Array(W * H),
    hue = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const x0 = Math.round(box.left + (x - FACE_W * SIDE) * k),
        y0 = Math.round(box.brow + y * k),
        rgb = [0, 0, 0];
      let c = 0;
      for (let v = Math.max(0, y0); v < Math.min(pic.height, y0 + n); v++)
        for (let u = Math.max(0, x0); u < Math.min(pic.width, x0 + n); u++, c++) for (let p = 0; p < 3; p++) rgb[p] += pic.data[(v * pic.width + u) * 4 + p];
      if (c) [light[y * W + x], chroma[y * W + x], hue[y * W + x]] = rgb2lch(rgb[0] / c, rgb[1] / c, rgb[2] / c);
    }

  // Darker than what is around it: a line, whatever the light on the face.
  const R = 7,
    sum = new Float64Array((W + 1) * (H + 1)),
    dark = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0, row = 0; x < W; x++) sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + (row += light[y * W + x]);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const a = Math.max(0, x - R),
        b = Math.min(W, x + R + 1),
        c = Math.max(0, y - R),
        d = Math.min(H, y + R + 1),
        around = (sum[d * (W + 1) + b] - sum[c * (W + 1) + b] - sum[d * (W + 1) + a] + sum[c * (W + 1) + a]) / ((b - a) * (d - c)),
        l = light[y * W + x];
      if (l >= 0 && l < Math.min(around, skin) - 0.055) dark[y * W + x] = 1;
    }

  const parts: { at: number[]; x0: number; x1: number; y0: number; y1: number }[] = [];
  for (let s = Math.round(FACE_W * 0.4) * W; s < W * H; s++) {
    if (!dark[s]) continue;
    const at: number[] = [],
      stack = [s];
    let [x0, x1, y0, y1] = [W, 0, H, 0];
    dark[s] = 0;
    while (stack.length) {
      const i = stack.pop()!,
        x = i % W,
        y = (i / W) | 0;
      at.push(i);
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
      for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++)
        for (let u = Math.max(0, x - 2); u <= Math.min(W - 1, x + 2); u++)
          if (dark[v * W + u]) {
            dark[v * W + u] = 0;
            stack.push(v * W + u);
          }
    }
    if (at.length > 4 && x1 - x0 < FACE_W * 0.7) parts.push({ at, x0, x1, y0, y1 });
  }

  const found: MouthLine[] = [];
  parts.forEach((p, i) => {
    found.push(...judge(p.at));
    // Light on the lips, or teeth, can break the line in two.
    for (const q of parts.slice(i + 1)) {
      const gap = Math.max(p.x0, q.x0) - Math.min(p.x1, q.x1),
        step = Math.abs(p.y0 + p.y1 - q.y0 - q.y1) / 2;
      if (gap < FACE_W * 0.1 && gap > -FACE_W * 0.06 && step < FACE_W * 0.1) found.push(...judge([...p.at, ...q.at]));
    }
  });
  if (!found.length) return null;
  const best = found.reduce((a, b) => (b.score > a.score ? b : a));
  // With another line over it, it is the chin.
  const chin = best.kind === 'smile' && best.teeth < TEETH && found.some((m) => m.y1 < best.y0 - 0.03 && m.x0 < best.x1 && m.x1 > best.x0 && m.x1 - m.x0 > 0.1);
  return chin || !eyesOver(best.y0) ? { ...best, kind: null } : best;

  /** Something as dark as lashes is higher up in the face. Without it the "mouth" is a strand of hair on the forehead. */
  function eyesOver(mouth: number): boolean {
    let of = 0,
      n = 0;
    for (let y = -0.2; y < mouth - 0.08; y += 1 / FACE_W)
      for (let x = 0; x < 1; x += 1 / FACE_W) {
        const v = Math.round(box.brow + y * wide),
          i = (v * pic.width + Math.round(box.left + x * wide)) * 4;
        if (v < 0 || v >= pic.height) continue;
        of++;
        if (rgb2lch(pic.data[i], pic.data[i + 1], pic.data[i + 2])[0] < skin - 0.4) n++;
      }
    return n > of * 0.02;
  }

  function judge(part: number[]): MouthLine[] {
    const top = new Map<number, number>(),
      low = new Map<number, number>(),
      rows = new Map<number, [number, number]>();
    for (const i of part) {
      const x = i % W,
        y = (i / W) | 0,
        row = rows.get(y);
      top.set(x, Math.min(top.get(x) ?? H, y));
      low.set(x, Math.max(low.get(x) ?? 0, y));
      rows.set(y, row ? [Math.min(row[0], x), Math.max(row[1], x)] : [x, x]);
    }
    const xs = [...top.keys()].sort((a, b) => a - b),
      x0 = xs[0],
      x1 = xs.at(-1)!,
      len = x1 - x0 + 1,
      y0 = Math.min(...top.values()),
      y1 = Math.max(...low.values());
    if (len < FACE_W * 0.09 || len > FACE_W * 0.62 || y1 - y0 > len * 0.8) return [];
    if (x0 < 3 || x1 > W - 4 || y0 < FACE_W * 0.42 || y0 > FACE_W * 1.08 || y1 > H - 4) return [];
    const mean = (from: Map<number, number>, a: number, b: number): number => {
      const v = xs.filter((x) => x >= a && x <= b).map((x) => from.get(x)!);
      return v.reduce((p, q) => p + q, 0) / v.length;
    };
    const tip = Math.max(1, len * 0.12),
      corners = (mean(top, x0, x0 + tip) + mean(low, x0, x0 + tip) + mean(top, x1 - tip, x1) + mean(low, x1 - tip, x1)) / 4,
      a = x0 + len * 0.35,
      b = x1 - len * 0.35,
      sag = (mean(top, a, b) - corners) / len,
      deep = (mean(low, a, b) - corners) / len;
    // The same skin over and under it: not the edge of the hair, a fold of a mask, or the chin with the neck in its shade.
    let on = 0,
      of = 0,
      shade = 0;
    for (let x = Math.round(x0 + len * 0.2); x <= x1 - len * 0.2; x++)
      for (const [y, side] of [
        [y0 - 4, 1],
        [y0 - 6, 1],
        [y1 + 4, -1],
        [y1 + 6, -1],
      ]) {
        const l = y >= 0 && y < H ? light[y * W + x] : 0;
        of++;
        shade += l * side;
        if (l > skin - 0.2 && l < skin + 0.12 && chroma[y * W + x] < 0.16) on++;
      }
    const middle = (x0 + x1) / 2 / FACE_W - SIDE,
      at = (y0 + y1) / 2 / FACE_W,
      score = on / of + Math.min(len / FACE_W / 0.25, 1) - Math.abs(middle - 0.5) * 1.2 - Math.abs(at - 0.78) * 1.2;
    if (Number.isNaN(sag) || on < of * 0.7 || (shade / of) * 2 > 0.1 || score < 1.05) return [];

    let white = 0,
      red = 0,
      inside = 0;
    for (const x of xs)
      for (let y = top.get(x)! + 1; y < low.get(x)!; y++, inside++) {
        const i = y * W + x;
        if (light[i] > skin - 0.06 && chroma[i] < 0.05) white++;
        if (light[i] < skin - 0.03 && chroma[i] > 0.07 && (hue[i] < 42 || hue[i] > 345)) red++;
      }
    let widest = 0,
      most = -1;
    for (const [y, [l, r]] of rows) if (r - l > most || (r - l === most && y < widest)) [widest, most] = [y, r - l];
    const teeth = white / Math.max(1, inside),
      open = inside / (len * len);
    let kind: MouthLine['kind'] = null;
    if (teeth > TEETH && len > FACE_W * 0.26 && sag > -0.15 && deep > -0.05) kind = open > 0.015 ? 'grin' : 'smile';
    // A laugh: wide open, red inside, and widest at the top. A shout is widest further down.
    else if (red > inside * 0.45 && open > 0.3 && deep > 0.3 && widest - y0 < (y1 - y0) * 0.35 && len > FACE_W * 0.28 && Math.abs(middle - 0.5) < 0.15) kind = 'grin';
    // A closed one has to bend by more than a pixel or so, or it is only a line drawn with a shaky hand.
    else if (sag * len > 1.5 && sag < 0.15 && deep < 0.35 && len > FACE_W * 0.15) kind = 'smile';
    return [{ kind, x0: x0 / FACE_W - SIDE, x1: x1 / FACE_W - SIDE, y0: y0 / FACE_W, y1: y1 / FACE_W, sag, teeth, score }];
  }
}
