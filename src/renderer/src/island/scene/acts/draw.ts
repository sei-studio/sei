/**
 * What of an activity one sees: which picture of which sheet, and the things in the hand, in the lap, beside them and in the air (T845).
 * The pictures of the things are made when somebody first has one, and kept while the scene lives.
 */
import { DataTexture, NearestFilter, RGBAFormat, UnsignedByteType } from 'three';
import type { ThingAt } from '../../../../../shared/townActs';
import type { ExtraPose } from '../../figure/sheet';
import { gripAt, isPainted, type Grip } from '../../figure/grip';
import type { PoseKind } from '../../figure/types';
import type { Walker } from '../crowd';
import type { Extra } from '../engine';
import type { Vec3 } from '../math';
import type { WalkMap } from '../walkmap';
import { carriedBy, hasIt, isBig, isBusy, isWatering, poseIn, pushes, THERE } from './kinds';
import { POOL } from './places';
import { groundOf } from './player';
import { DROPS, drawThing, ROPE, thingKey, THINGS, type Thing } from './things';

export interface Shown {
  /** The sheet of its own for this pose; '' the usual one. */
  sheet: ExtraPose | '';
  frame: number;
  kind: PoseKind;
  /** the picture of that pose, for the grip */
  f: number;
}
const slow = [0, 0, 0, 0, 1, 1, 0, 0];

/** Null: as anybody else. `t` in seconds. */
export function shownOf(w: Walker, t: number, still: boolean): Shown | null {
  const o = w.own;
  if (!o || w.hop) return null;
  const step = o.play.steps[o.now.step], walking = w.pose === 'walk';
  let pose = poseIn(o.play, step.pose);
  const busy = isBusy(o.play.id) && !still, k = Math.floor(o.t * (o.play.id === 'soup_stir' || o.play.id === 'yoyo' ? 3 : 2.2)), beat = still ? 0 : slow[(Math.floor(t * 2.4) + w.n * 3) % 8];
  if (pose === 'carry' && !o.play.things.some((x) => x.what === 'wooden box' || x.what === 'crates')) pose = 'hands';
  // To where they fetch it nobody carries anything yet.
  if (walking && pose !== 'carry' && pose !== 'hands' && pose !== 'hold') return null;
  const steps = Math.floor(w.walked * (o.stroll ? 5 : 8));
  if (pose === 'carry') { const f = walking ? [0, 1, 0, 2][steps % 4] : 0; return { sheet: '', frame: 10 + f, kind: 'carry', f }; }
  if (pose === 'hands') { const f = walking ? [0, 1, 0, 2][steps % 4] : busy ? [0, 1, 0, 2][k % 4] : 0; return { sheet: 'hands', frame: f, kind: 'hands', f }; }
  if (pose === 'hold') { const f = walking ? 3 + (steps % 2) : busy ? (k % 2 ? 5 : 0) : beat ? 1 : 0; return { sheet: 'hold', frame: f, kind: 'hold', f }; }
  if (pose === 'sithold') { const f = busy ? k % 2 : beat; return { sheet: 'sithold', frame: f, kind: 'sithold', f }; }
  return null;
}

interface Picture { tex: DataTexture; /** width and height of one, how many, and the same again as in a mirror */ w: number; h: number; n: number; thing: Thing }

const H = Math.PI / 8, RIGHT = [Math.cos(H), -Math.sin(H)] as const;

export class Props {
  private readonly pictures = new Map<string, Picture>();

  private picture(key: string): Picture {
    let p = this.pictures.get(key);
    if (!p) {
      const thing = key === 'DROPS' ? DROPS : key === 'ROPE' ? ROPE : THINGS[key], d = drawThing(thing, key), n = d.w / d.one, px = new Uint8Array(d.w * 2 * d.h * 4);
      for (let y = 0; y < d.h; y++) for (let f = 0; f < n; f++) for (let x = 0; x < d.one; x++) {
        const c = d.data.subarray((y * d.w + f * d.one + x) * 4, (y * d.w + f * d.one + x) * 4 + 4);
        px.set(c, (y * d.w * 2 + f * d.one + x) * 4);
        px.set(c, (y * d.w * 2 + (n + f) * d.one + d.one - 1 - x) * 4);
      }
      const tex = new DataTexture(px, d.w * 2, d.h, RGBAFormat, UnsignedByteType, undefined, undefined, undefined, NearestFilter, NearestFilter);
      tex.needsUpdate = true;
      this.pictures.set(key, (p = { tex, w: d.one, h: d.h, n, thing }));
    }
    return p;
  }

