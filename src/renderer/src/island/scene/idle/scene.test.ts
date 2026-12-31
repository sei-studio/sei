/** The idle camera on the real scene, with an engine that only counts (T845). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ drawn: 0, still: 0, views: [] as string[] }));
vi.mock('../engine', () => ({
  Engine: class {
    cw = 0; ch = 0; dpr = 1; k = 1; fit = 1; most = 3; pan = [0, 0]; fine = 2; ghost = 0; ghostReady = false; dirty = true; night = 0; actors: unknown[] = []; origin = [7.75, 6.5, 500, 400]; fading = false; glides = false; cam = [1, 0, 1]; yaw = 0;
    size(w: number, h: number): void { this.cw = w; this.ch = h; }
    level(k: number): void { this.k = k; }
    offset(): number[] { const at = [(this.pan[0] - this.pan[1]) * 24, (this.pan[0] + this.pan[1]) * 12]; return [...(this.glides ? at : at.map((v) => Math.round(v * this.k) / this.k)), 0, 0]; }
    reach(): number[] { return [-500, 460, -450, 220]; }
    fadeSet(): number[] { return [1]; }
    drawStill(): void { this.dirty = false; this.ghostReady = false; seen.still++; }
    prepareGhost(): boolean { this.ghostReady = true; return true; }
    setNightSky(): void {}
    held(): number[] { return this.pan; }
    draw(): void { if (this.dirty) this.drawStill(); seen.drawn++; seen.views.push(`${this.k} ${this.yaw.toFixed(2)} ${this.pan.map((v) => v.toFixed(2)).join(' ')} ${this.ghost.toFixed(1)} ${this.offset()[0] * this.k}`); }
    drawn(): unknown[] { return []; }
    look(): () => object { return () => ({ id: 255, depth: 99 }); }
    pixel(x: number, y: number): number[] { return [x, y]; }
    screen(p: number[]): number[] { return [p[0] * 24, p[1] * 12]; }
    zoom(k: number): boolean { this.k = k; return true; }
    dispose(): void {}
  },
}));
vi.mock('../load', () => ({ load: async () => ({}), loadSky: async () => ({ dispose() {} }), loadFigure: async () => ({ tex: { dispose() {} }, foot: [[1], [1], [1], [1]] }) }));
vi.mock('../assets', () => ({ FIGURES: ['kai', 'sui'], assetUrl: (n: string) => n }));

import { openScene } from '../scene';

let clock = 0, frames: ((now: number) => void)[] = [], hide: () => void = () => {}, size: () => void = () => {}, lose: () => void = () => {};
const doc = { hidden: false, addEventListener: (_: string, f: () => void) => { hide = f; }, createElement: () => ({ getContext: () => null }) };
const run = (ms: number, step = 16): void => { for (const end = clock + ms; clock < end; ) { clock += step; vi.advanceTimersByTime(step); const f = frames; frames = []; f.forEach((g) => g(clock)); } };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(seen, { drawn: 0, still: 0, views: [] });
  frames = []; clock = 1000; doc.hidden = false;
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { size = f; } observe(): void {} disconnect(): void {} });
  vi.stubGlobal('requestAnimationFrame', (f: (n: number) => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

async function town(reducedMotion = false) {
  const canvas = { width: 1440, height: 900, clientWidth: 1440, clientHeight: 900, style: {}, getContext: () => ({ isContextLost: () => false, getExtension: () => null }), addEventListener: (what: string, f: (e: Event) => void) => { if (what === 'webglcontextlost') lose = () => f(new Event(what)); }, removeEventListener() {} };
  const { scene, stats } = await openScene(canvas as unknown as HTMLCanvasElement, { reducedMotion });
  scene.setPeople([{ id: 'me', name: 'me', figure: 'kai', isPlayer: true, at: 'yourHouse' }, { id: 'a', name: 'a', figure: 'kai', at: 'campfire' }, { id: 'b', name: 'b', figure: 'kai', at: 'campfire' }]);
  run(500);
  const e = stats.engine as unknown as { yaw: number; k: number; pan: number[]; ghost: number };
  return { scene, e, canvas, view: () => JSON.stringify([e.yaw, e.k, e.pan, e.ghost]) };
}

describe('the idle camera on the scene', () => {
  it('brings back the exact view at any moment of a round, with one picture and at once', async () => {
    const { scene, e, view } = await town();
    scene.setView('flat'); run(1500);
    e.k = 2; e.pan = [1.23456, -2.5]; run(200);
    const had = view();
    for (const ms of [40, 900, 8000, 31_000, 62_000, 95_000, 130_000]) {
      expect(scene.setIdle({ seed: ms })).toBe(true);
      run(ms);
      expect(view()).not.toBe(had);
      const before = seen.views.length;
      scene.setIdle(null);
      expect(view()).toBe(had); // no time has passed
      expect(seen.views.length - before).toBe(2); // the one that fades away, and the one under it
      run(1000);
      expect(view()).toBe(had);
    }
    expect(scene.view()).toBe('flat');
    expect((e as unknown as { glides: boolean }).glides).toBe(false); // whole screen pixels again
  });
  it.each<[string, (t: Awaited<ReturnType<typeof town>>) => void]>([
    ['focus', (t) => t.scene.focus('a')], ['a turn', (t) => t.scene.setView('flat')], ['a new size', (t) => { t.canvas.clientWidth = 1000; size(); }], ['a pause', (t) => t.scene.setPaused(true)], ['a hidden window', () => { doc.hidden = true; hide(); }], ['lost graphics', () => { lose(); }], ['reduced motion', (t) => t.scene.setReducedMotion(true)], ['the end', (t) => t.scene.dispose()],
  ])('%s ends it', async (_, end) => {
    const t = await town();
    const ended = vi.fn();
    t.scene.setIdle({ seed: 1, ended }); run(40_000);
    expect(ended).not.toHaveBeenCalled();
    end(t);
    expect(ended).toHaveBeenCalledTimes(1); // so the controls come back
    expect((t.scene as unknown as { idle: unknown }).idle).toBeNull();
    expect(t.e.k).toBe(1);
  });
  it('a hidden or paused window runs nothing, and does not start it', async () => {
    const { scene } = await town();
    scene.setIdle({ seed: 1 }); run(5000);
    doc.hidden = true; hide(); run(100);
    let n = seen.drawn;
    run(60_000);
    expect(seen.drawn).toBe(n);
    expect(frames.length).toBe(0);
    expect(scene.setIdle({})).toBe(false);
    doc.hidden = false; hide(); run(100);
    scene.setPaused(true); run(100);
    expect(scene.setIdle({})).toBe(false);
    n = seen.drawn; run(60_000);
    expect(seen.drawn).toBe(n);
  });
  it('does not move with reduced motion', async () => {
    const { scene, view } = await town(true), had = view();
    expect(scene.setIdle({ seed: 1 })).toBe(false);
    run(60_000);
    expect(view()).toBe(had);
  });
  it('reduced motion that comes while the town is open counts at once, and going back too', async () => {
    const { scene, e } = await town();
    scene.setView('flat'); run(60);
    expect(e.yaw).not.toBe(0);
    scene.gesture('me', 'dance');
    scene.setReducedMotion(true);
    const at = e.yaw;
    run(2000);
    const n = seen.drawn; run(5000);
    expect(e.yaw).toBe(at); // the turn was over at once
    expect(scene.view()).toBe('flat');
    expect(seen.drawn - n).toBeLessThan(5); // the water stands still
    expect(scene.setIdle({ seed: 1 })).toBe(false);
    scene.setReducedMotion(false);
    const m = seen.drawn; run(2000);
    expect(seen.drawn - m).toBeGreaterThan(10);
    expect(scene.setIdle({ seed: 1 })).toBe(true);
  });
  it('draws a picture for every refresh of a usual screen while it moves, and every second one of a fast screen', async () => {
    for (const [hz, each] of [[60, 1], [120, 2], [144, 2]] as const) {
      const { scene } = await town();
      scene.setIdle({ seed: 1 });
      run(4000, 1000 / hz); // the first look has faded in and is under way
      seen.views = [];
      run(8000, 1000 / hz);
      expect(Math.abs(seen.views.length - (8 * hz) / each), `${hz}`).toBeLessThan(3);
      const at = seen.views.map((v) => Number(v.split(' ')[5])), d = at.slice(1).map((v, i) => v - at[i]);
      // Always the same way by almost the same, and never by a whole pixel at once.
      expect(Math.max(...d.map(Math.abs))).toBeLessThan(0.5);
      expect(Math.max(...d.slice(1).map((v, i) => Math.abs(v - d[i])))).toBeLessThan(0.01);
      scene.dispose();
    }
  });
  it('at rest it asks for no more pictures than a town nobody looks at, and goes on at once', async () => {
    const { scene } = await town();
    run(2000);
    let n = seen.drawn; run(10_000);
    const alone = seen.drawn - n;
    let quiet: 0 | 1 | 2 = 0;
    scene.setIdle({ seed: 1, quiet: () => quiet });
    run(15_000); quiet = 2; run(40_000);
    n = seen.drawn; const all = seen.still, views = seen.views.length; run(10_000);
    expect(seen.drawn - n).toBeLessThanOrEqual(alone + 1);
    expect(seen.still).toBe(all);
    expect(new Set(seen.views.slice(views)).size).toBe(1);
    quiet = 0; run(3000);
    expect(new Set(seen.views.slice(-20)).size).toBeGreaterThan(1);
  });
  it('things in front of houses fade before the turn, never at once', async () => {
    const { scene } = await town();
    scene.setIdle({ seed: 1 });
    seen.views = []; run(180_000);
    const g = seen.views.map((v) => v.split(' ')), ghost = g.map((v) => Number(v[4]));
    const jumps = ghost.filter((v, i) => i > 0 && v < ghost[i - 1] - 0.25 && g[i][0] === g[i - 1][0]);
    expect(jumps.length).toBe(0);
  });
});
