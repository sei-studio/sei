// Non-human heads (on any body, with any clothes) and whole creatures.
import type { Cell, Ctx, Dir, Mats, Palette, Pose, Side, Spec } from './types';
import { Layer, Sprite } from './grid';
import { part } from './parts';
import { box } from './clothes';
import { accessories } from './access';
import { flow } from './flow';
import { pose } from './body';
const FACED: Record<string, number> = { fox: 1, dog: 1, bear: 1, rabbit: 1, wolf: 1, cat: 1, dragon: 1, frog: 1, owl: 1 };
export const mats = (h: string): Mats => ({ main: 'body', sec: 'body2', met: /owl|penguin|chick/.test(h) ? 'beak' : 'eyeL', gls: 'glass' });
export function beingHead(X: Ctx): Layer {
  const { spec, d, P } = X,
    b = P.bob,
    k = spec.head ?? 'dog';
  const l = part(k, d, mats(k), {
    dy: b,
    keep: (x, y) =>
      y <= 22 + (k === 'wolf' ? 2 : 0) && !(k === 'wolf' && y > 21 && (x < 10 || x > 21)) && !(k === 'dragon' && d === 's' && y > 21 && x < 11),
  });
  if (k === 'dragon')
    l.map((m, t, x, y) =>
      m === 'body2' && (y - b < 13 || d === 'b' || (d === 's' && x < 14)) ? (spec.noHorn && y - b < 9 ? null : ['horn', t]) : 0,
    );
  if (spec.marking && d !== 'b' && FACED[k]) {
    if (spec.marking === 'mask')
      l.map((m, t, x, y) => {
        const Y = y - b;
        if (m !== 'body') return 0;
        const u = d === 'f' ? Math.abs(x - 15.5) : x >= 15 && x <= 21 ? 22 - x : 99;
        if (Y >= 14 && Y <= 18 && u <= 6 + (Y > 16 ? 1 : 0) - (Y === 14 ? 1 : 0) && u > 1.6) return ['mark', Math.min(3, Math.max(1, t))];
        if (Y >= 11 && Y < 14 && u > 2 && u < 6 && Y >= 12) return ['body2', 3];
        return 0;
      });
    if (spec.marking === 'panda')
      l.map((m, t, x, y) => {
        const Y = y - b,
          u = Math.abs(x - 15.5);
        if (Y <= 6 && (m === 'body' || m === 'body2')) return ['mark', t];
        if (m === 'body' && (d === 'f' ? u > 2.5 && u < 6.5 : x >= 17 && x <= 21) && Y >= 11 && Y <= 15) return ['mark', 3];
        return 0;
      });
  }
  if (spec.marking === 'panda' && d === 'b') l.map((m, t, x, y) => (y - b <= 7 && (x < 12 || x > 19) ? ['mark', t] : 0));
  if (spec.marking === 'stripes' && FACED[k])
    l.map((m, t, x, y) => {
      const Y = y - b;
      if (m !== 'body') return 0;
      if (d === 'b') return Y > 7 && Y < 19 && Y % 4 === 0 && Math.abs(x - 15.5) > 2 ? ['mark', t] : 0;
      const u = d === 'f' ? x - 15.5 : x - 17;
      return (Y >= 7 && Y <= 10 && [-2.5, 0.5, 3.5].some((q) => Math.abs(u - q) < 0.6)) || ((Y === 15 || Y === 17) && Math.abs(u) > 5.6)
        ? ['mark', t]
        : 0;
    });
  if (spec.marking === 'spots')
    l.map((m, t, x, y) =>
      m === 'body' && (x * 7 + (y - b) * 13) % 23 < 3 && !(d === 'f' && Math.abs(x - 15.5) < 6 && y - b > 12) ? ['mark2', t] : 0,
    );
  const robot = k === 'android' || k === 'boxbot';
  if (robot) {
    // the screen shows eyes in the character's own shape
    const e = {
      sharp: ['3333', '.33.', '.33.'],
      narrow: ['3333'],
      dot: ['33', '33'],
      round: ['.33.', '3443', '3443', '.33.'],
      soft: ['.33.', '3..3'],
    }[spec.eyes ?? ''] || ['33', '33', '33'];
    if (d === 'f') {
      l.map((m, t, x, y) => (m === 'eyeL' ? ['glass', 2] : 0));
      const f = spec.eyes === 'narrow' ? 16 : 15;
      const w = e[0].length;
      l.stamp(e, 14 - w, f + b, 'eyeL');
      l.stamp(e, 18, f + b, 'eyeL', {}, true);
      if (spec.eyes === 'sharp') l.stamp(['.333333333.', '3.........3'], 10, 12 + b, 'eyeL');
      if (k === 'boxbot' || spec.mouth === 'smile') {
        l.map((m, t, x, y) => (m === 'body' && y - b === 19 && x >= 14 && x <= 17 ? 0 : 0));
        if (spec.mouth === 'smile' || spec.mouth === 'grin') l.stamp(['3..3', '.33.'], 14, (k === 'boxbot' ? 18 : 19) + b, 'eyeL');
      }
    } else if (d === 's' && k === 'android') l.stamp(['33', '33', '3.'], 19, 15 + b, 'eyeL');
  }
  const shut = P.blink || X.face === 'happy' || X.face === 'sleepy';
  if (shut)
    l.map((m, t, x, y) =>
      robot
        ? m === 'eyeL'
          ? y - b === (X.face === 'happy' ? 16 : 17)
            ? ['eyeL', 3]
            : ['glass', 2]
          : 0
        : m === 'eyeL' || (m === 'glass' && k !== 'frog' && y - b <= 16 && /bear|rabbit|dog|owl/.test(k))
          ? y - b === (k === 'bear' || k === 'dog' ? 14 : 16)
            ? ['lash', 0]
            : ['body', 3]
          : 0,
    );
  if (spec.age === 'old' && FACED[k] && d !== 'b') {
    const xs =
      d === 'f'
        ? [
            [10, 12],
            [19, 21],
          ]
        : [[18, 20]];
    for (const [a, c] of xs) l.span(12 + b, a, c, 'body2', 4);
  }
  return l;
}
export function whole(spec: Spec, dir: Dir, P: Pose, opt: { pal: Palette }): Cell {
  // No arms: holding something is standing or walking, with the thing in front of them.
  if (P.hold) P = { ...pose(P.f === 3 || P.f === 4 ? 'walk' : 'idle', P.f === 3 ? 0 : P.f === 4 ? 3 : P.f), bob: P.bob };
  const s = new Sprite(),
    left = dir === 'l',
    d: Side = dir === 'f' || dir === 'b' ? dir : 's',
    k = spec.whole ?? 'slime';
  let l = part(k, d, mats(k), {});
  const X: Ctx = { spec, d, left, P, face: 'neutral' };
  const f = P.f,
    w = P.kind === 'walk';
  let dy = 0;
  const step = w ? [0, 1, 1, 0, -1, -1][f] : 0;
  if (k === 'ghost') {
    dy = w ? [0, -1, -2, -2, -1, 0][f] : P.sit ? 4 : P.bob;
    const c = new Layer();
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 32; x++) {
        const m = l.get(x, y);
        if (m == null) continue;
        const q =
          y > 24
            ? Math.round(
                ((y - 24) / 12) *
                  (w ? Math.sin((f / 6) * 6.283 - (y - 24) / 7) * 1.4 - (d === 's' ? 0.8 : 0) : P.kind === 'idle' && f === 1 && y > 33 ? 1 : 0),
              )
            : 0;
        c.set(x + q, y + dy, m, l.tone(x, y));
      }
    l = c;
  } else if (k === 'slime') {
    // squash and stretch: a hop per step
    const q = w ? [2, 0, -2, -3, -1, 1][f] : P.kind === 'idle' && f === 1 ? 1 : P.sit ? 2 : 0,
      lift = w ? [0, -1, -3, -3, -1, 0][f] : 0;
    const c = new Layer(),
      y0 = 16,
      y1 = 45,
      h = y1 - y0;
    for (let y = y0 - 6; y <= y1; y++)
      for (let x = 0; x < 32; x++) {
        const sy = Math.round(y1 - ((y1 - y) * h) / (h - q)),
          sx = q > 0 ? Math.round(15.5 + (x - 15.5) * (1 - q * 0.03)) : q < 0 ? Math.round(15.5 + (x - 15.5) * (1 - q * 0.035)) : x;
        const m = sy < 0 ? null : l.get(sx, sy);
        if (m != null) c.set(x, y + lift + (d === 's' ? 3 : 0), m, l.tone(sx, sy));
      }
    l = c;
    dy = lift + q;
  } else if (k === 'lobster') {
    dy = w ? [0, -1, 0, 0, -1, 0][f] : P.kind === 'idle' ? P.bob : P.sit ? 2 : 0;
    const c = new Layer(),
      lp: [number, number, string, number][][] = [[], []];
    // legs: every other leg reaches forward while its neighbours push; the claws open and close, the feelers trail
    const legTop = d === 's' ? 36 : d === 'f' ? 38 : 33;
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 32; x++) {
        const m = l.get(x, y);
        if (m == null) continue;
        let X2 = x,
          Y2 = y + dy;
        const leg = y >= legTop && (d === 's' ? x <= 20 : d === 'f' ? x <= 6 || x >= 25 : x <= 8 || x >= 23);
        if (leg && w) {
          const g = d === 's' ? Math.floor(x / 3) % 2 : (x < 16 ? 0 : 1) ^ (y > 41 ? 1 : 0),
            ph = Math.sin((f / 6) * 6.283 + (g ? Math.PI : 0)),
            depth = Math.min(1, (y - legTop) / 5);
          X2 = x + Math.round((d === 's' ? 1.8 : 1.2) * ph * depth * (d !== 's' && x >= 16 ? -1 : 1));
          Y2 = y - (ph > 0.4 && depth > 0.6 ? 1 : 0);
        } else if (leg) Y2 = y;
        else if (w && y < 15)
          X2 =
            x +
            (d === 's'
              ? -Math.round(((15 - y) / 9) * (1 + Math.sin((f / 6) * 6.283)) * 0.7)
              : Math.round(((15 - y) / 9) * Math.sin((f / 6) * 6.283)));
        else if (w && d === 's' && x >= 21 && y >= 30) Y2 = y + dy + [0, -1, -1, 0, 1, 1][f];
        else if (w && d === 'f' && y >= 30 && (x <= 12 || x >= 19)) Y2 = y + dy + (x < 16 ? step : -step > 0 ? 1 : step ? -1 : 0);
        (leg ? lp[0] : lp[1]).push([X2, Math.min(46, Y2), m, l.tone(x, y)]);
      }
    for (const [x, y, m, t] of lp[0]) c.set(x, y, m, t);
    for (const [x, y, m, t] of lp[1]) c.set(x, y, m, t);
    l = c;
  } else {
    // penguin, small bird, little dragon: a waddle, the feet lift in turn
    dy = w ? [0, -1, 0, 0, -1, 0][f] : P.kind === 'idle' ? P.bob : P.sit ? 3 : 0;
    const ft = k === 'chick' || k === 'owl' ? 41 : 42;
    const c = new Layer();
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 32; x++) {
        const m = l.get(x, y);
        if (m == null) continue;
        const foot = y >= ft && (k !== 'drake' || (d === 's' ? x >= 10 : x >= 8 && x <= 23));
        let X2 = x,
          Y2 = y;
        if (foot) {
          if (P.sit && y < ft + 1) continue;
          const right = d === 's' ? false : x >= 16;
          if (w) {
            if (d === 's') {
              const q = [2, 1, -1, -2, -1, 1][f];
              X2 = x + q;
              if (f === 4 || f === 5) Y2 = y - 1;
            } else if (right ? f === 1 || f === 2 : f === 4 || f === 5) Y2 = y - 1;
          }
        } else {
          Y2 = Math.min(ft + (k === 'drake' ? 1 : 0), y + dy);
          if (w) X2 = x + (d === 's' ? 0 : y < 30 ? step : 0);
        }
        c.set(X2, Y2, m, l.tone(x, y));
      }
    if (w && d === 's' && k !== 'drake') {
      // the other foot, one step behind
      const e = new Layer(),
        q = [-2, -1, 1, 2, 1, -1][f],
        up = f === 1 || f === 2 ? 1 : 0;
      for (let y = ft; y < 48; y++)
        for (let x = 0; x < 32; x++) {
          const m = l.get(x, y);
          if (m != null) e.set(x + q, y - up, m, Math.max(1, l.tone(x, y) - 1));
        }
      for (let i = 0; i < c.m.length; i++)
        if (c.m[i] != null) {
          e.m[i] = c.m[i];
          e.t[i] = c.t[i];
        }
      l = e;
    } else l = c;
  }
  if (k === 'drake') {
    const e = dy + 0;
    if (d === 'f') {
      for (let y = 15; y <= 18; y++) for (const x of [11, 12, 13, 20, 21, 22]) l.set(x, y + e, 'body', 3);
      for (const x of [11, 20])
        for (let y = 0; y < 3; y++)
          for (let i = 0; i < 2; i++) l.set(x + i + (x === 20 ? 1 : 0), 16 + y + e, y === 0 && i === (x === 11 ? 0 : 0) ? 'white' : 'lash', 3);
    }
    if (d === 's') {
      for (let y = 14; y <= 17; y++) for (let x = 20; x <= 23; x++) l.set(x, y + e, 'body', 3);
      for (let y = 0; y < 3; y++) for (let i = 0; i < 2; i++) l.set(21 + i, 15 + y + e, y === 0 && i === 1 ? 'white' : 'lash', 3);
    }
  }
  if (k === 'drake')
    l.map((m, t, x, y) =>
      m === 'body2' && (y < 14 || (d !== 's' && (x < 8 || x > 23)) || (d === 's' && x < 13 && y < 33) || d === 'b') ? ['horn', t] : 0,
    );
  if (P.blink) l.map((m, t) => (m === 'glass' || m === 'eyeL' ? ['body', m === 'glass' && t < 2 ? 1 : 3] : 0));
  l.map((m, t, x, y) => (y > 46 ? null : 0));
  s.add(l, {});
  // hats and scarves sit on the top of the creature, wherever that is
  const off = { ghost: 5, lobster: 11, slime: 15, owl: 1, penguin: 1, chick: 2, drake: 3 }[k] ?? 0;
  const ex = accessories({ ...X, P: { ...P, bob: dy + off } });
  for (const e of [...ex.top, ...(k === 'ghost' || k === 'lobster' ? ex.glasses : []), ...(/penguin|chick|drake|owl/.test(k) ? ex.neck : [])])
    s.add(e, { line: 0 });
  if (P.carry && !P.bare) s.add(box({ ...X, P: { ...P, bob: k === 'ghost' ? 6 : k === 'slime' ? 13 : k === 'lobster' ? 11 : 4 } }), { line: 0 });
  s.outline();
  return s.render(opt.pal, left);
}
