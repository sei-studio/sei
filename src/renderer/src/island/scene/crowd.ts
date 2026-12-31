/**
 * Everyone on the island: where they stand, where they walk, which way they look. No drawing here, so it can be tested.
 *
 * Every figure owns the spot it stands on or walks to. Nobody else can take a spot within GAP of it, so two people never come
 * to rest on top of each other, however many go to the same door.
 */
import { DOORS, SEATS, SPOTS, STROLL, itemOf, BUILDING_IDS } from './layout';
import { SLEEP, type TownPlay } from '../../../../shared/townActs';
import { ACROSS, headOf, stepIcon, type Anchor } from './acts/places';
import { poseIn, pushes, sitsThere, standsAt } from './acts/kinds';
import { anchorFor, doorOf, groundOf, groupOf, headIn, nowOf, spotIn, STROLL_SPEED, type Now } from './acts/player';
import type { Vec3 } from './math';
import type { WalkMap, Spot } from './walkmap';
import type { BuildingId, Gesture, Person, PlaceId, SpotId, Whereabouts } from './index';

/** tiles a second */
export const SPEED = 2.6;
/** least distance between two resting people */
export const GAP = 0.56;
/** one stride with the keys, in tiles, and how far to the side it may slip along a wall */
const STRIDE = 0.6;
const SLIP = [0, 0.45, -0.45, 0.9, -0.9];
const HOP_S = 0.32;
/** how long someone looks at the building they came to before they turn round to the others */
const LOOK_S = 0.9;
/** how long somebody waits before they walk after the person they follow, and how much longer each next one does */
const AFTER_S = 0.25, AFTER_EACH_S = 0.3;
/** A walk in the middle of an activity: how long the way is, in tiles, how many places are looked at for it, and seconds until they turn back. */
const ROAM = [10, 21] as const, ROAM_TRIES = 7, ROAM_STAY_S = 5;
/** how far beside the person they follow somebody rests */
const SIDE = 0.85;
/** a person this close to a door or spot is at that place */
const NEAR = 1.3, NEAR_FIRE = 1.9;
/** seconds */
const ACT_S: Record<Gesture, number> = { wave: 1.2, dance: 3.2, laugh: 1.4, hug: 1.2 };

export type WalkResult = 'arrived' | 'replaced';
type Pose = 'stand' | 'walk' | 'sit';

interface Goal extends Spot { seat: number; building?: PlaceId }

export interface Walker {
  person: Person;
  /** order of appearance, so breaths do not all fall together */
  n: number;
  x: number; y: number; z: number;
  hx: number; hy: number;
  /** resting people on open ground turn to whoever looks at the island */
  toViewer: boolean;
  pose: Pose;
  /** seconds walked, for the step pictures */
  walked: number;
  goal: Goal;
  route: Spot[];
  hop: { from: Vec3; to: Vec3; t: number; then: 'sit' | 'walk' | 'stand' } | null;
  look: number;
  done: ((r: WalkResult) => void) | null;
  /** on a walk that has not ended yet */
  going: boolean;
  /** seconds until they walk after the person they follow; 0: not waiting */
  wait: number;
  act: { g: Gesture; t: number } | null;
  own: Own | null;
}

/** What they do by themselves, as far as it is now. */
export interface Own {
  play: TownPlay;
  group: string;
  now: Now;
  /** null: at the fire, on a stump, or somewhere no spot was looked for */
  anchor: Anchor | null;
  /** where they are but for a few steps about: things on the ground stay there */
  base: Spot;
  /** a few steps about: slower, and nobody has arrived anywhere */
  stroll: boolean;
  /** seconds in this pose, for what moves */
  t: number;
  /** On a walk round the island in the middle of it (`roam`): what is on the ground stays, and they come back to `goal`. */
  away: { goal: Goal; head: readonly [number, number]; to: Spot; /** seconds until they set out, and until they turn back */ wait: number; stay: number; back: boolean } | null;
}

const isBuilding = (t: string): t is BuildingId => (BUILDING_IDS as string[]).includes(t);
const isSpot = (t: string): t is SpotId => t in SPOTS;

export class Crowd {
  readonly all = new Map<string, Walker>();
  private count = 0;
  /** The way towards the player on the ground, one tile long; the scene keeps it. */
  view: readonly [number, number] = [Math.SQRT1_2, Math.SQRT1_2];

