/** A resting town (a game or a share runs) shows its picture: one new one when the old is gone or wrong, and no more (T845). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The picture on the canvas, as a browser keeps it: a new size or a new context leaves it empty. */
const screen = vi.hoisted(() => ({ empty: true, pictures: 0, night: 0, ghost: 0, men: 0 }));

vi.mock('./engine', () => ({
  Engine: class {
    cw = 0; ch = 0; dpr = 1; k = 2; fit = 2; yaw = 0; pan = [0, 0]; fine = 2; ghost = 0; ghostReady = false; dirty = true; night = 0; actors: unknown[] = []; origin = [0, 0, 0, 0];
    size(w: number, h: number): void { this.cw = w; this.ch = h; screen.empty = true; }
    fadeSet(): number[] { return [1]; }
    drawStill(): void { this.dirty = false; this.ghostReady = false; }
    prepareGhost(): boolean { this.ghostReady = true; return true; }
    setNightSky(): void {}
    held(): number[] { return [0, 0]; }
    draw(): void { Object.assign(screen, { empty: false, pictures: screen.pictures + 1, night: this.night, ghost: this.ghost, men: this.actors.length }); }
    dispose(): void {}
  },
}));
const figures = vi.hoisted(() => ({ ready: [] as (() => void)[] }));
vi.mock('./load', () => ({
  load: async () => ({}),
  loadSky: async () => ({ dispose() {} }),
  loadFigure: () => new Promise((ok) => figures.ready.push(() => ok({ tex: { dispose() {} }, foot: [[1], [1], [1], [1]] }))),
}));
vi.mock('./assets', () => ({ FIGURES: ['kai', 'sui'], assetUrl: (n: string) => n }));

import { openScene } from './scene';

