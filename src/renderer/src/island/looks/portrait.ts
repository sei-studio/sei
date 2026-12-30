/**
 * Colours of a companion from their portrait: hair (and roughly how long it is), skin, eyes, clothes; and whether they smile. Plain pixel
 * counting on a small copy of the picture: free, the same answer every time, and good for what a portrait usually is, one person looking at the viewer.
 * What it is not sure about it leaves out.
 */
import { lch2rgb, rgb2hex, rgb2lch } from '../figure/color';
import { irisIn, type Kind } from './iris';
import { mouthIn } from './mouth';
import type { Picture, Seen } from './seen';

/** The picture is read at this size. */
export const PORTRAIT_W = 72;

/**
 * The picture `w` pixels wide, every pixel the mean of what it covers. Not left to the browser: that goes through half sizes,
 * and what comes out is soft enough to mix skin with the hair next to it.
 */
export function shrink(pic: Picture, w = PORTRAIT_W): Picture {
  const { width: from, height: tall } = pic;
  if (from <= w) return pic;
  const h = Math.max(1, Math.round((w * tall) / from)),
    sum = new Float64Array(w * h * 5),
    data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < tall; y++) {
    const row = Math.min(h - 1, Math.floor((y * h) / tall)) * w;
    for (let x = 0; x < from; x++) {
      const i = (y * from + x) * 4,
        o = (row + Math.floor((x * w) / from)) * 5,
        seen = pic.data[i + 3];
      sum[o] += pic.data[i] * seen;
      sum[o + 1] += pic.data[i + 1] * seen;
      sum[o + 2] += pic.data[i + 2] * seen;
      sum[o + 3] += seen;
      sum[o + 4]++;
    }
  }
  for (let k = 0; k < w * h; k++) {
    const seen = sum[k * 5 + 3];
    for (let c = 0; c < 3; c++) data[k * 4 + c] = seen ? sum[k * 5 + c] / seen : 0;
    data[k * 4 + 3] = seen / sum[k * 5 + 4];
  }
  return { data, width: w, height: h };
}

type Lab = [number, number, number];
const labOf = (r: number, g: number, b: number): Lab => {
  const [L, C, H] = rgb2lch(r, g, b),
    h = (H * Math.PI) / 180;
  return [L, C * Math.cos(h), C * Math.sin(h)];
};
const hexOf = ([L, a, b]: Lab): string => rgb2hex(lch2rgb(L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360));
/** White and black take a tint from the light of the picture. It is not theirs, and shading would make a pink or a brown of it. */
const neutral = (p: Lab): Lab => ((p[0] > 0.85 && chroma(p) < 0.02) || (p[0] < 0.34 && chroma(p) < 0.03) ? [p[0], 0, 0] : p);
/** Black hair is painted with a lot of shine besides: dark and without a colour of its own, it is black. */
const hairOf = (p: Lab): Lab => (p[0] < 0.48 && chroma(p) < 0.025 ? [Math.min(p[0], 0.25), 0, 0] : neutral(p));
/** Distance that forgives light and shade: the same cloth in shadow is still the same cloth. */
const apart = (p: Lab, q: Lab, light = 0.35): number => Math.hypot((p[0] - q[0]) * light, p[1] - q[1], p[2] - q[2]);
const chroma = (p: Lab): number => Math.hypot(p[1], p[2]);
const isSkinTone = (p: Lab): boolean => {
  const h = ((Math.atan2(p[2], p[1]) * 180) / Math.PI + 360) % 360,
    c = chroma(p);
  return p[0] > 0.36 && p[0] < 0.99 && c > (p[0] > 0.86 ? 0.009 : 0.018) && c < 0.135 && h > 12 && h < 88;
};
const middle = (v: number[], at = 0.5): number => v.slice().sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * at))];