  /** A walk ended, whoever asked for it. */
  onRest: ((id: string, r: 'arrived' | 'stuck') => void) | null = null;

  /** ms, the clock the activities run by. For tests. */
  clock = (): number => Date.now();

  constructor(readonly map: WalkMap, private reduced = false) {}

  /** Whoever jumps or turns in place right now stands still at once. */
  setReduced(b: boolean): void {
    this.reduced = b;
    if (!b) return;
    for (const w of this.all.values()) {
      if (w.pose !== 'stand' || w.hop || w.going || !(w.act || w.own)) continue;
      w.act = null;
      w.z = this.map.heightAt(w.x, w.y);
      if (w.own) this.face(w); else this.settle(w);
    }
  }

  /** The people who should be here now. `unseen`: nobody is looking, so whoever changes place is simply there. */
  set(people: Person[], unseen = false): void {
    const want = new Map(people.map((p) => [p.id, p]));
    const late: Walker[] = [];
    for (const [id, w] of this.all) if (!want.has(id)) { this.finish(w, 'replaced'); this.all.delete(id); }
    for (const p of want.values()) {
      const w = this.all.get(p.id);
      if (!w) { this.appear(p); if (p.follows) late.push(this.all.get(p.id)!); }
      else {
        const was = w.person, before = w.goal.building;
        w.person = p;
        if (p.own && !p.follows && !p.isPlayer) { if (w.own?.play.key !== p.own.key) this.begin(w, p.own, unseen); continue; }
        if (w.own) { this.end(w, unseen); continue; }
        if (p.follows) { if (was.follows !== p.follows || unseen) this.after(w, unseen); continue; }
        w.wait = 0;
        // Somebody who walked along may stand anywhere, whatever place they had before; at the right one they stay as they are.
        const there = was.follows !== undefined && !w.going && !(p.at === 'campfire' && p.sit) && this.placeAt(w.goal) === p.at;
        const moved = !there && (p.at !== was.at || was.follows !== undefined) && p.at !== undefined && p.at !== before;
        if (moved && p.at === null) this.halt(w);
        else if (moved && unseen) { this.finish(w, 'replaced'); this.all.delete(p.id); this.appear(p, w.n); }
        else if (moved) void this.walk(p.id, p.at!);
        else if (!w.going && p.sit !== was.sit && w.goal.seat < 0) this.settle(w);
      }
    }
    // Everybody is here now, whoever they follow too.
    for (const w of late) if (w) this.after(w);
  }

  /** Goes to the person they follow. `now`: is simply there. */
  private after(w: Walker, now = false): void {
    const to = w.person.follows ? this.all.get(w.person.follows) : undefined;
    w.wait = 0;
    if (!to || to === w) return;
    const goal = to.goal.building === 'campfire' ? 'campfire' : this.beside(to.goal, w);
    if (!now) { void this.walk(w.person.id, goal); return; }
    this.finish(w, 'replaced'); this.all.delete(w.person.id); this.appear(w.person, w.n, goal);
  }

  /** Next to somebody as the player sees it, so that neither hides the other; the side that is nearer. */
  private beside(s: Spot, w: Walker): Spot {
    const [vx, vy] = this.view, z = this.zNear(s);
    const others = [...this.all.values()].filter((o) => o !== w);
    const free = (q: Spot): boolean => others.every((o) => Math.hypot(o.goal.x - q.x, o.goal.y - q.y) >= GAP);
    const sides = [1, -1].map((d) => ({ x: s.x - vy * SIDE * d, y: s.y + vx * SIDE * d })).sort((a, b) => Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(b.x - w.x, b.y - w.y));
    for (const q of sides) { const r = this.map.nearest(q.x, q.y, z, 0.25, free); if (r && this.map.clear(s, r)) return r; }
    return { x: s.x, y: s.y };
  }

  /** Stops in the middle of a walk. */
  private halt(w: Walker): void {
    if (!w.going || w.goal.seat >= 0 && w.hop) return;
    void this.walk(w.person.id, w.hop ? { x: w.hop.to[0], y: w.hop.to[1] } : { x: w.x, y: w.y });
  }

