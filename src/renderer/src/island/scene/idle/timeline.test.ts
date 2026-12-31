import { describe, expect, it } from 'vitest';
import { AXIS, project, camera, STEP } from '../camera';
import { Crowd, SPEED } from '../crowd';
import { DOORS, ITEMS, LAND, MODELS, PIVOT, STROLL } from '../layout';
import type { Vec3 } from '../math';
import { WalkMap } from '../walkmap';
import { somebody } from './show';
import { liveTown } from './testTown';
import { dice, MOVE_S, panOf, room, Round, seat, sizes, uvOf, VIEWS, Way, withSizes, ZOOM_S, type Frame, type Move, type Pose, type Somebody, type World } from './timeline';

// ---- an island without a screen

const TOWN: Vec3[] = [
  ...LAND.flatMap((b) => b.x.flatMap((x) => b.y.map((y): Vec3 => [x, y, b.z]))),
  ...ITEMS.flatMap((i) => { const m = MODELS[i.model].box; return [0, 1].flatMap((x) => [0, 1].map((y): Vec3 => [i.at[0] + m[x][0], i.at[1] + m[y][1], i.at[2] + m[1][2]])); }),
];
/** Land that grew, far out on two sides. */
const FAR: Vec3[] = [[-14, 4, 1], [-9, 9, 1], [24, 16, 2.3], [19, 11, 0]];
const edges = (pts: Vec3[], yaw: number): [number, number, number, number] => {
  const q = pts.map((p) => project(p, camera(yaw), [PIVOT[0], PIVOT[1], 0, 0])), u = q.map((p) => p[0]), v = q.map((p) => p[1]);
  return [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)];
};
/** The same framing as in engine.ts. */
function frameOf(w: number, h: number, dpr: number, far = false): Frame {
  const f = Array.from({ length: 8 }, (_, n) => edges(TOWN, n * STEP)), iw = 2 * Math.max(...f.map((e) => Math.max(e[1], -e[0]))), ih = 2 * Math.max(...f.map((e) => Math.max(e[3] - AXIS, AXIS - e[2])));
  const fit = Math.max(1, Math.floor(Math.min((w * 1.02) / iw, h / (ih * 1.02)))), made = new Map<number, [number, number, number, number]>();
  return { w, h, fit, most: Math.max(fit + 2, Math.ceil(2.7 * dpr)), reach: (y) => { if (!made.has(y)) made.set(y, edges(far ? [...TOWN, ...FAR] : TOWN, y)); return made.get(y)!; } };
}
const SCREENS: [string, Frame][] = [['laptop', frameOf(1440, 900, 1)], ['fine screen', frameOf(2880, 1800, 2)], ['small window', frameOf(1000, 560, 1)], ['large', frameOf(2560, 1440, 1)], ['very wide', frameOf(3440, 1000, 1)], ['tall', frameOf(900, 1400, 1)], ['more land', frameOf(1440, 900, 1, true)]];

/** Companions who go from door to door, rest, and do things; the player stands at home. */
class Folk {
  readonly people: (Somebody & { goal: readonly [number, number]; wait: number })[];
  private readonly roll: () => number;
  constructor(n: number, seed: number) {
    this.roll = dice(seed);
    this.people = Array.from({ length: n + 1 }, (_, i) => { const at = this.spot(); return { id: i ? `c${i}` : 'me', player: !i, at: [at[0], at[1], 1.9], way: 0, to: [0, 0], group: null, busy: false, goal: at, wait: this.roll() * 60 }; });
  }
  private spot(): readonly [number, number] { const all = [...Object.values(DOORS), ...STROLL]; return all[Math.floor(this.roll() * all.length)]; }
  step(dt: number): void {
    for (const p of this.people) {
      if (p.player) continue;
      const dx = p.goal[0] - p.at[0], dy = p.goal[1] - p.at[1], d = Math.hypot(dx, dy);
      if (d > 0.01) {
        const go = Math.min(d, SPEED * dt);
        p.at = [p.at[0] + (dx / d) * go, p.at[1] + (dy / d) * go, 1.9];
        p.way = (d - go) / SPEED; p.to = p.way ? [dx / d, dy / d] : [0, 0];
      } else if ((p.wait -= dt) < 0) { p.wait = 20 + this.roll() * 120; p.goal = this.spot(); p.busy = this.roll() < 0.6; p.group = p.busy && this.roll() < 0.4 ? 'g' : null; }
    }
  }
}
const world = (frame: Frame, people: readonly Somebody[] = [], more: Partial<World> = {}): World => ({ people, frame, grown: [], seen: () => true, ...more });
const START = { k: 1, yaw: 0, u: 0, v: 0 };

