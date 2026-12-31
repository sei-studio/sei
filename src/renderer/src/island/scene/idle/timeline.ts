/**
 * Where the camera is while nobody touches anything (T845). Pure: seconds, a seed and what is happening on the island go in,
 * a view comes out. Nothing here knows a screen, so whole rounds can be tested.
 *
 * A round is a wide look, then in any order a place where some are together, the water and the paths, small things, and the turn
 * to the other front view; between them, never one right after the other, it goes along with somebody who walks, up to three
 * times and each time with whoever that was longest ago. When nobody suitable is on their way it asks somebody. A move with
 * nothing to show waits, and is left out when the others are done.
 *
 * A picture at rest has a whole size, because anything between makes its pixels soft. So a move has one size, comes to rest, and
 * a pose with `soft` says that the picture before it should fade over into this one. One kind of move is a real zoom: from the
 * whole island in to somebody. Otherwise there is no jump, ever, and no jump of the speed either: every move starts and ends
 * slowly, also when it ends early or loses the one it follows.
 *
 * Places are kept as [u, v]: how far the middle of the screen lies from the island's axis, in picture pixels to the right and down.
 */
import { AXIS, camera, DIAGONAL, FLAT, nearest, project } from '../camera';
import { PIVOT } from '../layout';
import { clamp, type Vec3 } from '../math';
import { SMALL, WAYS } from './spots';

export type Move = 'wide' | 'walk' | 'near' | 'way' | 'small' | 'turn';
/** The two sides the town has. The camera never leaves the space between them, so the back is never shown. */
export const VIEWS = [FLAT, DIAGONAL] as const;
/** Seconds one move takes, and one picture takes to become another. */
export const MOVE_S = 30, SOFT_S = 1.6;
/** A turn is not made shorter than this for filming: it would only be faster. */
const TURN_S = 14, TURN_LEAST = 12;
/** Seconds until a move has its speed, and from there back to rest; the same when it has to end early, or soon. */
const RAMP_S = 2.4, STOP_S = 2, RUSH_S = 1.2;
/** Things in front of houses are see-through. Before a turn they come back, in this time. */
const CLEAR_S = 0.7;
/** How fast, in screen widths a second. */
const FAST: Record<'wide' | 'near' | 'way' | 'small', number> = { wide: 0.0075, near: 0.0105, way: 0.02, small: 0.0085 };
/** Somebody has to walk at least this much longer to be worth it, and to end another move early. */
const WALKS_S = 2.4, WALKS_FAR_S = 4;
/** How often in a round it goes along with somebody, at most. */
const WALKS = 3;
/** Seconds of the zoom, when in it somebody who was asked sets out, and how long the way of somebody who walks already has to be. */
export const ZOOM_S = 5;
const SETS_OUT_S = 3, ZOOM_WALKS_S = 6.5;
/** Seconds after somebody arrived. */
const STAY_S = 4;
/** How far the camera looks ahead of a walker, in tiles, and how lazily it follows, in seconds. */
const AHEAD = 1.4, LAZY = 0.9;
/** Seconds in which the camera looks the other way after a corner. */
const TURNS_S = 0.7;
/** How much of half a screen may lie past the end of the island; less where all of it is seen, it only drifts to the side there. */
const PAST = 0.5, PAST_WIDE = 0.35;
const BODY = 0.7;
/** Never closer than this many picture pixels: in a small window a house alone would fill it. */
const LEAST_W = 400, LEAST_H = 240;
/** Closer than that only along with somebody: they are what one looks at. */
const WITH_W = 320, WITH_H = 180;
/** Picture pixels round a group that have to be in the picture too. */
const ROUND_U = 90, ROUND_V = 70;

/** How little may be drawn: 0 no limit, 1 no turn, which draws the whole island for each picture, 2 only the wide look, at rest. */
export type Quiet = 0 | 1 | 2;

