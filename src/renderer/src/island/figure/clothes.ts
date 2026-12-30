import type { Ctx, Put } from './types';
import { Layer, W, H } from './grid';
import { part, PARTS } from './parts';
import { mats } from './beings';
import { flow } from './flow';
const broad = (X: Ctx): boolean => X.spec.build === 'broad' || X.spec.build === 'stout';
const MT = { main: 'top', sec: 'top2', met: 'trim', gls: 'glass' },
  MC = { main: 'cape', sec: 'acc2', met: 'trim', gls: 'glass' };
/** What a painted garment needs from the drawn limbs. */
interface Garment {
  /** Sleeve length, and the material of the sleeve. */
  sl: string;
  slm?: string;
  /** Brings its own skirt, a long one (gown), a coat tail, wide sleeves; or is a whole body. */
  skirt?: number;
  gown?: number;
  tail?: number;
  wide?: number;
  body?: number;
}
const G: Record<string, Garment> = {
  apron: { sl: 'long', skirt: 1 },
  gown: { sl: 'long', skirt: 1, gown: 1 },
  hoodie: { sl: 'long', wide: 1 },
  blazer: { sl: 'long', skirt: 1 },
  peasant: { sl: 'puff', slm: 'top2', skirt: 1 },
  kimono: { sl: 'long', skirt: 1, wide: 1, gown: 1 },
  coat: { sl: 'long', tail: 1 },
  armor: { sl: 'plate', tail: 1 },
  jacket: { sl: 'long' },
  tunic: { sl: 'short' },
  suit: { sl: 'long' },
  android: { sl: 'long', body: 1 },
  boxbot: { sl: 'long', body: 1 },
  ...Object.fromEntries(['fox', 'dog', 'bear', 'rabbit', 'wolf', 'dragon', 'owl', 'frog', 'cat'].map((k) => [k, { sl: 'long', body: 1 }])),
};
// broad build: the body is one column wider on each side; the drawn detail in the middle stays
export function widen(l: Layer, X: Ctx): Layer {
  if (!broad(X)) return l;
  const c = new Layer();
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const m = l.get(x, y);
      if (m == null) continue;
      const t = l.tone(x, y);
      if (X.d === 's') {
        if (y < 23) c.set(x, y, m, t);
        else {
          if (x <= 14) c.set(x - 0, y, m, t);
          if (x >= 14) c.set(x + 1, y, m, t);
        }
        continue;
      }
      if (x <= 12) {
        c.set(x - 1, y, m, t);
        if (x === 12) c.set(12, y, m, t);
      } else if (x >= 19) {
        c.set(x + 1, y, m, t);
        if (x === 19) c.set(19, y, m, t);
      } else c.set(x, y, m, t);
    }
  if (X.spec.build === 'stout') return belly(c, X);
  return c;
}
// stout: the middle of the body swells by one more column
function belly(l: Layer, X: Ctx): Layer {
  const c = new Layer(),
    b = X.P.bob;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const m = l.get(x, y);
      if (m == null) continue;
      const t = l.tone(x, y),
        w = y - b >= 27 && y - b <= 34;
      if (!w) {
        c.set(x, y, m, t);
        continue;
      }
      if (X.d === 's') {
        if (x >= 17) {
          c.set(x + 1, y, m, t);
          if (x === 17) c.set(17, y, m, t);
        } else c.set(x, y, m, t);
        continue;
      }
      if (x <= 11) {
        c.set(x - 1, y, m, t);
        if (x === 11) c.set(11, y, m, t);
      } else if (x >= 20) {
        c.set(x + 1, y, m, t);
        if (x === 20) c.set(20, y, m, t);
      } else c.set(x, y, m, t);
    }
  return c;
}
// ---------------------------------------------------------------- torso
const T = {
  f: {
    x: 10,
    y: 23,
    rows: [
      '..34444333..',
      '.3444443332.',
      '.3444443332.',
      '.3444443332.',
      '..34433322..',
      '..33433322..',
      '..33333322..',
      '..33333322..',
      '.3333333322.',
      '.3333333322.',
      '.3333333222.',
    ],
  },
  b: {
    x: 10,
    y: 23,
    rows: [
      '..33333333..',
      '.3333333332.',
      '.3333333332.',
      '.3333333332.',
      '..33333322..',
      '..33333322..',
      '..33333322..',
      '..33333322..',
      '.3333333322.',
      '.3333333322.',
      '.3333333222.',
    ],
  },
  s: {
    x: 11,
    y: 23,
    rows: [
      '..33344..',
      '.2333444.',
      '.2333444.',
      '.23333444',
      '.23333443',
      '..233333.',
      '..233333.',
      '..233333.',
      '.2233333.',
      '.2233333.',
      '.2233332.',
    ],
  },
};
// a plain apron over whatever is worn: bib and front cloth, strings at the back
export function apronLayer(X: Ctx): Layer | null {
  const { spec, d, P } = X,
    b = P.bob;
  if (!spec.apron || spec.whole) return null;
  const l = new Layer(),
    full = spec.apron === 'full',
    end = P.sit ? 37 : 39;
  if (d === 'b') {
    for (let x = 10; x <= 21; x++) l.set(x, 31 + b, 'apron', 2);
    l.stamp(['3.3', '.2.'], 14, 31 + b, 'apron');
    return l;
  }
  if (d === 'f') {
    if (full) {
      l.stamp(['3....2', '3....2'], 13, 24 + b, 'apron');
      for (let y = 26; y <= 30; y++) for (let x = 12; x <= 19; x++) l.set(x, y + b, 'apron', x < 14 ? 4 : x > 18 ? 2 : 3);
    }
    for (let y = 31; y <= end; y++)
      for (let x = 10 + (y < 33 ? 0 : 0); x <= 21; x++)
        l.set(x + (y > 35 ? P.sway || 0 : 0), y + b, 'apron', y === 31 ? 2 : x < 13 ? 4 : x > 19 || x === 16 ? 2 : 3);
    return l;
  }
  if (full) for (let y = 25; y <= 30; y++) for (let x = 18; x <= 19; x++) l.set(x, y + b, 'apron', 3);
  for (let x = 11; x <= 19; x++) l.set(x, 31 + b, 'apron', 2);
  for (let y = 32; y <= end; y++) for (let x = 15; x <= 20; x++) l.set(x, y + b, 'apron', x < 17 ? 2 : 3);
  return l;
}
export function torso(X: Ctx): Put[] {
  const { spec, d, P } = X,
    b = P.bob,
    l = new Layer(),
    t = T[d],
    g = G[spec.top ?? ''];
  const cut = 32 + b,
    n = new Layer(),
    body = g?.body;
  if (d === 'f') n.stamp(['1111', '2222', '.22.'], 14, 22 + b, body ? 'top2' : 'skin');
  else if (d === 's') n.stamp(['1122', '.222'], 13, 22 + b, body ? 'top2' : 'skin');
  else n.stamp(['2222'], 14, 22 + b, body ? 'top2' : 'skin');
  l.stamp(t.rows, t.x, t.y + b, 'top');
  l.map((m, to, x, y) => (y >= cut ? ['bottom', to] : 0));
  if (!g) {
    // plain top: neckline, optional print, belt
    if (d === 'f') {
      if (spec.neck === 'off') {
        for (let x = 10; x <= 21; x++) for (let y = 23; y <= 24; y++) if (l.get(x, y + b) != null) l.set(x, y + b, 'skin', y === 24 ? 3 : 4);
      } else if (spec.neck === 'collar') {
        l.stamp(['434..343', '.43..33.'], 12, 23 + b, 'collar');
        l.stamp(['33', '33'], 15, 23 + b, 'skin');
      } else if (spec.neck === 'v') l.stamp(['3443', '.33.'], 14, 23 + b, 'skin');
      else if (spec.neck === 'turtle') {
        n.stamp(['3332', '3322'], 14, 22 + b, 'top');
      } else l.stamp(['.33.'], 14, 23 + b, 'skin');
      if (spec.top === 'tank') {
        for (const x of [11, 12, 19, 20]) l.set(x, 23 + b, 'skin', 3);
        for (const x of [11, 20]) l.set(x, 24 + b, 'skin', 3);
      }
      if (spec.print === 'stripes') l.map((m, to, x, y) => (m === 'top' && (y - b) % 3 === 2 ? ['top2', Math.min(4, to)] : 0));
      if (spec.print === 'mark') l.stamp(['343', '232'], 14, 26 + b, 'top2');
    } else if (spec.print === 'stripes') l.map((m, to, x, y) => (m === 'top' && (y - b) % 3 === 2 ? ['top2', Math.min(4, to)] : 0));
    if (spec.bib && d !== 'b')
      l.stamp(
        d === 'f' ? ['3....2', '3....2', '344432', '344332', '333332', '333332'] : ['.3', '.3', '33', '33', '33', '33'],
        d === 'f' ? 13 : 17,
        24 + b,
        'bottom',
      );
    if (spec.belt) l.map((m, to, x, y) => (y - b === 30 ? ['trim', Math.max(1, to - 1)] : 0));
    if (spec.neck === 'turtle' && d !== 'f') n.stamp(d === 's' ? ['3333', '.333'] : ['3333'], 13 + (d === 'b' ? 1 : 0), 22 + b, 'top');
    return [n, l];
  }
  // painted garment
  let prn2: ((h: Layer) => Layer) | null = null;
  const stripe = ['coat', 'jacket', 'blazer', 'suit'].includes(spec.top ?? '');
  const prn = (h: Layer): Layer => {
    if (spec.print === 'stripes' && stripe) h.map((m, t, x, y) => (m === 'top2' && (y - b) % 2 === 0 ? ['stripe', Math.max(2, t)] : 0));
    if (spec.print === 'check')
      h.map((m, t, x, y) =>
        m === 'top2' && t > 1 && y - b >= 24 ? [x % 2 && (y - b) % 2 ? m : 'stripe', x % 2 || (y - b) % 2 ? Math.min(t, 3) : 2] : 0,
      );
    return h;
  };
  if (spec.ownSkirt) prn2 = (h) => h.map((m, t, x, y) => (m === 'top' && y - b >= 34 ? ['bottom', t] : 0));
  const arms = (x: number, y: number): boolean => d !== 's' && (x <= 10 || x >= 21) && y <= 33 && y >= 24;
  const own = body && spec.head === spec.top && !/android|boxbot/.test(spec.top ?? '');
  const h = prn(
    part(spec.top ?? '', d, own ? { ...MT, met: 'beak' } : MT, {
      dy: b,
      keep: (x, y) =>
        y >= 22 &&
        !(own && d === 's' && (x < 11 || x > 20)) &&
        !(own && d === 'f' && (x < 9 || x > 22)) &&
        !((body || spec.trousers) && y >= 33) &&
        !arms(x, y),
    }),
  );
  // open jacket from the side: only a sliver of shirt shows, not a slab
  if (d === 's' && ['jacket', 'coat', 'blazer'].includes(spec.top ?? '')) {
    const fr: Record<number, number> = {};
    h.map((m, t, x, y) => {
      if (m === 'top2' || m === 'stripe' || m === 'top') fr[y] = Math.max(fr[y] ?? -1, x);
      return 0;
    });
    h.map((m, t, x, y) => ((m === 'top2' || m === 'stripe') && y >= 24 && x < fr[y] ? ['top', x === fr[y] - 1 ? 2 : 4] : 0));
  }
  if (d === 's' && spec.top !== 'armor') {
    // the painted arm is taken out: the drawn arm moves
    const c = new Layer();
    for (let y = 24; y <= 33; y++)
      for (let x = 12; x <= 16; x++) {
        const Y = y + b;
        let sx = 17;
        const m = h.get(sx, Y);
        if (m != null && (h.get(x, Y) != null || x >= 13)) c.set(x, Y, m, x <= 13 ? 2 : Math.max(2, Math.min(3, h.tone(sx, Y))));
      }
    for (let i = 0; i < W * H; i++)
      if (c.m[i] != null) {
        h.m[i] = c.m[i];
        h.t[i] = c.t[i];
      }
  }
  if (prn2) prn2(h);
  if (g.skirt || g.tail) {
    const dx = P.sway,
      from = (g.gown ? 36 : 35) + b;
    const q = dx ? h.shift(d === 's' ? -Math.abs(dx) : dx, 0, from) : h;
    q.map((m, t2, x, y) => (y > 45 ? null : 0));
    return [n, l, { l: q, o: { line: null, shade: true } }];
  }
  return [n, l, { l: h, o: { line: null } }];
}
// ---------------------------------------------------------------- legs
export function legs(X: Ctx): Put[] {
  const { spec, d, P } = X,
    b = P.bob,
    g = G[spec.top ?? ''];
  const birdy = spec.top === 'owl';
  const boot = { sneaker: 2, ankle: 3, shoe: 2, boot: 5, high: 8, bare: 0, sandal: 1 }[spec.shoes || 'boot'] ?? 5;
  const len = { wide: 99, cuffed: 99, cropped: 8, pants: 99, shorts: 4, none: 0, skirt: 0, longskirt: 0 }[spec.bottom || 'pants'] ?? 99;
  const lm = spec.legwear ? 'legwear' : 'skin';
  const matAt = (y: number, hip: number, fy: number): string => (y > fy - boot ? 'shoe' : len === 99 || y - hip < len ? 'bottom' : lm);
  const foot = boot ? 'shoe' : len === 99 && g?.body ? 'bottom' : lm;
  if (g?.gown && !P.sit) {
    const o: Put[] = [];
    const F = (x0: number, x1: number, y: number, far: boolean): void => {
      const l = new Layer();
      l.span(y - 1, x0, x1, 'shoe', far ? 2 : 3);
      l.span(y, x0, x1, 'shoe', far ? 1 : 2);
      o.push(l);
    };
    if (d !== 's') {
      const a = () => F(11, 14, Math.min(46, 45 + P.la), P.la < 0),
        c = () => F(17, 20, Math.min(46, 45 + P.lb), P.lb < 0);
      if (P.la < P.lb) {
        a();
        c();
      } else {
        c();
        a();
      }
      return o;
    }
    for (const [[fx, lift], far] of [
      [P.sb, true],
      [P.sa, false],
    ] as [[number, number], boolean][]) {
      const x = 14 + Math.round(fx * 0.6);
      F(x, x + 4, 45 - Math.min(1, lift), far);
    }
    return o;
  }
  const joint = (l: Layer): Layer => {
    if (g?.body && (spec.top === 'android' || spec.top === 'boxbot'))
      l.map((m, t, x, y) =>
        y === 39 || (y >= 34 + b && y <= (b > 3 ? 34 : 35) + b) ? ['top2', Math.max(1, t - 1)] : y === 40 || y === 41 ? [m, Math.min(5, t + 1)] : 0,
      );
    return l;
  };
  if (d !== 's') {
    const o: [Layer, number][] = [];
    for (const [x, dy, k] of [
      [12, P.la, 'a'],
      [17, P.lb, 'b'],
    ] as [number, number, string][]) {
      const l = new Layer(),
        fy = P.sit ? 45 : 45 + Math.min(1, dy),
        hip = P.sit ? 37 : 33 + b,
        far = !P.sit && dy < 0,
        x1 = x + 2;
      for (let y = hip; y <= fy; y++)
        l.span(y, x, x1, P.sit ? (y > 45 - boot ? 'shoe' : len === 99 || y < 41 ? (len ? 'bottom' : lm) : lm) : matAt(y, hip, fy), (xx, u) =>
          Math.max(1, (u === 0 ? 3 : u < 0.6 ? 3 : 2) + (P.sit && y < 41 ? (y < 40 ? 1 : 0) : 0) - (far ? 1 : 0)),
        );
      const a = x - (k === 'a' ? 1 : 0),
        c = x1 + (k === 'b' ? 1 : 0);
      if (d === 'f') {
        l.span(fy, a, c, foot, far ? 1 : 2);
        l.span(fy - 1, a, c, foot, (xx, u) => (far ? 2 : u < 0.6 ? 4 : 3));
      } else l.span(fy, x, x1, foot, far ? 1 : 2);
      if (boot >= 5 && d) l.span(fy - boot + 1, x, x1, 'shoe', (xx, u) => (far ? 2 : 4 - (u > 0.6 ? 1 : 0)));
      if (spec.bottom === 'wide' && !P.sit)
        for (let y = hip + 4; y <= fy - 1; y++) {
          l.set(k === 'a' ? x - 1 : x1 + 1, y, 'bottom', far ? 1 : k === 'a' ? 3 : 2);
          if (y >= fy - boot) l.span(y, x, x1, 'bottom', far ? 1 : 2);
        }
      if (spec.bottom === 'cuffed' && !P.sit) l.span(fy - boot, x, x1, 'cuff', 3);
      if (spec.shoes === 'sneaker') l.map((m, t, xx, y) => (m === 'shoe' && y === fy ? ['sole', far ? 2 : 3] : 0));
      o.push([joint(l), dy]);
    }
    return o.sort((p, q) => p[1] - q[1]).map((e) => e[0]);
  }
  const out = [];
  for (const [[fx, lift], far] of [
    [P.sb, true],
    [P.sa, false],
  ] as [[number, number], boolean][]) {
    const l = new Layer(),
      hx = 14;
    if (P.sit) {
      for (let y = 38; y <= 41; y++) l.span(y, hx - 2, 20, len ? 'bottom' : lm, y === 38 ? 4 : y === 41 ? 2 : 3);
      for (let y = 41; y <= 45; y++) l.span(y, 18, 20, y > 45 - boot ? 'shoe' : len === 99 ? 'bottom' : lm, (x, u) => (u < 0.4 ? 2 : 3));
      l.span(45, 18, 22, foot, 2);
      l.span(44, 18, 22, foot, 3);
      out.push(l);
      continue;
    }
    const hip: [number, number] = [hx, 33 + b],
      ank: [number, number] = [hx + fx, 44 - lift],
      toe = lift === 1 && fx < 0,
      kn: [number, number] = [Math.round(hx + fx / 2 + (lift > 1 ? 2 : lift ? 0 : 0.6)), 39];
    const tn = far ? [2, 2, 1] : [2, 3, 3];
    l.limb([hip, kn, ank], 'x', tn);
    const fy = ank[1] + 1;
    l.map((m, t, x, y) => [matAt(y, hip[1], fy), t]);
    if (boot >= 5) for (let x = 0; x < W; x++) if (l.get(x, fy - boot + 1) === 'shoe') l.set(x, fy - boot + 1, 'shoe', far ? 2 : 4);
    const x = ank[0];
    if (toe) {
      l.span(fy - 1, x - 1, x + 2, foot, far ? 1 : 2);
      l.span(fy, x + 1, x + 3, foot, far ? 1 : 2);
    } else {
      l.span(fy - 1, x, x + 4, foot, (xx, u) => (far ? 2 : u > 0.5 ? 4 : 3));
      l.span(fy, x, x + 4, foot, far ? 1 : 2);
    }
    if (spec.bottom === 'wide')
      for (let y = hip[1] + 5; y <= fy - 1; y++)
        for (let xx = 0; xx < W; xx++)
          if (l.get(xx, y) === 'bottom') {
            l.set(xx - 1, y, 'bottom', far ? 1 : 2);
            break;
          }
    if (spec.bottom === 'cuffed') l.map((m, t, xx, y) => (m === 'bottom' && y === fy - boot ? ['cuff', 3] : 0));
    if (spec.shoes === 'sneaker') l.map((m, t, xx, y) => (m === 'shoe' && y === fy ? ['sole', far ? 2 : 3] : 0));
    out.push(joint(l));
  }
  return out;
}
// ---------------------------------------------------------------- arms
/** How many rows of the arm the sleeve covers. */
const sleeveLength = (kind: string | undefined, short: number): number =>
  kind === 'none' ? 0 : kind === 'short' || kind === 'puff' ? short : 99;
