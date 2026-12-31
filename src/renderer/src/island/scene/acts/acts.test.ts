import { describe, expect, it } from 'vitest';
import { rosterOf, type TownPlace } from '../../../../../shared/town';
import { ACT_ICONS, ACTS, DRAWN_PLACES, isDrawn, playOf, WAY_SECONDS, type TownPlay } from '../../../../../shared/townActs';
import { PIXELS } from '../../icons';
import { project } from '../camera';
import { Crowd } from '../crowd';
import { DOORS } from '../layout';
import { drawPicture, ORIGIN } from '../testPicture';
import { WalkMap } from '../walkmap';
import type { Person } from '../index';
import { roomOf, THERE } from './kinds';
import { ANCHORS, anchorsOf } from './places';
import { anchorFor, nowOf, spotIn } from './player';
import { drawThing, DROPS, ROPE, thingKey, THINGS } from './things';

const map = new WalkMap(), ids = ['a', 'b', 'c', 'd'], roster = rosterOf(ids.map((id, i) => ({ id, name: id, created: String(i) })), null);
const drawn = ACTS.filter(isDrawn).filter((a) => a.versions.some((v) => DRAWN_PLACES.has(v.place) && !a.needs?.startsWith('building:')));
const play = (act: string, role = 0, n = 1, version = 0, from = 0): TownPlay => playOf({ act, version, from, until: 1e12, with: ids.slice(0, n).filter((_, i) => i !== role), role, host: 'a' }, ids[role], roster)!;
const people = (act: string, n = 1, version = 0): Person[] => ids.slice(0, n).map((id, i) => ({ id, name: id, figure: 'kai', at: 'campfire', own: play(act, i, n, version) }));
/** A town with its own clock. */
function town(ms = 0): { c: Crowd; run(s: number): void; jump(s: number): void } {
  const c = new Crowd(map);
  let now = ms;
  c.clock = () => now;
  return { c, run: (s) => { for (let i = 0; i < s * 20; i++) { now += 50; c.tick(0.05); } }, jump: (s) => { now += s * 1000; } };
}