export interface Somebody {
  id: string;
  at: Vec3;
  player: boolean;
  /** seconds of the way they still have to walk; 0: at rest */
  way: number;
  /** which way they go, one tile long; [0, 0] at rest */
  to: readonly [number, number];
  /** Who does something together has the same one. */
  group: string | null;
  busy: boolean;
  /** May be asked for a walk. */
  free?: boolean;
}
export interface Frame {
  /** the canvas, in its own pixels */
  w: number;
  h: number;
  /** the size that shows the whole island, and the largest there is, both in screen pixels per picture pixel */
  fit: number;
  most: number;
  /** left, right, top and bottom of the island with its lands, seen from there, in picture pixels round the pivot's foot */
  reach(yaw: number): readonly [number, number, number, number];
}
export interface World {
  people: readonly Somebody[];
  frame: Frame;
  /** Places of what grew. */
  grown: readonly Vec3[];
  /** Nothing stands before this spot now. `thick`: how far it may lie inside of something, in tiles. */
  seen(p: Vec3, thick?: number): boolean;
  quiet?: Quiet;
  /** Somebody who is `free` sets out in `wait` seconds. False: they do not. */
  ask?(id: string, wait: number): boolean;
}
export interface Pose {
  move: Move;
  /** A whole number but for the zoom. */
  k: number;
  /** How much of the place of the wide look is still in it: 1 there, 0 closer, between in a zoom. */
  wide: number;
  yaw: number;
  u: number;
  v: number;
  /** What was seen until now has to fade over into this. */
  soft: boolean;
  turning: boolean;
  /** 0: things in front of houses are solid, as they are while the island turns */
  clear: number;
  /** Stands still until there is no limit any more: nothing has to be drawn for it. */
  rest: boolean;
}

type UV = readonly [number, number];
export const seat = (p: Vec3, yaw: number): UV => { const q = project(p, camera(yaw), [PIVOT[0], PIVOT[1], 0, 0]); return [q[0], q[1] - AXIS]; };
/** The engine's pan for a view. */
export function panOf(u: number, v: number, yaw: number): [number, number] {
  const [c, s] = camera(yaw), X = (u / 24 + v / 12) / 2, Y = (v / 12 - u / 24) / 2;
  return [X * c + Y * s, -X * s + Y * c];
}
export function uvOf([x, y]: readonly [number, number], yaw: number): UV {
  const [c, s] = camera(yaw), X = x * c - y * s, Y = x * s + y * c;
  return [(X - Y) * 24, (X + Y) * 12];
}

/** 0 to 1, with a speed and a change of speed that start and end at 0. */
export const soften = (f: number): number => { f = clamp(f, 0, 1); return Math.min(1, f * f * f * (f * (f * 6 - 15) + 10)); };
/** How far along a way of `all` one is after `t` seconds: slowly up to `fast`, along, and slowly to rest. `ends`: when it is there. */
export function along(all: number, fast: number, t: number): { at: number; ends: number } {
  const top = Math.min(fast, all / RAMP_S), ends = top > 0 ? all / top + RAMP_S : 0;
  /** What the ramp adds up to until x of it: at its end half of what the full speed would have gone. */
  const ramp = (x: number): number => top * RAMP_S * (x * x * x - (x * x * x * x) / 2);
  if (t >= ends) return { at: all, ends };
  if (t < RAMP_S) return { at: ramp(t / RAMP_S), ends };
  if (t > ends - RAMP_S) return { at: all - ramp((ends - t) / RAMP_S), ends };
  return { at: top * (t - RAMP_S / 2), ends };
}
/** The nearest spot where every picture pixel fills whole screen pixels: there a move begins and ends, so that a picture at rest is sharp. */
export function sharp([u, v]: UV, f: Frame, k: number): UV {
  const on = (x: number, half: number): number => (Math.round((x - half) * k) + half * k) / k;
  return [on(u, f.w / 2 / k), on(v, f.h / 2 / k)];
}

/** The three sizes: all of it, the middle, close. */
export function sizes(f: Frame): [number, number, number] {
  const close = clamp(Math.floor(Math.min(f.w / LEAST_W, f.h / LEAST_H)), f.fit + 1, f.most);
  return [f.fit, clamp(Math.round((f.fit + f.most) / 2), f.fit + 1, close), close];
}

/** The sizes for somebody who walks: a step between all of it and the middle too, where there is one. */
export function withSizes(f: Frame): number[] {
  const [all, middle, close] = sizes(f), step = Math.round((all + middle) / 2);
  return [...new Set([...(step > all && step < middle ? [step] : []), middle, clamp(Math.floor(Math.min(f.w / WITH_W, f.h / WITH_H)), close, f.most)])];
}

