/**
 * The island on the desktop (T904): one scene over the whole screen, with the
 * idle camera and nothing else. It shows what main sends and answers only with
 * how many pictures it drew.
 *
 * Main and the host say how many pictures a second there may be (0: nobody can
 * see it); this page takes fewer when they cost this computer too much.
 */
import { paceFor, type IslandDesktopTown } from '@shared/islandDesktop';
import type { SeilinkHostBridge } from '@shared/seilinkHost';
import { seasonAt } from '../../lib/islandSeason';
import { createIslandScene, type IslandScene } from '../sceneFactory';
import { Cost } from './cost';
import { desktopGrowth, desktopPeople, timeOfDay } from './town';

/** The scene starts without the town when nothing came by then. */
const TOWN_MS = 5000;
/** The camera rests this long between two rounds, and before the first one. */
const ROUND_MS = 4000;
const CLOCK_MS = 60_000;
/** One picture in this many is measured, until it is known what one costs, and later. */
const MEASURE = { first: 2, later: 15 };
/** Another try after the graphics card went away. */
const RETRY_MS = [1000, 5000, 30_000, 5 * 60_000];

type Bridge = Pick<SeilinkHostBridge, 'onTown' | 'onFps' | 'frames' | 'firstFrame' | 'ready'>;

export class DesktopIsland {
  private town: IslandDesktopTown | null = null;
  private scene: IslandScene | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private fps = 0;
  private cost = new Cost();
  private drawn = 0;
  private told = 0;
  private tries = 0;
  private round: ReturnType<typeof setTimeout> | undefined;
  private made = false;
  private shown = { people: '', growth: '' };
  private readonly still = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(
    private readonly where: HTMLElement,
    private readonly bridge: Bridge,
  ) {}

  start(): void {
    this.bridge.onTown?.((t) => {
      if (!t || typeof t !== 'object') return;
      this.town = t as IslandDesktopTown;
      if (this.made) this.show();
      else this.open();
    });
    this.bridge.onFps((n) => {
      this.fps = n;
      this.care();
    });
    this.still.addEventListener('change', () => {
      this.scene?.setReducedMotion(this.still.matches);
      this.roam(0);
    });
    setTimeout(() => this.open(), TOWN_MS);
    setInterval(() => {
      if (this.drawn === this.told) return;
      this.told = this.drawn;
      this.bridge.frames(this.drawn);
    }, 1000);
    setInterval(() => this.clock(), CLOCK_MS);
    this.bridge.ready();
  }

  private open(): void {
    if (this.made) return;
    this.made = true;
    const canvas = document.createElement('canvas');
    this.where.replaceChildren(canvas);
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (this.canvas === canvas) this.again('the graphics card was lost');
    });
    createIslandScene(canvas, { calm: true, reducedMotion: this.still.matches, winter: seasonAt(this.town?.season ?? null) === 'winter' })
      .then((s) => {
        if (this.canvas !== canvas) return s.dispose();
        this.scene = s;
        s.setTime(timeOfDay());
        s.on('drawn', () => this.count());
        this.shown = { people: '', growth: '' };
        this.show();
        this.care();
        void s.firstPicture().then(() => {
          if (this.scene === s) this.bridge.firstFrame();
        });
      })
      .catch((err: Error) => {
        if (this.canvas === canvas) this.again(err.message);
      });
  }

  /** A new canvas: one that lost its graphics context cannot be used again. */
  private again(why: string): void {
    console.warn(`[island-desktop] ${why}`);
    this.canvas = null;
    clearTimeout(this.round);
    this.round = undefined;
    this.scene?.dispose();
    this.scene = null;
    setTimeout(
      () => {
        this.made = false;
        this.open();
      },
      RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)],
    );
  }

  private show(): void {
    const s = this.scene,
      t = this.town;
    if (!s || !t) return;
    const people = desktopPeople(t),
      growth = desktopGrowth(t),
      // A new order to the same place is a new walk.
      key = JSON.stringify([people, Object.values(t.snapshot?.figures ?? {}).map((f) => f.walk)]),
      grown = JSON.stringify(growth);
    if (key !== this.shown.people) s.setPeople(people);
    if (grown !== this.shown.growth) void s.setGrowth(growth);
    this.shown = { people: key, growth: grown };
    this.clock();
  }

  private clock(): void {
    this.scene?.setTime(timeOfDay());
    void this.scene?.setWinter(seasonAt(this.town?.season ?? null) === 'winter');
  }

  /** What may be drawn changed. */
  private care(): void {
    const s = this.scene;
    if (!s) return;
    s.setPace(paceFor(this.fps, this.cost.ms).perSecond || null);
    s.setPaused(this.fps === 0);
    if (this.fps === 0) clearTimeout(this.round);
    else if (this.round === undefined) this.roam(ROUND_MS);
    if (this.fps === 0) this.round = undefined;
  }

  private roam(ms: number): void {
    clearTimeout(this.round);
    this.round = setTimeout(() => {
      this.round = undefined;
      if (this.fps === 0 || !this.scene) return;
      const goes = this.scene.setIdle({ quiet: () => paceFor(this.fps, this.cost.ms).quiet, ended: () => this.ended() });
      // Refused for now: a new size, a lost picture. With reduced motion it never goes, and that change is heard by itself.
      if (!goes && !this.still.matches) this.roam(ROUND_MS);
    }, ms);
  }
  /** A new size or a pause ended the round. */
  private ended(): void {
    if (this.fps > 0 && this.scene) this.roam(ROUND_MS);
  }

  private count(): void {
    this.drawn++;
    if (this.drawn % (this.cost.sure ? MEASURE.later : MEASURE.first)) return;
    const gl = this.canvas?.getContext('webgl2');
    if (!gl) return;
    const was = this.cost.ms,
      from = performance.now(),
      bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    // Reading one point waits until the whole picture is done.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
    this.cost.note(performance.now() - from, from);
    if (this.cost.ms !== was) this.care();
  }
}