  where(id: string): Whereabouts | null {
    const w = this.all.get(id);
    return w ? { place: w.goal.building ?? this.placeAt(w.goal), moving: w.going || w.wait > 0 } : null;
  }

  /** The place somebody at this spot is at, or null in the open. */
  placeAt(s: Spot): PlaceId | null {
    let best: PlaceId | null = null, bd = NEAR;
    const fire = itemOf('campfire').mid;
    if (Math.hypot(s.x - fire[0], s.y - fire[1]) < NEAR_FIRE) return 'campfire';
    const look = (id: PlaceId, [x, y]: readonly [number, number]): void => { const d = Math.hypot(s.x - x, s.y - y); if (d < bd) { bd = d; best = id; } };
    for (const id of BUILDING_IDS) look(id, DOORS[id]);
    for (const id of Object.keys(SPOTS) as SpotId[]) look(id, SPOTS[id].at);
    return best;
  }

  gesture(id: string, g: Gesture): void {
    const w = this.all.get(id);
    if (w && !this.reduced && w.pose === 'stand' && !w.hop) w.act = { g, t: 0 };
  }

  private appear(person: Person, n = this.count++, at: PlaceId | Spot | null = person.at ?? null): void {
    const goal = this.goalFor(at, '') ?? this.goalFor(null, '');
    if (!goal) return;
    const w: Walker = { person, n, x: goal.x, y: goal.y, z: this.map.heightAt(goal.x, goal.y), hx: 0, hy: 1, toViewer: true, pose: 'stand', walked: 0, goal, route: [], hop: null, look: 0, done: null, going: false, wait: 0, act: null, own: null };
    this.all.set(person.id, w);
    if (goal.seat >= 0) this.sit(w);
    else this.settle(w);
    if (person.own && !person.follows && !person.isPlayer) this.begin(w, person.own, true);
  }

  /** Rests where they are: stands or sits, and looks the right way. */
  private settle(w: Walker): void {
    w.pose = w.person.sit && !w.person.follows ? 'sit' : 'stand';
    w.toViewer = !w.goal.building;
    this.turnAway(w);
  }

  /** A free resting place at a building, near a spot, or anywhere (null). */
  private goalFor(to: PlaceId | Spot | null, self: string): Goal | null {
    const others = [...this.all.values()].filter((w) => w.person.id !== self);
    const free = (s: Spot): boolean => others.every((w) => Math.hypot(w.goal.x - s.x, w.goal.y - s.y) >= GAP);
    if (to === null) {
      for (const [x, y] of STROLL) { const s = this.map.nearest(x, y, undefined, 0.5, free); if (s) return { ...s, seat: -1 }; }
      const s = this.map.nearest(STROLL[0][0], STROLL[0][1], undefined, 40, free);
      return s && { ...s, seat: -1 };
    }
    if (typeof to !== 'string') { const s = this.map.nearest(to.x, to.y, this.zNear(to), 40, free) ?? this.map.nearest(to.x, to.y, undefined, 40, free); return s && { ...s, seat: -1 }; }
    if (to === 'campfire') {
      const mine = this.all.get(self)?.goal.seat ?? -1;
      const seat = mine >= 0 ? mine : SEATS.findIndex((_, i) => others.every((w) => w.goal.seat !== i));
      if (seat >= 0) return { x: SEATS[seat][0], y: SEATS[seat][1], seat, building: to };
    }
    const [x, y] = isSpot(to) ? SPOTS[to].at : DOORS[to], s = this.map.nearest(x, y, this.zNear({ x, y }), 40, free) ?? this.map.nearest(x, y, undefined, 40, free);
    return s && { ...s, seat: -1, building: to };
  }

  private zNear(s: Spot): number | undefined {
    const n = this.map.nearest(s.x, s.y);
    return n ? this.map.heightAt(n.x, n.y) : undefined;
  }

  /** Where someone stands before and after sitting on a stump. */
  private besideSeat(seat: number): Spot {
    const [x, y] = SEATS[seat], s = this.map.nearest(x, y, itemOf('campfire').at[2]);
    if (!s) throw new Error('island: no way to the fire');
    return s;
  }

