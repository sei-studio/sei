/** Houses, things and lands that come by and by (T845): every part can be drawn, nothing hangs below the lawn, and nothing closes a way. */
import { describe, expect, it } from 'vitest';
import { landAt, PARTS, PLANTS, SLOTS, standsOnGround, TUNING, tonesOf } from '../../../../../shared/grow';
import { R } from '../math';
import { AXIS, camera, project } from '../camera';
import { DOORS, itemOf, PIVOT, SPOTS } from '../layout';
import { WalkMap } from '../walkmap';
import { readModel } from '../dev/soft';
import type { Cloud } from '../cloud';
import { Dresser, type HouseView } from './dress';
import { canStand, lampsOf, modelOf, thingOf } from './make';
import { PATHS, PIECES, TRIMS } from './parts';
import { DRAWN_ISLETS, LANDS, OPEN, placeOf, YARD } from './places';
import { inTurns, lanternsOf, planOf, type GrowView } from './plan';

const HOUSES = ['yourHouse', 'house1', 'house2', 'house3', 'house4', 'house5'] as const;
const lowest = (c: Cloud): number => { let z = Infinity; for (let i = 0; i < c.n; i++) z = Math.min(z, c.lo[2] + c.P[i * 4 + 2] / R); return z; };
const empty: GrowView = { houses: {}, ground: {}, lands: 0, stage: 0 };

describe('the parts', () => {
  it('can all be drawn', () => {
    for (const p of PARTS.values()) {
      if (p.slot && p.id !== 'painted stars') expect(p.id in PIECES || p.id in PATHS || p.id in TRIMS, p.id).toBe(true);
      if (standsOnGround(p.id)) expect(canStand(p.id), p.id).toBe(true);
    }
    for (const p of PLANTS) for (const s of p.stages) expect(canStand(s.art), s.art).toBe(true);
  });
  it('stand on the ground, not in it, and are small enough for their place', () => {
    for (const id of [...PARTS.keys()].filter(standsOnGround).concat(PLANTS.flatMap((p) => p.stages.map((s) => s.art)))) {
      const m = modelOf(id), c = thingOf({ part: id }, m ? readModel(m) : null);
      expect(c.n, id).toBeGreaterThan(20);
      expect(lowest(c), id).toBeGreaterThanOrEqual(0);
      expect(lowest(c), id).toBeLessThan(0.12);
      for (const a of [0, 1]) { let most = 0; for (let i = 0; i < c.n; i++) most = Math.max(most, Math.abs(c.lo[a] + c.P[i * 4 + a] / R)); expect(most, id).toBeLessThan(1); }
    }
  }, 40_000);
});

describe('a house', () => {
  it.each(HOUSES)('%s takes a part in every place, never under its plot, and is the same each time', (id) => {
    const { model } = itemOf(id), raw = readModel(model), d = new Dresser(model, raw), bare = d.make({ slots: {}, paint: {} });
    expect(bare.n).toBe(raw.n);
    for (const slot of SLOTS) {
      const part = [...PARTS.values()].find((p) => p.slot === slot && p.how.by !== 'start' && p.id !== 'painted stars')!.id, [, own] = d.split({ slots: { [slot]: { part } }, paint: {} });
      expect(own.n, `${slot} ${part}`).toBeGreaterThan(10);
      expect(lowest(own), `${slot} ${part}`).toBeGreaterThanOrEqual(0);
    }
    const v: HouseView = { slots: { roof_top: { part: 'flag' }, garden_left: { part: 'lamp post' } }, paint: { roof: '#4a7a8a' } }, a = d.split(v), b = d.split(v);
    expect(a[0]).toEqual(b[0]);
    expect(lampsOf(a[1])).toHaveLength(1);
  }, 40_000);
});

it('the lantern on the beach has light once the land is finished', () => {
  const at = (lands: number, stage: number) => lanternsOf(planOf({ houses: {}, ground: {}, lands, stage }));
  expect(at(2, 2)).toEqual([]);
  expect(at(3, 0)).toEqual([[[0.55, 18.8, 1.5]]]);
});
it('a house full of lights leaves some for the others', () => { expect(inTurns([['a', 'b', 'c'], [], ['x'], ['m', 'n']])).toEqual(['a', 'x', 'm', 'b', 'n', 'c']); });

