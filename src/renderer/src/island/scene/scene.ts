/** The living island: clocks, turning, gestures and clicks round the drawing in engine.ts and the people in crowd.ts. */
import type { BufferGeometry } from 'three';
import { clamp, R, type Vec3 } from './math';
import { camera, dragged, ease, facingRow, inView, nearest, panFor, STEP, toViewer, yawFor } from './camera';
import { Crowd, frameOf, type WalkResult } from './crowd';
import { hasSheet, Props, shownOf } from './acts/draw';
import type { ActIcon } from '../../../../shared/townActs';
import type { ExtraPose } from '../figure/sheet';
import { Engine, type Actor } from './engine';
import { Frost } from './frost';
import { hitAt } from './hit';
import { BUILDING_IDS, ITEMS, MODELS, type Item } from './layout';
import { load, loadFigure, loadLand, loadSky, points, type Figure, type Land } from './load';
import { Maker } from './grow/maker';
import { inTurns, lanternsOf, planOf, type GrowView } from './grow/plan';
import { IdleShow, type IdleOptions } from './idle/show';
import { FIGURES } from './assets';
import { WalkMap } from './walkmap';
import type { BuildingId, BuildingRect, Gesture as PersonGesture, Hit, IslandScene, Person, PlaceId, Whereabouts } from './index';

/** ms for one eighth of a turn */
const TURN = 520, FADE = 220, GLIDE = 380, DUSK = 700, OPENING = 1500;
/** pause between pictures when only the water runs, and between pictures of a walk */
const IDLE_MS = 125, WALK_MS = 30, PLAY_MS = 62;
/** While the idle camera glides: every refresh of a usual screen, every second one of a fast screen. Never an uneven mix, that is what trembles. */
const GLIDE_MS = 11;
/** Its turn draws all of the town for each picture; without a real graphics card fewer of them. */
const SWING_MS = 62;
const MAX_DPR = 2;
/** What grew waits this long at most for the first picture with everybody. */
const PEOPLE_FIRST = 60_000;
const FALLBACK = 'kai';
/** height of a figure in tiles, for name tags */
const TALL = 1.42;

export interface Stats { frames: number; /** ms of script and drawing calls of the last picture */ last: number; engine: Engine; crowd: Crowd }

export interface SceneOptions { reducedMotion?: boolean; /** Opens in snow. */ winter?: boolean; calm?: boolean; items?: Item[] }

/** Contexts this module gave back, so the same canvas can be used again (React mounts twice while developing). */
const given = new WeakMap<HTMLCanvasElement, { ext: WEBGL_lose_context; lost: Promise<void> }>();

/** Settles when the scene on a canvas is gone. React's double mount asks for a second scene while the first still loads. */
const taken = new WeakMap<HTMLCanvasElement, Promise<void>>();

async function claim(canvas: HTMLCanvasElement): Promise<() => void> {
  for (let before = taken.get(canvas); before; before = taken.get(canvas)) {
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([before, new Promise<void>((_, no) => { t = setTimeout(() => no(new Error('island: this canvas already shows a scene')), 15000); })]).finally(() => clearTimeout(t));
  }
  let free = (): void => {};
  taken.set(canvas, new Promise<void>((ok) => { free = () => { taken.delete(canvas); ok(); }; }));
  return free;
}

async function revive(canvas: HTMLCanvasElement): Promise<void> {
  const old = given.get(canvas);
  if (!old) return;
  given.delete(canvas);
  await old.lost;
  await new Promise<void>((ok, no) => {
    const t = setTimeout(() => no(new Error('island: the graphics context did not come back')), 3000);
    canvas.addEventListener('webglcontextrestored', () => { clearTimeout(t); ok(); }, { once: true });
    old.ext.restoreContext();
  });
}

export async function openScene(canvas: HTMLCanvasElement, o: SceneOptions = {}): Promise<{ scene: IslandScene; stats: Stats }> {
  const free = await claim(canvas);
  try {
    await revive(canvas);
    return await start(canvas, o, free);
  } catch (e) {
    free();
    throw e;
  }
}

async function start(canvas: HTMLCanvasElement, o: SceneOptions, free: () => void): Promise<{ scene: IslandScene; stats: Stats }> {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: o.calm ? 'low-power' : 'high-performance' });
  if (!gl || gl.isContextLost()) throw new Error('island: WebGL 2 is not available');
  const items = o.items ?? ITEMS, stop = new AbortController();
  try {
    const data = await load([...new Set(items.map((i) => i.model))], stop.signal);
    const frost = new Frost();
    // The cold colours are made while the shaders are.
    if (o.winter) { void frost.palette(data.palette); void frost.sky((data.sky.image as { data: Uint8Array }).data, false); }
    const s = new Living(canvas, gl, new Engine(canvas, data, items, frost, !o.calm), items, o.reducedMotion ?? false, free);
    if (o.winter) await s.setWinter(true); // so that it does not open green
    return { scene: s, stats: s.stats };
  } catch (e) {
    stop.abort();
    release(canvas, gl);
    throw e;
  }
}