type Fake = HTMLCanvasElement & { clientWidth: number; clientHeight: number; fire: (type: string) => void };
let sizeChanged: () => void = () => {};
let hidden = false;
/** The graphics card is done with what it was asked for. */
const card = { done: true };
let showChanged: () => void = () => {};
let clock = 0;
let frames: ((now: number) => void)[] = [];
/** Lets the browser draw as often as it is asked to, at most `n` times. */
const run = (n = 30): void => { for (let i = 0; i < n && frames.length; i++) { const f = frames; frames = []; clock += 16; f.forEach((g) => g(clock)); } };
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function canvas(w = 800, h = 600): Fake {
  const on = new Map<string, ((e: unknown) => void)[]>();
  return {
    width: 0, height: 0, clientWidth: w, clientHeight: h, style: {},
    getContext: () => ({ isContextLost: () => false, getExtension: () => null, fenceSync: () => ({}), flush() {}, deleteSync() {}, SIGNALED: 1, getSyncParameter: () => (card.done ? 1 : 0) }),
    addEventListener: (type: string, f: (e: unknown) => void) => { on.set(type, [...(on.get(type) ?? []), f]); },
    removeEventListener: () => {},
    fire: (type: string) => on.get(type)?.forEach((f) => f({ preventDefault() {} })),
  } as unknown as Fake;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  Object.assign(screen, { empty: true, pictures: 0, night: 0, ghost: 0, men: 0 });
  figures.ready = []; frames = []; clock = 0; hidden = false;
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('document', { get hidden() { return hidden; }, addEventListener: (_: string, f: () => void) => { showChanged = f; } });
  vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { sizeChanged = f; } observe(): void {} disconnect(): void {} });
  vi.stubGlobal('requestAnimationFrame', (f: (n: number) => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function resting(c = canvas()): Promise<{ c: Fake; scene: Awaited<ReturnType<typeof openScene>>['scene'] }> {
  const { scene } = await openScene(c);
  scene.setPaused(true);
  screen.pictures = 0;
  return { c, scene };
}

describe('a resting town', () => {
  it('is drawn once more after the window changes its size, and then rests', async () => {
    const { c } = await resting();
    c.clientWidth = 1100;
    sizeChanged();
    expect(screen).toMatchObject({ empty: false, pictures: 1 });
    run();
    expect(screen.pictures).toBe(1);
  });
  it('gets its first picture when it was told to rest before it had a size', async () => {
    const { c } = await resting(canvas(0, 0));
    expect(screen.empty).toBe(true);
    Object.assign(c, { clientWidth: 800, clientHeight: 600 });
    sizeChanged();
    run();
    expect(screen).toMatchObject({ empty: false, pictures: 1 });
  });
  it('is drawn again when the graphics card gives the picture back', async () => {
    const { c } = await resting();
    c.fire('webglcontextlost');
    screen.empty = true;
    run();
    expect(screen.pictures).toBe(0);
    c.fire('webglcontextrestored');
    run();
    expect(screen).toMatchObject({ empty: false, pictures: 1 });
  });
  it('is drawn when it comes back into sight after a new size in the dark', async () => {
    const { c } = await resting();
    hidden = true;
    c.clientWidth = 900;
    sizeChanged();
    run();
    expect(screen).toMatchObject({ empty: true, pictures: 0 });
    hidden = false;
    showChanged();
    run();
    expect(screen).toMatchObject({ empty: false, pictures: 1 });
  });
  it('shows a figure whose picture arrives late, and the evening', async () => {
    const { scene } = await resting();
    scene.setPeople([{ id: 'a', name: 'A', figure: 'sui', at: 'guild' }]);
    figures.ready.forEach((f) => f());
    await settle();
    run();
    expect(screen).toMatchObject({ men: 1, pictures: 1 });
    scene.setTime('night');
    await settle();
    run();
    expect(screen).toMatchObject({ night: 1, pictures: 2 });
  });
  it('shows what stands behind something bigger in its one picture', async () => {
    const { c } = await resting();
    c.clientWidth = 1000;
    sizeChanged();
    expect(screen.ghost).toBe(1);
  });
  it('says when its first picture is done: in the right light, and not before the graphics card says so', async () => {
    const { scene } = await openScene(canvas());
    const seen = vi.fn();
    card.done = false;
    scene.setTime('night');
    void scene.firstPicture().then(seen);
    run(1); // the night sky is still on its way
    expect(screen).toMatchObject({ night: 0, empty: false });
    card.done = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).not.toHaveBeenCalled();
    card.done = false;
    await settle();
    run();
    expect(screen.night).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).not.toHaveBeenCalled();
    card.done = true;
    await vi.advanceTimersByTimeAsync(40);
    expect(seen).toHaveBeenCalledTimes(1);
  });
  it('is back in the middle after its panel closed, also when it goes to rest half way there', async () => {
    const { scene } = await openScene(canvas());
    const pan = (): number[] => (scene as unknown as { e: { pan: number[] } }).e.pan;
    for (const restFirst of [false, true]) {
      scene.setPaused(false);
      (scene as unknown as { e: { pan: number[] } }).e.pan = [90, 0];
      if (restFirst) { scene.setPaused(true); run(); }
      scene.focus(null);
      if (!restFirst) { run(3); expect(pan()[0]).toBeGreaterThan(1); scene.setPaused(true); }
      screen.pictures = 0;
      run();
      expect(pan()).toEqual([0, 0]);
      expect(screen.pictures).toBe(1);
    }
  });
  it('draws nothing while nothing changes', async () => {
    await resting();
    run();
    vi.advanceTimersByTime(60_000);
    run();
    expect(screen.pictures).toBe(0);
  });
});

describe('a town with a slow pace (the desktop)', () => {
  /** Lets a second go by: the browser's refreshes every 16 ms, and the timers between them. */
  const second = async (): Promise<number> => {
    const before = screen.pictures;
    for (let t = 0; t < 1000; t += 16) { clock += 16; const f = frames; frames = []; f.forEach((g) => g(clock)); await vi.advanceTimersByTimeAsync(16); }
    return screen.pictures - before;
  };
  const moving = async (): Promise<Awaited<ReturnType<typeof openScene>>['scene']> => {
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const { scene } = await openScene(canvas());
    await settle();
    // Somebody is always on the way, so there is always a next picture.
    (scene as unknown as { crowd: object }).crowd = new Proxy((scene as unknown as { crowd: object }).crowd, { get: (c, k) => (k === 'moving' ? true : Reflect.get(c, k, c)) });
    return scene;
  };
  it('never draws more often than it may, and not much less', async () => {
    const scene = await moving();
    for (const n of [10, 20, 30]) {
      scene.setPace(n);
      await second();
      const got = await second();
      expect(got).toBeLessThanOrEqual(n + 2);
      expect(got).toBeGreaterThanOrEqual(n * 0.7);
    }
  });
  it('draws as before without one', async () => {
    const scene = await moving();
    const plain = await second();
    scene.setPace(10);
    await second();
    scene.setPace(null);
    await second();
    expect(Math.abs((await second()) - plain)).toBeLessThanOrEqual(2);
  });
});