  walk(id: string, to: PlaceId | Spot): Promise<WalkResult> {
    const w = this.all.get(id);
    if (!w || (typeof to === 'string' ? !isBuilding(to) && !isSpot(to) : !Number.isFinite(to.x) || !Number.isFinite(to.y))) return Promise.resolve('replaced');
    this.finish(w, 'replaced');
    const goal = this.goalFor(to, id);
    if (!goal) { this.onRest?.(id, 'stuck'); return Promise.resolve('replaced'); }
    const sitting = w.pose === 'sit' || w.hop !== null, seat = w.goal.seat;
    if (sitting && goal.seat === seat && seat >= 0 && !(w.hop && w.hop.then === 'walk')) { // already there, or about to sit down
      if (!w.hop) { this.onRest?.(id, 'arrived'); return Promise.resolve('arrived'); }
      w.going = true;
      return new Promise((r) => { w.done = r; });
    }
    const end: Spot = goal.seat >= 0 ? this.besideSeat(goal.seat) : goal;
    let start: Spot = w;
    if (w.hop?.then === 'walk') start = { x: w.hop.to[0], y: w.hop.to[1] };
    else if (sitting && seat >= 0) { // stand up first, from where the body is now
      start = this.besideSeat(seat);
      w.hop = { from: [w.x, w.y, w.z], to: [start.x, start.y, this.map.heightAt(start.x, start.y)], t: 0, then: 'walk' };
    }
    const route = Math.hypot(end.x - start.x, end.y - start.y) < 0.02 ? [] : this.map.path(start, end);
    if (!route) { this.onRest?.(id, 'stuck'); return Promise.resolve('replaced'); }
    w.goal = goal; w.route = route; w.pose = 'walk'; w.look = 0; w.toViewer = false; w.going = true; w.act = null;
    let n = 0;
    for (const f of this.all.values()) if (f.person.follows === id && f !== w && !(f.wait > 0)) f.wait = AFTER_S + AFTER_EACH_S * n++;
    return new Promise((r) => {
      w.done = r;
      if (!w.route.length && !w.hop) this.arrive(w);
    });
  }

  /** A short way in a direction, along a wall when one is in front. Called again and again while a key is held. False: no room. */
  stride(id: string, dx: number, dy: number): boolean {
    const w = this.all.get(id), d = Math.hypot(dx, dy);
    if (!w || !(d > 1e-6) || !Number.isFinite(d)) return false;
    const from: Spot = w.hop?.then === 'walk' ? { x: w.hop.to[0], y: w.hop.to[1] } : w.pose === 'sit' || w.hop ? this.besideSeat(w.goal.seat) : w;
    const a = Math.atan2(dy, dx);
    for (const far of [STRIDE, STRIDE / 2]) for (const slip of SLIP) {
      const to = { x: from.x + Math.cos(a + slip) * far, y: from.y + Math.sin(a + slip) * far };
      if (!this.map.clear(from, to)) continue;
      void this.walk(id, to);
      return true;
    }
    return false;
  }

  /** Seconds until somebody goes on to their next step, for a town where nothing else moves. */
  get due(): number {
    let s = Infinity;
    for (const { own } of this.all.values()) if (own) { const p = own.play.steps[own.now.step]; s = Math.min(s, Math.max(0, p.seconds + (p.to ? 12 : 0) - own.now.into)); }
    return s;
  }

  /** Somebody strolls, hops or turns: fewer pictures do for that than for a walk. */
  get playing(): boolean {
    for (const w of this.all.values()) if (w.own && (w.pose === 'walk' || (!this.reduced && w.pose === 'stand' && /^(hop|spin)$/.test(w.own.play.steps[w.own.now.step].pose)))) return true;
    return false;
  }

  /** True while somebody moves. */
  get moving(): boolean {
    for (const w of this.all.values()) if ((w.pose === 'walk' && !w.own?.stroll) || w.hop || w.look > 0 || w.wait > 0 || w.act) return true;
    return false;
  }

  tick(dt: number): void {
    for (const w of this.all.values()) this.step(w, dt);
  }