/** Where the middle of the screen may be: never so far out that more than a part of the picture is only sky. */
export function room(f: Frame, k: number, yaw: number): { lo: UV; hi: UV } {
  const [l, r, t, b] = f.reach(yaw), axis = (a: number, z: number, half: number): UV => {
    const m = (a + z) / 2, free = Math.max((z - a) / 2 - half * (k === f.fit ? PAST_WIDE : PAST), half * 0.1);
    // The middle is where the player sees the whole island from.
    return k === f.fit ? [Math.min(0, m - free), Math.max(0, m + free)] : [m - free, m + free];
  };
  const x = axis(l, r, f.w / k / 2), y = axis(t - AXIS, b - AXIS, f.h / k / 2);
  return { lo: [x[0], y[0]], hi: [x[1], y[1]] };
}
const inside = ([u, v]: UV, { lo, hi }: { lo: UV; hi: UV }): UV => [clamp(u, lo[0], hi[0]), clamp(v, lo[1], hi[1])];
/** On the way from one size to another: what is left of it, as the spots of the screen see it. */
const part = (k: number, from: number, to: number): number => (1 / k - 1 / to) / (1 / from - 1 / to);
const far = (a: UV, b: UV): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mix = (a: UV, b: UV, f: number): UV => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];

/** A way through some points with its corners cut round; the round ones stay within the hull of the points. */
export class Way {
  private readonly p: UV[];
  private readonly s: number[] = [0];
  constructor(points: readonly UV[]) {
    let p = [...points];
    for (let n = 0; n < 6 && p.length > 2; n++) {
      const q: UV[] = [p[0]];
      for (let i = 0; i < p.length - 1; i++) { if (i > 0) q.push(mix(p[i], p[i + 1], 0.25)); if (i < p.length - 2) q.push(mix(p[i], p[i + 1], 0.75)); }
      p = [...q, p[p.length - 1]];
    }
    this.p = p;
    for (let i = 1; i < p.length; i++) this.s.push(this.s[i - 1] + far(p[i - 1], p[i]));
  }
  get length(): number { return this.s[this.s.length - 1]; }
  at(d: number): UV {
    const { p, s } = this;
    let i = 1;
    for (let hi = p.length - 1; i < hi;) { const m = (i + hi) >> 1; if (s[m] < d) i = m + 1; else hi = m; }
    return p.length < 2 || s[i] === s[i - 1] ? p[0] : mix(p[i - 1], p[i], clamp((d - s[i - 1]) / (s[i] - s[i - 1]), 0, 1));
  }
  /** `long` of it, from `from` on. */
  part(from: number, long: number): UV[] {
    const n = Math.max(2, Math.ceil(long / 24));
    return Array.from({ length: n + 1 }, (_, i) => this.at(from + (long * i) / n));
  }
}

/** Small and fast, and the same on every machine. */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Shot { move: Move; k: number; yaw: number; soft: boolean; t: number; /** seconds it may take */ last: number; ending: boolean; /** ends for somebody who walks */ rush?: boolean; /** nothing moves */ hold?: boolean; turn?: { from: number; to: number; a: UV; b: UV }; way?: Way; fast: number; /** seconds of its way that are done; `rate` of 1 while it is under way, on to 0 when it ends early */ done: number; rate: number; rest: number; who?: string[]; cam?: { at: UV; v: [number, number]; aim: UV; /** the way they look, turned to slowly */ to: UV; left: boolean; stay: number }; /** the size and place it comes from */ zoom?: { k: number; at: UV } }

export class Round {
  private readonly roll: () => number;
  private readonly seconds: number;
  private left: Move[] = [];
  private shot: Shot | null = null;
  private later: ((w: World) => Shot | null)[] = [];
  private at: UV;
  private yaw: number;
  private k: number;
  /** The first picture has to fade in: the player looked at something else. */
  private fresh: boolean;
  private readonly before = new Map<string, string>();
  /** Who was followed, and as the how-manieth. */
  private readonly followed = new Map<string, number>();
  private lately: { move: Move; who?: string } = { move: 'wide' };
  /** How many rounds have begun. */
  rounds = 0;

  constructor(o: { seed: number; seconds?: number; from: { k: number; yaw: number; u: number; v: number } }) {
    this.roll = dice(o.seed);
    this.seconds = o.seconds ?? MOVE_S;
    const yaw = ((((o.from.yaw + 180) % 360) + 360) % 360) - 180;
    this.fresh = !(VIEWS as readonly number[]).includes(yaw);
    this.yaw = this.fresh ? nearest(yaw) : yaw;
    this.k = o.from.k;
    this.at = [o.from.u, o.from.v];
  }