describe('spots of the activities', () => {
  it('every activity shows everybody in it, from both sides, also a few steps off and in a group', () => {
    const pictures = [0, -45].map((yaw) => drawPicture(yaw)), bad = new Set<string>();
    const seenAt = (s: { x: number; y: number }): number => Math.min(...pictures.map((p) => {
      const [u, w, d] = project([s.x, s.y, map.heightAt(s.x, s.y)], p.cam, ORIGIN), fx = Math.round(u), fy = Math.round(w);
      let seen = 0;
      for (let q = fy - 34; q < fy; q++) for (let o = fx - 8; o < fx + 8; o++) if (d - 0.25 - ((fy - q) / 29.39) * 0.5 < (p.look(o, q)?.depth ?? 99)) seen++;
      return seen / (34 * 16);
    }));
    for (const a of ACTS.filter((q) => isDrawn(q) && !q.needs?.startsWith('building:'))) for (const n of new Set([a.people[0], a.people[1]])) a.versions.forEach((_, v) => {
      for (let role = 0; role < n; role++) {
        const p = play(a.id, role, n, v), offs = [0, ...(Array.from({ length: 300 }, (_, q) => nowOf(p, q * 1000).off).includes(1) ? [1] : [])] as (0 | 1)[], places = new Map([[JSON.stringify(p.where), p.where], ...p.steps.filter((q) => q.to).map((q) => [JSON.stringify(q.to), q.to!] as const)]);
        for (const w of places.values()) for (const k of new Set(anchorsOf(w).map((_, q) => { const all = anchorsOf(w), left = new Set(all); let got = anchorFor(p, 'g', w, 0, () => false); for (let z = 0; z < q && got; z++) { left.delete(got); got = anchorFor(p, 'g', w, 0, (y) => !left.has(y)); } return got; }))) {
          if (!k) continue;
          for (const off of offs) { const s = spotIn(map, p, k, off), q = seenAt(s); if (q < 0.55) bad.add(`${w.place ?? w.spot} ${k.at} n${n} role ${role} off ${off} room ${roomOf(a.id)}: ${q.toFixed(2)}`); }
        }
      }
    });
    expect([...bad]).toEqual([]);
  }, 60_000);

  it('can be stood on, are never in a door, and are seen from both sides the town is looked at from', () => {
    const pictures = [0, -45].map((yaw) => drawPicture(yaw)), bad: string[] = [];
    for (const [name, list] of Object.entries(ANCHORS)) for (const { at: [x, y] } of list) {
      const s = map.nearest(x, y, undefined, 0.35);
      if (!s) { bad.push(`${name} ${x},${y} no ground`); continue; }
      if (Object.values(DOORS).some(([a, b]) => Math.hypot(a - s.x, b - s.y) < 0.65)) bad.push(`${name} ${x},${y} in a door`);
      pictures.forEach((p, v) => {
        const [u, w, d] = project([s.x, s.y, map.heightAt(s.x, s.y)], p.cam, ORIGIN), fx = Math.round(u), fy = Math.round(w);
        let seen = 0;
        for (let q = fy - 34; q < fy; q++) for (let o = fx - 8; o < fx + 8; o++) if (d - 0.25 - ((fy - q) / 29.39) * 0.5 < (p.look(o, q)?.depth ?? 99)) seen++;
        if (seen < 34 * 16 * 0.75) bad.push(`${name} ${x},${y} hidden in view ${v}: ${seen}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('there is one for every place an activity that is drawn can be at', () => {
    for (const a of drawn) a.versions.forEach((v, i) => {
      if (!DRAWN_PLACES.has(v.place)) return;
      const p = play(a.id, 0, a.people[0], i);
      for (const w of [p.where, ...p.steps.flatMap((s) => (s.to ? [s.to] : []))]) expect(w.place === 'campfire' || anchorsOf(w).length > 0, `${a.id} ${JSON.stringify(w)}`).toBe(true);
    });
  });
});

describe('things and icons', () => {
  it('every thing of an activity that is drawn has a picture', () => {
    const missing = drawn.flatMap((a) => a.things.flatMap((t) => t.any.filter((w) => !THERE.has(w) && w !== 'skipping rope' && !thingKey(a.id, t.at, w))));
    expect(missing).toEqual([]);
  });
  it('is drawn in its own colours, without black, every picture of it the same size', () => {
    for (const [name, t] of [...Object.entries(THINGS), ['drops', DROPS], ['rope', ROPE]] as const) {
      const d = drawThing(t, name);
      expect(d.w, name).toBe(d.one * t.rows.length);
      for (let i = 0; i < d.data.length; i += 4) if (d.data[i + 3]) expect(d.data[i] + d.data[i + 1] + d.data[i + 2], name).toBeGreaterThan(95);
    }
  });
  it('every icon is 11 by 10', () => {
    for (const k of ACT_ICONS) { expect(PIXELS[k], k).toHaveLength(10); for (const r of PIXELS[k]) expect(r, k).toMatch(/^[.#]{11}$/); }
  });
});

describe('playing it', () => {
  it('goes there on foot, does it, and goes on to the next step', () => {
    const { c, run } = town();
    c.set([{ id: 'a', name: 'a', figure: 'kai', at: 'house1' }]);
    c.set(people('fish_sit'));
    const w = c.all.get('a')!;
    expect(w.pose).toBe('walk');
    expect(c.where('a')).toMatchObject({ moving: true });
    run(14);
    expect(w.pose).toBe('sit');
    expect(c.where('a')).toEqual({ place: 'jetty', moving: false });
    run(54);
    expect(w.pose).toBe('sit'); // the rod stays in the hands
    expect(c.iconOf('a')).toBeNull();
    run(10);
    expect(c.iconOf('a')).toBe('fish');
  });

  it('whoever opens the island in the middle sees the middle', () => {
    const { c } = town(40_000);
    c.set(people('fish_sit'));
    expect(c.all.get('a')).toMatchObject({ pose: 'sit', going: false });
    // On the way from one place to the next they are on the way.
    const far = town(23_000 + 500);
    far.c.set(people('walk_island'));
    const w = far.c.all.get('a')!, end = { ...w.goal };
    expect(w.going).toBe(true);
    far.run(12);
    expect(w.going).toBe(false);
    expect(Math.hypot(w.x - end.x, w.y - end.y)).toBeLessThan(0.05);
  });

  it('two in it stand side by side, look at each other and take the same steps, the second one a moment later', () => {
    for (const act of ['snack_share', 'knit_teach', 'photo_together', 'chess_setup', 'thing_show']) {
      const a = ACTS.find((q) => q.id === act)!, { c, run } = town();
      if (a.places[0] === 'campfire') continue;
      c.set(people(act, 2));
      run(20);
      const [p, q] = ids.slice(0, 2).map((id) => c.all.get(id)!), d = Math.hypot(p.x - q.x, p.y - q.y);
      expect(d, act).toBeGreaterThan(0.56);
      expect(d, act).toBeLessThan(1.7);
      expect((q.x - p.x) * p.hx + (q.y - p.y) * p.hy, act).toBeGreaterThan(0.4);
      expect((p.x - q.x) * q.hx + (p.y - q.y) * q.hy, act).toBeGreaterThan(0.4);
      if (q.own!.now.step !== p.own!.now.step) run(0.5);
      expect(q.own!.now.step, act).toBe(p.own!.now.step);
    }
  });

  it('two different activities at one place take two spots', () => {
    const { c } = town(20_000), [p] = people('picnic'), [q] = people('kite');
    c.set([p, { ...q, id: 'b', name: 'b' }]);
    const [a, b] = [c.all.get('a')!, c.all.get('b')!];
    expect(a.own!.anchor).not.toBe(b.own!.anchor);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.8);
  });

  it('an order, a call or a game ends it at once, in the middle of a step or of a way', () => {
    for (const [act, s] of [['fish_sit', 30], ['walk_island', 4], ['rope_skip', 3], ['dance_solo', 14], ['fire_sit', 30], ['walk_island', 24]] as const) for (const at of ['portal', 'campfire', 'tower', null] as (TownPlace | null)[]) {
      const { c, run } = town();
      c.set(people(act));
      run(s);
      const w = c.all.get('a')!, x = w.x, y = w.y;
      c.set([{ id: 'a', name: 'a', figure: 'kai', at }]);
      expect(w.own, act).toBeNull();
      expect(Math.hypot(w.x - x, w.y - y), act).toBeLessThan(0.01); // nobody jumps
      run(20);
      expect(c.moving, `${act} ${at}`).toBe(false);
      expect(c.playing).toBe(false);
      if (at) expect(c.where('a')!.place, `${act} ${at}`).toBe(at);
      expect(Math.abs(w.z - (w.goal.seat < 0 ? map.heightAt(w.x, w.y) : w.z)), act).toBeLessThan(0.01);
    }
  });

  it('somebody alone takes a walk in the middle of it and comes back, and their things stay where they are', () => {
    const { c, run } = town();
    c.set(people('easel'));
    run(20);
    const w = c.all.get('a')!, was = { x: w.x, y: w.y, base: { ...w.own!.base }, head: [w.hx, w.hy] };
    expect(w.going).toBe(false);
    expect(c.roam('a', () => true, 2, () => 0.3)).toBe(true);
    expect(c.roam('a', () => true)).toBe(false); // on one already
    run(1.5);
    expect([w.x, w.y]).toEqual([was.x, was.y]);
    run(1);
    expect(w.pose).toBe('walk');
    let far = 0, places = new Set<string>(), s = 2.5;
    for (; w.own!.away && s < 40; s += 0.1) { run(0.1); far = Math.max(far, Math.hypot(w.x - was.x, w.y - was.y)); if (w.own!.away) places.add(JSON.stringify([w.own!.base, w.own!.away.head])); }
    expect(far).toBeGreaterThan(3);
    expect(places).toEqual(new Set([JSON.stringify([was.base, was.head])]));
    expect(s).toBeLessThan(32);
    run(8);
    expect(Math.hypot(w.x - was.x, w.y - was.y)).toBeLessThan(2.5); // there, or a few steps about
    expect(w.own!.play.id).toBe('easel');
  });
  it('who sits at the fire stands up for it and sits down again; an order ends it at once', () => {
    const { c, run } = town();
    c.set(people('fire_sit'));
    run(20);
    const w = c.all.get('a')!;
    expect(w.pose).toBe('sit');
    expect(c.roam('a', () => true, 0, () => 0.3)).toBe(true);
    run(2);
    expect(w.pose).toBe('walk');
    run(30);
    expect(w).toMatchObject({ pose: 'sit', going: false });
    expect(c.roam('a', () => true, 0, () => 0.3)).toBe(true);
    run(2);
    c.set([{ id: 'a', name: 'a', figure: 'kai', at: 'portal' }]);
    run(20);
    expect(c.where('a')).toEqual({ place: 'portal', moving: false });
  });
  it('nobody is asked who sleeps, is in it with others, walks already, or could not be seen on the way', () => {
    const { c, run } = town();
    c.set(people('picnic_together', 2)); run(20);
    expect(c.roam('a', () => true)).toBe(false);
    c.set([{ ...people('fish_sit')[0], own: playOf({ act: 'sleep', version: 0, from: 0, until: 1e12, with: [], role: 0 }, 'a', roster)! }]); run(20);
    expect(c.roam('a', () => true)).toBe(false);
    c.set(people('easel')); run(1);
    expect(c.roam('a', () => true)).toBe(false);
    run(20);
    expect(c.roam('a', () => false)).toBe(false);
    expect(c.all.get('a')!.own!.away).toBeNull();
    expect(c.roam('me', () => true)).toBe(false);
  });

  it('a new activity follows the old one from where they stand', () => {
    const { c, run } = town();
    c.set(people('fish_sit'));
    run(20);
    const w = c.all.get('a')!, was = [w.x, w.y];
    c.set([{ ...people('easel')[0], own: play('easel', 0, 1, 0, 20_000) }]);
    expect([w.x, w.y]).toEqual(was);
    run(14);
    expect(w.own!.play.id).toBe('easel');
    expect(w.going).toBe(false);
  });

  it('nobody hops or turns for a player who asked for less movement, and the steps still go on', () => {
    const c = new Crowd(map, true);
    let now = 2000;
    c.clock = () => now;
    c.set(people('rope_skip'));
    const w = c.all.get('a')!, z = w.z;
    for (let i = 0; i < 40; i++) { now += 100; c.tick(0.1); expect(w.z).toBe(z); }
    expect(c.playing).toBe(false);
    expect(c.due).toBeGreaterThan(0);
  });

  it('every activity that is drawn runs through two rounds with nobody off the ground or stuck', () => {
    const bad: string[] = [];
    for (const a of drawn) {
      const { c, jump } = town(), n = a.people[0], p = play(a.id, 0, n), long = p.steps.reduce((q, s) => q + s.seconds + (s.to ? WAY_SECONDS : 0), 0);
      c.onRest = (_, r) => { if (r === 'stuck') bad.push(`${a.id} stuck`); };
      c.set(people(a.id, n));
      for (let t = 0; t < long * 2; t += 1) {
        jump(1);
        for (let i = 0; i < 5; i++) c.tick(0.2);
        for (const w of c.all.values()) if (w.goal.seat < 0 && !w.hop && !map.isFree(w.x, w.y)) bad.push(`${a.id} off the ground at ${t}`);
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  }, 60_000);

  it('knows how far it has come from the clock alone', () => {
    const p = play('bridge_pace'); // walk*5 stand*3 walk*5 stand*3
    expect([1, 6, 9, 14, 17].map((s) => nowOf(p, s * 1000).off)).toEqual([1, 1, 0, 0, 1]);
  });
});