describe('the places', () => {
  it('leave every door and spot on foot, and nobody can stand in one', () => {
    const map = new WalkMap();
    for (const [x, y] of [...Object.values(DOORS), ...Object.values(SPOTS).map((s) => s.at)]) expect(map.nearest(x, y, undefined, 0.35), `${x} ${y}`).not.toBeNull();
    for (const [x, y] of [...OPEN, ...Object.values(YARD).flat()]) { expect(map.isFree(x, y), `${x} ${y}`).toBe(false); expect(Number.isNaN(map.heightAt(x, y)), `${x} ${y}`).toBe(false); }
  });
  it('are as many as the rules hand out', () => {
    expect(OPEN).toHaveLength(TUNING.spots);
    for (const y of Object.values(YARD)) expect(y.length).toBeGreaterThanOrEqual(6);
    for (let n = 0; n < 5 + DRAWN_ISLETS; n++) { const l = landAt(n); expect(placeOf(l.id)!.spots.length, l.id).toBe(l.spots); }
    expect(Object.keys(LANDS)).toEqual([0, 1, 2, 3, 4].map((n) => landAt(n).id));
  });
});

describe('the colours', () => {
  it('only the stone cottage and the timber house get another roof', () => {
    expect(HOUSES.filter((h) => tonesOf(h, 'roof').length > 0).map((h) => itemOf(h).model)).toEqual(['stone-cottage', 'timber-house']);
    for (const h of HOUSES) expect(tonesOf(h, 'wall')).toEqual([]);
  });
  it('nothing that may get tall stands at the lantern on the beach, or in front of it from either side', () => {
    const [lx, ly] = [0.2 + 0.18, 18.8];
    for (const [x, y] of LANDS.shore.spots) for (const [fx, fy] of [[Math.SQRT1_2, Math.SQRT1_2], [0, 1]]) {
      const before = (x - lx) * fx + (y - ly) * fy, beside = Math.abs((x - lx) * fy - (y - ly) * fx);
      expect(before < -1 || beside > 0.9, `${x} ${y}`).toBe(true);
    }
  });
});

it('no place of any land is under the buttons in the two lower corners, in a window of 1440x900 or 1280x800', () => {
  const ids = [...Object.keys(LANDS), ...Array.from({ length: DRAWN_ISLETS }, (_, i) => `islet ${i + 1}`)];
  for (const [w, h] of [[1440, 900], [1280, 800]]) for (const deg of [0, 315]) for (const id of ids) {
    const p = placeOf(id)!;
    for (const [x, y] of p.spots) {
      const q = project([x, y, p.z], camera(deg), [...PIVOT, 0, 0]), left = q[0] + w / 2, low = h - (q[1] - AXIS + (h + 34) / 2);
      expect(low > 132 || (left > 228 && left < w - 326), `${id} ${x} ${y} at ${w}, ${deg}`).toBe(true);
    }
  }
});

describe('the plan', () => {
  it('shows a land as a first bit, then its ground, then finished', () => {
    const at = (lands: number, stage: number): ReturnType<typeof planOf> => planOf({ ...empty, lands, stage, ground: { 'meadow:0': { part: 'lamp post' } } });
    expect(at(0, 0)).toEqual({ houses: [], things: [], lands: [], decor: [] });
    expect([at(0, 1).lands.map((l) => l.file), at(0, 1).things.length]).toEqual([['step'], 0]);
    expect([at(0, 2).lands.map((l) => l.file), at(0, 2).things.length]).toEqual([['meadow'], 1]);
    expect(at(1, 0).decor.length).toBeGreaterThan(at(0, 2).decor.length);
    expect(at(5, 1).lands.map((l) => l.file)).toEqual(['meadow', 'firs', 'shore', 'ruins', 'cave', 'step']);
  });
  it('draws no more islets than there is room for, however many there are', () => {
    expect(planOf({ ...empty, lands: 500 }).lands).toHaveLength(5 + DRAWN_ISLETS);
  });
  it('leaves an untouched house alone', () => {
    const v = { slots: {}, paint: {} };
    expect(planOf({ ...empty, houses: { yourHouse: v, house2: { ...v, yard: [{ part: 'barrel' }] } } })).toMatchObject({ houses: [], things: [{ part: { part: 'barrel' } }] });
  });
});
