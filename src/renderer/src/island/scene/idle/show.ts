/** The idle camera on the running scene (T845): asks timeline.ts for a view before each picture, puts the engine there, and brings back what the player had. */
import type { Crowd, Walker } from '../crowd';
import { SPEED } from '../crowd';
import type { Engine } from '../engine';
import { project } from '../camera';
import { STROLL_SPEED } from '../acts/player';
import { clamp, type Vec3 } from '../math';
import { panOf, Round, SOFT_S, uvOf, type Pose, type Quiet, type Somebody, type World } from './timeline';

export interface IdleOptions {
  /** Seconds one move takes. Less makes the moves shorter, not faster. For filming. */
  seconds?: number;
  seed?: number;
  /** Asked for each picture. */
  quiet?(): Quiet;
  /** The camera has ended, whoever ended it. */
  ended?(): void;
}
export interface Stage {
  canvas: HTMLCanvasElement;
  engine: Engine;
  crowd: Crowd;
  grown(): readonly Vec3[];
  /** Draws now. */
  paint(): void;
}
/** ms until the player has their view back */
export const BACK_MS = 320;
/** Less than this many screen pixels is no other picture. */
const STILL = 0.004;
/** Seconds a walker takes from the pixels of the ground to going between them, and back. */
const FREE_S = 0.3;
/** Reaches over all of the picture: many spots are looked at with one wait for the graphics card. */
const WHOLE = 1e5;

function wayOf(w: Walker): number {
  if (!w.going && !w.route.length) return 0;
  let long = 0, x = w.x, y = w.y;
  for (const p of w.route) { long += Math.hypot(p.x - x, p.y - y); x = p.x; y = p.y; }
  return long / (w.own?.stroll ? STROLL_SPEED : SPEED);
}
export function somebody(w: Walker, free: boolean): Somebody {
  const way = wayOf(w), n = Math.hypot(w.hx, w.hy) || 1;
  return { id: w.person.id, at: [w.x, w.y, w.z], player: !!w.person.isPlayer, way, to: way ? [w.hx / n, w.hy / n] : [0, 0], group: w.own?.group ?? null, busy: !!w.own, free };
}

export class IdleShow {
  pose: Pose | null = null;
  /** Where the last picture was, in screen pixels. */
  private drawn: [number, number] = [NaN, NaN];
  /** Who walks, 0..1: on whole pixels of the ground, or anywhere between. */
  private readonly free = new Map<string, number>();
  private readonly round: Round;
  private readonly had: { yaw: number; k: number; pan: [number, number] };
  private readonly world: World;

  constructor(private readonly s: Stage, o: IdleOptions) {
    const e = s.engine, [u, w] = uvOf(e.pan, e.yaw), low = e.low;
    e.glides = true;
    // A large window starts closer than this camera does (engine.ts, fit): then the town no longer stands lower, and the view has to.
    const v = low && e.k > e.fit ? w - low : w;
    this.had = { yaw: e.yaw, k: e.k, pan: e.pan };
    this.round = new Round({ seed: o.seed ?? Date.now(), seconds: o.seconds, from: { k: e.k, yaw: e.yaw, u, v } });
    const shows = (p: Vec3, thick: number, look: (x: number, y: number) => ReturnType<Engine['look']>): boolean => {
      const q = project(p, e.cam, e.origin), x = Math.round(q[0]), y = Math.round(q[1]), h = look(x, y)(x, y);
      return !!h && h.depth > q[2] - thick;
    };
    this.world = {
      get people() { return [...s.crowd.all.values()].map((w) => somebody(w, s.crowd.canRoam(w))); },
      get frame() { return { w: e.cw, h: e.ch, fit: e.fit, most: e.most, reach: (yaw: number) => e.reach(yaw, true) }; },
      get grown() { return s.grown(); },
      get quiet() { return o.quiet?.() ?? 0; },
      ask: (id, wait) => { const at = e.look(0, 0, WHOLE); return s.crowd.roam(id, (p) => shows(p, 0.9, () => at), wait); },
      seen: (p, thick = 0.9) => shows(p, thick, (x, y) => e.look(x, y, 0)),
    };
  }

  private at(): [number, number] { const e = this.s.engine, o = e.offset(); return [o[0] * e.k + o[2], o[1] * e.k + o[3]]; }
  /** The view has moved since the last picture. */
  get due(): boolean { const [x, y] = this.at(), [a, b] = this.drawn; return !(Math.hypot(x - a, y - b) < STILL); }
  drew(): void { this.drawn = this.at(); }
  freeOf(id: string): number { return this.free.get(id) ?? 0; }

  /** `dt` in seconds. */
  step(dt: number): void {
    const e = this.s.engine, p = this.round.step(dt, this.world);
    if (p.soft) { this.s.paint(); fadeOver(this.s.canvas, SOFT_S * 1000); }
    for (const w of this.s.crowd.all.values()) {
      const f = this.freeOf(w.person.id), n = clamp(f + (w.going || w.route.length ? dt : -dt) / FREE_S, 0, 1);
      if (n !== f) this.free.set(w.person.id, n);
    }
    if (p.yaw !== e.yaw) { e.yaw = p.yaw; e.dirty = true; }
    e.level(p.k, p.wide);
    e.pan = panOf(p.u, p.v, p.yaw);
    this.pose = p;
  }

  /** The view as it was, to the last pixel, at once; what was seen until now fades away over it. */
  end(seen = true): void {
    const e = this.s.engine, h = this.had;
    if (seen) { this.s.paint(); fadeOver(this.s.canvas, BACK_MS); } else over.get(this.s.canvas)?.remove();
    e.glides = false;
    if (e.yaw !== h.yaw) { e.yaw = h.yaw; e.dirty = true; }
    e.level(h.k);
    e.pan = h.pan;
  }
}

const over = new WeakMap<HTMLCanvasElement, HTMLElement>();

/** Lays the picture the canvas has right now over it and lets that fade. Only right after a picture was drawn. */
function fadeOver(canvas: HTMLCanvasElement, ms: number): void {
  const c = document.createElement('canvas'), g = c.getContext('2d'), before = over.get(canvas);
  if (!g || !c.animate) return;
  c.width = canvas.width; c.height = canvas.height;
  g.drawImage(canvas, 0, 0);
  if (before instanceof HTMLCanvasElement) { g.globalAlpha = Number(getComputedStyle(before).opacity); g.drawImage(before, 0, 0); }
  before?.remove();
  Object.assign(c.style, { position: 'absolute', left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${canvas.clientWidth}px`, height: `${canvas.clientHeight}px`, pointerEvents: 'none' });
  c.setAttribute('aria-hidden', 'true');
  canvas.after(c);
  over.set(canvas, c);
  const done = (): void => { c.remove(); if (over.get(canvas) === c) over.delete(canvas); };
  c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: ms > 500 ? 'ease-in-out' : 'ease-out', fill: 'forwards' }).finished.then(done, done);
}
