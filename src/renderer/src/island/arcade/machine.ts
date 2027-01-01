/**
 * The Arcade page (T904): one big machine, drawn in code at any size, for 2 to 10 games. The only pictures are the games' own.
 *
 *   const m = layout(width, height, n)          // of the page under its bar, in CSS pixels: m.w x m.h dots, each m.k CSS pixels big
 *   const still = paint(m, pictures, chosen)    // the whole machine, up to a few tenths of a second: worker.ts does it once per game
 *   button(m, still, i, small, state)           // one button again, when the mouse comes or goes
 *   glow(m, still, to, step, chosen, calm)      // `still` with the moving lights of this step
 *
 * m.screen, m.buttons[i], m.play: where the real buttons and texts lie on top, in CSS pixels.
 */
export interface Rect { x: number; y: number; w: number; h: number }
/** `d`: RGBA bytes. `mid`: which part of the picture a low button shows, 0 is the top. */
export interface Picture { w: number; h: number; d: Uint8ClampedArray; mid?: number }
export type ButtonState = 'up' | 'over' | 'chosen';
export type Dots = Uint8ClampedArray<ArrayBuffer>;
type Rgb = readonly number[];

const hex = (s: string): Rgb => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const ramp = (...c: string[]): Rgb[] => c.map(hex);
const ORCHID = ramp('#4a2f66', '#65407f', '#84519c', '#a269b6', '#bd87cb', '#d8abdf', '#ecd0ee');
const NAVY = ramp('#141336', '#1d1c48', '#28285e', '#343573', '#44478a', '#565ca2');
const PLUM = ramp('#2a1b3f', '#372450', '#472f63', '#593c77', '#6d4b8c', '#8461a3');
const CORAL = ramp('#7c2a3b', '#a83c48', '#d05a58', '#ec8472', '#fbb79b');
const LAMP = ramp('#c9782a', '#eba93a', '#f8cf62', '#fde59a', '#fff4cf', '#fffdf2');
const YELLOW = ramp('#8a6512', '#c4951c', '#e6b924', '#f5cf2e', '#ffe36a', '#fff4b8');
const ROOM = ramp('#120f2a', '#1a1538', '#241c48', '#302657', '#3e3167');
const WOOD = ramp('#2b1a2c', '#3d2436', '#553241', '#70444c', '#8c5a59', '#a97468');
const STEEL = [[104, 96, 140], [214, 205, 232], [244, 240, 250], [170, 160, 198], [98, 88, 132]];
const DARK = hex('#0d0c22'), LINE = hex('#17112c'), BALL_EDGE = hex('#5f1f33'), BALL_SHINE = hex('#ffe9dc');
const LIT_SIDE = hex('#5f97de'), LIT_TOP = hex('#cfe6ff'), LIT = hex('#86beff'), PLAY_LIGHT = hex('#ffd34a'), WHITE = [255, 255, 255];
/** Light to dark across the front edge of the two sides, from the inside out. */
const SIDE_LIGHT = [0.3, 0.66, 0.86, 0.78, 0.66, 0.62, 0.58, 0.54, 0.48, 0.4, 0.3, 0.2, 0.14];
/** The front edge of the desk, from the top down. */
const LIP_LIGHT = [1, 0.86, 0.72, 0.6, 0.5, 0.36, 0.2];
const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => v / 16 - 0.47);