/** The biggest group of like colours: its share, and its colour in the light rather than in the shadow. */
function mainColour(px: Lab[], light = 0.55): { colour: Lab; share: number; members: boolean[] } | null {
  if (!px.length) return null;
  // every colour votes for the ones near it; the one with most votes is the middle of the group
  const some = px.length > 160 ? px.filter((_, i) => i % Math.ceil(px.length / 160) === 0) : px;
  let best = some[0],
    votes = -1;
  for (const p of some) {
    let n = 0;
    for (const q of some) if (apart(p, q, light) < 0.045) n++;
    if (n > votes) {
      votes = n;
      best = p;
    }
  }
  const members = px.map((p) => apart(p, best, light) < 0.06),
    group = px.filter((_, i) => members[i]);
  const L = middle(group.map((p) => p[0]), 0.6),
    near = group.filter((p) => Math.abs(p[0] - L) < 0.06);
  return { colour: [L, middle(near.map((p) => p[1])), middle(near.map((p) => p[2]))], share: group.length / px.length, members };
}

interface Face {
  colour: Lab;
  left: number;
  right: number;
  top: number;
  /** Where the patch the face was known by starts; the eyes are measured from here. */
  brow: number;
  like: (i: number) => boolean;
  members: number[];
}

/** Mean step of the outline of spiky hair, in pixels. */
const SPIKY = 0.75;
/** Faces score about 3, a patch of light on a robot's chest 1.2. */
const SURE = 2.2;

/**
 * The face: a patch of one skin tone near the middle, with hair over it and darker eyes and mouth in it. A brown jacket or a yellow shirt
 * can have the hue of skin and be bigger, so every patch is judged, not only the biggest.
 */
function findFace(px: Lab[], map: Uint8Array, w: number, h: number): Face | null {
  let left: number[] = [];
  for (let y = 0; y < h * 0.72; y++) for (let x = Math.round(w * 0.2); x < w * 0.8; x++) if (map[y * w + x] !== 1 && isSkinTone(px[y * w + x])) left.push(y * w + x);
  let best: Face | null = null,
    top = SURE;
  for (let round = 0; round < 5 && left.length > w * w * 0.008; round++) {
    // Brown and red hair has a skin's hue too: the light tones are looked at first.
    const pale = left.filter((i) => px[i][0] > 0.76),
      from = round < 2 && pale.length > w * w * 0.008 ? pale : left,
      group = mainColour(from.map((i) => px[i]), 0.5);
    if (!group) break;
    const colour = group.colour,
      used = new Set(from.filter((_, k) => group.members[k]));
    left = left.filter((i) => !used.has(i));
    const like = (i: number): boolean => map[i] !== 1 && isSkinTone(px[i]) && apart(px[i], colour, 0.45) < 0.062;
    const done = new Set<number>();
    for (const start of used) {
      if (done.has(start) || !like(start)) continue;
      const patch: number[] = [],
        stack = [start];
      done.add(start);
      while (stack.length) {
        const i = stack.pop()!,
          x = i % w;
        patch.push(i);
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
          if (j >= 0 && j < w * h && !done.has(j) && like(j)) {
            done.add(j);
            stack.push(j);
          }
      }
      if (patch.length < w * w * 0.008) continue;
      const f = judge(patch);
      if (f && f.score > top) {
        top = f.score;
        best = { colour, like, members: patch, left: f.left, right: f.right, top: f.top, brow: f.top };
      }
    }

    function judge(patch: number[]): { score: number; left: number; right: number; top: number } | null {
      const rows = new Map<number, number[]>();
      for (const i of patch) {
        const y = (i / w) | 0;
        rows.set(y, [...(rows.get(y) ?? []), i % w]);
      }
      const ys = [...rows.keys()].sort((a, b) => a - b).filter((y) => rows.get(y)!.length >= w * 0.05);
      if (ys.length < 4) return null;
      const spans = ys.slice(0, Math.max(6, Math.round(w * 0.28))).map((y) => [middle(rows.get(y)!, 0.04), middle(rows.get(y)!, 0.96)]);
      const l = middle(spans.map((v) => v[0]), 0.25),
        r = middle(spans.map((v) => v[1]), 0.75),
        wide = r - l;
      if (wide < w * 0.08) return null;
      let over = 0,
        all = 0;
      for (let y = Math.max(0, Math.round(ys[0] - wide * 0.4)); y < ys[0]; y++)
        for (let x = l; x <= r; x++, all++) if (map[y * w + x] !== 1 && apart(px[y * w + x], colour, 0.7) > 0.07) over++;
      let dark = 0,
        inside = 0;
      for (let y = ys[0]; y < Math.min(h, ys[0] + wide); y++)
        for (let x = Math.round(l + wide * 0.15); x <= r - wide * 0.15; x++, inside++) if (px[y * w + x][0] < colour[0] - 0.2) dark++;
      const share = dark / Math.max(1, inside);
      const score =
        (all ? over / all : 0) * 1.2 +
        Math.min(share / 0.1, 1, Math.max(0, (0.75 - share) / 0.2)) * 0.8 +
        (1 - Math.abs((l + r) / 2 / w - 0.5) * 2.5) * 0.6 +
        Math.min(patch.length / (w * w * 0.035), 1) * 0.6 +
        (colour[0] > 0.7 ? 0.35 : 0) -
        Math.max(0, ys[0] / h - 0.38) * 5 -
        (wide > w * 0.62 ? 0.6 : 0);
      return { score, left: l, right: r, top: ys[0] };
    }
  }
  return best && inLight(best);

  /** Half a face in the shade: the lit half is the colour of the skin, and is not hair. Blond hair over brown skin is yellower than that. */
  function inLight(f: Face): Face {
    if (f.colour[0] > 0.76) return f;
    const wide = f.right - f.left,
      hue = Math.atan2(f.colour[2], f.colour[1]),
      lit: number[] = [];
    for (let y = Math.max(0, Math.round(f.top - wide * 0.5)); y < Math.min(h, f.top + wide); y++)
      for (let x = Math.round(f.left); x <= f.right; x++) {
        const p = px[y * w + x];
        if (map[y * w + x] !== 1 && p[0] > 0.8 && isSkinTone(p) && chroma(p) > 0.02 && Math.abs(Math.atan2(p[2], p[1]) - hue) < 0.3) lit.push(y * w + x);
      }
    const c = lit.length > f.members.length * 0.2 ? mainColour(lit.map((i) => px[i]), 0.5) : null;
    if (!c) return f;
    const like = (i: number): boolean => f.like(i) || (map[i] !== 1 && isSkinTone(px[i]) && apart(px[i], c.colour, 0.45) < 0.062);
    return { ...f, colour: c.colour, like, members: [...f.members, ...lit.filter(like)], top: Math.min(f.top, middle(lit.map((i) => (i / w) | 0), 0.05)) };
  }
}

