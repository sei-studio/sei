/** The town shows two sides and never its back, whatever the player's hands do (T845). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Every side that was drawn or asked for. */
const seen = vi.hoisted(() => ({ yaw: [] as number[] }));

vi.mock('./engine', () => ({
  Engine: class {
    cw = 0; ch = 0; dpr = 1; k = 2; fit = 2; pan = [0, 0]; fine = 2; ghost = 0; ghostReady = false; dirty = true; night = 0; actors: unknown[] = []; origin = [0, 0, 0, 0]; fading = false; cam = [1, 0, 1];
    private at = 0;
    get yaw(): number { return this.at; }
    set yaw(v: number) { this.at = v; seen.yaw.push(v); }
    size(w: number, h: number): void { this.cw = w; this.ch = h; }
    fadeSet(): number[] { return [1]; }
    drawStill(): void { this.dirty = false; }
    prepareGhost(): boolean { this.ghostReady = true; return true; }
    setNightSky(): void {}
    held(): number[] { return [0, 0]; }
    draw(): void { this.dirty = false; }
    drawn(): unknown[] { return []; }
    pixel(x: number, y: number): number[] { return [x, y]; }
    look(): () => null { return () => null; }
    screen(p: number[]): number[] { return [p[0] * 24, p[1] * 12]; }
    zoom(k: number): boolean { this.k = Math.max(2, Math.min(4, k)); return true; }
    dispose(): void {}
  },
}));
vi.mock('./load', () => ({
  load: async () => ({}),
  loadSky: async () => ({ dispose() {} }),
  loadFigure: async () => ({ tex: { dispose() {} }, foot: [[1], [1], [1], [1]] }),
}));
vi.mock('./assets', () => ({ FIGURES: ['kai', 'sui'], assetUrl: (n: string) => n }));

import { openScene } from './scene';

const W = 800;
let clock = 0;
let frames: ((now: number) => void)[] = [];
const run = (ms: number, step = 16): void => { for (const end = clock + ms; clock < end; ) { clock += step; vi.advanceTimersByTime(step); const f = frames; frames = []; f.forEach((g) => g(clock)); } };

