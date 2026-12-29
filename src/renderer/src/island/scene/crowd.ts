/**
 * Everyone on the island: where they stand, where they walk, which way they look. No drawing here, so it can be tested.
 *
 * Every figure owns the spot it stands on or walks to. Nobody else can take a spot within GAP of it, so two people never come
 * to rest on top of each other, however many go to the same door.
 */
import { DOORS, SEATS, STROLL, itemOf, BUILDING_IDS } from './layout';
import type { Vec3 } from './math';
import type { WalkMap, Spot } from './walkmap';
import type { BuildingId, Person } from './index';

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

export type WalkResult = 'arrived' | 'replaced';
type Pose = 'stand' | 'walk' | 'sit';

interface Goal extends Spot { seat: number; building?: BuildingId }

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
  hop: { from: Vec3; to: Vec3; t: number; then: 'sit' | 'walk' } | null;
  look: number;
  done: ((r: WalkResult) => void) | null;
}

const isBuilding = (t: string): t is BuildingId => (BUILDING_IDS as string[]).includes(t);

export class Crowd {
  readonly all = new Map<string, Walker>();
  private count = 0;

  constructor(readonly map: WalkMap, private readonly reduced = false) {}

  /** The people who should be here now. `unseen`: nobody is looking, so whoever changes place is simply there. */
  set(people: Person[], unseen = false): void {
    const want = new Map(people.map((p) => [p.id, p]));
    for (const [id, w] of this.all) if (!want.has(id)) { this.finish(w, 'replaced'); this.all.delete(id); }
    for (const p of want.values()) {
      const w = this.all.get(p.id);
      if (!w) this.appear(p);
      else {
        const moved = p.at !== w.person.at && p.at !== undefined && p.at !== w.goal.building;
        w.person = p;
        if (moved && unseen) { this.finish(w, 'replaced'); this.all.delete(p.id); this.appear(p, w.n); }
        else if (moved) void this.walk(p.id, p.at!);
      }
    }
  }

  private appear(person: Person, n = this.count++): void {
    const goal = this.goalFor(person.at ?? null, '') ?? this.goalFor(null, '');
    if (!goal) return;
    const w: Walker = { person, n, x: goal.x, y: goal.y, z: this.map.heightAt(goal.x, goal.y), hx: 0, hy: 1, toViewer: true, pose: 'stand', walked: 0, goal, route: [], hop: null, look: 0, done: null };
    this.all.set(person.id, w);
    if (goal.seat >= 0) this.sit(w);
    else if (goal.building) this.turnAway(w);
  }

  /** A free resting place at a building, near a spot, or anywhere (null). */
  private goalFor(to: BuildingId | Spot | null, self: string): Goal | null {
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
    const [x, y] = DOORS[to], s = this.map.nearest(x, y, this.zNear({ x, y }), 40, free) ?? this.map.nearest(x, y, undefined, 40, free);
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

  walk(id: string, to: BuildingId | Spot): Promise<WalkResult> {
    const w = this.all.get(id);
    if (!w || (typeof to === 'string' ? !isBuilding(to) : !Number.isFinite(to.x) || !Number.isFinite(to.y))) return Promise.resolve('replaced');
    this.finish(w, 'replaced');
    const goal = this.goalFor(to, id);
    if (!goal) return Promise.resolve('replaced');
    const sitting = w.pose === 'sit' || w.hop !== null, seat = w.goal.seat;
    if (sitting && goal.seat === seat && seat >= 0 && !(w.hop && w.hop.then === 'walk')) { // already there, or about to sit down
      if (!w.hop) return Promise.resolve('arrived');
      return new Promise((r) => { w.done = r; });
    }
    const end: Spot = goal.seat >= 0 ? this.besideSeat(goal.seat) : goal;
    let start: Spot = w;
    if (w.hop?.then === 'walk') start = { x: w.hop.to[0], y: w.hop.to[1] };
    else if (sitting) { // stand up first, from where the body is now
      start = this.besideSeat(seat);
      w.hop = { from: [w.x, w.y, w.z], to: [start.x, start.y, this.map.heightAt(start.x, start.y)], t: 0, then: 'walk' };
    }
    const route = Math.hypot(end.x - start.x, end.y - start.y) < 0.02 ? [] : this.map.path(start, end);
    if (!route) return Promise.resolve('replaced');
    w.goal = goal; w.route = route; w.pose = 'walk'; w.look = 0; w.toViewer = false;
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

  /** True while somebody moves. */
  get moving(): boolean {
    for (const w of this.all.values()) if (w.pose === 'walk' || w.hop || w.look > 0) return true;
    return false;
  }

  tick(dt: number): void {
    for (const w of this.all.values()) this.step(w, dt);
  }

  private step(w: Walker, dt: number): void {
    if (w.look > 0 && (w.look -= dt) <= 0) { w.look = 0; this.turnAway(w); }
    if (w.hop) {
      const h = w.hop, left = HOP_S - h.t;
      h.t += dt;
      const f = Math.min(1, h.t / HOP_S);
      w.x = h.from[0] + (h.to[0] - h.from[0]) * f; w.y = h.from[1] + (h.to[1] - h.from[1]) * f;
      w.z = h.from[2] + (h.to[2] - h.from[2]) * f + 0.5 * f * (1 - f);
      if (f < 1) { this.head(w, h.to[0] - h.from[0], h.to[1] - h.from[1]); return; }
      w.hop = null;
      if (h.then === 'sit') { this.sit(w); this.finish(w, 'arrived'); return; }
      dt -= left;
      if (!w.route.length) { this.arrive(w); return; }
    }
    if (w.pose !== 'walk') return;
    w.walked += dt;
    let go = SPEED * dt;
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
    if (w.goal.building) {
      const m = itemOf(w.goal.building).mid;
      this.head(w, m[0] - w.x, m[1] - w.y);
      if (this.reduced) this.turnAway(w); else w.look = LOOK_S;
    } else w.toViewer = true;
    this.finish(w, 'arrived');
  }

  private sit(w: Walker): void {
    const s = SEATS[w.goal.seat], m = itemOf('campfire').mid;
    w.pose = 'sit'; [w.x, w.y, w.z] = s; w.hop = null; w.toViewer = false;
    this.head(w, m[0] - s[0], m[1] - s[1]);
  }

  /** Back to the building, face to the island. */
  private turnAway(w: Walker): void {
    if (!w.goal.building) return;
    const [x, y] = DOORS[w.goal.building], m = itemOf(w.goal.building).mid, dx = x - m[0], dy = y - m[1];
    this.head(w, Math.abs(dx) > Math.abs(dy) ? dx : 0, Math.abs(dx) > Math.abs(dy) ? 0 : dy);
  }

  private finish(w: Walker, r: WalkResult): void { const f = w.done; w.done = null; f?.(r); }

  clear(): void { this.set([]); }
}

const STEPS = 6, STEP_FPS = 11;
/** The picture of the sheet to show at time t (seconds). */
export function frameOf(w: Walker, t: number, still: boolean): number {
  if (w.pose === 'sit' && !w.hop) return 9;
  if (w.hop) return 3;
  if (w.pose === 'walk') return 3 + (Math.floor(w.walked * STEP_FPS) % STEPS);
  return still ? 0 : [0, 0, 1, 1, 0, 0, 2, 2][(Math.floor(t * 3.2) + w.n * 3) % 8];
}