  private step(w: Walker, dt: number): void {
    if (w.wait > 0 && (w.wait -= dt) <= 0) this.after(w);
    if (w.own) this.play(w, dt);
    if (w.act) this.perform(w, dt);
    if (w.look > 0 && (w.look -= dt) <= 0) { w.look = 0; this.turnAway(w); }
    if (w.hop) {
      const h = w.hop, left = HOP_S - h.t;
      h.t += dt;
      const f = Math.min(1, h.t / HOP_S);
      w.x = h.from[0] + (h.to[0] - h.from[0]) * f; w.y = h.from[1] + (h.to[1] - h.from[1]) * f;
      w.z = h.from[2] + (h.to[2] - h.from[2]) * f + 0.5 * f * (1 - f);
      if (f < 1) { this.head(w, h.to[0] - h.from[0], h.to[1] - h.from[1]); return; }
      w.hop = null;
      if (h.then === 'stand') { w.pose = 'stand'; this.face(w); return; }
      if (h.then === 'sit') { this.sit(w); this.finish(w, 'arrived'); return; }
      dt -= left;
      if (!w.route.length) { this.arrive(w); return; }
    }
    if (w.pose !== 'walk') return;
    w.walked += dt;
    let go = (w.own?.stroll ? STROLL_SPEED : SPEED) * dt;
    while (go > 0 && w.route.length) {
      const t = w.route[0], dx = t.x - w.x, dy = t.y - w.y, d = Math.hypot(dx, dy);
      if (d > 1e-6) this.head(w, dx, dy);
      if (d <= go) { w.x = t.x; w.y = t.y; w.route.shift(); go -= d; } else { w.x += (dx / d) * go; w.y += (dy / d) * go; go = 0; }
    }
    w.z = this.map.heightAt(w.x, w.y);
    if (!w.route.length) this.arrive(w);
  }

  private head(w: Walker, x: number, y: number): void { const d = Math.hypot(x, y); if (d > 1e-6) { w.hx = x / d; w.hy = y / d; } }

  private arrive(w: Walker): void {
    if (w.goal.seat >= 0) {
      const s = SEATS[w.goal.seat];
      w.hop = { from: [w.x, w.y, w.z], to: [...s], t: 0, then: 'sit' };
      return;
    }
    w.pose = 'stand';
    if (w.own) { this.face(w); if (!w.own.stroll) this.finish(w, 'arrived'); return; }
    if (w.goal.building && isBuilding(w.goal.building)) {
      const m = itemOf(w.goal.building).mid;
      this.head(w, m[0] - w.x, m[1] - w.y);
      if (this.reduced || w.person.sit) this.settle(w); else w.look = LOOK_S;
    } else this.settle(w);
    this.finish(w, 'arrived');
  }

  /** A gesture in place, from the pictures there are: small jumps and turns. */
  private perform(w: Walker, dt: number): void {
    const a = w.act!, ground = this.map.heightAt(w.x, w.y);
    a.t += dt;
    if (a.t >= ACT_S[a.g] || w.pose !== 'stand') { w.act = null; if (w.pose === 'stand') { w.z = ground; if (w.own) this.face(w); else this.settle(w); } return; }
    const bounce = (hz: number, h: number): number => Math.abs(Math.sin(a.t * hz * Math.PI)) * h;
    w.z = ground + (a.g === 'dance' ? bounce(2.4, 0.16) : a.g === 'laugh' ? bounce(5, 0.05) : a.t < 0.8 ? bounce(2.5, 0.12) : 0);
    if (a.g === 'dance') { const s = Math.floor(a.t * 2.4) * (Math.PI / 2); w.toViewer = false; w.hx = Math.sin(s); w.hy = Math.cos(s); }
  }

  private sit(w: Walker): void {
    const s = SEATS[w.goal.seat], m = itemOf('campfire').mid;
    if (w.own?.away?.back) w.own.away = null;
    w.pose = 'sit'; [w.x, w.y, w.z] = s; w.hop = null; w.toViewer = false;
    this.head(w, m[0] - s[0], m[1] - s[1]);
  }

  // ---- what they do by themselves (acts/)

  private begin(w: Walker, play: TownPlay, there: boolean): void {
    w.wait = 0; w.act = null; w.look = 0;
    w.own = { play, group: groupOf(play, w.person.id), now: nowOf(play, this.clock()), anchor: null, base: w.goal, stroll: false, t: 0, away: null };
    this.go(w, there);
  }