const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (v: number): number => { const t = clamp(v); return t * t * (3 - 2 * t); };
const hash = (x: number, y: number, s: number): number => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
function noise(x: number, y: number, s: number): number {
  const X = Math.floor(x), Y = Math.floor(y), u = ease(x - X), v = ease(y - Y);
  return mix(mix(hash(X, Y, s), hash(X + 1, Y, s), u), mix(hash(X, Y + 1, s), hash(X + 1, Y + 1, s), u), v);
}
/** 0..1 to a colour of a ramp in clear steps; `d`: how much checker pattern between them. */
const pick = (r: readonly Rgb[], t: number, x: number, y: number, d = 0.5): Rgb => r[clamp(Math.round(t * (r.length - 1) + B4[(y & 3) * 4 + (x & 3)] * d), 0, r.length - 1)];
const grow = (q: Rect, a: number): Rect => ({ x: q.x - a, y: q.y - a, w: q.w + 2 * a, h: q.h + 2 * a });
/** Is the dot in the rectangle with corners of radius r? */
function round(x: number, y: number, q: Rect, r: number): boolean {
  const dx = Math.max(q.x + r - x - 0.5, x + 0.5 - (q.x + q.w - r), 0), dy = Math.max(q.y + r - y - 0.5, y + 0.5 - (q.y + q.h - r), 0);
  return Math.hypot(dx, dy) <= r;
}

export const STEPS = 40, PER_SECOND = 8;

export interface Machine {
  /** CSS pixels per dot. */
  k: number;
  w: number;
  h: number;
  screen: Rect;
  buttons: Rect[];
  play: Rect;
  /** The same places in dots, and what the drawing needs besides. */
  art: { screen: Rect; buttons: Rect[]; play: Rect; stick: { x: number; y: number; r: number } };
  half: number;
  sign: { y0: number; y1: number };
  deck: { y0: number; y1: number };
  glass: { y0: number; y1: number };
  /** Half the width of the machine at this height. */
  out: (y: number) => number;
}

/** How wide the front edge of the two sides is. */
const RAIL = 12;

export function layout(cssW: number, cssH: number, n: number): Machine {
  const k = Math.max(1, Math.min(Math.floor(cssW / 440), Math.round(cssH / 275))), w = Math.ceil(cssW / k), h = Math.ceil(cssH / k), cx = w / 2;
  const two = n > 5, half = Math.min(w / 2 - 20, h * 1.02);
  const sign = { y0: 8, y1: two ? 36 : 42 }, foot = h - 21;
  const deck = { y0: foot - (two ? 92 : 74), y1: foot }, glass = { y0: sign.y1 + 9, y1: deck.y0 - 6 };
  // The front edge of the side runs out at the sign, back at the screen, far out at the buttons.
  const near = (y: number): number => mix(mix(1, 0.962, ease((y - sign.y1 - 1) / 16)), 1.035, ease((y - deck.y0 + 22) / 44));
  const out = (y: number): number => half * (y > foot + 6 ? 0.975 : near(y));
  const sx = Math.round(cx - half * 0.955 + RAIL + 11), screen = { x: sx, y: glass.y0 + 4, w: Math.round((cx - sx) * 2), h: glass.y1 - glass.y0 - 8 };
  // One row to five games, then two; the stick left and Play right are as high as all of them together.
  const inner = half * 0.95 - RAIL - 4, left = cx - inner, right = cx + inner, rows = two ? 2 : 1, cols = Math.ceil(n / rows), gap = 7;
  const y0 = deck.y0 + (two ? 12 : 15), y1 = deck.y1 - (two ? 10 : 12), stickW = clamp(inner * 0.24, 44, 60), playW = clamp(inner * 0.3, 54, 76);
  const gx0 = left + stickW + 6, gx1 = right - playW - gap - 6, mid = (gx0 + gx1) / 2;
  const bw = Math.min(Math.floor((gx1 - gx0 + gap) / cols) - gap, 66), bh = Math.floor((y1 - y0 - (rows - 1) * (gap + 2)) / rows);
  const buttons = Array.from({ length: n }, (_, i): Rect => {
    const r = Math.floor(i / cols), wide = r ? n - cols : cols;
    return { x: Math.round(mid - (wide * (bw + gap) - gap) / 2) + (i % cols) * (bw + gap), y: y0 + r * (bh + gap + 2), w: bw, h: bh };
  });
  const play = { x: Math.round(right - playW - 2), y: y0 + (two ? 13 : 0), w: Math.round(playW), h: y1 - y0 - (two ? 26 : 0) };
  const stick = { x: Math.round(left + stickW / 2) + 2, y: y1 - 13, r: 12 };
  const css = (q: Rect): Rect => ({ x: q.x * k, y: q.y * k, w: q.w * k, h: q.h * k });
  return { k, w, h, half, sign, deck, glass, out, art: { screen, buttons, play, stick }, screen: css(screen), buttons: buttons.map(css), play: css(play) };
}