function release(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext): void {
  const ext = gl.getExtension('WEBGL_lose_context');
  if (!ext) return;
  const lost = new Promise<void>((ok) => canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); setTimeout(ok); }, { once: true }));
  given.set(canvas, { ext, lost });
  ext.loseContext();
}

interface Shape { geo: BufferGeometry; lo: Vec3; lamps: Vec3[]; /** over its own ground */ top: number }
interface Turn { from: number; to: number; panA: [number, number]; panB: [number, number]; start: number; span: number; kick: number }
type Gesture =
  | { mode: 'tap'; x: number; y: number; lastX: number; lastY: number; onLand: boolean }
  | { mode: 'move'; lastX: number; lastY: number }
  | { mode: 'turn'; x: number; yaw: number; at: number }
  | { mode: 'pinch'; d: number; k: number; x: number; y: number }
  | { mode: 'none' };

class Living implements IslandScene {
  readonly stats: Stats;
  private readonly crowd: Crowd;
  private readonly figures = new Map<string, Figure | null>();
  /** Sheets of one more pose, by it and the figure; made when somebody first needs it. null: on its way. */
  private readonly more = new Map<string, Figure | null>();
  private readonly props = new Props();
  private readonly listeners = new Set<(h: Hit) => void>();
  private readonly watchers = new Set<() => void>();
  private readonly resters = new Set<(id: string, r: 'arrived' | 'stuck') => void>();
  private readonly off = new AbortController();
  private readonly watch: ResizeObserver;
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private paused = false;
  /** The canvas shows nothing yet, or a picture that is no longer right. A resting town then draws once, and rests again. */
  private stale = true;
  private gone = false;
  private lost = false;
  private last = 0;
  private lastDraw = 0;
  /** ms the island has been awake; walks and water stand still while paused */
  private clock = 0;
  private turning: Turn | null = null;
  private target = 0;
  private speed = 0;
  private slow = 0;
  private quick = false;
  private recent: number[] = [];
  private fadeFrom = 0;
  /** ms from one picture to the next at least (setPace). */
  private gap = 0;
  private focused: { on: string; shift: number } | null = null;
  private glide: { from: [number, number]; to: [number, number] | null; start: number } | null = null;
  private dusk: { from: number; to: number; start: number } | null = null;
  private nightSky: Promise<void> | null = null;
  private wanted: 'day' | 'night' = 'day';
  private readonly fingers = new Map<number, [number, number]>();
  private act: Gesture | null = null;
  private roll = 0;
  private readonly maker = new Maker();
  /** What was made and is drawn now, by what it is. */
  private made = new Map<string, Shape>();
  private grown = 'null';
  /** The same once all of it is in the picture. For scripts. */
  shown = 'null';
  private growing = 0;
  private readonly tops = new Map<BuildingId, number>();
  private mouse: [number, number] | null = null;
  /** The camera moves by itself (idle/). */
  private idle: IdleShow | null = null;
  private idleEnded: (() => void) | undefined;
  /** Places of what grew. */
  private spots: Vec3[] = [];