type Hand = (type: string, x?: number, y?: number, id?: number) => void;
async function town(reducedMotion = false): Promise<{ scene: Awaited<ReturnType<typeof openScene>>['scene']; hand: Hand; yaw: () => number }> {
  const on = new Map<string, ((e: unknown) => void)[]>();
  const canvas = {
    width: W, height: 600, clientWidth: W, clientHeight: 600, style: {},
    getContext: () => ({ isContextLost: () => false, getExtension: () => null }),
    addEventListener: (type: string, f: (e: unknown) => void) => { on.set(type, [...(on.get(type) ?? []), f]); },
    removeEventListener: () => {}, setPointerCapture: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: 600 }),
  } as unknown as HTMLCanvasElement;
  const { scene, stats } = await openScene(canvas, { reducedMotion });
  const hand: Hand = (type, x = 0, y = 300, id = 1) => on.get(type)?.forEach((f) => f({ clientX: x, clientY: y, pointerId: id, pointerType: 'touch', button: 0, deltaY: x, deltaMode: 0, type, preventDefault() {} }));
  run(400);
  return { scene, hand, yaw: () => (stats.engine as { yaw: number }).yaw };
}
/** A drag to the side: `px` in `ms`, and `wait` ms before letting go. */
function drag(hand: Hand, px: number, ms: number, wait = 200): void {
  hand('pointerdown', 400);
  for (let i = 1; i <= 20; i++) { run(ms / 20, ms / 20); hand('pointermove', 400 + (px * i) / 20); }
  run(wait);
  hand('pointerup', 400 + px);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  seen.yaw = []; frames = []; clock = 1000;
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', { hidden: false, addEventListener: () => {} });
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });
  vi.stubGlobal('requestAnimationFrame', (f: (n: number) => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
const inside = (): void => { for (const y of seen.yaw) if (y < -45 || y > 0) throw new Error(`turned to ${y}`); };

describe('turning the town', () => {
  it('opens diagonal, and the button goes to the flat side and back', async () => {
    const { scene, yaw } = await town();
    expect([scene.view(), yaw()]).toEqual(['diagonal', 0]);
    scene.setView('flat');
    run(1200);
    expect([scene.view(), yaw()]).toEqual(['flat', -45]);
    scene.setView('diagonal');
    run(1200);
    expect([scene.view(), yaw()]).toEqual(['diagonal', 0]);
    inside();
  });
  it('a drag reaches both, and settles on the nearer one', async () => {
    const { scene, hand, yaw } = await town();
    drag(hand, 60, 400); // 17 degrees of 45
    run(1200);
    expect(yaw()).toBe(0);
    drag(hand, 100, 400); // 28 degrees
    run(1200);
    expect([scene.view(), yaw()]).toEqual(['flat', -45]);
    drag(hand, -60, 400);
    run(1200);
    expect(yaw()).toBe(-45);
    drag(hand, -100, 400);
    run(1200);
    expect([scene.view(), yaw()]).toEqual(['diagonal', 0]);
    inside();
  });
  it('a short quick swipe is enough', async () => {
    const { hand, yaw } = await town();
    drag(hand, 50, 80, 0);
    run(1200);
    expect(yaw()).toBe(-45);
    inside();
  });
  it('a long drag slows down before the end and stops there, both ways', async () => {
    const { hand, yaw } = await town();
    const trail = (from: number, to: number): number[] => { hand('pointerdown', from); const t: number[] = []; for (let i = 0; i <= 60; i++) { run(16); hand('pointermove', from + ((to - from) * i) / 60); t.push(yaw()); } return t; };
    for (const [from, to, end] of [[100, 700, -45], [700, 100, 0]]) {
      const t = trail(from, to), steps = t.slice(1).map((y, i) => Math.abs(y - t[i]));
      expect(Math.abs(t[60] - end)).toBeLessThan(0.01);
      expect(Math.max(...steps.slice(1).map((s, i) => s - steps[i]).slice(2))).toBeLessThan(0.01); // never faster again
      hand('pointerup', to);
      run(1200);
      expect(yaw()).toBe(end);
    }
    drag(hand, -500, 200, 0); // further, where nothing is
    run(1200);
    expect(yaw()).toBe(0);
    inside();
  });
  it.each([false, true])('no mix of hands, buttons, walks and rests leaves the two sides (reduced motion: %s)', async (reduced) => {
    // A small generator, so a failure comes back.
    let n = 7;
    const rnd = (): number => ((n = (n * 48271) % 2147483647) / 2147483647);
    const { scene, hand, yaw } = await town(reduced);
    scene.setPeople([{ id: 'me', name: 'Me', figure: 'kai', isPlayer: true, at: 'yourHouse' }, { id: 'a', name: 'A', figure: 'sui', at: 'guild' }]);
    const x = (): number => Math.round(rnd() * 1400 - 300);
    const act = [
      () => hand('pointerdown', x()), () => hand('pointermove', x()), () => hand('pointermove', x()), () => hand('pointermove', x()), () => hand('pointerup', x()),
      () => hand('pointerdown', x(), 200, 2), () => hand('pointermove', x(), 250, 2), () => hand('pointerup', x(), 200, 2), () => hand('pointercancel', x()),
      () => hand('wheel', x()), () => scene.turn(1), () => scene.turn(-1), () => scene.setView('flat'), () => scene.setView('diagonal'), () => scene.setView(scene.view() === 'flat' ? 'diagonal' : 'flat'),
      () => scene.focus('portal', { shiftX: -200 }), () => scene.focus('a'), () => scene.focus(null), () => void scene.walk('me', 'portal'), () => scene.stride('me', 1, 0),
      () => { scene.setPaused(true); run(50); scene.setPaused(false); }, () => scene.setTime(rnd() < 0.5 ? 'day' : 'night'),
    ];
    for (let i = 0; i < 6000; i++) {
      act[Math.floor(rnd() * act.length)]();
      if (rnd() < 0.7) run(rnd() * 200, 1 + rnd() * 120);
      if (i % 200 === 199) {
        hand('pointerup', x()); hand('pointerup', x(), 200, 2);
        run(1500);
        expect([-45, 0]).toContain(yaw());
        expect(yaw()).toBe(scene.view() === 'flat' ? -45 : 0);
      }
    }
    expect(new Set(seen.yaw).size).toBeGreaterThan(reduced ? 20 : 500);
    inside();
  });
});