const GROUND: Vec3[] = [
  ...LAND.flatMap((b) => { const out: Vec3[] = []; for (let x = b.x[0]; x < b.x[1]; x += 0.6) for (let y = b.y[0]; y < b.y[1]; y += 0.6) out.push([x, y, b.z]); return out; }),
  ...ITEMS.filter((i) => i.building).flatMap((i) => { const out: Vec3[] = []; for (let z = i.at[2]; z < i.top; z += 0.4) for (const d of [-0.5, 0, 0.5]) out.push([i.mid[0] + d, i.mid[1] - d, z]); return out; }),
];
/** How much of the screen shows land or a house: of 20 x 12 fields, those with any of it. */
function ground(p: Pose, f: Frame): number {
  const w = f.w / p.k, h = f.h / p.k, cam = camera(p.yaw), at = new Set<number>();
  for (const g of GROUND) { const q = project(g, cam, [PIVOT[0], PIVOT[1], 0, 0]), x = Math.floor(((q[0] - p.u) / w + 0.5) * 20), y = Math.floor(((q[1] - AXIS - p.v) / h + 0.5) * 12); if (x >= 0 && x < 20 && y >= 0 && y < 12) at.add(y * 20 + x); }
  return at.size / 240;
}

/** Runs some rounds and looks at every picture. `moves`: each time it begins something, so the two small things are two. */
function watch(o: { frame: Frame; seed: number; folk: number; seconds?: number; dt?: number; rounds?: number; from?: typeof START; seen?: World['seen'] }): { moves: Move[]; times: number[]; poses: number; soft: number } {
  const dt = o.dt ?? 1 / 15, folk = new Folk(o.folk, o.seed), r = new Round({ seed: o.seed, seconds: o.seconds, from: o.from ?? { ...START, k: o.frame.fit } }), w = world(o.frame, folk.people, { seen: o.seen ?? (() => true) });
  const moves: Move[] = [], times: number[] = [], whole = new Set([...sizes(o.frame), ...withSizes(o.frame)]);
  let old: Pose | null = null, poses = 0, soft = 0, speed = 0;
  /** A very wide window shows little ground to begin with. */
  const least = VIEWS.map((yaw) => Math.min(0.2, ground({ k: o.frame.fit, yaw, u: 0, v: 0 } as Pose, o.frame) * 0.7));
  while (poses < 200_000) {
    folk.step(dt);
    const p = r.step(dt, w);
    if (r.rounds > (o.rounds ?? 1)) break;
    const zooms = p.wide > 0 && p.wide < 1;
    if (p.move !== old?.move || p.soft) { moves.push(p.move); times.push(0); }
    times[times.length - 1] += dt;
    // whole sizes, and never beyond the two front views
    if (!whole.has(p.k) && !(zooms && p.move === 'walk')) throw new Error(`size ${p.k}`);
    if (zooms && (old!.wide === 0 || p.k < old!.k || p.k / old!.k > 1 + dt)) throw new Error(`zooms from ${old!.k} to ${p.k}`);
    if (p.yaw < VIEWS[0] || p.yaw > VIEWS[1]) throw new Error(`side ${p.yaw}`);
    if (!p.turning && !(VIEWS as readonly number[]).includes(p.yaw)) throw new Error(`rests at ${p.yaw}`);
    const { lo, hi } = room(o.frame, p.k, p.yaw), slack = p.turning ? 40 : 1;
    if (!zooms && (p.u < lo[0] - slack || p.u > hi[0] + slack || p.v < lo[1] - slack || p.v > hi[1] + slack)) throw new Error(`${p.move} at ${p.u} ${p.v}, allowed ${lo} to ${hi}`);
    if (p.soft) soft++;
    else if (old) {
      if (p.k !== old.k && !(p.move === 'walk' && old.wide > 0)) throw new Error('another size without fading');
      // in screen widths a second; a walker is the fastest there is
      const v = (Math.hypot(p.u - old.u, p.v - old.v) * p.k) / o.frame.w / dt, most = zooms || old.wide > p.wide ? 0.6 : p.move === 'walk' ? (SPEED * 36 * 1.2 * p.k) / o.frame.w : 0.03, step = 1.5 * p.k / o.frame.w / dt;
      if (v > most + step) throw new Error(`${p.move} jumps ${(v * o.frame.w * dt).toFixed(1)} px`);
      if (Math.abs(p.yaw - old.yaw) > 7.1 * dt) throw new Error(`turns by ${p.yaw - old.yaw}`);
      if (p.move !== 'walk' && Math.abs(v - speed) > 0.03 * dt * 15 + step) throw new Error(`${p.move} starts or stops at once`);
      speed = v;
    }
    if (p.soft) speed = 0;
    if (poses % 90 === 0 && ground(p, o.frame) < Math.min(...least)) throw new Error(`${p.move}: only ${ground(p, o.frame).toFixed(3)} is ground at ${p.u} ${p.v} size ${p.k} side ${p.yaw}`);
    old = p;
    poses++;
  }
  return { moves, times, poses, soft };
}