  step(dt: number, w: World): Pose {
    const old = this.shot;
    if (!old || this.over(old, w)) this.shot = this.next(w);
    const s = this.shot!, soft = s !== old && s.soft;
    if (s !== old) {
      this.k = s.zoom?.k ?? s.k; this.yaw = s.yaw;
      if (s.way) this.at = s.way.at(0);
      this.lately = { move: s.move, who: s.move === 'walk' ? s.who![0] : this.lately.who };
    }
    s.t += dt;
    // The new picture stands still until it can be seen.
    if (!s.soft || s.t > SOFT_S * 0.35 || s.cam) this.go(s, dt, w);
    if (s.turn) this.yaw = s.turn.from + (s.turn.to - s.turn.from) * soften((s.t - this.lead(s)) / this.turnS);
    const turning = !!s.turn && s.t > this.lead(s) && this.yaw !== s.turn.to;
    const all = w.frame.fit;
    return { move: s.move, k: this.k, wide: this.k <= all ? 1 : s.zoom ? part(this.k, all, s.k) : 0, yaw: this.yaw, u: this.at[0], v: this.at[1], soft, turning, clear: s.turn && this.yaw !== s.turn.to ? clamp((this.lead(s) - s.t) / CLEAR_S, 0, 1) : 1, rest: !!s.hold };
  }

  private get turnS(): number { return Math.max(TURN_LEAST, Math.min(TURN_S, (this.seconds * TURN_S) / MOVE_S)); }
  private lead(s: Shot): number { return CLEAR_S + (s.soft ? SOFT_S : 0); }
  private over(s: Shot, w: World): boolean {
    if (s.hold) return w.quiet !== 2;
    if (s.turn) return s.t > this.lead(s) + this.turnS + 1;
    return s.rest > (s.rush ? 0.1 : 0.6);
  }

  // ---- within one move

  private go(s: Shot, dt: number, w: World): void {
    if (s.hold) return;
    if (s.turn) { this.at = mix(s.turn.a, s.turn.b, soften((s.t - this.lead(s)) / this.turnS)); return; }
    if (s.cam) { if (w.quiet === 2) s.cam.left = true; this.follow(s, dt, w); return; }
    if (!s.rush && Math.floor(s.t * 2) !== Math.floor((s.t - dt) * 2) && this.better(s, w)) s.rush = s.ending = true;
    const all = s.way!.length, stop = s.rush ? RUSH_S : STOP_S, { ends } = along(all, s.fast, 0);
    if (s.t > s.last - stop || w.quiet === 2 || this.empty(s, w)) s.ending = true;
    // `rate` slows the clock of the way down, evenly at its start and end, wherever on the way that happens.
    if (s.ending) s.rate = Math.max(0, s.rate - dt / stop);
    s.done += dt * s.rate * s.rate * (3 - 2 * s.rate);
    this.at = s.way!.at(along(all, s.fast, s.done).at);
    if (s.rate === 0 || s.done >= ends) s.rest += dt;
  }

  /** Somebody whose turn it is sets out on a long way: this move comes to its end. Asked twice a second: whether one can see them is read from the graphics card. */
  private better(s: Shot, w: World): boolean {
    return s.move !== 'walk' && this.left.includes('walk') && s.t > Math.min(10, this.seconds / 2) && !!this.walker(w, WALKS_FAR_S);
  }
  /** They have gone. */
  private empty(s: Shot, w: World): boolean {
    if (!s.who) return false;
    const mid = this.at;
    return !w.people.some((p) => s.who!.includes(p.id) && far(seat(p.at, s.yaw), mid) < w.frame.w / s.k / 2.4);
  }