  constructor(private readonly canvas: HTMLCanvasElement, private readonly gl: WebGL2RenderingContext, private readonly e: Engine, private readonly items: Item[], private reduced: boolean, private readonly free: () => void) {
    this.crowd = new Crowd(new WalkMap(items), reduced);
    this.e.flakes = !reduced;
    this.e.onChange = () => { this.stale = true; this.wake(); };
    this.crowd.onRest = (id, r) => { for (const f of [...this.resters]) f(id, r); };
    this.stats = { frames: 0, last: 0, engine: e, crowd: this.crowd };
    const at = { signal: this.off.signal };
    canvas.addEventListener('pointerdown', this.down, at);
    canvas.addEventListener('pointermove', this.drag, at);
    canvas.addEventListener('pointerup', this.up, at);
    canvas.addEventListener('pointercancel', this.up, at);
    canvas.addEventListener('pointerleave', () => { this.mouse = null; this.tellOver(null); }, at);
    canvas.addEventListener('wheel', this.wheel, { ...at, passive: false });
    canvas.addEventListener('webglcontextlost', (ev) => { ev.preventDefault(); this.endIdle(false); this.lost = true; this.sleep(); }, at);
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.e.dirty = true; this.stale = true; this.wake(); }, at);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.endIdle(false); this.last = 0; this.stale = true; this.wake(); }, at);
    this.watch = new ResizeObserver(() => { this.fit(); });
    this.watch.observe(canvas);
    this.fit();
  }

  // ---- IslandScene

  setPeople(people: Person[]): void {
    if (this.gone) return;
    this.crowd.set(people, this.paused);
    for (const p of people) void this.figure(p.figure);
    // Drawn figures nobody wears any more. The others are few and may come back.
    for (const [name, f] of this.figures) if (name.startsWith('{') && !people.some((p) => p.figure === name)) { f?.tex.dispose(); this.figures.delete(name); }
    for (const [key, f] of this.more) if (!people.some((p) => key.endsWith(p.figure))) { f?.tex.dispose(); this.more.delete(key); }
    if (this.focused && !this.spotOf(this.focused.on)) this.focus(null);
    this.wake();
  }

  walk(id: string, to: PlaceId | { x: number; y: number }): Promise<WalkResult> {
    if (this.gone) return Promise.resolve('replaced');
    const p = this.crowd.walk(id, to);
    this.wake();
    return p;
  }

  gesture(id: string, g: PersonGesture): void { if (!this.gone) { this.crowd.gesture(id, g); this.wake(); } }
  placeAt(s: { x: number; y: number }): PlaceId | null { return this.crowd.placeAt(s); }
  where(id: string): Whereabouts | null { return this.crowd.where(id); }
  iconOf(id: string): ActIcon | null { return this.crowd.iconOf(id); }
  stride(id: string, right: number, down: number): void {
    const w = this.crowd.all.get(id);
    if (this.gone || !w) return;
    // Which way on the ground looks like that on the screen, however the town is turned.
    const o = this.e.screen([w.x, w.y, w.z]), a = this.e.screen([w.x + 1, w.y, w.z]), b = this.e.screen([w.x, w.y + 1, w.z]);
    const [ax, ay, bx, by] = [a[0] - o[0], a[1] - o[1], b[0] - o[0], b[1] - o[1]], det = ax * by - bx * ay;
    if (Math.abs(det) < 1e-6) return;
    this.crowd.stride(id, (right * by - down * bx) / det, (down * ax - right * ay) / det);
    this.wake();
  }

  turn(step: -1 | 1): void { this.turnTo(this.target + Math.sign(step) * STEP); }
  view(): 'flat' | 'diagonal' { return this.target === yawFor('flat') ? 'flat' : 'diagonal'; }
  setView(v: 'flat' | 'diagonal'): void { const y = yawFor(v); if (y !== this.target || y !== this.e.yaw) this.turnTo(y); }

  focus(t: string | null, o: { shiftX?: number } = {}): void {
    if (this.gone) return;
    this.endIdle();
    this.focused = t !== null && this.spotOf(t) ? { on: t, shift: o.shiftX ?? 0 } : null;
    this.e.selected = this.focused && isBuilding(this.focused.on) ? (this.items.find((i) => i.building === this.focused!.on)?.id ?? 0) : 0;
    this.glide = { from: this.e.pan, to: this.focused ? null : this.e.k > this.e.fit ? this.e.pan : [0, 0], start: this.clock };
    this.stale ||= this.paused;
    this.wake();
  }

  async setGrowth(g: GrowView | null): Promise<void> {
    const key = JSON.stringify(g);
    if (this.gone || key === this.grown) return;
    this.grown = key;
    const run = ++this.growing, plan = planOf(g ?? { houses: {}, ground: {}, lands: 0, stage: 0 }), next = new Map<string, Shape>(), late = (): boolean => this.gone || run !== this.growing, e = this.e;
    /** Null when it cannot be made: then the house stays as it is and the thing is missing, the town goes on. */
    const shape = async (k: string, make: () => ReturnType<Maker['house']>): Promise<Shape | null> => {
      const old = next.get(k) ?? this.made.get(k);
      if (old) { next.set(k, old); return old; }
      try {
        const { cloud, lamps } = await make();
        if (late()) return null;
        const s = { geo: points(cloud), lo: cloud.lo, lamps, top: cloud.n ? cloud.P.reduce((m, v, i) => (i % 4 === 2 && v > m ? v : m), 0) / R + cloud.lo[2] : 0 };
        next.set(k, s);
        this.made.set(k, s);
        return s;
      } catch (err) { if (!late()) console.warn('[sei] the island could not make something', k.slice(0, 80), err); return null; }
    };
    // The town with its people is drawn first; the work here would hold them up.
    for (const until = performance.now() + PEOPLE_FIRST; performance.now() < until && ([...this.figures.values()].includes(null) || this.stale || e.dirty) && !late();) await new Promise((r) => setTimeout(r, 100));
    if (late()) return;
    // Everything is made before anything changes: one new picture, not one for each house.
    const lamps = lanternsOf(plan), ready: (() => void)[] = [];
    for (const i of this.items) if (i.building && !plan.houses.some((h) => h.item === i.id)) { const { id, building } = i; ready.push(() => { e.setHouse(id, null); this.tops.delete(building); }); }
    for (const h of plan.houses) {
      const s = await shape(`${h.model} ${JSON.stringify(h.view)}`, () => this.maker.house(h.model, h.view)), at = this.items.find((i) => i.id === h.item)?.at;
      if (late()) return;
      if (!s || !at) continue;
      ready.push(() => { e.setHouse(h.item, s); this.tops.set(h.building, at[2] + s.top); });
      lamps.push(s.lamps.map((l): Vec3 => [l[0] + at[0], l[1] + at[1], l[2] + at[2]]));
    }
    const lands = await Promise.all(plan.lands.map((l) => loadLand(`lands/${l.file}.bin`, this.off.signal).then((land): { land: Land; at: Vec3 } => ({ land, at: l.at }), () => null)));
    if (late()) { for (const l of lands) l?.land.geo.dispose(); return; }
    const things: Parameters<Engine['setThings']>[0][number][] = plan.decor.map((d) => ({ shape: d.model, at: d.at, turn: d.turn }));
    for (const t of plan.things) {
      const s = await shape(JSON.stringify(t.part), () => this.maker.thing(t.part));
      if (late()) return;
      if (!s) continue;
      things.push({ shape: s, at: t.at });
      lamps.push(s.lamps.map((l): Vec3 => [l[0] + t.at[0], l[1] + t.at[1], l[2] + t.at[2]]));
    }
    for (const f of ready) f();
    e.setLands(lands.filter((l) => l !== null));
    e.setThings(things);
    this.spots = plan.things.map((t): Vec3 => [t.at[0], t.at[1], t.at[2] + 0.5]);
    e.setLamps(inTurns(lamps));
    for (const [k, s] of this.made) if (!next.has(k)) { s.geo.dispose(); this.made.delete(k); }
    this.shown = key;
    e.dirty = true;
    this.stale = true;
    this.wake();
  }

  async setWinter(on: boolean): Promise<void> { if (!this.gone) await this.e.setWinter(on); }

  setTime(t: 'day' | 'night'): void {
    if (this.gone || t === this.wanted) return;
    this.wanted = t;
    this.nightSky ??= loadSky('night', this.off.signal).then((s) => { if (this.gone) s.dispose(); else this.e.setNightSky(s); }).catch(() => { this.nightSky = null; });
    void this.nightSky.then(() => {
      if (this.gone || this.wanted !== t) return;
      // An island that has just opened at night does not start with a sunset.
      if (this.clock < OPENING || this.paused) { this.dusk = null; this.e.night = t === 'night' ? 1 : 0; this.stale = true; this.wake(); return; }
      this.dusk = { from: this.e.night, to: t === 'night' ? 1 : 0, start: this.clock };
      this.wake();
    });
  }

  setPaused(b: boolean): void {
    if (this.gone || b === this.paused) return;
    if (b) this.endIdle(false);
    this.paused = b;
    // What was still on its way is at its end in one last picture, however few a slow machine drew.
    if (b) { this.sleep(); this.stale ||= !!this.glide || !!this.dusk; } else this.last = 0;
    this.wake();
  }

  setIdle(o: IdleOptions | null): boolean {
    if (!o) { this.endIdle(); return false; }
    if (this.idle) return true;
    if (this.gone || this.reduced || this.paused || this.lost || document.hidden || this.focused || this.turning || this.fingers.size || this.e.cw < 2) return false;
    this.glide = null;
    this.idle = new IdleShow({ canvas: this.canvas, engine: this.e, crowd: this.crowd, grown: () => this.spots, paint: () => { this.paint(); } }, o);
    this.idleEnded = o.ended;
    this.wake();
    return true;
  }
  /** `seen` false: nobody looks, or nothing can be drawn now. */
  private endIdle(seen = true): void {
    const i = this.idle, e = this.e;
    if (!i) return;
    this.idle = null;
    i.end(seen);
    this.stale = true;
    this.idleEnded?.();
    if (!seen) return;
    // The first picture is the one they had, with what is see-through in it.
    if (e.dirty) e.drawStill();
    if (e.prepareGhost()) e.ghost = 1;
    this.fadeFrom = -FADE;
    this.paint();
    this.wake();
  }

  setPace(perSecond: number | null): void {
    // A little less than that, or a screen that is a moment early costs a whole refresh.
    this.gap = perSecond ? 1000 / perSecond - 4 : 0;
    this.wake();
  }

  setReducedMotion(b: boolean): void {
    if (this.gone || b === this.reduced) return;
    this.reduced = b;
    this.crowd.setReduced(b);
    this.e.flakes = !b;
    if (b) {
      this.endIdle();
      if (this.turning) this.settle(this.turning.to);
    }
    this.stale = true;
    this.wake();
  }

  screenPos(t: string, spot: 'over' | 'foot' = 'over'): { x: number; y: number } | null {
    const p = this.gone ? null : this.spotOf(t, spot);
    if (!p) return null;
    const [x, y] = this.e.screen(p), d = this.scale;
    return { x: x / d, y: y / d };
  }

  buildingRects(): BuildingRect[] {
    if (this.gone) return [];
    const e = this.e, d = this.scale, out: BuildingRect[] = [];
    for (const i of this.items) {
      if (!i.building) continue;
      const box = MODELS[i.model].box, r: BuildingRect = { id: i.building, left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      for (let n = 0; n < 8; n++) {
        const [x, y] = e.screen([i.at[0] + box[n & 1][0], i.at[1] + box[(n >> 1) & 1][1], i.at[2] + Math.max(0, box[n >> 2][2])]);
        r.left = Math.min(r.left, x / d); r.right = Math.max(r.right, x / d);
        r.top = Math.min(r.top, y / d); r.bottom = Math.max(r.bottom, y / d);
      }
      out.push(r);
    }
    return out;
  }

  firstPicture(): Promise<void> {
    return new Promise((ok) => {
      const off = this.on('drawn', () => {
        if (this.e.night !== (this.wanted === 'night' ? 1 : 0)) return;
        off();
        const gl = this.gl, done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const look = (): void => {
          if (this.gone || this.lost) return;
          if (done && gl.getSyncParameter(done, gl.SYNC_STATUS) !== gl.SIGNALED) { setTimeout(look, 30); return; }
          gl.deleteSync(done);
          ok();
        };
        setTimeout(look);
      });
    });
  }

  on(ev: 'hit', f: (h: Hit) => void): () => void;
  on(ev: 'drawn', f: () => void): () => void;
  on(ev: 'rest', f: (id: string, r: 'arrived' | 'stuck') => void): () => void;
  on(ev: 'over', f: (h: Hit | null) => void): () => void;
  on(ev: 'hit' | 'drawn' | 'rest' | 'over', f: ((h: Hit) => void) | ((h: Hit | null) => void) | (() => void) | ((id: string, r: 'arrived' | 'stuck') => void)): () => void {
    if (ev === 'rest') {
      const rest = f as (id: string, r: 'arrived' | 'stuck') => void;
      this.resters.add(rest);
      return () => { this.resters.delete(rest); };
    }
    if (ev === 'drawn') {
      const own = f as () => void;
      this.watchers.add(own);
      return () => { this.watchers.delete(own); };
    }
    if (ev === 'over') {
      const over = f as (h: Hit | null) => void;
      this.overs.add(over);
      return () => { this.overs.delete(over); };
    }
    const own = (h: Hit): void => (f as (h: Hit) => void)(h);
    this.listeners.add(own);
    return () => { this.listeners.delete(own); };
  }

  dispose(): void {
    if (this.gone) return;
    this.endIdle(false);
    this.gone = true;
    this.sleep();
    this.off.abort();
    this.watch.disconnect();
    this.listeners.clear();
    this.watchers.clear();
    this.resters.clear();
    this.overs.clear();
    this.crowd.clear();
    this.maker.stop();
    for (const s of this.made.values()) s.geo.dispose();
    for (const f of this.figures.values()) f?.tex.dispose();
    this.figures.clear();
    for (const f of this.more.values()) f?.tex.dispose();
    this.more.clear();
    this.props.dispose();
    this.canvas.style.cursor = '';
    this.e.dispose();
    release(this.canvas, this.gl);
    this.free();
  }

  // ---- size and clocks

  /** canvas pixels per css pixel */
  private get scale(): number { return this.canvas.width / (this.canvas.clientWidth || 1) || 1; }

  private fit(): void {
    if (this.gone || !this.canvas.clientWidth || !this.canvas.clientHeight) return;
    const d = Math.min(MAX_DPR, window.devicePixelRatio || 1), w = Math.round(this.canvas.clientWidth * d), h = Math.round(this.canvas.clientHeight * d);
    if (w === this.e.cw && h === this.e.ch && d === this.e.dpr) return;
    this.endIdle(false);
    this.e.size(w, h, d);
    if (this.focused) this.e.pan = this.panAim();
    // A new size empties the canvas at once; draw before the browser shows it, also when the town rests.
    this.stale = true;
    if (!this.lost && !document.hidden) { if (this.paused) this.still(); else this.paint(); }
    this.wake();
  }

  private wake(): void {
    if (this.raf || (this.paused && !this.stale) || this.gone || this.lost || document.hidden || this.e.cw < 2) return; // no size yet: the canvas is not in the page
    clearTimeout(this.timer);
    this.raf = requestAnimationFrame(this.frame);
  }
  private sleep(): void {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this.raf = 0;
    this.last = 0;
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    if (this.gone || this.lost || document.hidden) return;
    if (this.paused) { if (this.stale) this.still(); return; }
    if (window.devicePixelRatio !== this.e.dpr && Math.min(MAX_DPR, window.devicePixelRatio) !== this.e.dpr) this.fit();
    const dt = this.last ? now - this.last : 0, step = Math.min(dt, 250); // after a hiccup nobody jumps
    this.last = now;
    this.clock += step;
    this.crowd.view = toViewer(this.e.yaw);
    this.crowd.tick(step / 1000);
    const e = this.e, spin = this.act?.mode === 'turn', idle = this.idle, turned = idle?.pose?.turning;
    if (idle) { idle.step(step / 1000); if (turned && !idle.pose!.turning) this.fadeFrom = this.clock; }
    // A camera at rest asks for no pictures of its own.
    const led = !!idle && !idle.pose!.rest, walking = this.crowd.moving || led;
    if (this.turning) this.advanceTurn(step, dt);
    const live = !!this.turning || spin || !!idle?.pose?.turning;
    if (live) this.judgeSpeed(dt);
    const fine = live && this.quick ? 1 : 2;
    if (fine !== e.fine) { e.fine = fine; e.dirty = true; }
    this.advanceView();
    if (live) e.ghost = 0;
    const smooth = !led && (live || !!this.glide || !!this.dusk || (e.ghost > 0 && e.ghost < 1) || (!e.ghostReady && !!e.fadeSet()) || this.fingers.size > 0 || e.dirty);
    // The idle camera: a picture for every refresh while it or somebody moves, and at rest only what else there is to see.
    const pace = !led ? WALK_MS : live ? (this.quick ? SWING_MS : GLIDE_MS) : this.crowd.moving || idle!.due || !!this.dusk || (e.ghost > 0 && e.ghost < 1) ? GLIDE_MS : this.crowd.playing ? PLAY_MS : IDLE_MS;
    if (now - this.lastDraw > Math.max(smooth || !walking ? -1 : pace, this.gap || -1)) {
      if (!live && !e.dirty && e.prepareGhost()) e.ghost = this.reduced ? 1 : clamp((this.clock - this.fadeFrom) / FADE, 0, 1);
      if (idle) { e.ghost *= idle.pose!.clear; idle.drew(); }
      this.lastDraw = now;
      this.paint();
      if (this.mouse && !live) this.hover();
    }
    clearTimeout(this.timer);
    // With a slow pace nobody asks the screen for refreshes that are not drawn.
    const wait = this.gap - (now - this.lastDraw);
    if ((smooth || walking) && wait > 20) this.timer = setTimeout(() => this.wake(), wait - 10);
    else if (smooth || walking) this.wake();
    else if (!this.reduced) this.timer = setTimeout(() => this.wake(), this.crowd.playing ? PLAY_MS : IDLE_MS); // the water
    else if (this.crowd.due < Infinity) this.timer = setTimeout(() => this.wake(), clamp(this.crowd.due * 1000 + 50, 250, 60_000)); // the next step of what somebody does
  };

  /** One picture for a town that rests: no clock runs, so what was still on its way is at its end. */
  private still(): void {
    const e = this.e;
    if (this.glide) { e.pan = this.glide.to ?? (this.focused ? this.panAim() : e.pan); this.glide = null; }
    if (this.dusk) { e.night = this.dusk.to; this.dusk = null; }
    if (e.dirty) e.drawStill();
    if (e.prepareGhost()) e.ghost = 1;
    this.paint();
  }

  private paint(): void {
    this.stale = false;
    const a = performance.now(), e = this.e, t = this.clock / 1000;
    e.time = this.reduced ? 0 : t;
    e.flame = this.reduced ? 1 : [1, 0.96, 0.92, 0.97, 1, 0.94][Math.floor(t * 8) % 6];
    e.actors = [];
    e.extras = [];
    const face = toViewer(e.yaw);
    for (const w of this.crowd.all.values()) {
      let sheet = this.figures.get(w.person.figure) ?? (w.person.figure.startsWith('{') ? null : this.figures.get(FALLBACK));
      if (!sheet) continue;
      const [hx, hy] = w.toViewer ? face : [w.hx, w.hy], row = facingRow(hx, hy, e.yaw, w.pose === 'walk');
      let frame = frameOf(w, t, this.reduced);
      let shown = shownOf(w, t, this.reduced);
      if (shown && !shown.sheet) frame = shown.frame;
      else if (shown?.sheet && hasSheet(w.person.figure)) {
        const own = this.extra(w.person.figure, shown.sheet);
        if (own) { sheet = own; frame = shown.frame; } else shown = null; // comes a moment later
      }
      if (!sheet.foot[row][frame]) frame = 0;
      const free = this.idle?.freeOf(w.person.id) ?? 0;
      e.actors.push({ id: w.person.id, at: [w.x, w.y, w.z], row, frame, sheet, free } satisfies Actor);
      if (w.own) for (const x of this.props.of(w, shown, row, sheet.foot[row][frame], this.crowd.map, t, this.reduced)) e.extras.push({ ...x, free });
    }
    e.draw();
    this.stats.frames++;
    this.stats.last = performance.now() - a;
    for (const f of this.watchers) f();
  }

  private extra(name: string, pose: ExtraPose): Figure | null {
    const key = `${pose} ${name}`;
    if (!this.more.has(key)) {
      this.more.set(key, null);
      // Failed: they do it with empty hands.
      loadFigure(name, this.off.signal, pose).then((f) => { if (this.gone || !this.more.has(key)) f.tex.dispose(); else { this.more.set(key, f); this.stale = true; this.wake(); } }, () => {});
    }
    return this.more.get(key) ?? null;
  }

  private async figure(name: string): Promise<void> {
    if (!name.startsWith('{') && !FIGURES.includes(name)) name = FALLBACK;
    if (this.figures.has(name)) return;
    this.figures.set(name, null);
    try {
      const f = await loadFigure(name, this.off.signal);
      if (this.gone || !this.figures.has(name)) f.tex.dispose(); else { this.figures.set(name, f); this.stale = true; this.wake(); }
    } catch {
      this.figures.delete(name);
      if (!this.gone && name !== FALLBACK) void this.figure(FALLBACK);
    }
  }

  // ---- turning and looking

  /** From the speed it has now to rest at `to`, in one even curve. Another press adds to it. */
  private turnTo(to: number): void {
    if (this.gone) return;
    this.endIdle();
    to = nearest(to);
    this.target = to;
    const e = this.e;
    e.ghost = 0;
    if (this.reduced || this.paused) { this.settle(to); return; }
    const d = to - e.yaw, span = clamp(TURN * Math.sqrt(Math.abs(d) / STEP), 220, 1100);
    this.turning = { from: e.yaw, to, panA: e.pan, panB: e.held(to), start: this.clock, span, kick: d ? clamp((this.speed * span) / d, -0.6, 2.6) * d : 0 };
    this.recent = [];
    this.wake();
  }
  private settle(yaw: number): void {
    const e = this.e;
    this.turning = null;
    this.speed = 0;
    e.yaw = yaw;
    e.pan = this.focused ? this.panAim() : e.held(yaw);
    e.dirty = true;
    this.fadeFrom = this.clock;
    this.wake();
  }
  private advanceTurn(step: number, dt: number): void {
    const t = this.turning!, e = this.e, f = clamp((this.clock - t.start) / t.span, 0, 1), g = ease(f), y = inView(t.from + (t.to - t.from) * g + t.kick * f * (1 - f) * (1 - f));
    if (dt > 0 && step > 0) this.speed = (y - e.yaw) / step;
    e.yaw = f === 1 ? t.to : y;
    if (!this.focused) e.pan = [t.panA[0] + (t.panB[0] - t.panA[0]) * g, t.panA[1] + (t.panB[1] - t.panA[1]) * g];
    e.dirty = true;
    if (f === 1) { this.turning = null; this.speed = 0; this.fadeFrom = this.clock; }
  }
  /** Slow graphics (no real card) get single instead of double size pictures while turning; the resting picture is always fine. */
  private judgeSpeed(dt: number): void {
    if (dt <= 0 || dt >= 400) return;
    this.recent.push(dt);
    if (this.recent.length > 8) this.recent.shift();
    if (this.recent.length === 8 && this.recent.reduce((a, b) => a + b) / 8 > 24) this.slow++; else this.slow = Math.max(0, this.slow - 0.2);
    if (this.slow > 6) this.quick = true;
  }
  /** Focus, its way there, and nightfall. */
  private advanceView(): void {
    const e = this.e, g = this.glide;
    if (g) {
      const f = this.reduced ? 1 : ease((this.clock - g.start) / GLIDE), to = g.to ?? (this.focused ? this.panAim() : e.pan);
      e.pan = [g.from[0] + (to[0] - g.from[0]) * f, g.from[1] + (to[1] - g.from[1]) * f];
      if (f >= 1) this.glide = null;
    } else if (this.focused) e.pan = this.panAim();
    const d = this.dusk;
    if (d) {
      const f = this.reduced ? 1 : ease((this.clock - d.start) / DUSK);
      e.night = d.from + (d.to - d.from) * f;
      if (f >= 1) this.dusk = null;
    }
  }

  /** The pan that holds the focused thing shift css pixels beside the middle, and not far above or below it. */
  private panAim(): [number, number] {
    const e = this.e, p = this.spotOf(this.focused!.on)!, k = e.k, half = e.ch / 2 / k, now = this.placeAt0(p);
    return panFor(p, e.yaw, (this.focused!.shift * this.scale) / k, clamp(now + e.low, -half * 0.4, half * 0.5) - e.low, e.origin);
  }
  /** How far under the middle of the screen a spot lies when the island is not moved. */
  private placeAt0(p: Vec3): number { const [c, s, k] = camera(this.e.yaw), o = this.e.origin, x = p[0] - o[0], y = p[1] - o[1]; return (x * c - y * s + x * s + y * c) * 12 * k - p[2] * 29.3939 + 88; }

  /** The middle of a thing, the place over it for its name tag, or its foot. */
  private spotOf(t: string, spot: 'middle' | 'over' | 'foot' = 'middle'): Vec3 | null {
    if (isBuilding(t)) {
      const i = this.items.find((q) => q.building === t);
      return i ? [i.mid[0], i.mid[1], spot === 'over' ? Math.max(i.top, this.tops.get(t) ?? 0) : spot === 'foot' ? i.at[2] : (i.at[2] + i.top) / 2] : null;
    }
    const w = this.crowd.all.get(t);
    return w ? [w.x, w.y, w.z + (spot === 'over' ? TALL : spot === 'foot' ? 0 : TALL / 2)] : null;
  }

  // ---- hands: a drag to the side turns; closer up a drag on the island moves it. The wheel or two fingers come closer

  private at(ev: PointerEvent | WheelEvent): [number, number] {
    const b = this.canvas.getBoundingClientRect();
    return [((ev.clientX - b.left) / (b.width || 1)) * this.canvas.width, ((ev.clientY - b.top) / (b.height || 1)) * this.canvas.height];
  }
  private hit(x: number, y: number, reach: number): Hit | null {
    const e = this.e, [px, py] = e.pixel(x, y), n = Math.min(24, Math.ceil((reach * this.scale) / e.k));
    return hitAt(px, py, n, e.look(px, py, n), { faded: e.fading ? e.look(px, py, 0, true) : undefined, items: this.items, map: this.crowd.map, people: e.drawn(), cam: e.cam, origin: e.origin });
  }
  private onLand(x: number, y: number): boolean { const [px, py] = this.e.pixel(x, y); return (this.e.look(px, py, 0)(px, py)?.id ?? 255) !== 255; }
  private hover(): void {
    if (this.fingers.size || !this.mouse) return;
    const [x, y] = this.mouse, h = this.hit(x, y, 0);
    this.tellOver(h && h.kind !== 'ground' ? h : null);
    this.canvas.style.cursor = h && h.kind !== 'ground' ? 'pointer' : 'default';
    this.mouse = null;
  }
  private over = '';
  private readonly overs = new Set<(h: Hit | null) => void>();
  private tellOver(h: Exclude<Hit, { kind: 'ground' }> | null): void {
    const key = h ? `${h.kind} ${h.id}` : '';
    if (key === this.over) return;
    this.over = key;
    for (const f of [...this.overs]) f(h);
  }
  private readonly pair = (): [number, number, number] => { const [a, b] = [...this.fingers.values()]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.hypot(a[0] - b[0], a[1] - b[1])]; };

  private readonly down = (ev: PointerEvent): void => {
    if (ev.button || this.lost) return;
    const [x, y] = this.at(ev);
    try { this.canvas.setPointerCapture(ev.pointerId); } catch { /* the pointer is already up again */ }
    this.fingers.set(ev.pointerId, [x, y]);
    if (this.fingers.size === 1) this.act = { mode: 'tap', x, y, lastX: x, lastY: y, onLand: this.e.k > this.e.fit && this.onLand(x, y) };
    else if (this.fingers.size === 2) {
      if (this.act?.mode === 'turn') this.turnTo(this.e.yaw);
      const p = this.pair();
      this.act = { mode: 'pinch', d: p[2], k: this.e.k, x: p[0], y: p[1] };
    }
  };
  private readonly drag = (ev: PointerEvent): void => {
    const [x, y] = this.at(ev), e = this.e, d = this.scale;
    if (!this.fingers.has(ev.pointerId)) { if (ev.pointerType === 'mouse') { this.mouse = [x, y]; this.hoverSoon(); } return; }
    this.fingers.set(ev.pointerId, [x, y]);
    let a = this.act;
    if (!a || this.paused) return;
    if (a.mode === 'tap') {
      if (Math.hypot(x - a.x, y - a.y) < 7 * d) return;
      if (a.onLand) a = { mode: 'move', lastX: a.lastX, lastY: a.lastY };
      else { this.turning = null; this.speed = 0; this.recent = []; a = { mode: 'turn', x, yaw: e.yaw, at: performance.now() }; }
      this.act = a;
      this.tellOver(null);
      this.canvas.style.cursor = a.mode === 'move' ? 'grabbing' : 'ew-resize';
    }
    if (a.mode === 'move') { this.letGo(); e.pan = e.held(e.yaw, (x - a.lastX) / e.k, (y - a.lastY) / e.k); a.lastX = x; a.lastY = y; }
    else if (a.mode === 'turn') {
      const from = e.yaw, now = performance.now(), dt = now - a.at;
      e.yaw = dragged(a.yaw, -((x - a.x) / d / Math.min(320, this.canvas.clientWidth * 0.6)) * 90);
      e.dirty = true;
      if (dt > 3) { this.speed = this.speed * 0.5 + ((e.yaw - from) / dt) * 0.5; a.at = now; }
    } else if (a.mode === 'pinch' && this.fingers.size > 1) {
      const p = this.pair();
      if (e.k > e.fit) { this.letGo(); e.pan = e.held(e.yaw, (p[0] - a.x) / e.k, (p[1] - a.y) / e.k); }
      a.x = p[0]; a.y = p[1];
      e.zoom((a.k * p[2]) / a.d, p[0], p[1]);
    }
    this.wake();
  };
  private readonly up = (ev: PointerEvent): void => {
    if (!this.fingers.delete(ev.pointerId)) return;
    const a = this.act, e = this.e;
    if (this.fingers.size) { this.act = { mode: 'none' }; return; }
    this.act = null;
    this.canvas.style.cursor = '';
    if (a?.mode === 'turn') {
      if (performance.now() - a.at > 80) this.speed = 0;
      this.turnTo(e.yaw + this.speed * 200); // where a throw would have carried it, and there the nearer view
    } else if (a?.mode === 'tap' && ev.type === 'pointerup' && !this.turning) {
      if (e.dirty && !this.paused) this.paint();
      const h = this.hit(a.x, a.y, 9);
      if (h) for (const f of [...this.listeners]) f(h);
    }
    this.wake();
  };
  private readonly wheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    if (this.paused) return;
    this.roll += ev.deltaY * (ev.deltaMode ? 20 : 1) * (ev.ctrlKey ? 4 : 1);
    if (Math.abs(this.roll) <= 60) return;
    const [x, y] = this.at(ev);
    if (this.e.zoom(this.roll > 0 ? this.e.k - 1 : this.e.k + 1, x, y)) this.wake();
    this.roll = 0;
  };
  /** A drag by hand ends the focus on its own terms: the picture stays where the hand puts it. */
  private letGo(): void { this.focused = null; this.glide = null; this.e.selected = 0; }
  /** At most one look under the mouse per picture. */
  private hoverSoon(): void { if (!this.turning && !this.fingers.size) this.wake(); }
}

const isBuilding = (t: string): t is BuildingId => (BUILDING_IDS as string[]).includes(t);