describe('a round', () => {
  for (const folk of [1, 3, 8]) {
    it(`200 seeded rounds with ${folk} companions stay on the island, in the two front views, without a jump`, () => {
      const seen = new Map<Move, number>(), took: number[] = [];
      for (let seed = 0; seed < 200; seed++) {
        const [, frame] = SCREENS[seed % SCREENS.length], q = watch({ frame, seed, folk });
        expect(q.moves[0]).toBe('wide');
        const count = (m: Move): number => q.moves.filter((x) => x === m).length;
        for (const m of ['wide', 'near', 'way', 'turn'] as const) expect(count(m), m).toBeLessThanOrEqual(1);
        expect(count('small')).toBeLessThanOrEqual(2);
        expect(count('walk')).toBeLessThanOrEqual(3);
        q.moves.forEach((m, i) => { if (m === 'walk') expect(q.moves[i + 1]).not.toBe('walk'); });
        for (const m of ['wide', 'way', 'small', 'turn'] as const) expect(q.moves).toContain(m);
        for (const m of q.moves) seen.set(m, (seen.get(m) ?? 0) + 1);
        took.push(q.times.reduce((a, b) => a + b, 0));
      }
      expect(seen.get('walk') ?? 0).toBeGreaterThan(folk === 1 ? 8 : 40);
      expect(seen.get('near') ?? 0).toBeGreaterThan(folk === 1 ? 40 : 120);
      expect(Math.max(...took)).toBeLessThan(245);
      expect(took.reduce((a, b) => a + b) / 200).toBeGreaterThan(110);
    }, 120_000);
  }
  it('comes as close as the window has room for, closer along with somebody, and has a step between where there is one', () => {
    const at = (n: string, of: (f: Frame) => number[]): number[] => of(SCREENS.find((q) => q[0] === n)![1]);
    expect([at('laptop', sizes), at('small window', sizes), at('fine screen', sizes)]).toEqual([[1, 2, 3], [1, 2, 2], [2, 4, 6]]);
    expect([at('laptop', withSizes), at('small window', withSizes), at('fine screen', withSizes)]).toEqual([[2, 3], [2, 3], [3, 4, 6]]);
  });
  it('has another order each time', () => {
    const f = SCREENS[0][1], orders = new Set(Array.from({ length: 30 }, (_, seed) => watch({ frame: f, seed, folk: 8 }).moves.join()));
    expect(orders.size).toBeGreaterThan(8);
  }, 60_000);
  it('goes on for hours', () => { watch({ frame: SCREENS[0][1], seed: 5, folk: 3, rounds: 25 }); }, 60_000);
  it('is all right with slow pictures and with short moves', () => {
    for (let seed = 0; seed < 20; seed++) { watch({ frame: SCREENS[0][1], seed, folk: 3, dt: 0.1 }); watch({ frame: SCREENS[1][1], seed, folk: 3, seconds: 5, dt: 1 / 60 }); }
  }, 60_000);
  it('short moves are shorter, not faster', () => {
    const top = (seconds: number, m: Move): number => {
      const f = SCREENS[0][1], r = new Round({ seed: 3, seconds, from: START }), w = world(f);
      let old: Pose | null = null, v = 0;
      for (let i = 0; i < 6000; i++) { const p = r.step(1 / 30, w); if (r.rounds > 1) break; if (old && !p.soft && p.move === m && old.move === m) v = Math.max(v, Math.hypot(p.u - old.u, p.v - old.v)); old = p; }
      return v;
    };
    for (const m of ['wide', 'way', 'small'] as const) expect(top(5, m)).toBeLessThanOrEqual(top(MOVE_S, m) * 1.02);
  });
  it('opens wide, also when somebody walks already', () => {
    for (let seed = 0; seed < 40; seed++) {
      const r = new Round({ seed, from: START }), w = world(SCREENS[0][1], [{ id: 'a', at: [7, 7, 1.9], player: false, way: 60, to: [1, 0], group: null, busy: false }]);
      for (let t = 0; t < 8; t += 1 / 15) expect(r.step(1 / 15, w).move).toBe('wide');
    }
  });
  it('is the same for the same seed', () => {
    const run = (): string => { const r = new Round({ seed: 9, from: START }), w = world(SCREENS[0][1]), out: string[] = []; for (let i = 0; i < 3000; i++) { const p = r.step(1 / 15, w); if (i % 100 === 0) out.push(`${p.move} ${p.u.toFixed(3)} ${p.v.toFixed(3)}`); } return out.join(); };
    expect(run()).toBe(run());
  });
});