/** A picture made just big enough to cover w x h, each dot the middle of what it stands for. Small ones stay as they are. */
export function cover(t: Picture, w: number, h: number): Picture {
  const f = Math.min(t.w / w, t.h / h);
  if (f < 1.35) return t;
  const W = Math.floor(t.w / f), H = Math.floor(t.h / f), d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++) {
    let v = 0, n = 0;
    for (let b = Math.floor(y * f); b < (y + 1) * f && b < t.h; b++) for (let a = Math.floor(x * f); a < (x + 1) * f && a < t.w; a++) { v += t.d[(b * t.w + a) * 4 + c]; n++; }
    d[(y * W + x) * 4 + c] = v / n;
  }
  return { ...t, w: W, h: H, d };
}

/** Ways to put dots into a drawing of w x h. */
function brush(px: Uint8ClampedArray, w: number, h: number) {
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? -1 : (y * w + x) * 4);
  const set = (X: number, Y: number, c: Rgb, a = 1): void => {
    const o = at(X | 0, Y | 0);
    if (o >= 0) for (let i = 0; i < 3; i++) px[o + i] = a === 1 ? c[i] : mix(px[o + i], c[i], a);
  };
  const dim = (X: number, Y: number, f: number): void => {
    const o = at(X | 0, Y | 0);
    if (o >= 0) for (let i = 0; i < 3; i++) px[o + i] *= f;
  };
  const area = (x0: number, y0: number, x1: number, y1: number, f: (x: number, y: number) => Rgb | null): void => {
    for (let y = Math.max(0, Math.round(y0)); y < Math.min(h, Math.round(y1)); y++) for (let x = Math.max(0, Math.round(x0)); x < Math.min(w, Math.round(x1)); x++) { const c = f(x, y); if (c) set(x, y, c); }
  };
  return { set, dim, area };
}

/** A collar in the desk and a thick cap that is down when `on`. `face`: its top, `side`: its front. */
function cap(p: ReturnType<typeof brush>, q: Rect, on: boolean, face: (x: number, y: number, w: number, h: number) => Rgb, side: (y: number) => Rgb): void {
  const down = on ? 2 : 0, O = grow(q, 3), top = { x: q.x, y: q.y + down, w: q.w, h: q.h - 4 };
  p.area(O.x, O.y, O.x + O.w, O.y + O.h, (x, y) => (!round(x, y, O, 4) ? null : round(x, y, grow(q, 1), 3) ? DARK : y < q.y ? PLUM[0] : y > q.y + q.h ? PLUM[5] : NAVY[1]));
  p.area(q.x, q.y + down, q.x + q.w, q.y + q.h, (x, y) => {
    if (round(x, y, top, 2)) return face(x - top.x, y - top.y, top.w, top.h);
    return round(x, y, { x: q.x, y: q.y + down + 3, w: q.w, h: q.h - down - 3 }, 2) ? side(y) : null;
  });
}

