// Base body: poses, head, limbs. dir: 'f' front, 's' side (drawn facing right), 'b' back.
import type { Pose, PoseKind, Side } from './types';
import { Layer } from './grid';
// ---- poses -------------------------------------------------------------
// f/b: legs a (viewer's left) and b: dy of the foot (+ is nearer), arms likewise
const A = [1, 0, -1, -2, -3, -1]; // one leg through six frames, front view
const SX = [4, 2, -1, -4, -2, 2],
  SL = [0, 0, 0, 1, 3, 1]; // side view: foot x, foot lift
const HX = [-3, -2, 1, 3, 2, -1],
  HL = [1, 0, 0, 1, 0, 0];
export function pose(kind: PoseKind, f = 0): Pose {
  const P: Pose = {
    kind,
    f,
    bob: 0,
    sway: 0,
    la: 0,
    lb: 0,
    aa: 0,
    ab: 0,
    sa: [1, 0],
    sb: [-1, 0],
    ha: [0, 0],
    hb: [0, 0],
    sit: false,
    carry: false,
    blink: false,
  };
  if (kind === 'walk') {
    const g = (f + 3) % 6;
    P.bob = [0, -1, 0][f % 3];
    P.la = A[f];
    P.lb = A[g];
    P.aa = [-1, 0, 1, 1, 0, -1][f];
    P.ab = -P.aa;
    P.sa = [SX[f], SL[f]];
    P.sb = [SX[g], SL[g]];
    P.ha = [HX[f], HL[f]];
    P.hb = [HX[g], HL[g]];
    P.sway = [1, 1, 0, -1, -1, 0][f];
    P.ph = (f / 6) * Math.PI * 2;
  }
  if (kind === 'idle') {
    P.bob = f === 1 ? 1 : 0;
    P.blink = f === 2;
  }
  if (kind === 'sit') {
    P.sit = true;
    P.bob = 6;
  }
  if (kind === 'sithold') {
    P.sit = P.lap = true;
    P.bob = 6;
    P.up = f;
  }
  // one step with the arms kept where they are
  const step = (n: number): void => {
    const q = pose('walk', n === 1 ? 0 : 3);
    Object.assign(P, { la: q.la, lb: q.lb, sa: q.sa, sb: q.sb, bob: q.bob });
  };
  if (kind === 'carry' || kind === 'hands') {
    P.carry = true;
    P.bare = kind === 'hands';
    if (f) step(f);
  }
  if (kind === 'hold') {
    P.hold = true;
    P.bob = f === 1 ? 1 : 0;
    P.blink = f === 2;
    P.up = f === 5 ? 1 : 0;
    if (f === 3 || f === 4) step(f - 2);
  }
  return P;
}
// ---- head ----------------------------------------------------------------
export const HEAD = {
  f: {
    x: 8,
    y: 6,
    rows: [
      '....33444333....',
      '..334444443333..',
      '.33444444433333.',
      '.33444444433333.',
      '.33444444433333.',
      '.33444444433333.',
      '.33444444433333.',
      '.33444444433333.',
      '.33444444433333.',
      '3334444444333332',
      '2334444444333332',
      '2334444444333331',
      '.33444444433332.',
      '.33344444333332.',
      '..333333333332..',
      '....23333322....',
    ],
  },
  b: {
    x: 8,
    y: 6,
    rows: [
      '....33333333....',
      '..333333333333..',
      '.33333333333333.',
      '.33333333333333.',
      '.33333333333333.',
      '.33333333333333.',
      '.33333333333333.',
      '.33333333333333.',
      '.33333333333333.',
      '3333333333333332',
      '2333333333333332',
      '2333333333333331',
      '.23333333333322.',
      '.22333333333222.',
      '..222222222222..',
      '....22222222....',
    ],
  },
  s: {
    x: 8,
    y: 6,
    rows: [
      '....33333333....',
      '..333344444443..',
      '.33334444444443.',
      '.33334444444444.',
      '.33334444444444.',
      '.33333444444444.',
      '.33333444444444.',
      '.33333444444444.',
      '.33333344444444.',
      '.3333233444444..',
      '.3332233444444..',
      '.33321334444444.',
      '.2333233444444..',
      '..223333344444..',
      '...22333333333..',
      '.....222333.....',
    ],
  },
};
// the lower face, rows 12 to 15: age and build show here
const JAW: Record<string, Partial<Record<Side, string[]>>> = {
  lean: {
    f: ['..344444443332..', '..334444433322..', '...3333333332...', '.....233322.....'],
    s: ['.2333444444444..', '..223344444444..', '...22333333333..', '......22333.....'],
  },
  square: {
    f: ['.33444444433332.', '.33344444333332.', '.23333333333322.', '..223333332222..'],
    s: ['.23334444444444.', '..2233444444444.', '...233333333333.', '....2222333332..'],
  },
  round: {
    f: ['3334444444333332', '3334444443333332', '.33333333333332.', '...2333333222...'],
    s: ['233344444444444.', '.22334444444444.', '..2233333333333.', '....2222333.....'],
  },
};
export function head(dir: Side, bob: number, { ears = true, type = 'soft' }: { ears?: boolean; type?: string } = {}): Layer {
  const l = new Layer(),
    h = HEAD[dir],
    j = JAW[type]?.[dir];
  l.stamp(j ? [...h.rows.slice(0, 12), ...j] : h.rows, h.x, h.y + bob, 'skin');
  if (!ears)
    for (let y = 15; y <= 17; y++) {
      if (dir !== 's') {
        l.clear(8, y + bob);
        l.clear(23, y + bob);
      }
    }
  return l;
}