describe('what a move is about', () => {
  const f = SCREENS[0][1];
  const run = (people: Somebody[], seconds = 200, more: Partial<World> = {}, tick: (t: number) => void = () => {}): { r: Round; poses: Pose[] } => {
    const r = new Round({ seed: 4, from: START }), poses: Pose[] = [];
    for (let t = 0; t < seconds; t += 1 / 15) { tick(t); const p = r.step(1 / 15, world(f, people, more)); if (r.rounds > 1) break; poses.push(p); }
    return { r, poses };
  };
  const one = (id: string, x: number, y: number, o: Partial<Somebody> = {}): Somebody => ({ id, at: [x, y, 1.9], player: false, way: 0, to: [0, 0], group: null, busy: false, ...o });
  const moves = (p: Pose[]): Move[] => p.map((q) => q.move).filter((m, i, a) => m !== a[i - 1]);

  it('leaves out what nobody does', () => {
    expect(moves(run([]).poses).sort()).toEqual(['small', 'turn', 'way', 'wide']);
    expect(moves(run([one('a', 7, 7)]).poses)).not.toContain('near'); // alone, and only stands there
    expect(moves(run([one('a', 7, 7, { player: true }), one('b', 13, 7)]).poses)).not.toContain('near');
  });
  it('comes close where two are together, or to the only one when she is busy', () => {
    const near = run([one('a', 7, 7), one('b', 7.8, 7.4), one('c', 15, 8)]).poses.filter((p) => p.move === 'near');
    expect(near.length).toBeGreaterThan(200);
    expect(sizes(f).slice(1)).toContain(near[0].k);
    const [u, v] = [near[near.length >> 1].u, near[near.length >> 1].v], q = project([7.4, 7.2, 2.6], camera(near[0].yaw), [PIVOT[0], PIVOT[1], 0, 0]);
    expect(Math.hypot(q[0] - u, q[1] - AXIS - v)).toBeLessThan(80);
    expect(moves(run([one('a', 7, 7, { busy: true })]).poses)).toContain('near');
  });
  it('never looks for somebody who is behind a house', () => {
    expect(moves(run([one('a', 7, 7), one('b', 7.8, 7.4)], 200, { seen: () => false }).poses).sort()).toEqual(['turn', 'way', 'wide']);
  });
  it('comes to rest when they leave, and somebody who sets out is followed soon', () => {
    const a = one('a', 7, 7), b = one('b', 7.8, 7.4);
    let far = 0;
    const { poses } = run([a, b], 200, {}, (t) => {
      if (t < 40) return;
      far += SPEED / 15;
      const s = Math.min(far, 40) % 16, on = far < 40;
      Object.assign(a, { at: [Math.abs(8 - s) + 3, 7, 1.9], way: on ? (40 - far) / SPEED : 0, to: on ? [s < 8 ? -1 : 1, 0] : [0, 0] });
    });
    const at = poses.findIndex((p) => p.move === 'walk') / 15;
    expect(at).toBeGreaterThan(40);
    expect(at).toBeLessThan(47);
  });
  it('has no jump of its speed in any move, also while it follows somebody who turns corners', () => {
    const dt = 1 / 60, a = one('a', 5, 7), b = one('b', 11, 9), c = one('c', 11.7, 9.3), r = new Round({ seed: 6, from: START }), most = new Map<Move, number>();
    let far = 0, x: [Pose, Pose] | null = null;
    for (let i = 0; i < 60 * 400 && r.rounds < 3; i++) {
      // A walk round a square, now and then.
      const on = i % (60 * 60) < 60 * 30;
      if (on) { far = (far + SPEED * dt) % 20; const n = Math.floor(far / 5), q = far % 5; a.to = ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[n]; a.at = [n === 0 ? 5 + q : n === 1 ? 10 : n === 2 ? 10 - q : 5, n === 1 ? 7 + q : n === 2 ? 12 : n === 3 ? 12 - q : 7, 1.9]; }
      a.way = on ? 30 - (i % 3600) / 60 : 0;
      const p = r.step(dt, world(f, [a, b, c]));
      if (p.soft) x = null;
      else if (x && x[0].move === p.move) {
        const q = (g: (o: Pose) => number): number => (g(p) - 2 * g(x![1]) + g(x![0])) * p.k;
        most.set(p.move, Math.max(most.get(p.move) ?? 0, Math.hypot(q((o) => o.u), q((o) => o.v)), Math.abs(q((o) => o.yaw)) * 5));
      }
      x = p.soft ? null : [x?.[1] ?? p, p];
    }
    expect([...most.keys()].sort()).toEqual(['near', 'small', 'turn', 'walk', 'way', 'wide']);
    // Screen pixels from one refresh to the next: far less than the one whole pixel an eye can see hop.
    for (const [m, v] of most) expect(v, m).toBeLessThan(m === 'walk' ? 0.2 : 0.02);
  });
  it('things in front of houses are solid before the island turns, and turn both ways in turn', () => {
    const { poses } = run([]), t = poses.filter((p) => p.move === 'turn');
    const first = t.findIndex((p) => p.turning);
    expect(t[first - 1].clear).toBeLessThan(0.15);
    expect(t.filter((p) => p.turning).every((p) => p.clear === 0)).toBe(true);
    const seen: number[] = [], r = new Round({ seed: 1, from: START });
    for (let i = 0; i < 20_000 && seen.length < 4; i++) { const p = r.step(1 / 15, world(f)); if (!p.turning && p.yaw !== seen[seen.length - 1]) seen.push(p.yaw); }
    expect(seen).toEqual([0, -45, 0, -45]);
  });
  it('while the player works in another app the island does not turn, and a turn on its way is finished', () => {
    for (let seed = 0; seed < 20; seed++) {
      const r = new Round({ seed, from: START });
      for (let t = 0; t < 400; t += 1 / 5) expect(r.step(1 / 5, world(f, [], { quiet: 1 })).move).not.toBe('turn');
    }
    const r = new Round({ seed: 4, from: START });
    let p = r.step(1 / 15, world(f));
    while (!p.turning) p = r.step(1 / 15, world(f));
    for (let i = 0; i < 26 * 15; i++) p = r.step(1 / 15, world(f, [], { quiet: 1 }));
    expect([VIEWS[0], VIEWS[1]]).toContain(p.yaw);
    expect(p.move).not.toBe('turn');
  });
  it('comes to rest on the wide look from any move, stays there, and goes on after it', () => {
    const walker = one('a', 7, 7, { way: 60, to: [1, 0] });
    for (const after of [0.1, 20, 45, 70, 95, 120, 150, 175]) for (const people of [[], [walker]]) {
      const r = new Round({ seed: 4, from: START });
      for (let t = 0; t < after; t += 1 / 15) r.step(1 / 15, world(f, people));
      let p = r.step(1 / 15, world(f, people, { quiet: 2 })), was = p, s = 0;
      for (; !p.rest && s < 40; s += 1 / 15) { was = p; p = r.step(1 / 15, world(f, people, { quiet: 2 })); if (!p.soft && p.k === was.k) expect(Math.hypot(p.u - was.u, p.v - was.v)).toBeLessThan(12); }
      expect(s, `after ${after}`).toBeLessThan(28); // a turn may take its time
      expect(p).toMatchObject({ rest: true, k: f.fit, turning: false, clear: 1 });
      expect(VIEWS as readonly number[]).toContain(p.yaw);
      const still = JSON.stringify({ ...p, soft: false });
      for (let i = 0; i < 2000; i++) expect(JSON.stringify(r.step(1, world(f, people, { quiet: 2 })))).toBe(still);
      const on = new Set<string>();
      for (let i = 0; i < 60 * 15; i++) { const q = r.step(1 / 15, world(f, people)); expect(q.rest).toBe(false); on.add(`${q.u.toFixed(1)} ${q.v.toFixed(1)}`); }
      expect(on.size).toBeGreaterThan(50);
    }
  });
  it('starts from the very view the player has when that is a wide one, and fades over from any other', () => {
    const go = (from: typeof START): Pose => new Round({ seed: 1, from }).step(1 / 30, world(f));
    const p = go({ k: f.fit, yaw: -45, u: 0, v: 0 });
    expect(p).toMatchObject({ soft: false, yaw: -45, k: f.fit });
    expect(Math.hypot(p.u, p.v)).toBeLessThan(0.1);
    expect(go({ k: f.fit + 1, yaw: 0, u: 50, v: 9 }).soft).toBe(true);
    expect(go({ k: f.fit, yaw: -30, u: 0, v: 0 })).toMatchObject({ soft: true, yaw: -45 });
    expect(go({ k: f.fit, yaw: 360, u: 0, v: 0 })).toMatchObject({ soft: false, yaw: 0 });
    expect(go({ k: f.fit, yaw: 0, u: 900, v: 0 }).soft).toBe(true);
  });
});