/** One game's button with its picture under clear plastic. `t`: the small picture. */
export function button(m: Machine, px: Uint8ClampedArray, i: number, t0: Picture, state: ButtonState): void {
  const p = brush(px, m.w, m.h), q = m.art.buttons[i], on = state === 'chosen', H = q.h - 4, t = cover(t0, q.w, H);
  const sx = Math.floor((t.w - q.w) / 2), sy = clamp(Math.floor((t.h - H) * (t.mid ?? 0.4)), 0, t.h), f = on ? 1.1 : state === 'over' ? 0.98 : 0.84;
  cap(p, q, on, (x, y, w, h) => {
    const o = (clamp(y + sy, 0, t.h - 1) * t.w + clamp(x + sx, 0, t.w - 1)) * 4;
    const plastic = y < h * 0.3 && x + y * 0.6 > w * 0.62 && x + y * 0.6 < w * 0.8 ? 0.1 : 0, shine = (y === 0 ? 0.5 : y === 1 ? 0.2 : (x === 0 ? 0.22 : 0) + plastic) * (on ? 1 : 0.7);
    const edge = Math.min(x, w - 1 - x, h - 1 - y) === 0 && y > 1 ? 0.8 : 1;
    return [f - (on ? 0 : 0.05), f - (on ? 0 : 0.05), f + (on ? 0 : 0.08)].map((g, c) => { const v = t.d[o + c] * g; return (v + (255 - v) * shine) * edge; });
  }, () => (on ? LIT_SIDE : NAVY[3]));
  if (!on) return;
  // Lit: a blue edge. Its light on the desk is in glow().
  const C = { x: q.x, y: q.y + 2, w: q.w, h: H };
  p.area(C.x, C.y, C.x + C.w, C.y + C.h, (x, y) => (round(x, y, C, 2) && !round(x, y, grow(C, -2), 1) ? (y < C.y + 2 ? LIT_TOP : LIT) : null));
}