export interface PortraitParts {
  seen: Seen;
  /** 0 unknown, 1 background, 2 skin, 3 hair, 4 clothes; for looking at what was recognised. */
  map: Uint8Array;
  width: number;
  height: number;
  /** A face was found. */
  face: boolean;
}

/** `full`: the same picture as it came, for the eyes and the mouth, which are a dot or two in the small one. */
export function readPortrait(pic: Picture, full = pic): PortraitParts {
  const { width: w, height: h } = pic,
    N = w * h,
    map = new Uint8Array(N);
  const px: Lab[] = Array.from({ length: N }, (_, i) => labOf(pic.data[i * 4], pic.data[i * 4 + 1], pic.data[i * 4 + 2]));
  const at = (x: number, y: number): number => y * w + x;
  const flood = (from: number[], mark: number, ok: (i: number, prev: number) => boolean): void => {
    const stack = from.filter((i) => !map[i]);
    for (const i of stack) map[i] = mark;
    while (stack.length) {
      const i = stack.pop()!,
        x = i % w,
        y = (i / w) | 0;
      for (const [a, b] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        if (x + a < 0 || y + b < 0 || x + a >= w || y + b >= h) continue;
        const j = at(x + a, y + b);
        if (map[j] || !ok(j, i)) continue;
        map[j] = mark;
        stack.push(j);
      }
    }
  };

  // Background: see-through, or reached from the top and the upper sides without a hard step.
  const rim: number[] = [];
  for (let i = 0; i < N; i++) if (pic.data[i * 4 + 3] < 128) map[i] = 1;
  const clear = map.some((v) => v === 1);
  if (!clear) {
    for (let x = 0; x < w; x++) if (x < w * 0.22 || x > w * 0.78) rim.push(at(x, 0));
    for (let y = 0; y < h * 0.45; y++) rim.push(at(0, y), at(w - 1, y));
    const start = mainColour(rim.map((i) => px[i]));
    const edge = rim.filter((i) => start && apart(px[i], start.colour, 0.5) < 0.09);
    const mean = start?.colour ?? px[0];
    flood(edge, 1, (j, i) => apart(px[j], px[i], 1) < 0.028 && apart(px[j], mean, 0.5) < 0.14);
  }

  const seen: Seen = {};
  const face = findFace(px, map, w, h);
  if (!face) {
    // no face to go by: one colour for the whole figure
    const body = mainColour(px.filter((_, i) => map[i] !== 1 && i % w > w * 0.2 && i % w < w * 0.8), 0.25);
    if (body) seen.topColor = hexOf(body.colour);
    seen.faceless = true;
    return { seen, map, width: w, height: h, face: false };
  }
  const { left, right, top, like } = face,
    skin = face.colour,
    wide = Math.max(8, right - left),
    chin = Math.min(h - 1, Math.round(top + wide * 1.05)),
    mid = (left + right) / 2;
  seen.skin = hexOf(skin);
  flood(face.members, 2, like);

  // Hair: what is over the forehead, then everything of that colour that hangs together with it.
  const crown: number[] = [];
  for (let y = Math.max(0, Math.round(top - wide * 0.75)); y < top + wide * 0.12; y++)
    for (let x = Math.round(left); x <= right; x++) if (y >= 0 && !map[at(x, y)]) crown.push(at(x, y));
  const hair = crown.length > wide ? mainColour(crown.map((i) => px[i]), 0.3) : null;
  const isHair = hair && ((j: number): boolean => apart(px[j], hair.colour, 0.28) < 0.06 && Math.abs(px[j][0] - hair.colour[0]) < 0.34);
  if (hair && isHair && hair.share > 0.3) {
    seen.hairColor = hexOf(hairOf(hair.colour));
    flood(crown.filter(isHair), 3, (j) => isHair(j));
    // Where it ends, on either side of the neck and in front of the shoulders. The thick strands count, not single hairs.
    const beside = (y0: number, y1: number): number => {
      let n = 0,
        all = 0;
      for (let y = Math.round(y0); y < Math.min(h, y1); y++)
        for (let x = Math.max(0, Math.round(mid - wide * 0.95)); x <= Math.min(w - 1, mid + wide * 0.95); x++) {
          all++;
          const i = at(x, y);
          if (map[i] === 3 || (!map[i] && isHair(i))) n++;
        }
      return all ? n / all : 0;
    };
    const jaw = beside(chin - wide * 0.3, chin),
      chest = beside(chin + wide * 0.25, chin + wide * 0.8);
    seen.hairLength = chest > 0.14 ? 'long' : jaw > 0.2 ? 'chin' : 'short';
    // Points standing out all round: how much the outline over the head goes up and down, apart from its curve.
    const line: number[] = [];
    for (let x = Math.round(left - wide * 0.2); x <= right + wide * 0.2; x++) {
      let y = 0;
      while (y < h && !(x >= 0 && x < w && map[at(x, y)] === 3)) y++;
      if (y > 0 && y < top + wide * 0.4) line.push(y);
    }
    let steps = 0;
    for (let k = 2; k < line.length - 2; k++) steps += Math.abs(line[k] - (line[k - 2] + line[k - 1] + line[k + 1] + line[k + 2]) / 4);
    if (line.length > wide * 0.6) seen.spiky = steps / line.length > SPIKY;
  } else if (crown.length <= wide) seen.hairLength = 'none';

  // Clothes: the lower part of the picture that is nothing of the above.
  const lower: number[] = [];
  for (let y = Math.min(h - 6, Math.round(chin + wide * 0.35)); y < h; y++) for (let x = Math.round(w * 0.1); x < w * 0.9; x++) {
    const i = at(x, y);
    if (!map[i] && !like(i) && !(isHair && isHair(i) && seen.hairLength === 'long')) lower.push(i);
  }
  // Skin and hair in deep shadow are still skin and hair, not a brown shirt.
  const isCloth = (p: Lab): boolean => !(isSkinTone(p) && apart(p, skin, 0.12) < 0.05) && !(hair && seen.hairLength === 'long' && chroma(hair.colour) > 0.05 && apart(p, hair.colour, 0.1) < 0.055);
  const seenCloth = lower.filter((i) => isCloth(px[i])),
    cloth = seenCloth.length > w * 0.9 ? mainColour(seenCloth.map((i) => px[i]), 0.6) : null;
  if (cloth) {
    seen.topColor = hexOf(neutral(cloth.colour));
    seenCloth.forEach((i, k) => {
      if (cloth.members[k]) map[i] = 4;
    });
    const rest = seenCloth.filter((_, k) => !cloth.members[k]),
      second = mainColour(rest.map((i) => px[i]), 0.6);
    if (second && second.share * rest.length > seenCloth.length * 0.13 && apart(second.colour, cloth.colour, 0.6) > 0.1) seen.topColor2 = hexOf(neutral(second.colour));
  } else if (hair && isHair && seen.hairLength === 'long') {
    // Long hair over clothes of the same colour: the middle of the last rows cannot all be hair.
    let n = 0,
      all = 0;
    for (let y = Math.round(h * 0.86); y < h; y++) for (let x = Math.round(w * 0.36); x < w * 0.64; x++, all++) if (isHair(at(x, y))) n++;
    if (n > all * 0.4) seen.topColor = hexOf(hairOf(hair.colour));
  }

  const near = shrink(full, EYES_W),
    k = near.width / w,
    iris = (kind: Kind): string | null => irisIn(near, left * k, right * k, face.brow * k, kind),
    eye = (foreign: boolean): string | null => {
      const c = eyesIn(near, left / w, right / w, face.brow / w, skin, hair?.colour ?? null, foreign);
      return c && hexOf(c);
    };
  // Shade in a pale face passes for brown eyes, so any other colour is looked for first.
  const eyeColor = iris('red') ?? eye(true) ?? iris('grey') ?? eye(false);
  if (eyeColor) seen.eyeColor = eyeColor;
  const by = full.width / w,
    mouth = mouthIn(full, { left: left * by, right: right * by, brow: face.brow * by }, skin[0]);
  if (mouth?.kind) seen.mouth = mouth.kind;
  return { seen, map, width: w, height: h, face: true };
}