  /** An order, a call, a game, a share: from here on `at` counts again. */
  private end(w: Walker, unseen: boolean): void {
    const p = w.person, was = w.own!.stroll;
    w.own = null;
    if (was) { w.route = []; w.pose = 'stand'; }
    if (p.follows) { this.after(w, unseen); return; }
    if (p.at === null || p.at === undefined) { if (w.going) this.halt(w); else if (w.goal.seat < 0) this.settle(w); return; }
    if (unseen) { this.finish(w, 'replaced'); this.all.delete(p.id); this.appear(p, w.n); return; }
    // Already there: as they are, but for the pose. A seat at the fire is only right for whoever sits.
    if (!w.going && w.goal.building === p.at && !w.hop && (p.at !== 'campfire' || w.goal.seat >= 0 && w.pose === 'sit')) { if (w.goal.seat < 0) this.settle(w); return; }
    void this.walk(p.id, p.at);
  }

  /** The next step when its time has come, and what moves while it runs. */
  private play(w: Walker, dt: number): void {
    const o = w.own!, now = nowOf(o.play, this.clock()), next = now.step !== o.now.step || now.round !== o.now.round, { away } = o;
    o.t += dt;
    // The next step waits until they are back, or turn back.
    if (away) {
      if (away.wait > 0) { if ((away.wait -= dt) <= 0) void this.walk(w.person.id, away.to); }
      else if (!away.back && !w.going && (away.stay -= dt) <= 0) { away.back = true; if (next || !this.toGoal(w, away.goal)) { o.now = now; this.go(w, false); } }
      return;
    }
    o.now = now;
    if (next) this.go(w, false);
    if (w.pose !== 'stand' || w.hop || this.reduced) return;
    const pose = o.play.steps[now.step].pose, ground = this.map.heightAt(w.x, w.y), s = o.t % 1;
    w.z = ground;
    if (pose === 'hop' && s < 0.42) w.z += Math.sin((s / 0.42) * Math.PI) * 0.2;
    else if (pose === 'spin') {
      const q = Math.floor(o.t * 1.8), f = (o.t * 1.8) % 1, a = (q % 4) * (Math.PI / 2) + Math.atan2(this.view[0], this.view[1]);
      w.z += Math.sin(Math.min(1, f * 1.6) * Math.PI) * 0.1;
      w.hx = Math.sin(a); w.hy = Math.cos(a);
    }
  }

  /**
   * Somebody who is busy alone takes a walk to another place and back in `wait` seconds, as part of what they do: nobody is told, the next step waits, and anything
   * new or that the player wants goes before it. `seen`: only where one can see them most of the way. False: not now.
   */
  roam(id: string, seen: (p: Vec3) => boolean, wait = 0, roll: () => number = Math.random): boolean {
    const w = this.all.get(id);
    if (!w || !this.canRoam(w)) return false;
    const o = w.own!, from: Spot = w.goal.seat >= 0 ? this.besideSeat(w.goal.seat) : w;
    const all = [...Object.values(DOORS), ...Object.values(SPOTS).map((s) => s.at), ...STROLL].filter(([x, y]) => { const d = Math.hypot(x - from.x, y - from.y); return d > ROAM[0] * 0.5 && d < ROAM[1]; });
    let best: Spot | null = null, most = 0.6;
    for (let n = 0; n < ROAM_TRIES && all.length && most < 0.95; n++) {
      const [[x, y]] = all.splice(Math.floor(roll() * all.length), 1), to = this.goalFor({ x, y }, id), way = to && this.map.path(from, to);
      if (!to || !way) continue;
      let p = from, long = 0, next = 0, n = 0, good = 0;
      for (const q of way) {
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        for (; next <= long + d; next += 1.5) { const f = d ? (next - long) / d : 0, a = p.x + (q.x - p.x) * f, b = p.y + (q.y - p.y) * f; n++; if (seen([a, b, this.map.heightAt(a, b) + 0.7])) good++; }
        long += d; p = q;
      }
      if (long >= ROAM[0] && long <= ROAM[1] && good / n > most) { most = good / n; best = to; }
    }
    if (!best) return false;
    o.away = { goal: w.goal, head: [w.hx, w.hy], to: { x: best.x, y: best.y }, wait, stay: ROAM_STAY_S, back: false };
    if (!wait) void this.walk(id, o.away.to);
    return true;
  }
  /** Alone, awake and at rest, with nothing they push along. */
  canRoam(w: Walker): boolean {
    const o = w.own;
    return !!o && !this.reduced && !o.away && !w.going && !w.hop && !w.act && w.pose !== 'walk' && o.play.id !== SLEEP.id && !o.play.with.length && !pushes(o.play);
  }

