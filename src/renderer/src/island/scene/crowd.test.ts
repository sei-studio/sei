import { toViewer } from './camera';
import { describe, expect, it } from 'vitest';
import { Crowd, frameOf, GAP, type WalkResult } from './crowd';
import { BUILDING_IDS, SEATS, SPOTS } from './layout';
import { WalkMap } from './walkmap';
import type { BuildingId, Person } from './index';

const map = new WalkMap();
const person = (id: string, at?: BuildingId): Person => ({ id, name: id, figure: 'kai', at });
const run = (c: Crowd, s: number): void => { for (let i = 0; i < s * 30; i++) c.tick(1 / 30); };
/** What a walk came to, readable without waiting. */
const watch = (p: Promise<WalkResult>): { r: WalkResult | null } => { const o = { r: null as WalkResult | null }; void p.then((r) => { o.r = r; }); return o; };
const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
const apart = (c: Crowd): number => { const w = [...c.all.values()]; let d = 9; w.forEach((a, i) => w.slice(i + 1).forEach((b) => { d = Math.min(d, Math.hypot(a.x - b.x, a.y - b.y)); })); return d; };

describe('people on the island', () => {
  it('walks to a building and arrives once', async () => {
    const c = new Crowd(map);
    c.set([person('me', 'yourHouse')]);
    const w = watch(c.walk('me', 'portal'));
    run(c, 1); await settle();
    expect(w.r).toBeNull();
    expect(c.moving).toBe(true);
    run(c, 20); await settle();
    expect(w.r).toBe('arrived');
    expect(c.moving).toBe(false);
  });

  it('whoever changes place unseen is there at once and keeps the walk of nobody else', async () => {
    const c = new Crowd(map);
    c.set([person('me', 'yourHouse'), person('sui', 'house1')]);
    const w = watch(c.walk('sui', 'guild'));
    c.set([person('me', 'yourHouse'), person('sui', 'campfire')], true);
    await settle();
    expect(w.r).toBe('replaced');
    expect(c.moving).toBe(false);
    expect(c.all.get('sui')).toMatchObject({ pose: 'sit', goal: { building: 'campfire' } });
    expect([...c.all.values()].map((q) => q.n).sort()).toEqual([0, 1]);
  });

  it('the keys lead somebody step by step, along walls and never off the ground', () => {
    const c = new Crowd(map);
    c.set([person('me', 'yourHouse'), person('sui', 'campfire')]);
    const me = c.all.get('me')!;
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1]]) {
      let far = 0;
      for (let i = 0; i < 80; i++) {
        const was = [me.x, me.y];
        c.stride('me', dx, dy);
        run(c, 0.1);
        expect(map.isFree(me.x, me.y)).toBe(true);
        far += (me.x - was[0]) * dx + (me.y - was[1]) * dy;
        // Never a detour: no more than a tenth of a second on foot, and never backwards.
        expect(Math.hypot(me.x - was[0], me.y - was[1])).toBeLessThan(0.4);
      }
      expect(far).toBeGreaterThan(-0.5);
    }
    run(c, 2);
    expect(c.moving).toBe(false);
    // Somebody who sits gets up first.
    expect(['left', 'right', 'up', 'down'].some((_, i) => c.stride('sui', [-1, 1, 0, 0][i], [0, 0, -1, 1][i]))).toBe(true);
    run(c, 2);
    expect(c.all.get('sui')!.pose).toBe('stand');
    expect(c.stride('nobody', 1, 0)).toBe(false);
    expect(c.stride('me', 0, 0)).toBe(false);
  });

  it('a new walk replaces the old one from where the figure is', async () => {
    const c = new Crowd(map);
    c.set([person('me', 'yourHouse')]);
    const a = watch(c.walk('me', 'portal'));
    run(c, 1);
    const me = c.all.get('me')!, was = [me.x, me.y], b = watch(c.walk('me', 'guild'));
    expect([me.x, me.y]).toEqual(was);
    await settle();
    expect(a.r).toBe('replaced');
    run(c, 25); await settle();
    expect(b.r).toBe('arrived');
    expect(me.goal.building).toBe('guild');
  });

  it('never leaves walkable ground between any two buildings, except for the step onto a stump', () => {
    const c = new Crowd(map);
    c.set([person('me', 'yourHouse')]);
    const me = c.all.get('me')!;
    for (const a of BUILDING_IDS) for (const b of BUILDING_IDS) if (a !== b) for (const to of [a, b]) {
      void c.walk('me', to);
      for (let i = 0; i < 1200 && c.moving; i++) { c.tick(1 / 30); if (!me.hop && me.pose !== 'sit') expect(map.isFree(me.x, me.y), `${a} to ${b} at ${me.x},${me.y}`).toBe(true); }
      expect(c.moving).toBe(false);
      expect(me.goal.building).toBe(to);
    }
  }, 60000);

  it('nobody rests on somebody else, however many come to one place', () => {
    for (const to of BUILDING_IDS) {
      const c = new Crowd(map), ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
      c.set(ids.map((i) => person(i)));
      expect(apart(c)).toBeGreaterThan(0.5);
      for (const i of ids) void c.walk(i, to);
      run(c, 40);
      expect(c.moving).toBe(false);
      expect(apart(c), to).toBeGreaterThanOrEqual(0.49);
    }
    const c = new Crowd(map);
    c.set(['a', 'b', 'c'].map((i) => person(i)));
    for (const i of ['a', 'b', 'c']) void c.walk(i, { x: 7.2, y: 8.2 });
    run(c, 20);
    expect(apart(c)).toBeGreaterThanOrEqual(GAP - 1e-6);
  });

  it('sits down at the fire while there is room and stands up to leave', async () => {
    const c = new Crowd(map), ids = Array.from({ length: SEATS.length + 2 }, (_, i) => `p${i}`);
    c.set(ids.map((i) => person(i, 'campfire')));
    const sitting = [...c.all.values()].filter((w) => w.pose === 'sit');
    expect(sitting).toHaveLength(SEATS.length);
    expect(frameOf(sitting[0], 0, false)).toBe(9);
    const id = sitting[0].person.id, again = watch(c.walk(id, 'campfire')); await settle();
    expect(again.r).toBe('arrived');
    const w = watch(c.walk(id, 'tower'));
    run(c, 20); await settle();
    expect(w.r).toBe('arrived');
    expect(map.isFree(sitting[0].x, sitting[0].y)).toBe(true);
    const back = watch(c.walk(id, 'campfire'));
    run(c, 20); await settle();
    expect(back.r).toBe('arrived');
    expect(sitting[0].pose).toBe('sit');
  });

  it('changes its mind in the middle of sitting down or standing up', async () => {
    const c = new Crowd(map);
    c.set([person('a', 'campfire')]);
    const a = c.all.get('a')!;
    void c.walk('a', 'guild'); c.tick(0.1);
    expect(a.hop).not.toBeNull();
    const back = watch(c.walk('a', 'campfire'));
    run(c, 5); await settle();
    expect(back.r).toBe('arrived');
    expect(a.pose).toBe('sit');
    void c.walk('a', 'tower'); run(c, 20); void c.walk('a', 'campfire');
    for (let i = 0; i < 900 && !a.hop; i++) c.tick(1 / 30);
    const off = watch(c.walk('a', 'workshop'));
    run(c, 25); await settle();
    expect(off.r).toBe('arrived');
    expect(a.goal.building).toBe('workshop');
  });

  it('walks when `at` changes, and only then', () => {
    const c = new Crowd(map);
    c.set([person('a', 'guild')]);
    c.set([{ ...person('a', 'guild'), speech: 'hi' }]);
    expect(c.moving).toBe(false);
    c.set([person('a', 'tower')]);
    expect(c.moving).toBe(true);
    run(c, 25);
    expect(c.all.get('a')!.goal.building).toBe('tower');
  });

  it('settles every promise: people who leave, unknown people, impossible places', async () => {
    const c = new Crowd(map);
    c.set([person('a')]);
    const a = watch(c.walk('a', 'portal')), b = watch(c.walk('nobody', 'portal')), d = watch(c.walk('a', { x: NaN, y: 1 }));
    c.set([]);
    await settle();
    expect([a.r, b.r, d.r]).toEqual(['replaced', 'replaced', 'replaced']);
    expect(c.all.size).toBe(0);
  });

  it('goes to the bridge, the jetty and the tree, stands there and sits on the ground', async () => {
    for (const to of Object.keys(SPOTS) as (keyof typeof SPOTS)[]) {
      const c = new Crowd(map);
      c.set([person('me', 'yourHouse')]);
      const w = watch(c.walk('me', to));
      run(c, 25); await settle();
      expect(w.r, to).toBe('arrived');
      const me = c.all.get('me')!;
      expect(Math.hypot(me.x - SPOTS[to].at[0], me.y - SPOTS[to].at[1])).toBeLessThan(0.3);
      expect(c.where('me')).toEqual({ place: to, moving: false });
      c.set([{ ...person('me', 'yourHouse'), sit: true }]);
      expect(frameOf(me, 0, false)).toBe(9);
      const off = watch(c.walk('me', 'guild'));
      run(c, 25); await settle();
      expect(off.r, `up from ${to}`).toBe('arrived');
    }
  });

  it('says how every walk ended, also one that set() started', () => {
    const c = new Crowd(map), ends: string[] = [];
    c.onRest = (id, r) => ends.push(`${id} ${r}`);
    c.set([person('a', 'guild'), person('b', 'tower')]);
    expect(ends).toEqual([]);
    c.set([{ ...person('a'), at: 'bridge' }, person('b', 'tower')]);
    expect(c.where('a')).toEqual({ place: 'bridge', moving: true });
    run(c, 20);
    expect(ends).toEqual(['a arrived']);
    c.set([{ ...person('a'), at: 'jetty' }, person('b', 'tower')]);
    run(c, 1);
    c.set([{ ...person('a'), at: 'campfire' }, person('b', 'tower')]);
    run(c, 25);
    expect(ends).toEqual(['a arrived', 'a arrived']);
    (c.map as { path: unknown }).path = () => null;
    c.set([{ ...person('a'), at: 'guild' }, person('b', 'tower')]);
    delete (c.map as { path?: unknown }).path;
    expect(ends.at(-1)).toBe('a stuck');
    expect(c.where('a')).toEqual({ place: 'campfire', moving: false });
  });

  it('stops in the middle of a walk', () => {
    const c = new Crowd(map);
    c.set([person('a', 'yourHouse')]);
    c.set([person('a', 'portal')]);
    run(c, 1.5);
    const a = c.all.get('a')!, was = [a.x, a.y];
    c.set([{ ...person('a'), at: null }]);
    run(c, 1);
    expect(c.moving).toBe(false);
    expect(Math.hypot(a.x - was[0], a.y - was[1])).toBeLessThan(0.3);
  });

  it('rests beside the person they follow as the player sees it, whichever way the island is turned', () => {
    for (const yaw of [0, 90, 180, 270]) {
      const c = new Crowd(map);
      c.view = toViewer(yaw);
      c.set([person('me', 'yourHouse'), { ...person('sui', 'house1'), follows: 'me' }]);
      for (const to of [{ x: 6.6, y: 6.1 }, { x: 13.7, y: 7.9 }, { x: 8.2, y: 7.2 }]) {
        void c.walk('me', to);
        run(c, 25);
        const me = c.all.get('me')!, sui = c.all.get('sui')!, [vx, vy] = c.view;
        // Across the picture, not one behind the other.
        expect(Math.abs((sui.x - me.x) * vy - (sui.y - me.y) * vx), `${yaw} ${JSON.stringify(to)}`).toBeGreaterThan(0.5);
      }
    }
  });

  it('follows across the whole island, a little behind, and rests beside', () => {
    const c = new Crowd(map);
    const both = (follows?: string): Person[] => [person('me', 'yourHouse'), { ...person('sui', 'house1'), follows }, { ...person('pip', 'house2'), follows }];
    c.set(both());
    c.set(both('me'));
    run(c, 15);
    const at = (id: string): [number, number] => { const w = c.all.get(id)!; return [w.x, w.y]; };
    const far = (id: string): number => Math.hypot(at(id)[0] - at('me')[0], at(id)[1] - at('me')[1]);
    expect(far('sui')).toBeLessThan(1.3);
    for (const to of ['portal', 'house4', { x: 6.9, y: 8.9 }, 'jetty'] as const) {
      void c.walk('me', to);
      run(c, 1.5);
      expect(c.all.get('sui')!.pose).toBe('walk');
      let most = 0;
      for (let i = 0; i < 25 * 30; i++) { c.tick(1 / 30); most = Math.max(most, far('sui')); }
      expect(most).toBeLessThan(4);
      expect(far('sui'), JSON.stringify(to)).toBeLessThan(1.3);
      expect(far('sui')).toBeGreaterThanOrEqual(GAP - 1e-6);
      expect(c.moving).toBe(false);
    }
    void c.walk('me', 'campfire'); run(c, 25);
    expect([...c.all.values()].map((w) => w.pose)).toEqual(['sit', 'sit', 'sit']);
    // Told to stay there, she does not go along any more.
    c.set([person('me', 'yourHouse'), person('sui', 'campfire'), { ...person('pip', 'house2'), follows: 'me' }]);
    void c.walk('me', 'guild'); run(c, 25);
    expect(c.where('sui')?.place).toBe('campfire');
    expect(far('pip')).toBeLessThan(1.3);
  });

  it('walks after somebody who is steered with the keys, step by step', () => {
    const c = new Crowd(map);
    c.set([person('me', 'guild'), { ...person('sui', 'guild'), follows: 'me' }]);
    run(c, 5);
    const me = c.all.get('me')!, sui = c.all.get('sui')!;
    for (let i = 0; i < 30; i++) { void c.walk('me', { x: me.x + 0.02, y: me.y + 0.3 }); run(c, 0.1); }
    expect(sui.walked).toBeGreaterThan(0.5);
  });

  it('a gesture ends where it began', () => {
    const c = new Crowd(map);
    c.set([person('a', 'guild')]);
    const a = c.all.get('a')!, z = a.z;
    for (const g of ['wave', 'dance', 'laugh', 'hug'] as const) {
      c.gesture('a', g);
      let top = 0;
      for (let i = 0; i < 120; i++) { c.tick(1 / 30); top = Math.max(top, a.z - z); }
      expect(top, g).toBeGreaterThan(0.02);
      expect(a.z).toBeCloseTo(z, 5);
      expect(c.moving).toBe(false);
    }
  });
});