/** `pictures[i]`: each game's, big enough for the screen; what is too much is cut off around it. `small`: the ones on the buttons. */
export function paint(m: Machine, pictures: readonly Picture[], chosen: number, small: readonly Picture[]): Dots {
  const { w, h, half, sign, deck, glass, out } = m, { screen: S, buttons, play, stick } = m.art, cx = w / 2, foot = deck.y1;
  const px = new Uint8ClampedArray(w * h * 4).fill(255), p = brush(px, w, h), { set, dim, area } = p;

  // ---- the room behind it: a dark wall that the sign and the screen light up
  const floor = foot + 12;
  area(0, 0, w, h, (x, y) => {
    const d = Math.abs(x + 0.5 - cx) - half, lit = Math.exp(-Math.max(0, d) / 26) * (0.65 + 0.35 * Math.exp(-(((y - 40) / 60) ** 2)));
    if (y < floor) return pick(ROOM, 0.08 + lit * 0.72 + (Math.floor((x - cx + 4000) / 13) % 2) * 0.05 + (noise(x / 9, y / 7, 3) - 0.5) * 0.1, x, y, 0.7);
    if (y < floor + 2) return WOOD[5];
    return pick(WOOD, 0.2 + lit * 0.4 + (noise(x / 30, y * 0.9, 5) - 0.5) * 0.55 - (y - floor) * 0.012, x, y, 0.35);
  });
  // Its shadow on the counter.
  for (let y = floor; y < Math.min(h, floor + 6); y++) for (let x = 0; x < w; x++) if (Math.abs(x + 0.5 - cx) - half - 5 < 0) dim(x, y, 0.5);

  // ---- body: what shows between the parts
  area(0, sign.y0 + 1, w, foot + 13, (x, y) => (Math.abs(x + 0.5 - cx) < out(y) - 3 ? pick(NAVY, 0.22 + (noise(x / 20, y / 12, 2) - 0.5) * 0.2, x, y) : null));

  // ---- inner sides of the recess: they run back to the screen, darker with depth, lit by it at the end
  const pic = pictures[chosen], sum = [0, 0, 0];
  for (let i = 0; i < pic.d.length; i += 64) for (let c = 0; c < 3; c++) sum[c] += pic.d[i + c];
  const most = Math.max(...sum), light = sum.map((v) => mix(0.55, 1.25, v / most)), lit = (c: Rgb, t: number): Rgb => c.map((q, i) => q * mix(1, light[i], t));
  const F = { x: S.x - 5, y: S.y - 4, w: S.w + 10, h: S.h + 8 };
  area(0, sign.y1, w, deck.y0 + 2, (x, y) => {
    const u = Math.abs(x + 0.5 - cx), a = out(y) - RAIL, b = S.w / 2 + 5;
    if (u > a || u < b) return null;
    const t = (a - u) / (a - b), v = (y - glass.y0) / (glass.y1 - glass.y0);
    return lit(pick(PLUM, 0.62 - t * 0.42 + 0.35 * ease((t - 0.45) * 2) * (0.4 + 0.6 * v) - 0.35 * (1 - ease((y - sign.y1) / 20)), x, y, 0.6), ease(t));
  });
  // ---- hood under the sign
  area(F.x, sign.y1, F.x + F.w, F.y, (x, y) => pick(NAVY, 0.1 + ((y - sign.y1) / (F.y - sign.y1)) * 0.25, x, y));

  // ---- the screen
  area(F.x, F.y, F.x + F.w, F.y + F.h, (x, y) => {
    if (!round(x, y, F, 4)) return pick(PLUM, 0.16, x, y);
    if (round(x, y, S, 3)) return null;
    if (y >= S.y + S.h) return y === F.y + F.h - 1 ? NAVY[4] : NAVY[2];
    return y < S.y ? DARK : NAVY[1];
  });
  const ox = Math.floor((pic.w - S.w) / 2), oy = Math.floor((pic.h - S.h) / 2);
  area(S.x, S.y, S.x + S.w, S.y + S.h, (X, Y) => {
    if (!round(X, Y, S, 3)) return DARK;
    const x = X - S.x, y = Y - S.y, o = (clamp(y + oy, 0, pic.h - 1) * pic.w + clamp(x + ox, 0, pic.w - 1)) * 4;
    // The hood's shadow, and the glass turning away at its edge.
    const f = 1 - 0.42 * (1 - ease(y / 9)) - 0.2 * (1 - ease(Math.min(x, S.w - 1 - x) / 5)) - 0.12 * (1 - ease(Math.min(y, S.h - 1 - y) / 4));
    const g = x + y * 0.55 - S.w * 0.2, band = ((g > 0 && g < 26) || (g > 34 && g < 41)) && y < S.h * 0.72, a = band ? 0.085 * (1 - (y / (S.h * 0.72)) ** 2) : 0;
    return [0, 1, 2].map((c) => { const v = pic.d[o + c] * f; return v + (255 - v) * a; });
  });
  for (let x = S.x + 4; x < S.x + S.w - 4; x++) set(x, S.y + S.h - 1, WHITE, 0.14);

  // ---- the desk: it comes towards you, lit by the screen at the back
  const edge = (y: number): number => out(y) - RAIL + 1, D0 = deck.y0, D1 = deck.y1;
  area(0, D0, w, D1, (x, y) => {
    const u = Math.abs(x + 0.5 - cx), v = (y - D0) / (D1 - D0);
    if (u > edge(y)) return null;
    if (y < D0 + 2) return lit(pick(ORCHID, y === D0 ? 0.55 : 0.18, x, y, 0), 0.7);
    const from = Math.exp(-v * 5) * (1 - 0.35 * (u / edge(y)) ** 2);
    return lit(pick(PLUM, 0.34 + 0.3 * v + (noise(x / 34, y / 10, 4) - 0.5) * 0.16 + from * 0.34, x, y, 0.75), from * 0.9);
  });
  // An inlaid line that follows its shape, and a screw in every corner.
  for (const s of [-1, 1]) for (let y = D0 + 5; y < D1 - 4; y++) set(cx + s * (edge(y) - 5) - (s < 0 ? 1 : 0), y, CORAL[y < D0 + 14 ? 1 : 2]);
  for (const [y, c] of [[D0 + 5, 1], [D1 - 5, 2]]) for (let x = cx - edge(y) + 5; x < cx + edge(y) - 5; x++) set(x, y, CORAL[c]);
  for (const s of [-1, 1]) for (const y of [D0 + 10, D1 - 10]) {
    const X = Math.round(cx + s * (edge(y) - 11)) - 1;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if ((a + b) % 2 || (a === 1 && b === 1)) set(X + a, y + b, a + b < 2 ? PLUM[5] : a === 1 && b === 1 ? PLUM[0] : PLUM[2]);
  }
  // ---- front edge of the desk and what is under it
  area(0, D1, w, D1 + 7, (x, y) => (Math.abs(x + 0.5 - cx) < out(y) ? pick(ORCHID, LIP_LIGHT[y - D1] + (noise(x / 16, 1, 6) - 0.5) * 0.12, x, y, 0.35) : null));
  area(0, D1 + 7, w, D1 + 12, (x, y) => (Math.abs(x + 0.5 - cx) < out(D1 + 8) ? pick(NAVY, 0.28 - (y - D1 - 7) * 0.07, x, y, 0.4) : null));
  for (const s of [-1, 1]) area(cx + s * half * 0.84 - 11, D1 + 12, cx + s * half * 0.84 + 11, D1 + 15, (_, y) => (y === D1 + 12 ? NAVY[2] : DARK));

  // ---- the two sides: their front edge is what gives the machine its shape
  const y0 = sign.y0 - 5;
  for (let y = y0; y < D1 + 9; y++) {
    const o = out(Math.min(y, D1 + 6)), slope = out(y + 3) - out(y - 3);
    for (const s of [-1, 1]) {
      for (let i = 0; i < RAIL; i++) {
        if (y - y0 < 4 && i > RAIL - 5 + (y - y0)) continue; // the round corner at the top
        const x = Math.floor(cx + s * (o - RAIL + i + 0.5)), body = SIDE_LIGHT[Math.round((i / (RAIL - 1)) * 12)];
        const more = 0.12 * Math.exp(-(((y - (sign.y0 + sign.y1) / 2) / 26) ** 2)) + clamp(slope * 0.05, -0.2, 0.16) + (y < y0 + 2 ? 0.3 : 0) + (noise(x / 5, y / 26, 8) - 0.5) * 0.12 - (y > D1 + 5 ? 0.3 : 0) + (s < 0 ? 0.05 : -0.03);
        set(x, y, i === 0 ? ORCHID[0] : pick(ORCHID, body + more, x, y, 0.45));
      }
      if (y - y0 >= 4) set(cx + s * (o + 0.5), y, LINE);
    }
  }
  area(cx - half + 4, sign.y0 - 4, cx + half - 4, sign.y0, (x, y) => pick(NAVY, y === sign.y0 - 4 ? 1 : 0.62, x, y, 0.3));

  // ---- the sign: a lit glass with rays round the star, in a coral frame
  const { x0: sx0, x1: sx1, y: sy } = signOf(m), sr = (sign.y1 - sign.y0) / 2 - 5;
  area(sx0, sign.y0, sx1, sign.y1, (x, y) => {
    const e = Math.min(y - sign.y0, sign.y1 - 1 - y, x - sx0, sx1 - 1 - x);
    if (e < 5) return e === 4 ? CORAL[0] : e === 0 ? CORAL[y === sign.y0 ? 4 : 1] : CORAL[y < sy ? 3 : 2];
    const dx = x + 0.5 - cx, dy = y + 0.5 - sy, ray = Math.floor((Math.atan2(dy * 2.6, dx) / Math.PI) * 14 + 100.5) % 2;
    return pick(LAMP, 0.9 - (Math.abs(dx) / ((sx1 - sx0) / 2)) * 0.34 - (Math.abs(dy) / sr) * 0.1 - (ray ? 0.15 : 0), x, y, 0.35);
  });
  const star = (X: number, Y: number, r: number, thin: number, f: (x: number, y: number) => Rgb): void => {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if ((Math.abs(x) / r) ** thin + (Math.abs(y) / r) ** thin <= 1) set(X + x, Y + y, f(x, y));
  };
  const R = Math.round(sr * 0.98), mid = Math.floor(cx);
  star(mid, sy, R + 3, 0.62, () => LAMP[5]);
  star(mid, sy, R + 1, 0.6, (x, y) => NAVY[x < 0 === y < 0 ? (x < 0 ? 5 : 2) : (Math.abs(x) > Math.abs(y) ? y : x) < 0 ? 4 : 3]);
  for (const [f, r, dy] of [[0.27, 5, -4], [0.55, 7, 0], [0.82, 5, 3]]) for (const s of [-1, 1]) star(Math.floor(cx + (s * f * (sx1 - sx0)) / 2), sy + dy, r, 0.62, (x, y) => CORAL[x + y < 0 ? 3 : 2]);
  // Its light on the hood and its shadow on the recess.
  const at0 = bulbsOf(m)[0].x;
  for (let y = sign.y1 + 1; y < sign.y1 + 7; y++) for (let x = sx0; x < sx1; x++) set(x, y, LAMP[2], 0.34 * (1 - (y - sign.y1) / 7) * (0.7 + 0.3 * Math.cos(((x - at0) / BULB_EVERY) * 6.283)));

  // ---- the stick in its plate, leaning towards the chosen game
  const { x: X, y: Y, r } = stick, b = buttons[chosen], lean = clamp((b.x + b.w / 2 - cx) / (w * 0.3), -1, 1) * 5 + 2, tall = Math.min(34, Y - D0 + 2);
  for (let y = -10; y <= 14; y++) for (let x = -26; x <= 28; x++) if (Math.hypot((x - 1.5) / 23.5, (y - 2) / 10.5) <= 1) dim(X + x, Y + y, 0.74);
  for (let y = -10; y <= 11; y++) for (let x = -22; x <= 22; x++) {
    const d = Math.hypot(x / 21.5, y / 9.8), e = Math.hypot(x / 18, (y + 1) / 7.6);
    if (d > 1) continue;
    const t = e > 1 ? (y > 0 ? 0.55 : 0.85) : e > 0.86 ? (y < 0 ? 0.05 : 0.5) : 0.22 + (y < 0 ? 0 : 0.14);
    set(X + x, Y + y, d > 0.92 ? PLUM[y > 0 ? 0 : 5] : pick(NAVY, t, x + 40, y + 40, 0.5));
  }
  for (let i = 0; i <= tall; i++) for (let j = -2; j < 3; j++) set(X + Math.round(lean * (i / tall)) + j, Y - i, STEEL[j + 2]);
  for (let i = 0; i < 4; i++) for (let j = -5 + i; j < 6 - i; j++) set(X + j, Y - i, NAVY[i === 3 ? 4 : j < 0 ? 3 : 2]);
  const BX = X + Math.round(lean), BY = Y - tall;
  for (let y = -r - 1; y <= r + 1; y++) for (let x = -r - 1; x <= r + 1; x++) {
    const d = Math.hypot(x, y);
    if (d <= r + 0.7) set(BX + x, BY + y, d > r - 0.3 ? BALL_EDGE : pick(CORAL, 0.55 - ((x * 0.45 + y * 0.72) / r) * 0.62 - (d / r) ** 4 * 0.12, x + 40, y + 40, 0.45));
  }
  for (const [x, y] of [[-5, -7], [-4, -7], [-6, -6], [-5, -6], [-4, -6], [-6, -5], [-5, -5]]) set(BX + x, BY + y, BALL_SHINE);

  buttons.forEach((_, i) => button(m, px, i, small[i], i === chosen ? 'chosen' : 'up'));
  cap(p, play, false, (x, y, W, H) => (y === 0 ? YELLOW[5] : pick(YELLOW, (Math.min(x, W - 1 - x) === 0 ? 0.42 : 0.66) + (y < 3 ? 0.14 : 0) - ease((y - H * 0.55) / H) * 0.12, x, y, 0.3)), (y) => YELLOW[y > play.y + play.h - 2 ? 0 : 1]);
  return px;
}