describe('with the real people of the town', () => {
  it('follows them along their real ways without a jump', () => {
    const c = new Crowd(new WalkMap(ITEMS)), ids = ['a', 'b', 'c'], roll = dice(11), places = Object.keys(DOORS) as (keyof typeof DOORS)[], f = SCREENS[0][1];
    c.set([{ id: 'me', name: 'me', figure: 'kai', isPlayer: true, at: 'yourHouse' }, ...ids.map((id, i) => ({ id, name: id, figure: 'kai', at: places[i] }))]);
    const r = new Round({ seed: 6, from: START }), w = world(f);
    let old: Pose | null = null, walks = 0;
    for (let i = 0; i < 30 * 700; i++) {
      if (i % 600 === 0) void c.walk(ids[Math.floor(roll() * 3)], places[Math.floor(roll() * places.length)]);
      c.tick(1 / 30);
      const people = [...c.all.values()].map((q): Somebody => { let way = 0, x = q.x, y = q.y; for (const s of q.route) { way += Math.hypot(s.x - x, s.y - y); x = s.x; y = s.y; } return { id: q.person.id, at: [q.x, q.y, q.z], player: !!q.person.isPlayer, way: way / SPEED, to: way ? [q.hx, q.hy] : [0, 0], group: null, busy: false }; });
      const p = r.step(1 / 30, { ...w, people });
      if (p.move === 'walk') walks++;
      if (old && !p.soft) expect(Math.hypot(p.u - old.u, p.v - old.v) * p.k).toBeLessThan(p.k > 2 ? 12 : 9);
      old = p;
    }
    expect(walks).toBeGreaterThan(300);
  }, 60_000);
});

