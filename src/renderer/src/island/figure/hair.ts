import type { Ctx } from './types';
import { Layer, W, H } from './grid';
import { part, PARTS } from './parts';
import { flow } from './flow';
// silhouette of the slim body: hair painted over it is in front, the rest hangs behind
const inBody = (x: number, y: number): boolean => (y <= 22 ? true : y <= 33 ? x >= 9 && x <= 22 && !(y >= 33 && x >= 15 && x <= 16) : false);
const LONG: Record<string, number> = {
  longstraight: 1,
  twintails: 1,
  longwavy: 1,
  hime: 1,
  shoulder: 1,
  braid: 1,
  wolfcut: 1,
  ponytail: 1,
  combedlong: 1,
  twobraids: 1,
  lowtail: 1,
};
export interface HairLayers {
  behind?: Layer[];
  over?: Layer[];
  top?: Layer[];
}
export function hairLayers(X: Ctx): HairLayers {
  const { spec, d, P, left } = X,
    b = P.bob;
  const k = spec.hair;
  if (!k || !PARTS[k]) return {};
  const mats = { main: 'hair', sec: k === 'mohawk' ? 'stub' : 'hair2', met: 'trim', gls: 'hair' };
  const back = spec.hairBack && PARTS[spec.hairBack] ? spec.hairBack : k,
    mix = spec.hairMix;
  // the second hair colour: which half, tips, a streak, or the inside
  const col = (l: Layer, inner = false): Layer => {
    if (!mix) return l;
    return l.map((m, t, x, y) => {
      if (m !== 'hair') return 0;
      const Y = y - b;
      let on = false;
      if (mix === 'left_right')
        on = d === 'f' ? x >= 16 : d === 'b' ? x < 16 : left; // the picture's right half is her left side
      else if (mix === 'tips') {
        const y0 = LONG[back] ? 27 : 14;
        on = Y > y0 + 1 || (Y >= y0 - 1 && (x + y) % 2 === 0);
      } else if (mix === 'streak')
        on =
          d === 'f'
            ? (x >= 18 && x <= 20 && Y <= 16) || (x >= 21 && x <= 22 && Y > 8 && !!LONG[back] && Y < 30)
            : d === 's'
              ? !left && x >= 16 && x <= 18 && Y <= 15
              : x >= 11 && x <= 13 && Y <= 9;
      else if (mix === 'inside') on = inner || (d !== 'f' && Y >= 21) || (d === 's' && Y > 17 && x >= 14 && x <= 17);
      return on ? ['hair2', inner && mix === 'inside' ? Math.min(4, t + 1) : t] : 0;
    });
  };
  const clip = (l: Layer): Layer => l.map((m, t, x, y) => (y > 45 ? null : 0));
  const keepFront = (x: number, y: number): boolean => y <= 21 && x >= 8 && x <= 23;
  if (d === 'f') {
    const top = part(k, 'f', mats, { dy: b, keep: (x, y) => inBody(x, y - b) && (back === k || keepFront(x, y - b)) });
    // tails, buns and braids in front of the shoulders come with the back part
    const over =
      back !== k
        ? part(back, 'f', mats, {
            dy: b,
            keep: (x, y) =>
              spec.shortTie && y - b > 29
                ? false
                : back === 'twobraids'
                  ? y - b > 19 && (!spec.shortTie || y - b < 30)
                  : back === 'braid'
                    ? y - b > 20 && x >= 17
                    : /twintails|buns|topbun|ponytail/.test(back)
                      ? y - b < 8 || x < 8 || x > 23
                      : false,
          })
        : null;
    const src = part(back, 'f', mats, {
      dy: b,
      keep: (x, y) =>
        spec.shortTie && y - b > 29 ? false : back === k ? !inBody(x, y - b) : y - b > 14 && (!inBody(x, y - b) || y - b > 22 || x < 9 || x > 22),
    });
    const behind = [clip(col(flow(src, X, 20), true))];
    if (spec.halfLoose) {
      behind.unshift(clip(col(flow(part('longstraight', 'f', mats, { dy: b, keep: (x, y) => !inBody(x, y - b) && y - b > 18 }), X, 20), true)));
    }
    return { behind, over: over ? [clip(col(flow(over, X, 20)))] : [], top: [clip(col(flow(top, X, 22, { amp: 1 })))] };
  }
  if (d === 's') {
    let l;
    if (back === k) l = part(k, 's', mats, { dy: b, keep: (x, y) => !spec.shortTie || y - b <= 29 });
    else {
      l = part(back, 's', mats, {
        dy: b,
        keep: (x, y) =>
          spec.shortTie && y - b > 29 ? false : x <= 15 || y - b < 6 || (back === 'braid' && y - b > 21) || (back === 'twobraids' && y - b > 19),
      });
      const f = part(k, 's', mats, { dy: b, keep: (x, y) => x > 14 && y - b <= 21 });
      for (let i = 0; i < W * H; i++)
        if (f.m[i] != null) {
          l.m[i] = f.m[i];
          l.t[i] = f.t[i];
        }
    }
    return { top: [clip(col(flow(l, X, 19)))] };
  }
  return { top: [clip(col(flow(part(back, 'b', mats, { dy: b, keep: (x, y) => !spec.shortTie || y - b <= 30 }), X, 20)))] };
}