  private follow(s: Shot, dt: number, w: World): void {
    const c = s.cam!, p = w.people.find((q) => q.id === s.who![0]);
    const zooms = !!s.zoom && s.t < ZOOM_S;
    if (!p || (s.t > s.last && p.way > 0)) c.left = true; // let them go on alone
    if (!c.left && p) {
      const f = 1 - Math.exp(-dt / TURNS_S);
      c.to = mix(c.to, p.to, f);
      const look = seat([p.at[0] + c.to[0] * AHEAD, p.at[1] + c.to[1] * AHEAD, p.at[2] + BODY], s.yaw);
      c.aim = inside(look, room(w.frame, s.k, s.yaw));
      c.stay = p.way > 0 || zooms ? 0 : c.stay + dt;
    }
    if (c.left) c.aim = sharp(c.aim, w.frame, s.k);
    const n = Math.max(1, Math.ceil(dt / 0.05)), h = dt / n, o = 2 / LAZY;
    let [u, v] = c.at;
    for (let i = 0; i < n; i++) {
      const e = Math.exp(-o * h), du = u - c.aim[0], dv = v - c.aim[1], tu = (c.v[0] + o * du) * h, tv = (c.v[1] + o * dv) * h;
      c.v = [(c.v[0] - o * tu) * e, (c.v[1] - o * tv) * e];
      u = c.aim[0] + (du + tu) * e; v = c.aim[1] + (dv + tv) * e;
    }
    this.at = c.at = [u, v];
    // The size changes by the same share in each moment, and the spot of the screen they are drawn to stays the same all the way.
    if (s.zoom) { this.k = zooms ? s.zoom.k * (s.k / s.zoom.k) ** soften(s.t / ZOOM_S) : s.k; this.at = mix(c.at, s.zoom.at, part(this.k, s.zoom.k, s.k)); }
    if (zooms) return;
    if ((c.left || c.stay > Math.min(STAY_S, this.seconds / 3) || s.t > s.last) && Math.hypot(...c.v) < 0.5) s.rest += dt;
  }

  // ---- which one is next

  private next(w: World): Shot {
    if (w.quiet === 2) {
      const all = w.frame.fit, soft = !this.goesOn(all);
      if (soft) this.at = sharp(inside([0, 0], room(w.frame, all, this.yaw)), w.frame, all);
      this.fresh = false;
      return { ...EMPTY, move: 'wide', k: all, yaw: this.yaw, soft, hold: true };
    }
    const after = this.lately.move === 'walk', walks = !after && this.left.includes('walk');
    if (walks && this.walker(w, WALKS_S)) this.later = [];
    for (let go = this.later.shift(); go; go = this.later.shift()) { const s = go(w); if (s) return s; }
    for (let turn = 0; turn < 2; turn++) {
      const rest = this.left.filter((m) => m !== 'walk'), order = after ? rest : walks && this.left[0] !== 'wide' && this.walker(w, WALKS_S) ? ['walk' as Move, ...rest] : this.left;
      for (const m of order) {
        const s = this.plan(m, w);
        if (!s) continue;
        this.left.splice(this.left.indexOf(m), 1);
        return s;
      }
      // Nothing else is left: then with the same one again.
      const again = !turn && walks && this.plan('walk', w, true);
      if (again) { this.left = []; return again; }
      this.deal();
    }
    throw new Error('the wide look can always be had');
  }

  /** The turn is never next to the wide look: both show everything. The walks lie between them, so there are never two in a row. */
  private deal(): void {
    const mixed = <T>(a: T[]): T[] => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.roll() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const rest = mixed<Move>(['near', 'way', 'small']);
    rest.splice(1 + Math.floor(this.roll() * (rest.length - 1)), 0, 'turn');
    const after = mixed([0, 1, 2, 3, 4]).slice(0, WALKS);
    this.left = ['wide' as Move, ...rest].flatMap((m, i): Move[] => (after.includes(i) ? [m, 'walk'] : [m]));
    this.rounds++;
  }