  /** `foot`: first empty line under the feet in their picture; `row` of it. */
  of(w: Walker, s: Shown | null, row: number, foot: number, map: WalkMap, t: number, still: boolean): Extra[] {
    const o = w.own;
    if (!o || w.hop || !o.play.things.length) return [];
    const { play, now } = o, out: Extra[] = [], walking = w.pose === 'walk', at: Vec3 = [w.x, w.y, w.z], fig = w.person.figure, id = play.id, sitting = w.pose === 'sit', time = t + w.n * 0.37;
    const kind: PoseKind = s?.kind ?? (sitting ? 'sit' : walking ? 'walk' : 'idle'), big = isBig(play), left = row === 1, pose = poseIn(play, play.steps[now.step].pose);
    const add = (key: string, x: number, bottom: number, over: number, mirror = left, frame?: number): void => {
      const p = this.picture(key), f = frame ?? (still || !p.thing.fps ? 0 : Math.floor(time * p.thing.fps) % p.n), dx = p.thing.dx ?? 0, dy = p.thing.dy ?? 0;
      // An uneven width has its middle pixel on the hand, in both pictures.
      const from = mirror ? x - dx - p.w + 1 + ((p.w - 1) >> 1) : x + dx - ((p.w - 1) >> 1);
      out.push({ at, tex: p.tex, u: (f + (mirror ? p.n : 0)) * p.w, w: p.w, h: p.h, dx: from - 16, dy: bottom - foot + 2 - p.h + dy, shade: 0, over });
    };
    const held = (key: string, grip: Grip): void => { const g = gripAt(fig, grip, kind, s?.f ?? 0, row); if (g) add(key, g[0], g[1] + 1, 1); };
    const stand = (key: string, q: Vec3, mirror: boolean): void => {
      const p = this.picture(key), f = still || !p.thing.fps ? 0 : Math.floor(time * p.thing.fps) % p.n;
      out.push({ at: q, tex: p.tex, u: (f + (mirror ? p.n : 0)) * p.w, w: p.w, h: p.h, dx: -(p.w >> 1), dy: 3 - p.h, shade: p.thing.flat ? 0 : (p.thing.shade ?? p.w) / 2 + 1, over: p.thing.flat ? -1 : 0 });
    };
    const ground = (key: string, what: string, down: boolean): void => {
      const by = o.away ? o.base : w, q = groundOf(map, play, what, what === 'cart' ? w : o.base, o.anchor, o.away?.head ?? [w.hx, w.hy], down);
      // The shafts of the cart are on their side.
      if (q) stand(key, q, ((q[0] - by.x) * RIGHT[0] + (q[1] - by.y) * RIGHT[1] < -0.1) !== (what === 'cart'));
    };
    for (const { at: where, what } of play.things) {
      if (THERE.has(what) || !hasIt(play, where, what)) continue;
      if (what === 'skipping rope') { const f = still || pose !== 'hop' ? 1 : o.t % 1 < 0.42 ? 1 : 0; if (!walking) add('ROPE', 16, foot + 1, f ? 1 : -1, false, f); continue; }
      const key = thingKey(id, where as ThingAt, what);
      if (!key) continue;
      const sits = kind === 'sithold';
      if (what === 'fishing rod') { if (!walking) held(key, sits ? 'lap' : 'hold'); continue; }
      if (what === 'flute') { if (kind === 'hold' || sits) held(key, 'mouth'); continue; }
      if (what === 'telescope' && walking) continue;
      if (where === 'hand' && big) {
        if (s && (kind === 'hands' || kind === 'carry')) { if (what === 'long plank' && walking && play.with.length && row < 3) { const g = gripAt(fig, 'hands', kind, s.f, row); if (g) add(key, g[0] + (row === 0 ? 0 : left ? 11 : -11), g[1] + 1, 1); } else if (what !== 'wooden box') held(key, 'hands'); } else if ((!walking || o.away) && carriedBy(play, now.step, now.round)) ground(key, what, true);
      } else if (where === 'hand') {
        if (!s) continue;
        held(key, kind === 'hands' || kind === 'carry' ? 'hands' : sits ? 'lap' : 'hold');
        if (isWatering(id) && !walking && row < 3) { const g = gripAt(fig, 'hold', kind, s.f, row); if (g) add('DROPS', g[0], g[1], 1); }
      } else if (where === 'lap') { if (sits) held(key, 'lap'); }
      else if (where === 'side') {
        const g = gripAt(fig, 'side', kind, s?.f ?? 0, row === 3 ? 0 : row);
        if (g && !sitting) add(key, key === 'side:book' ? g[0] : g[0] + (left ? -2 : 2), key === 'side:book' ? g[1] : foot - (this.picture(key).thing.dy ?? 0), row === 3 ? -1 : 1);
      } else if (where === 'air') {
        if (what === 'small rainbow') { stand(key, POOL, false); continue; }
        if (walking && what !== 'butterfly' && what !== 'kite') continue;
        this.fly(what, key, add, row, foot, still ? 0 : time, fig, kind, s?.f ?? 0);
      } else if (!walking || o.stroll || o.away || pushes(play)) ground(key, what, false);
    }
    return out;
  }

  private fly(what: string, key: string, add: (key: string, x: number, bottom: number, over: number, mirror?: boolean) => void, row: number, foot: number, t: number, fig: string, kind: PoseKind, f: number): void {
    const side = row === 1 ? -1 : 1, top = foot - 32, wave = (hz: number, d: number): number => Math.round(Math.sin(t * hz) * d);
    if (what === 'kite' || what === 'soap bubbles' || what === 'small bird') { const g = gripAt(fig, 'hold', kind, f, row) ?? [22, 28]; add(key, g[0], g[1] + (what === 'small bird' ? 2 : 0), 1, row === 1); }
    else if (what === 'fireflies') add(key, 16 + wave(0.5, 3), top + 18 + wave(0.8, 2), 1, false);
    else add(key, 16 + side * 18 + wave(1.1, 3), top + 8 + wave(1.7, 3), 1, false);
  }

  dispose(): void { for (const p of this.pictures.values()) p.tex.dispose(); this.pictures.clear(); }
}
/** The two an artist painted have no sheets for the other poses. */
export const hasSheet = (figure: string): boolean => !isPainted(figure) && figure.startsWith('{');