export function arm(X: Ctx, k: 'a' | 'b'): Layer {
  const { spec, d, P } = X,
    b = P.bob,
    l = new Layer(),
    g = G[spec.top ?? ''];
  const hand = g?.body ? 'top' : spec.gloves ? 'glove' : 'skin';
  if (d !== 's') {
    const x = k === 'a' ? 9 : 21,
      sw = k === 'a' ? P.aa : P.ab;
    const bent = d === 'f' && (P.carry || P.lap || (P.hold && k === 'b'));
    if (g && !bent) {
      // painted sleeve; the lower arm slides one pixel with the step
      const s = part(spec.top ?? '', d, MT, { dy: b, skin: true, keep: (xx, y) => y >= 24 && y <= 33 && (k === 'a' ? xx <= 10 : xx >= 21) });
      if (spec.gloves || g.body) s.map((m, t) => (m === 'skin' ? [hand, t] : 0));
      else if (spec.sleeve === 'long' && (g.sl === 'short' || g.sl === 'puff'))
        s.map((m, t, xx, y) => (m === 'skin' && y < 31 + b ? [spec.sleeveMat || 'top2', t] : 0));
      if (spec.varsity) s.map((m, t) => (m === 'top' ? ['sleeve', t] : 0));
      if (!sw) return s;
      const e = 28 + b;
      const c = new Layer();
      for (let y = 0; y < H; y++)
        for (let xx = 0; xx < W; xx++) {
          const m = s.get(xx, y);
          if (m == null) continue;
          const t = s.tone(xx, y);
          if (y < e) c.set(xx, y, m, t);
          else if (sw > 0) {
            if (y === e) c.set(xx, y, m, t);
            c.set(xx, y + 1, m, t);
          } else if (y > e) c.set(xx, y - 1, m, t);
        }
      return c;
    }
    const sl = sleeveLength(g && !(g.sl === 'short' && spec.sleeve === 'long') ? g.sl : spec.sleeve || 'long', 3),
      sm = spec.varsity ? 'sleeve' : g?.slm || (g && g.sl !== 'short' ? 'top' : spec.sleeveMat || (g ? 'top2' : 'top'));
    const col = (j: number): string => (j < sl ? sm : 'skin');
    const tn = (_q: number, u: number): number => (k === 'a' ? (u < 0.5 ? 4 : 3) : u < 0.6 ? 3 : 2);
    if (bent) {
      const up = P.up ?? 0;
      for (let j = 0; j < 5; j++) l.span(24 + b + j, x, x + 1, col(j), tn);
      // in the lap the hands meet in the middle
      if (P.lap) for (let j = 0; j < 2; j++) l.span(28 + b - up + j, k === 'a' ? 10 : 19, k === 'a' ? 12 : 21, col(5), j ? 2 : 3);
      l.stamp(['34', '33'], P.lap ? (k === 'a' ? 13 : 17) : k === 'a' ? x + 1 : x - 1, 28 + b - up, hand);
      return l;
    }
    const n = 8 + sw;
    for (let j = 0; j < n; j++) l.span(24 + b + j, x, x + 1, col(j), tn);
    if (spec.wide) for (let j = 4; j < n; j++) l.set(k === 'a' ? x - 1 : x + 2, 24 + b + j, col(j), k === 'a' ? 3 : 1);
    l.clear(k === 'a' ? x : x + 1, 24 + b);
    l.stamp(['34', '32'], x, 24 + b + n, hand);
    return l;
  }
  const far = k === 'b',
    [hx, hl] = far ? P.hb : P.ha,
    sx = far ? 15 : 13,
    tn = far ? [1, 2, 2] : [3, 4, 3];
  const sl = sleeveLength(g && !(g.sl === 'short' && spec.sleeve === 'long') ? g.sl : spec.sleeve || 'long', 4),
    sm = spec.varsity ? 'sleeve' : g?.slm || (g && g.sl !== 'short' ? 'top' : spec.sleeveMat || (g && spec.sleeve === 'long' ? 'top2' : 'top'));
  const robot = spec.top === 'android' || spec.top === 'boxbot';
  const paint = (): Layer =>
    l.map((m, t, x, y) => {
      const j = y - 24 - b;
      return [j < sl ? (robot && j === 4 ? 'top2' : sm) : 'skin', t];
    });
  if (P.carry || P.lap || (P.hold && !far)) {
    const up = P.up ?? 0,
      end = P.lap ? 18 : P.hold ? 21 : 20;
    l.limb(
      [
        [sx, 24 + b],
        [sx, 28 + b],
      ],
      'x',
      tn,
    );
    for (let x = sx + 1; x <= end; x++) {
      l.set(x, 28 + b - up, 'x', tn[1]);
      l.set(x, 29 + b - up, 'x', tn[2]);
    }
    paint();
    l.stamp(P.lap || P.hold ? ['33', '32'] : ['3', '2'], end, 28 + b - up, hand);
    return l;
  }
  if (P.sit) {
    l.limb(
      [
        [sx, 24 + b],
        [sx, 29 + b],
        [sx + 3, 32 + b],
      ],
      'x',
      tn,
    );
    paint();
    l.stamp(['33', '32'], sx + 4, 31 + b, hand);
    return l;
  }
  const ha: [number, number] = [sx + hx, 31 + b - hl];
  l.limb([[sx, 24 + b], [sx + Math.round(hx / 3), 28 + b], ha], 'x', tn);
  l.clear(sx, 24 + b);
  l.clear(sx + 2, 24 + b);
  if (g?.sl === 'puff' || spec.sleeve === 'puff')
    for (let j = 0; j < 4; j++)
      l.span(24 + b + j, sx - (j && j < 3 ? 1 : 0), sx + 2 + (j && j < 3 ? 1 : 0), sm, (q, u) => (j === 3 ? 2 : u < 0.6 ? 4 : 3));
  if (g?.wide || spec.wide)
    for (let y = 28; y <= 31; y++) {
      const Y = y + b - hl;
      for (let x = 0; x < W; x++)
        if (l.get(x, Y) != null) {
          l.set(x - 1, Y, 'x', far ? 1 : 2);
          break;
        }
    }
  paint();
  if (spec.top === 'armor' && !far) l.stamp(['.343.', '34543', '23332'], sx - 1, 23 + b, 'top', {});
  l.stamp(['33', '32'], ha[0] + (hx < 0 ? 0 : 1), ha[1] + 1, hand);
  if (far) l.map((m, t) => [m, Math.max(1, Math.min(2, t))]);
  return l;
}
export function skirt(X: Ctx): Put[] {
  const { spec, d, P } = X;
  if (spec.bottom !== 'skirt' && spec.bottom !== 'longskirt') return [];
  const l = new Layer(),
    b = P.bob,
    n = spec.bottom === 'skirt' ? 8 : 13;
  // pleats fan out from the waist
  for (let j = 0; j < n; j++) {
    const y = 30 + b + j;
    if (y > 45) break;
    const e = Math.min(4, Math.floor(j * (n === 8 ? 0.55 : 0.3) + 0.4));
    let x0 = d === 's' ? 12 - Math.ceil(e / 2) : 12 - e,
      x1 = d === 's' ? 19 + Math.floor(e / 2) : 19 + e;
    const dx = j > n - 4 ? (d === 's' ? -Math.abs(P.sway) : P.sway) : 0;
    for (let x = x0; x <= x1; x++) {
      const u = (x - x0) / (x1 - x0),
        pl = Math.abs((x - 15.5) / (1 + e * 0.16)) % 3;
      let t = u < 0.3 ? 4 : u < 0.72 ? 3 : 2;
      if (j > 1 && pl < 1) t = Math.max(1, t - 1);
      if (j === 0) t = 2;
      l.set(x + dx, y, j === n - 1 && spec.hem ? 'trim' : 'bottom', t);
    }
  }
  return [l];
}
// ---------------------------------------------------------------- capes and cloaks
export function capeBack(X: Ctx): Put[] {
  const { spec, d, P } = X,
    b = P.bob;
  if (!spec.cape || spec.cape === 'none') return [];
  if (d === 's') return [];
  const cl = (l: Layer): Layer => {
    const q = flow(l, X, 27, { len: 14 });
    return q.map((m, t, x, y) => (y > 45 ? null : 0));
  };
  if (spec.cape === 'shawl') return d === 'b' ? [part('cloak', 'b', MC, { dy: b, keep: (x, y) => y <= 29 })] : [];
  if (d === 'b') return [cl(part('cloak', 'b', MC, { dy: b }))];
  const l = new Layer();
  for (let y = 30; y <= 42; y++) l.span(y + b, 9, 22, 'cape', y < 34 ? 1 : (x) => (x === 12 || x === 19 ? 2 : 1));
  const side = part('cloak', 'f', MC, { dy: b, keep: (x, y) => y >= 31 });
  for (let i = 0; i < W * H; i++)
    if (side.m[i] != null) {
      l.m[i] = side.m[i];
      l.t[i] = side.t[i];
    }
  return [cl(l)];
}
export function over(X: Ctx): Put[] {
  const { spec, d, P } = X,
    b = P.bob;
  if (!spec.cape || spec.cape === 'none' || d === 'b') return [];
  if (d === 'f') {
    return spec.cape !== 'cape'
      ? [part('cloak', 'f', MC, { dy: b, keep: (x, y) => y <= (spec.cape === 'shawl' ? 28 : 30) })]
      : [part('cloak', 'f', MC, { dy: b, keep: (x, y) => y <= 24 && (x <= 12 || x >= 19) })];
  }
  return [];
}
export function capeSide(X: Ctx): Put[] {
  const { spec, d, P } = X,
    b = P.bob;
  if (!spec.cape || spec.cape === 'none' || d !== 's') return [];
  let l = part('cloak', 's', MC, { dy: b, keep: (x, y) => (spec.cape === 'shawl' ? y <= 29 : spec.cape === 'cloak' || x <= 12) });
  l = flow(l, X, 29, { len: 13 });
  return [l.map((m, t, x, y) => (y > 45 ? null : 0))];
}
export function box(X: Ctx): Layer {
  const { d, P } = X,
    l = new Layer(),
    b = P.bob;
  if (d === 'b') return l;
  l.stamp(['4444444444', '4555555554', '3333333333', '3222332223', '3333333333', '2222222222'], d === 'f' ? 11 : 19, 25 + b, 'wood');
  return l;
}

export function uncover(face: Layer, hair: Layer | undefined, X: Ctx): Layer {
  if (!hair) return face;
  const covers = X.spec.hair === 'eyecover';
  return face.map((m, t, x, y) => {
    if (hair.get(x, y) == null) return 0;
    if (covers) return null;
    const ht = hair.tone(x, y);
    return y - X.P.bob >= 15 && ht <= 2 ? 0 : y - X.P.bob >= 16 ? 0 : null;
  });
}