  /** To the spot of the step that runs now. `there`: they are simply there, or part of the way. */
  private go(w: Walker, there: boolean): void {
    const o = w.own!, id = w.person.id, before = o.away ? null : o.anchor, was = o.now;
    o.t = 0;
    o.away = null;
    const to = this.goalIn(w, was);
    o.anchor = to.anchor;
    o.base = to.anchor && was.off === 1 ? spotIn(this.map, o.play, to.anchor, 0) : to.goal;
    o.stroll = false;
    if (there) {
      this.finish(w, 'replaced');
      w.hop = null; w.route = []; w.going = false;
      w.goal = to.goal;
      if (to.goal.seat >= 0) { w.pose = 'sit'; [w.x, w.y, w.z] = SEATS[to.goal.seat]; } else { w.x = to.goal.x; w.y = to.goal.y; w.z = this.map.heightAt(w.x, w.y); w.pose = 'stand'; }
      this.face(w);
      const step = o.play.steps[was.step];
      if (!step.to || (!was.step && !was.round) || to.goal.seat >= 0) return;
      // They are still on the way here: from the spot before, as far as they would have come.
      const last = nowOf(o.play, this.clock() - was.into * 1000 - 50), from = this.goalIn(w, last).goal, way = this.map.path(from, to.goal);
      let left = was.into * SPEED, x = from.x, y = from.y;
      while (way?.length) {
        const d = Math.hypot(way[0].x - x, way[0].y - y);
        if (d > left) { x += ((way[0].x - x) / d) * left; y += ((way[0].y - y) / d) * left; break; }
        left -= d; ({ x, y } = way.shift()!);
      }
      const s = way?.length ? this.map.nearest(x, y, undefined, 0.3) : null;
      if (s) { w.x = s.x; w.y = s.y; w.z = this.map.heightAt(s.x, s.y); this.toGoal(w, to.goal); }
      return;
    }
    const near = !!to.anchor && before === to.anchor && !w.going;
    if (Math.hypot(w.goal.x - to.goal.x, w.goal.y - to.goal.y) < 0.02 && (w.going || Math.hypot(w.x - to.goal.x, w.y - to.goal.y) < 0.02 || to.goal.seat >= 0)) { if (!w.going && !w.hop) this.face(w); return; }
    if (near && this.map.clear(w, to.goal) && !w.hop) { w.goal = to.goal; w.route = [{ x: to.goal.x, y: to.goal.y }]; w.pose = 'walk'; w.toViewer = false; o.stroll = true; return; }
    if (!this.toGoal(w, to.goal)) this.onRest?.(id, 'stuck');
  }

  /** Like `walk`, but this very spot: it was looked for beforehand. */
  private toGoal(w: Walker, goal: Goal): boolean {
    const { building } = goal;
    void this.walk(w.person.id, goal.seat >= 0 ? 'campfire' : { x: goal.x, y: goal.y });
    if (building && goal.seat < 0) w.goal.building = building;
    return w.going || Math.hypot(w.x - w.goal.x, w.y - w.goal.y) < 0.02;
  }

  private goalIn(w: Walker, now: Now): { goal: Goal; anchor: Anchor | null } {
    const { play, group } = w.own!, { place, spot } = now.where, others = [...this.all.values()].filter((o) => o !== w);
    if (place === 'campfire' && !spot && sitsThere(play, now.step)) { const g = this.goalFor('campfire', w.person.id); if (g?.seat !== undefined && g.seat >= 0) return { goal: g, anchor: null }; }
    const anchor = anchorFor(play, group, now.where, now.off, (a) => others.some((o) => (o.own ? o.own.anchor === a && o.own.group !== group : Math.hypot(o.goal.x - a.at[0], o.goal.y - a.at[1]) < 0.7)));
    const at = anchor ? spotIn(this.map, play, anchor, now.off) : place ? { x: (isSpot(place) ? SPOTS[place].at : DOORS[place])[0], y: (isSpot(place) ? SPOTS[place].at : DOORS[place])[1] } : { x: w.x, y: w.y };
    const free = (s: Spot): boolean => others.every((o) => Math.hypot(o.goal.x - s.x, o.goal.y - s.y) >= GAP), s = this.map.nearest(at.x, at.y, this.zNear(at), 3, free) ?? this.map.nearest(at.x, at.y, undefined, 40) ?? { x: w.x, y: w.y };
    return { goal: { x: s.x, y: s.y, seat: -1, ...(place ? { building: place } : {}) }, anchor };
  }

