// Eyes, brows, mouth and the marks of age. Eyes are the first thing people look at, so each style is placed by hand.
import type { Ctx, Expression, Spec } from './types';
import { Layer } from './grid';
// l lash, w white, D/M/B iris dark/mid/bright, g glint
type Legend = Record<string, [string, number]>;
const EY: Record<string, { f: string[]; s: string[]; h: number }> = {
  round: { f: ['.lll', 'lwDg', '.wMM', '..BB'], s: ['lll', 'gDw', 'MM.', 'BB.'], h: 15 },
  soft: { f: ['....', '.lll', 'lwDD', '..MB'], s: ['...', 'lll', 'DDw', 'MB.'], h: 14 },
  sharp: { f: ['ll..', '.lll', '.wDM'], s: ['.ll', 'll.', 'DMw'], h: 15 },
  narrow: { f: ['.lll', '.wDM'], s: ['lll', 'DMw'], h: 16 },
  dot2: { f: ['..D.', '.wM.'], s: ['.D.', '.Mw'], h: 16 },
  dot: { f: ['.ll.', '.ll.', '.ll.'], s: ['ll', 'll', 'll'], h: 15 },
  glow: { f: ['.MM.', 'MBBM', '.MM.'], s: ['MM', 'BM', 'M.'], h: 15 },
  lashes: { f: ['l.ll', '.lll', 'lwDg', '.wMM', '..BB'], s: ['ll.l', 'lll.', 'gDw.', 'MM..', 'BB..'], h: 14 },
  wide: { f: ['.ll.', 'lwwl', 'lDwl', '.ll.'], s: ['ll.', 'wwl', 'Dwl', 'll.'], h: 14 },
  hollow: { f: ['.lll', '.lll', '.lBl', '.ll.'], s: ['.ll', '.ll', 'lB.', '.l.'], h: 14 },
};
export function drawFace(X: Ctx): Layer {
  const { spec, d, P, face } = X,
    l = new Layer(),
    b = P.bob;
  if (spec.faceItem === 'fullmask') return l;
  const patch = { eyepatch: 'L', eyepatch_r: 'R' }[spec.faceItem ?? ''],
    hid = d === 's' && patch === (X.left ? 'L' : 'R');
  const k = spec.eyes || 'round',
    e = EY[k] || EY.round;
  const L = (side: string): Legend => ({
    l: ['lash', 1],
    w: ['white', 3],
    D: [side, 1],
    M: [side, 3],
    B: [side, 4],
    g: ['white', 3],
    s: ['skin', 2],
    b: ['blush', 3],
  });
  const closed = k !== 'hollow' && (P.blink || face === 'happy' || face === 'sleepy');
  const put = (rows: string[], x: number, y: number, leg: Legend, flip = false): Layer => l.stamp(rows, x, y + b, 'skin', leg, flip);
  const old = spec.age === 'old',
    adult = spec.age === 'adult' || old,
    bm = !spec.hair && spec.beard ? 'beard' : 'brow';
  const low = e.h >= 16;
  if (d === 'f') {
    let r = e.f;
    const x1 = 10,
      x2 = 18,
      y = e.h;
    if (closed) {
      r = face === 'happy' ? ['.ll.', 'l..l'] : ['....', 'l..l', '.ll.'];
      put(r, 10, 15 + 1, L('eyeR'));
      put(r, 18, 15 + 1, L('eyeL'));
    } else {
      put(r, x1, y, L('eyeR'));
      put(r, x2, y, L('eyeL'), true);
    }
    if (spec.brows && !spec.skull) {
      const by = low ? 14 : 13,
        st = k === 'sharp' || (spec.mouth === 'stern' && face === 'neutral');
      const br = old ? ['.33.', '3332'] : st ? ['3...', '.333'] : ['.333'];
      const yy = by - (br.length - 1);
      put2(l, br, 10, yy + b, bm);
      put2(l, br, 18, yy + b, bm, true);
    }
    if (old) {
      for (const [x, yy] of [
        [10, 18],
        [11, 18],
        [20, 18],
        [21, 18],
      ])
        l.set(x, yy + b, 'skin', 2);
      if (!spec.beard) {
        l.set(13, 19 + b, 'skin', 2);
        l.set(18, 19 + b, 'skin', 2);
        l.set(12, 20 + b, 'skin', 2);
        l.set(19, 20 + b, 'skin', 2);
      }
      if (!spec.hair) l.span(10 + b, 12, 19, 'skin', 2);
    }
    if (adult && spec.masc) (l.set(16, 18 + b, 'skin', 2), l.set(15, 18 + b, 'skin', 5));
    if (spec.blush || face === 'happy' || face === 'shy') {
      l.span(19 + b, 10, 11, 'blush', 3);
      l.span(19 + b, 20, 21, 'blush', 3);
    }
    if (spec.freckles)
      for (const [x, yy] of [
        [10, 19],
        [12, 18],
        [13, 19],
        [18, 19],
        [19, 18],
        [21, 19],
      ])
        l.set(x, yy + b, 'freckle', 2);
    if (spec.plaster) {
      l.span(18 + b, 18, 21, 'plaster', 4);
      l.set(19, 19 + b, 'plaster', 3);
    }
    mouth(l, face, spec, b);
  } else {
    const side = X.left ? 'eyeR' : 'eyeL';
    if (closed && !hid) put(face === 'happy' ? ['.ll', 'l..'] : ['...', 'lll'], 19, 16, L(side));
    else if (!hid) put(e.s, 19, e.h, L(side));
    if (spec.brows && !hid && !spec.skull) put2(l, old ? ['.33', '332'] : ['333'], 19, (low ? 14 : 13) + b - (old ? 1 : 0), bm);
    if (old) {
      l.set(19, 18 + b, 'skin', 2);
      if (!spec.beard) l.set(19, 20 + b, 'skin', 2);
    }
    if (spec.blush || face === 'happy' || face === 'shy') l.span(19 + b, 18, 19, 'blush', 3);
    if (spec.freckles)
      for (const [x, yy] of [
        [17, 19],
        [19, 18],
        [20, 19],
      ])
        l.set(x, yy + b, 'freckle', 2);
    if (spec.plaster && !X.left) l.span(18 + b, 18, 20, 'plaster', 4);
    if (spec.skull) {
      l.span(20 + b, 18, 21, 'lash', 1);
      l.set(19, 20 + b, 'skin', 4);
      l.set(21, 20 + b, 'skin', 4);
    } else if (face === 'surprised') {
      l.set(21, 20 + b, 'mouth', 1);
      l.set(21, 21 + b, 'mouth', 2);
    } else if (face === 'sad') {
      l.set(21, 20 + b, 'skin', 1);
      l.set(20, 21 + b, 'skin', 1);
    } else if (face === 'happy' || (face === 'neutral' && (spec.mouth === 'smile' || spec.mouth === 'grin'))) {
      l.set(20, 20 + b, 'mouth', 1);
      l.set(21, 20 + b, 'mouth', 1);
      l.set(19, 19 + b, 'skin', 1);
    } else l.set(21, 20 + b, 'skin', 1);
  }
  return l;
}
const put2 = (l: Layer, rows: string[], x: number, y: number, m: string, flip = false): Layer => l.stamp(rows, x, y, m, {}, flip);
function mouth(l: Layer, face: Expression, spec: Spec, b: number): void {
  const y = 20 + b;
  if (spec.skull) {
    for (let x = 12; x <= 19; x++) l.set(x, y, x % 2 ? 'skin' : 'lash', x % 2 ? 4 : 1);
    l.set(15, 18 + b, 'lash', 1);
    l.set(16, 18 + b, 'lash', 1);
    return;
  }
  if (face === 'surprised') {
    for (const x of [15, 16]) {
      l.set(x, y, 'mouth', 1);
      l.set(x, y + 1, 'mouth', 2);
    }
    return;
  }
  if (face === 'sad') {
    l.set(14, y + 1, 'skin', 1);
    l.set(15, y, 'skin', 1);
    l.set(16, y, 'skin', 1);
    l.set(17, y + 1, 'skin', 1);
    return;
  }
  const m = face === 'happy' ? 'grin' : face === 'neutral' ? spec.mouth : 'neutral';
  if (m === 'grin') {
    l.span(19 + b, 14, 17, 'mouth', 1);
    l.span(y, 14, 17, 'white', 3);
    l.set(14, y, 'mouth', 1);
    l.set(17, y, 'mouth', 1);
    l.span(y + 1, 15, 16, 'mouth', 2);
  } else if (m === 'smile') {
    l.set(14, 19 + b, 'skin', 1);
    l.set(17, 19 + b, 'skin', 1);
    l.set(15, y, 'mouth', 1);
    l.set(16, y, 'mouth', 1);
  } else if (m === 'stern') {
    l.span(y, 14, 17, 'skin', 1);
  } else {
    l.set(15, y, 'skin', 1);
    l.set(16, y, 'skin', 1);
  }
}