const EYES_W = 288;

/**
 * The colour both eyes share: what is in the band of the eyes and is neither skin nor hair nor the red of lips and cheeks. One eye is
 * enough when its colour cannot be anything else of a face. `foreign`: only colours that are nothing like the skin.
 */
function eyesIn(pic: Picture, left: number, right: number, top: number, skin: Lab, hair: Lab | null, foreign: boolean): Lab | null {
  const w = pic.width,
    wide = (right - left) * w,
    mid = ((left + right) / 2) * w;
  const hue = (p: Lab): number => (Math.atan2(p[2], p[1]) * 180) / Math.PI,
    likeSkin = (p: Lab): boolean => Math.abs(((hue(p) - hue(skin) + 540) % 360) - 180) < 45,
    // Cheeks, lids and shade are skin too; brown eyes are darker than that, amber ones stronger.
    blush = (p: Lab): boolean => likeSkin(p) && p[0] > 0.55 && chroma(p) < 0.125;
  const side = (x0: number, x1: number): { colour: Lab; n: number } | null => {
    const iris: Lab[] = [];
    for (let y = Math.round(top * w + wide * 0.15); y < Math.min(pic.height, top * w + wide * 0.75); y++)
      for (let x = Math.round(x0); x < x1; x++) {
        const i = (y * w + x) * 4,
          p = labOf(pic.data[i], pic.data[i + 1], pic.data[i + 2]);
        if (p[0] < 0.3 || p[0] > 0.88 || chroma(p) < 0.04 || blush(p) || (foreign && likeSkin(p))) continue;
        if (apart(p, skin, 0.12) > 0.05 && (!hair || apart(p, hair, 0.2) > 0.05)) iris.push(p);
      }
    const c = iris.length > 6 ? mainColour(iris, 0.15) : null;
    return c && { colour: c.colour, n: c.share * iris.length };
  };
  const a = side(left * w + wide * 0.05, mid - wide * 0.05),
    b = side(mid + wide * 0.05, right * w - wide * 0.05),
    best = a && (!b || a.n > b.n) ? a : b;
  if (!best) return null;
  if (a && b && apart(a.colour, b.colour, 0.1) < 0.06) return best.colour;
  // Hair or a patch over the other one.
  return best.n > 9 && (foreign || chroma(best.colour) > 0.125) ? best.colour : null;
}
