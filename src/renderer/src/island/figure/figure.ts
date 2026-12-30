// Puts one figure together for a direction and a pose. The order of layers decides what covers what.
import type { Cell, Ctx, Dir, Expression, Palette, Pose, Put, PutOptions, Side, Spec } from './types';
import { Layer, Sprite } from './grid';
import { head } from './body';
import { drawFace } from './face';
import * as C from './clothes';
import { beingHead, whole } from './beings';
import { hairLayers } from './hair';
import { accessories, held, hoodDown } from './access';
// checked cloth: a grid of the second colour over shirt and sleeves
const chk = (l: Layer, P: Pose): Layer =>
  l.map((m, t, x, y) =>
    m === 'top'
      ? (x + 1) % 4 === 0 || (y - P.bob + 1) % 4 === 0
        ? ['top2', (x + 1) % 4 === 0 && (y - P.bob + 1) % 4 === 0 ? Math.max(1, t - 1) : t]
        : 0
      : 0,
  );
export function figure(spec: Spec, dir: Dir, P: Pose, opt: { pal: Palette; face?: Expression }): Cell {
  if (spec.h) P = { ...P, bob: P.bob + spec.h };
  if (spec.held && !P.carry && !P.hold && !P.sit) {
    P = { ...P };
    if (dir === 'l' || dir === 'r') {
      P.ha = [5, 3];
    }
  }
  if (spec.whole) return whole(spec, dir, P, opt);
  const s = new Sprite(),
    left = dir === 'l',
    d: Side = dir === 'f' || dir === 'b' ? dir : 's';
  const X: Ctx = { spec, d, left, P, face: opt.face || 'neutral' };
  const hair = hairLayers(X),
    ex = accessories(X);
  if (spec.head === 'boxbot' && !spec.hat) ex.top.push(...accessories({ ...X, spec: { c: {}, deco: spec.boxy ? ['antenna'] : [] } }).top);
  if (spec.head) ex.head = [beingHead(X)];
  const layerOf = (e: Exclude<Put, null | undefined>): Layer => (e instanceof Layer ? e : e.l);
  const optsOf = (e: Exclude<Put, null | undefined>): PutOptions | undefined => (e instanceof Layer ? undefined : e.o);
  const put = (list: Put[] | undefined, o?: PutOptions): void => {
    for (const e of list ?? []) if (e) s.add(layerOf(e), { ...o, ...optsOf(e) });
  };
  const body = (list: Put[] | undefined, o?: PutOptions): void =>
    put(
      (list ?? []).map((e) => e && { l: C.widen(layerOf(e), X), o: optsOf(e) }),
      o,
    );
  const L = { line: 1 };
  if (d !== 'b') {
    body(C.capeBack(X));
    put(hair.behind, L);
    put(ex.behind, L);
  }
  if (d === 's') body([spec.check ? chk(C.arm(X, 'b'), P) : C.arm(X, 'b')], L);
  const T_ = C.torso(X),
    AR = (k: 'a' | 'b'): Layer => {
      const l = C.arm(X, k);
      return spec.check ? chk(l, P) : l;
    };
  if (spec.check) T_.forEach((e) => e && chk(layerOf(e), P));
  body(C.legs(X), L);
  body(T_, L);
  body(C.skirt(X), L);
  {
    const a = C.apronLayer(X);
    if (a) body([a], L);
  }
  if (d === 'f') {
    body([AR('a'), AR('b')], L);
    body(C.over(X), L);
  }
  if (d === 's') {
    body([AR('a')], L);
    body(C.capeSide(X), L);
  }
  if (d === 'b') {
    body([AR('a'), AR('b')], L);
    body(C.capeBack(X), L);
    put(ex.behind, L);
  }
  if (d === 's') put([held(X)], L);
  put(ex.neck, L);
  put([d === 'b' ? null : hoodDown(X)], L);
  put(ex.head || [head(d, P.bob, { ears: !spec.noears && spec.ears !== 'elf', type: spec.head_type })], L);
  put(ex.face, { shade: true });
  if (d === 'b') {
    put([hoodDown(X)], L);
  }
  put(hair.top, L);
  put(hair.over, L);
  // eyes go on last, but never over a lock that is meant to cover one
  if (d !== 'b' && !ex.head) put([C.uncover(drawFace(X), hair.top?.[0], X)], { shade: false });
  put(ex.glasses, { shade: false });
  put(ex.top, { line: 0 });
  if (d !== 's') put([held(X)], { line: 0 });
  if (P.carry && !P.bare) put([C.box(X)], { line: 0 });
  s.outline();
  return s.render(opt.pal, left);
}