/** The glass sign: from x0 to x1, y its middle. */
function signOf({ w, sign, out }: Machine): { x0: number; x1: number; y: number } {
  return { x0: Math.round(w / 2 - out(sign.y0) + RAIL), x1: Math.round(w / 2 + out(sign.y0) - RAIL), y: Math.round((sign.y0 + sign.y1) / 2) };
}
const BULB_EVERY = 14;
/** The bulbs in its frame. Every second one is on. */
function bulbsOf(m: Machine): { x: number; y: number; i: number }[] {
  const { x0, x1 } = signOf(m), count = Math.floor((x1 - x0 - 12) / BULB_EVERY / 2) * 2 + 1, at0 = Math.round(m.w / 2 - ((count - 1) / 2) * BULB_EVERY);
  return Array.from({ length: count }, (_, i) => [{ x: at0 + i * BULB_EVERY, y: m.sign.y0 + 1, i }, { x: at0 + i * BULB_EVERY, y: m.sign.y1 - 3, i: i + 1 }]).flat();
}

/** The lights of this step on top of the still picture. `calm`: reduced motion, everything on and nothing moving. */
export function glow(m: Machine, still: Dots, to: Dots, step: number, chosen: number, calm = false): void {
  to.set(still);
  const { w, h, deck, sign } = m, { set } = brush(to, w, h);
  const add = (X: number, Y: number, c: Rgb, a: number): void => {
    const x = X | 0, y = Y | 0;
    if (x < 0 || y < 0 || x >= w || y >= h || a <= 0) return;
    const o = (y * w + x) * 4;
    for (let i = 0; i < 3; i++) to[o + i] += (c[i] - to[o + i] * 0.35) * a;
  };
  const turn = Math.floor(step / 8);
  for (const b of bulbsOf(m)) {
    const on = calm || (b.i + turn) % 2 === 0;
    for (const [x, y] of [[0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2]]) set(b.x + x, b.y + y, LAMP[on ? (x + y < 1 ? 5 : 4) : x + y < 0 ? 2 : 1]);
    if (on) for (let y = -5; y < 7; y++) for (let x = -5; x < 7; x++) { const d = Math.hypot(x - 0.5, y - 0.5); if (d > 2.2) add(b.x + x, b.y + y, LAMP[3], 0.5 * Math.max(0, 1 - d / 6) ** 1.5); }
  }
  // The chosen button and Play throw light on the desk; Play breathes.
  const halo = (q: Rect, c: Rgb, reach: number, power: number): void => {
    for (let y = -reach; y < q.h + reach; y++) {
      if (q.y + y < deck.y0 + 2 || q.y + y >= deck.y1) continue;
      for (let x = -reach; x < q.w + reach; x++) {
        const dx = Math.max(-x, x - q.w + 1, 0), dy = Math.max(-y, y - q.h + 1, 0);
        if (dx + dy) add(q.x + x, q.y + y, c, Math.round(power * Math.max(0, 1 - Math.hypot(dx, dy * 1.15) / reach) ** 1.4 * 12) / 12);
      }
    }
  };
  halo(m.art.buttons[chosen], LIT, 15, 0.62);
  halo(m.art.play, PLAY_LIGHT, 14, calm ? 0.34 : 0.34 + 0.16 * Math.sin((step / STEPS) * 2 * Math.PI));
  // A glint runs over the sign's star once a round.
  if (!calm && step < 6) for (let y = sign.y0 + 5; y < sign.y1 - 5; y++) for (let i = 0; i < 3; i++) add(w / 2 - 18 + step * 7 - (y - sign.y0) * 0.6 + i, y, WHITE, 0.4);
}