  private plan(m: Move, w: World, again = false): Shot | null {
    const [all, middle, close] = sizes(w.frame), { roll, yaw } = this;
    if (m === 'wide') {
      const r = room(w.frame, all, yaw), from = this.goesOn(all) && far(this.at, inside(this.at, r)) < 1 ? this.at : null, long = this.long('wide', w, all);
      // To the side that has more room, and only a little up or down.
      const start = from ?? this.any(r), right = roll() < (r.hi[0] - start[0]) / (r.hi[0] - r.lo[0]), up = (roll() - 0.5) * 0.5 * long;
      return this.glide(m, w, all, [start, inside([start[0] + (right ? long : -long), start[1] + up], r)], !from);
    }
    if (m === 'turn') {
      if (w.quiet) return null;
      const to = yaw === FLAT ? DIAGONAL : FLAT, soft = !this.goesOn(all), a = soft ? sharp(inside([0, 0], room(w.frame, all, yaw)), w.frame, all) : this.at;
      if (soft) this.at = a;
      return { ...EMPTY, move: m, k: all, yaw, soft, turn: { from: yaw, to, a, b: sharp(inside(mix(a, [0, 0], 0.7), room(w.frame, all, to)), w.frame, all) } };
    }
    if (m === 'walk') {
      const far = this.goesOn(all), p = this.someone(w, far, again);
      if (!p) return null;
      const zoom = far && (p.way === 0 || p.way >= ZOOM_WALKS_S), sizes = withSizes(w.frame), k = this.size(m, zoom && sizes.length > 2 ? sizes.slice(1) : sizes);
      const look = inside(seat([p.at[0] + p.to[0] * AHEAD, p.at[1] + p.to[1] * AHEAD, p.at[2] + BODY], yaw), room(w.frame, k, yaw)), aim = zoom ? look : sharp(look, w.frame, k);
      const s: Shot = { ...EMPTY, move: m, k, yaw, soft: !zoom, last: zoom ? Math.max(this.seconds, ZOOM_S + STAY_S) : this.seconds, who: [p.id], cam: { at: aim, v: [0, 0], aim, to: [...p.to], left: false, stay: 0 }, ...(zoom ? { zoom: { k: this.k, at: this.at } } : {}) };
      this.followed.set(p.id, this.followed.size ? Math.max(...this.followed.values()) + 1 : 0);
      // It starts from rest while they go on: they get a little ahead, and it catches up.
      if (!zoom) this.at = aim;
      return s;
    }
    if (m === 'near') {
      const g = this.pick('near', this.together(w), (q) => q.map((p) => p.id).sort().join(' '));
      if (!g) return null;
      const p = g.map((q) => seat([q.at[0], q.at[1], q.at[2] + BODY], yaw)), mid = p.reduce<UV>((a, q) => [a[0] + q[0] / p.length, a[1] + q[1] / p.length], [0, 0]);
      const half = (i: 0 | 1): number => Math.max(...p.map((q) => Math.abs(q[i] - mid[i]))), fits = w.frame.w / close / 2 > half(0) + ROUND_U && w.frame.h / close / 2 > half(1) + ROUND_V, k = this.size(m, fits ? [middle, close] : [middle]);
      const s = this.glide(m, w, k, this.across(mid, this.long('near', w, k), room(w.frame, k, yaw)), true);
      return { ...s, who: g.map((q) => q.id) };
    }
    if (m === 'way') {
      const n = this.pick('way', WAYS.map((_, i) => i), String)!, k = this.size(m, withSizes(w.frame).filter((q) => q <= middle)), r = room(w.frame, k, yaw), way = new Way(WAYS[n].map((p) => inside(seat(p, yaw), r))), long = Math.min(way.length, this.long('way', w, k));
      const p = way.part(roll() * (way.length - long), long);
      return this.glide(m, w, k, roll() < 0.3 ? p.reverse() : p, true);
    }
    // Two small things, one after the other.
    const list = [...SMALL.map((s) => s.at), ...w.grown].filter((p) => w.seen(p, 2.2));
    const one = (part: number) => (now: World): Shot | null => {
      const p = this.pick('small', list, (q) => q.join(' '));
      if (!p) return null;
      const k = this.size(m, [middle, close]);
      return { ...this.glide('small', now, k, this.across(seat(p, yaw), this.long('small', now, k) * part, room(now.frame, k, yaw)), true), last: this.seconds * part };
    };
    if (this.seconds < 12) return one(1)(w);
    const first = one(0.5)(w);
    if (first) this.later.push(one(0.5));
    return first;
  }