  /** Has come to rest: sits or stands as the step says, and looks where there is something to see. */
  private face(w: Walker): void {
    if (w.own!.away?.back) w.own!.away = null;
    if (w.own!.away) { w.pose = 'stand'; w.toViewer = true; return; }
    const o = w.own!, pose = poseIn(o.play, o.play.steps[o.now.step].pose), sits = pose === 'sit' || pose === 'sithold';
    w.toViewer = false;
    if (w.goal.seat >= 0) {
      const m = itemOf('campfire').mid;
      if (sits !== (w.pose === 'sit')) {
        const s = this.besideSeat(w.goal.seat), down: Vec3 = [s.x, s.y, this.map.heightAt(s.x, s.y)], up = SEATS[w.goal.seat];
        if (this.reduced) { [w.x, w.y, w.z] = sits ? up : down; w.pose = sits ? 'sit' : 'stand'; } else { w.hop = { from: [w.x, w.y, w.z], to: [...(sits ? up : down)], t: 0, then: sits ? 'sit' : 'stand' }; return; }
      }
      this.head(w, m[0] - w.x, m[1] - w.y);
      return;
    }
    w.pose = sits ? 'sit' : 'stand';
    w.z = this.map.heightAt(w.x, w.y);
    if (o.anchor) { const [x, y] = headIn(o.play, o.anchor, sits); this.head(w, x, y); this.toThing(w); } else { w.toViewer = true; if (w.goal.building) this.turnAway(w); }
  }

  /** Somebody alone turns to the thing or the door they are busy with. */
  private toThing(w: Walker): void {
    const { play, base, anchor, now } = w.own!, t = play.with.length ? undefined : play.things.find((q) => q.at === 'ground' && standsAt(q.what) === 'face'), q = t && groundOf(this.map, play, t.what, base, anchor, [w.hx, w.hy]) || doorOf(play, now.where);
    if (q) this.head(w, ...headOf((q[0] - w.x) * ACROSS[0] + (q[1] - w.y) * ACROSS[1] < 0 ? 'l' : 'r'));
  }

  iconOf(id: string): ReturnType<typeof stepIcon> {
    const w = this.all.get(id);
    return w?.own && !w.going && !w.own.away ? stepIcon(w.own.play, w.own.now) : null;
  }

  /** Back to the building, face to the island. */
  private turnAway(w: Walker): void {
    const at = w.goal.building;
    if (!at) return;
    if (isSpot(at)) { this.head(w, SPOTS[at].look[0], SPOTS[at].look[1]); return; }
    const [x, y] = DOORS[at], m = itemOf(at).mid, dx = x - m[0], dy = y - m[1];
    this.head(w, Math.abs(dx) > Math.abs(dy) ? dx : 0, Math.abs(dx) > Math.abs(dy) ? 0 : dy);
  }

  private finish(w: Walker, r: WalkResult): void {
    const f = w.done, went = w.going;
    w.done = null; w.going = false;
    f?.(r);
    if (went && r === 'arrived') this.onRest?.(w.person.id, r);
  }

  clear(): void { this.set([]); }
}

const STEPS = 6, STEP_FPS = 11;
/** The picture of the sheet to show at time t (seconds). */
export function frameOf(w: Walker, t: number, still: boolean): number {
  if (w.pose === 'sit' && !w.hop) return 9;
  if (w.hop) return 3;
  if (w.pose === 'walk') return 3 + (Math.floor(w.walked * (w.own?.stroll ? 7 : STEP_FPS)) % STEPS);
  return still ? 0 : [0, 0, 1, 1, 0, 0, 2, 2][(Math.floor(t * 3.2) + w.n * 3) % 8];
}
