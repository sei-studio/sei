// Parts added in code for the avatar maker (no paintings): hair, headwear, small extras.
import type { Side } from './types';
import { PARTS } from './parts';
import { ACC } from './access';
const E = '.'.repeat(32),
  blank = () => Array.from({ length: 48 }, () => E);
const set = (r: string[], x: number, y: number, c: string): void => {
  if (x < 0 || x > 31 || y < 0 || y > 47) return;
  r[y] = r[y].slice(0, x) + c + r[y].slice(x + 1);
};
const cp = (n: string, d: Side): string[] => PARTS[n].dirs[d].slice();
const add = (n: string, dirs: Record<Side, string[]>): void => {
  PARTS[n] = { kind: 'hair', dirs };
};
// a round puff with a curly surface, lit from the upper left
const TX = [3, 3, 4, 3, 3, 2, 3, 4, 3, 3, 3, 2, 4, 3];
function puff(r: string[], cx: number, cy: number, R: number): string[] {
  for (let y = Math.floor(cy - R); y <= cy + R; y++)
    for (let x = Math.floor(cx - R); x <= cx + R; x++) {
      const u = (x - cx) / R,
        v = (y - cy) / R,
        q = u * u + v * v;
      if (q > 1.02) continue;
      const l = -(u * 0.7 + v * 0.8),
        n = (x * 5 + y * 3) % 7 === 0 ? 1 : (x * 3 + y * 5) % 6 === 0 ? -1 : 0;
      let t = Math.round(2.7 + l * 1.3 + n);
      if (q > 0.72 && l < 0) t -= 1;
      set(r, x, y, String(Math.max(1, Math.min(5, t))));
    }
  return r;
}
// close hair on the scalp: the buzz cut in full hair tones
const scalp = (d: Side): string[] => cp('buzz', d);
{
  const f = puff(puff(scalp('f'), 7, 8, 4.6), 24, 8, 4.6),
    b = puff(puff(scalp('b'), 7, 8, 4.6), 24, 8, 4.6),
    s = puff(scalp('s'), 12, 8, 4.8);
  add('twopuffs', { f, s, b });
}
{
  const f = puff(scalp('f'), 15.5, 4.6, 4.8),
    b = puff(scalp('b'), 15.5, 4.8, 5),
    s = puff(scalp('s'), 11.5, 5, 4.9);
  add('highpuff', { f, s, b });
}
// cornrows: rows of braids over the scalp, ends hang behind
{
  const f = scalp('f'),
    s = scalp('s'),
    b = scalp('b');
  for (let y = 6; y < 13; y++) for (let x = 0; x < 32; x++) if (f[y][x] !== '.') set(f, x, y, x % 3 === 0 ? '1' : y % 2 ? '4' : '3');
  for (let x = 11; x <= 20; x++) set(f, x, 6, x % 3 === 0 ? '1' : '3');
  for (let y = 6; y < 20; y++)
    for (let x = 0; x < 32; x++) {
      if (s[y][x] !== '.') set(s, x, y, (y + Math.floor(x / 4)) % 3 === 0 ? '1' : x % 2 ? '4' : '3');
      if (b[y][x] !== '.') set(b, x, y, x % 3 === 0 ? '1' : y % 2 ? '4' : '3');
    }
  for (const x0 of [10, 13, 16, 19])
    for (let y = 18; y <= 27 - (x0 === 10 || x0 === 19 ? 1 : 0); y++) {
      set(b, x0, y, y % 2 ? '4' : '2');
      set(b, x0 + 1, y, y % 2 ? '2' : '3');
    }
  for (const x0 of [9, 11])
    for (let y = 18; y <= 26; y++) {
      set(s, x0, y, y % 2 ? '4' : '2');
      set(s, x0 + 1, y, y % 2 ? '2' : '3');
    }
  for (const x0 of [7, 23])
    for (let y = 17; y <= 27; y++) {
      set(f, x0, y, y % 2 ? '3' : '2');
      set(f, x0 + 1, y, y % 2 ? '2' : '3');
    }
  add('cornrows', { f, s, b });
}
// locs: thick ropes with dark gaps, to the shoulder
{
  const f = blank(),
    s = blank(),
    b = blank();
  const rope = (r: string[], x: number, y0: number, y1: number, k = 0): void => {
    for (let y = y0; y <= y1; y++) {
      const q = (y + k) % 5 === 0;
      set(r, x, y, q ? '3' : '4');
      set(r, x + 1, y, q ? '2' : '3');
      if (y < y1 - 1) set(r, x + 2, y, '1');
    }
    set(r, x, y1, '3');
  };
  const cap = (r: string[], rows: number[][]): void =>
    rows.forEach(([y, a, c]) => {
      for (let x = a; x <= c; x++) set(r, x, y, y < 5 ? (x % 4 === 3 ? '3' : '4') : x % 3 === 2 ? '2' : '3');
    });
  cap(f, [
    [3, 12, 19],
    [4, 10, 21],
    [5, 9, 22],
    [6, 8, 23],
  ]);
  for (const [x, y1, k] of [
    [9, 12, 0],
    [12, 11, 2],
    [15, 10, 1],
    [18, 11, 3],
    [21, 12, 0],
  ])
    rope(f, x, 6, y1, k);
  for (const [x, y0, y1, k] of [
    [6, 8, 25, 1],
    [23, 8, 26, 3],
  ])
    rope(f, x, y0, y1, k);
  for (let y = 13; y < 24; y++) {
    set(f, 8, y, '2');
    set(f, 22, y, '2');
  }
  cap(b, [
    [3, 12, 19],
    [4, 10, 21],
    [5, 9, 22],
    [6, 8, 23],
  ]);
  for (let i = 0, x = 6; x <= 24; x += 3, i++) rope(b, x, x === 6 || x === 24 ? 8 : 6, 24 + [1, 3, 2, 3, 1, 3, 1][i], i * 2);
  cap(s, [
    [3, 11, 19],
    [4, 9, 21],
    [5, 8, 22],
    [6, 8, 23],
  ]);
  for (let i = 0, x = 6; x <= 12; x += 3, i++) rope(s, x, x === 6 ? 8 : 6, 24 + [1, 3, 2][i], i * 2);
  for (const [x, y1, k] of [
    [15, 13, 1],
    [18, 11, 2],
    [21, 12, 0],
  ])
    rope(s, x, 6, y1, k);
  add('locs', { f, s, b });
}
// undercut: full top, short sides in the stubble colour
{
  const top = (n: string, d: Side, keep: (x: number, y: number) => boolean): string[] => {
    const r = cp(n, d);
    const z = scalp(d);
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 32; x++)
        if (!keep(x, y)) {
          const c = z[y][x];
          set(r, x, y, c === '.' ? '.' : 'abcde'['12345'.indexOf(c)] || 'b');
        }
    return r;
  };
  const f = top('messy', 'f', (x, y) => y <= 9 || (y <= 15 && x >= 10 && x <= 21));
  for (const x of [8, 9, 22, 23]) for (let y = 9; y <= 14; y++) set(f, x, y, 'b');
  add('undercut', { f, s: top('messy', 's', (x, y) => y <= 10 || (x >= 17 && y <= 15)), b: top('messy', 'b', (x, y) => y <= 11) });
}
// half up: a bun on top of long loose hair
{
  const m = (d: Side, y0: number): string[] => {
    const L = cp('longstraight', d),
      T = cp('topbun', d);
    for (let y = 0; y <= y0; y++) for (let x = 0; x < 32; x++) if (T[y][x] !== '.') set(L, x, y, T[y][x]);
    return L;
  };
  add('halfup', { f: m('f', 9), s: m('s', 8), b: m('b', 9) });
}
// headscarf: wrapped round the face, falls on the shoulders
ACC.hat.headscarf = {
  m: ['hat', 'hat2'],
  f: [
    6,
    4,
    [
      '......33443333......',
      '....334444333333....',
      '...33444433333332...',
      '..3344444333333332..',
      '..3344433333333332..',
      '.334443333333333322.',
      '.3344222222222233 22.',
      '.333............322.',
      '.333............322.',
      '.333............322.',
      '.333............322.',
      '.332............222.',
      '.332............222.',
      '.333............322.',
      '.3332..........3322.',
      '.33432........33322.',
      '..334432222223332...',
      '..3334444433333322..',
      '.33344433333333322..',
      '3334433333322333322.',
      '334433332..23333222.',
      '.33332.......22222..',
    ].map((r) => r.replace(' ', '')),
  ],
  b: [
    6,
    4,
    [
      '......33333333......',
      '....333333333332....',
      '...33333333333332...',
      '..3333333333333332..',
      '..3333333333333322..',
      '.333333333333333322.',
      '.333333333333333322.',
      '.333333333333333322.',
      '.333333333333333322.',
      '.333333333333333322.',
      '.333333333333333222.',
      '.333333333333333222.',
      '..3333333333333222..',
      '..3333333333333222..',
      '..3333233333323222..',
      '..3332333333332222..',
      '..3323333333333222..',
      '.33233333333333322..',
      '.32333333333333332..',
      '..333333333333332...',
      '....3333333332......',
    ],
  ],
  s: [
    [
      6,
      4,
      [
        '......333333........',
        '....3334444433......',
        '...333344444433.....',
        '..33333344444333....',
        '..333333344433332...',
        '.3333333334333......',
        '.3333333333.........',
        '.3333333332.........',
        '.3333333332.........',
        '.3333333332.........',
        '.3333333332.........',
        '.3333333332.........',
        '.3333333332.........',
        '..333333332.........',
        '..3333333332........',
        '..33333333332222....',
        '..3333333333333.....',
        '.333333333333332....',
        '.3333333333333322...',
        '..33333333333332....',
        '....333333332.......',
      ],
    ],
  ],
};
// a bandana knotted at the back, and a bucket hat
ACC.hat.bucket = {
  m: ['hat', 'hat2'],
  f: [
    6,
    3,
    [
      '......44333332......',
      '.....4443333333.....',
      '....444433333332....',
      '....444433333332....',
      '....cccccccccccb....',
      '...44433333333332...',
      '..4444333333333322..',
      '.444433333333333222.',
      '.22222222222222222..',
    ],
  ],
  b: [
    6,
    3,
    [
      '......33333332......',
      '.....3333333333.....',
      '....333333333332....',
      '....333333333332....',
      '....cccccccccccb....',
      '...33333333333332...',
      '..3333333333333322..',
      '.333333333333333222.',
      '.22222222222222222..',
    ],
  ],
  s: [
    [
      6,
      3,
      [
        '......44333332......',
        '.....4443333333.....',
        '....444433333332....',
        '....444433333332....',
        '....cccccccccccb....',
        '...44433333333332...',
        '..4444333333333322..',
        '.444433333333333222.',
        '.22222222222222222..',
      ],
    ],
  ],
};
// earrings, hearing aid, flower crown
const D = ACC.deco;
D.earrings = {
  m: ['trim', 'trim'],
  f: [8, 18, ['4..............4', '3..............3']],
  b: [8, 18, ['3..............3']],
  s: [[13, 18, ['4', '3']]],
};
D.hearing = {
  m: ['band', 'clip2'],
  f: [7, 14, ['.3............3.', '33............33', '.3............3.'].map((r) => r[0] + r.slice(1, 8) + '..' + r.slice(8))],
  b: [7, 14, ['33..............33', '.3..............3.']],
  s: [[12, 13, ['.33', '3..', '33.', '.3.']]],
};
D.flowercrown = {
  m: ['puff', 'clip'],
  f: [8, 6, ['.3c3..3c3.3c3...', '3ccc33ccc3ccc3.3', '.3c3..3c3.3c3.3c']],
  b: [8, 7, ['.3c3..3c3.3c3...', '3ccc33ccc3ccc3..', '.3c3..3c3.3c3...']],
  s: [[8, 6, ['3c3..3c3..3c3...', 'ccc33ccc33ccc3..', '3c3..3c3..3c3...']]],
};