describe('whom it goes along with, on the real days of the town', () => {
  for (const [folk, hour] of [[1, 14], [4, 14], [8, 14], [12, 14], [4, 23]] as const) it(`20 rounds with ${folk} at ${hour}:00`, () => {
    const f = SCREENS[folk === 4 ? 1 : 0][1], t = liveTown(folk, hour), dt = 1 / 15, r = new Round({ seed: folk, from: { ...START, k: f.fit } });
    const w: World = { ...world(f), get people() { return [...t.crowd.all.values()].map((q) => somebody(q, t.crowd.canRoam(q))); }, ask: (id, wait) => t.crowd.roam(id, () => true, wait, () => 0.4) };
    const who: string[] = [], size: number[] = [], per: number[] = [], took: number[] = [];
    let zooms = 0, old: Pose | null = null, on = 0;
    while (r.rounds <= 20) {
      t.tick(dt);
      const n = r.rounds, p = r.step(dt, w), { shot } = r as unknown as { shot: { who?: string[]; k: number } };
      if (r.rounds > 20) break;
      if (r.rounds !== n) { per.push(0); took.push(0); }
      took[took.length - 1] += dt;
      const begins = p.soft || p.move !== old?.move;
      if (begins && old?.move === 'walk') expect(on, `${who.at(-1)} walks in the picture`).toBeGreaterThan(1.5);
      if (begins) on = 0;
      if (begins && p.move === 'walk') { who.push(shot.who![0]); size.push(shot.k); per[per.length - 1]++; if (!p.soft) zooms++; }
      if (p.move === 'walk') {
        const q = t.crowd.all.get(who.at(-1)!)!, [u, v] = seat([q.x, q.y, q.z], p.yaw), W = f.w / p.k / 2, H = f.h / p.k / 2;
        if (q.going) on += dt;
        // From over the head to under the feet, and well away from the sides.
        if (!p.wide) { expect(Math.abs(u - p.u) + 16).toBeLessThan(W * 0.8); expect(v - 44 - p.v).toBeGreaterThan(-H * 0.8); expect(v + 6 - p.v).toBeLessThan(H * 0.8); }
      }
      old = p;
    }
    const times = (id: string): number => who.filter((q) => q === id).length, up = [...new Set(who)].map(times);
    expect(per.every((n) => n <= 3)).toBe(true);
    expect(who.length / 20).toBeGreaterThan(hour === 23 ? 1.5 : 2.5);
    expect(Math.max(...took)).toBeLessThan(240);
    expect(zooms).toBeGreaterThan(8);
    // Another size each time, and all of them.
    size.forEach((k, i) => { if (i) expect(k).not.toBe(size[i - 1]); });
    expect(new Set(size)).toEqual(new Set(withSizes(f)));
    if (folk > 1) expect(who.filter((q, i) => i && q === who[i - 1]).length).toBeLessThan(folk === 4 && hour === 23 ? 5 : 1);
    // At night only those who are awake. By day everybody, and nobody much more often than the others.
    if (hour === 14) { expect(up.length).toBe(folk); expect(Math.max(...up)).toBeLessThanOrEqual((who.length / folk) * 2); expect(Math.min(...up)).toBeGreaterThanOrEqual((who.length / folk) * 0.5); }
  }, 120_000);
  it('the player is one of them, not more often than the others', () => {
    const at = (id: string, player = false): Somebody => ({ id, at: [7, 7, 1.9], player, way: 20, to: [1, 0], group: null, busy: false }), people = [at('me', true), at('a'), at('b')], who: string[] = [];
    const r = new Round({ seed: 3, from: START }), w = world(SCREENS[0][1], people);
    let old: Pose | null = null;
    while (r.rounds <= 6) { const p = r.step(1 / 15, w); if (p.move === 'walk' && (p.soft || old?.move !== 'walk')) who.push((r as unknown as { shot: { who: string[] } }).shot.who[0]); old = p; }
    expect(who.slice(0, 6)).toEqual(['a', 'b', 'me', 'a', 'b', 'me']);
  });
  it('from the whole island in to somebody it is one move: the size grows by an even share, and they set out in it', () => {
    const f = SCREENS[0][1], t = liveTown(4), dt = 1 / 60, w: World = { ...world(f), get people() { return [...t.crowd.all.values()].map((q) => somebody(q, t.crowd.canRoam(q))); }, ask: (id, wait) => t.crowd.roam(id, () => true, wait, () => 0.4) };
    const zoom: Pose[] = [];
    for (let seed = 0; seed < 9 && !zoom.length; seed++) {
      const r = new Round({ seed, from: START });
      for (let old: Pose | null = null, i = 0; i < 60 * 50; i++) { t.tick(dt); const p = r.step(dt, w); if (old && p.move === 'walk' && !p.soft && (zoom.length || old.wide === 1) && zoom.length < 60 * 8) zoom.push(p); old = p; }
    }
    const k = zoom.map((p) => p.k), up = k.slice(1).map((q, i) => Math.log(q / k[i]));
    expect(k[0]).toBeCloseTo(f.fit, 3);
    expect(k[Math.ceil(ZOOM_S * 60)]).toBeGreaterThan(f.fit);
    expect(k.at(-1)! % 1).toBe(0);
    up.forEach((v, i) => { expect(v).toBeGreaterThanOrEqual(0); if (i) expect(Math.abs(v - up[i - 1])).toBeLessThan(0.0005); });
    // No corner of the screen jumps either.
    const corner = zoom.map((p) => [p.u * p.k, p.v * p.k, p.wide]), d = corner.slice(1).map((c, i) => Math.hypot(c[0] - corner[i][0], c[1] - corner[i][1]));
    d.slice(1).forEach((v, i) => expect(Math.abs(v - d[i])).toBeLessThan(0.6));
  });
});

it('views turn into pans and back', () => {
  for (const yaw of [0, -45, -20]) { const [u, v] = uvOf(panOf(120, -33, yaw), yaw); expect(u).toBeCloseTo(120); expect(v).toBeCloseTo(-33); }
});
it('a way stays within its points and has no sharp corner', () => {
  const w = new Way([[0, 0], [100, 0], [100, 100]]), p = w.part(0, w.length);
  for (let i = 2; i < p.length; i++) { const a = Math.atan2(p[i - 1][1] - p[i - 2][1], p[i - 1][0] - p[i - 2][0]), b = Math.atan2(p[i][1] - p[i - 1][1], p[i][0] - p[i - 1][0]); expect(Math.abs(b - a)).toBeLessThan(0.7); }
  expect(w.at(0)).toEqual([0, 0]);
  expect(w.at(1e9)).toEqual([100, 100]);
});