  /** The camera is at this size and side already, so it can simply go on from where it is. */
  private goesOn(k: number): boolean { return !this.fresh && this.k === k; }
  private any(r: { lo: UV; hi: UV }): UV { return [r.lo[0] + this.roll() * (r.hi[0] - r.lo[0]), r.lo[1] + (0.3 + this.roll() * 0.4) * (r.hi[1] - r.lo[1])]; }
  /** How far a move gets in its time, with its slow start and end. */
  private long(m: keyof typeof FAST, w: World, k: number): number { return (FAST[m] * w.frame.w) / k * Math.max(1, this.seconds - SOFT_S - RAMP_S - 1); }
  private across(mid: UV, long: number, r: { lo: UV; hi: UV }): UV[] {
    const a = (this.roll() - 0.5) * 0.7 + (this.roll() < 0.5 ? 0 : Math.PI), du = (Math.cos(a) * long) / 2, dv = (Math.sin(a) * long) / 2;
    return [inside([mid[0] - du, mid[1] - dv], r), inside([mid[0] + du, mid[1] + dv], r)];
  }
  private glide(move: Move, w: World, k: number, way: UV[], soft: boolean): Shot {
    this.fresh = false;
    const line = new Way(way.map((p, i) => (i && i < way.length - 1 ? p : sharp(p, w.frame, k)))), fast = (FAST[move as keyof typeof FAST] * w.frame.w) / k;
    // At the end of the island there is less way to go: slower then, but never so slow that it moves in single steps one can count.
    return { ...EMPTY, move, k, yaw: this.yaw, soft, last: this.seconds, way: line, fast: Math.min(fast, Math.max(fast * 0.6, line.length / (this.seconds * 0.85))) };
  }
  /** Any of them but the one it was last time, when there is another. */
  private pick<T>(m: string, from: readonly T[], name: (t: T) => string): T | null {
    const other = from.filter((t) => name(t) !== this.before.get(m)), list = other.length ? other : from;
    if (!list.length) return null;
    const t = list[Math.floor(this.roll() * list.length)];
    this.before.set(m, name(t));
    return t;
  }

  /** Another size than this kind of move had last time, and than what is seen right now, as far as there are others. */
  private size(m: Move, from: number[]): number {
    const key = `size ${m}`, last = Number(this.before.get(key)), other = from.filter((k) => k !== last), fresh = other.filter((k) => k !== this.k), list = fresh.length ? fresh : other.length ? other : from;
    const k = list[Math.floor(this.roll() * list.length)];
    this.before.set(key, String(k));
    return k;
  }

  private turnOf(p: Somebody): number { return this.followed.get(p.id) ?? -1; }
  /** Somebody who walks far enough and can be seen, and whom it did not follow just now: whoever that was longest ago. Null also when most of the others have waited longer and could be asked. */
  private walker(w: World, least: number): Somebody | null {
    const p = this.list(w, (q) => q.way >= least)[0], older = p && w.ask ? w.people.filter((q) => q.free && this.turnOf(q) < this.turnOf(p)).length : 0;
    return p && older <= (w.people.length - 1) / 2 ? p : null;
  }
  /** Longest ago first, a companion rather than the player, and the longest way. */
  private list(w: World, is: (p: Somebody) => boolean, again = false): Somebody[] {
    const { who } = this.lately, alone = w.people.filter((p) => !p.player).length < 2;
    return w.people.filter((p) => is(p) && (again || alone || p.id !== who) && w.seen([p.at[0], p.at[1], p.at[2] + BODY])).sort((a, b) => this.turnOf(a) - this.turnOf(b) || Number(a.player) - Number(b.player) || b.way - a.way);
  }
  /** Whom to go along with: somebody on their way, or somebody who is asked now. */
  private someone(w: World, far: boolean, again: boolean): Somebody | null {
    const p = again ? null : this.walker(w, WALKS_S);
    if (p) return p;
    for (const q of w.ask ? this.list(w, (o) => !!o.free, again).slice(0, 3) : []) if (w.ask!(q.id, far ? SETS_OUT_S : 0)) return w.people.find((o) => o.id === q.id)!;
    return this.list(w, (o) => o.way >= WALKS_S, again)[0] ?? null;
  }

  /** Where some are together. When nobody is, somebody who is busy with something. */
  private together(w: World): Somebody[][] {
    const at = w.people.filter((p) => p.way === 0 && w.seen([p.at[0], p.at[1], p.at[2] + BODY])), used = new Set<string>(), out: Somebody[][] = [];
    for (const p of at) {
      if (used.has(p.id)) continue;
      const g = [p];
      for (const a of g) for (const b of at) if (!g.includes(b) && !used.has(b.id) && Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) < (a.group && a.group === b.group ? 3 : 1.6) && Math.abs(a.at[2] - b.at[2]) < 0.8) g.push(b);
      for (const q of g) used.add(q.id);
      if (g.length > 1 && g.some((q) => !q.player)) out.push(g);
    }
    return out.length ? out : at.filter((p) => p.busy && !p.player).map((p) => [p]);
  }
}

const EMPTY: Shot = { move: 'wide', k: 1, yaw: 0, soft: false, t: 0, last: Infinity, ending: false, fast: 1, done: 0, rate: 1, rest: 0 };
