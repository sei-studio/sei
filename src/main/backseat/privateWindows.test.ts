import { afterEach, describe, expect, it } from 'vitest';
import type { AppInfo, DisplayInfo, WindowInfo } from '../computerUse/types';
import {
  COVER_MAX_AREA,
  COVER_PAD_PT,
  CoverTracker,
  displayIdOf,
  PrivateWindowWatch,
  privateCoverSpans,
  privateRects,
  stopPrivateWatch,
  takePrivateCoverStats,
  type WindowListSource,
} from './privateWindows';

const NC = 'com.apple.notificationcenterui';
const DISPLAY: DisplayInfo = { id: 1, bounds: { x: 0, y: 0, w: 1000, h: 500 }, scale: 2, main: true };

function win(over: Partial<WindowInfo>): WindowInfo {
  return {
    id: 1,
    pid: 100,
    layer: 23,
    alpha: 1,
    bounds: { x: 640, y: 10, w: 340, h: 80 },
    onScreen: true,
    owner: 'Notification Center',
    ...over,
  };
}
const bundles = (map: Record<number, string>) => (w: WindowInfo) => map[w.pid] ?? null;

describe('displayIdOf', () => {
  it('reads the CGDirectDisplayID of a screen source only', () => {
    expect(displayIdOf('screen:69733632:0')).toBe(69733632);
    expect(displayIdOf('window:1234:0')).toBeNull();
    expect(displayIdOf('screen:0:0')).toBeNull();
  });
});

describe('privateRects', () => {
  it('covers a Notification Center banner, padded, in fractions of the display', () => {
    const out = privateRects([win({})], DISPLAY, bundles({ 100: NC }));
    expect(out).toHaveLength(1);
    const r = out[0].rect;
    expect(r.x0).toBeCloseTo((640 - COVER_PAD_PT) / 1000);
    expect(r.y0).toBeCloseTo((10 - COVER_PAD_PT) / 500);
    expect(r.x1).toBeCloseTo((980 + COVER_PAD_PT) / 1000);
    expect(r.y1).toBeCloseTo((90 + COVER_PAD_PT) / 500);
  });

  it('leaves other apps, normal-level and desktop-level windows, and hidden ones alone', () => {
    const map = bundles({ 100: NC, 200: 'com.valvesoftware.steam' });
    expect(privateRects([win({ pid: 200, owner: 'Steam' })], DISPLAY, map)).toEqual([]);
    expect(privateRects([win({ layer: 0 })], DISPLAY, map)).toEqual([]);
    expect(privateRects([win({ layer: -2147483603 })], DISPLAY, map)).toEqual([]);
    expect(privateRects([win({ alpha: 0 })], DISPLAY, map)).toEqual([]);
    expect(privateRects([win({ onScreen: false })], DISPLAY, map)).toEqual([]);
  });

  it('falls back to the owner name only when the bundle id is unknown', () => {
    expect(privateRects([win({ pid: 9 })], DISPLAY, () => null)).toHaveLength(1);
    expect(privateRects([win({ pid: 9, owner: 'Discord' })], DISPLAY, () => null)).toEqual([]);
    // A known bundle that is not private wins over a look-alike owner name.
    expect(privateRects([win({ pid: 9 })], DISPLAY, () => 'com.example.fake')).toEqual([]);
  });

  it('ignores windows on another display, slivers, and anything too big to be a banner', () => {
    const map = bundles({ 100: NC });
    expect(privateRects([win({ bounds: { x: 1200, y: 10, w: 300, h: 80 } })], DISPLAY, map)).toEqual([]);
    expect(privateRects([win({ bounds: { x: 10, y: 10, w: 8, h: 80 } })], DISPLAY, map)).toEqual([]);
    const big = Math.sqrt(COVER_MAX_AREA + 0.05);
    expect(
      privateRects([win({ bounds: { x: 0, y: 0, w: 1000 * big, h: 500 * big } })], DISPLAY, map),
    ).toEqual([]);
    // The open Notification Center panel (a tall strip at the side) is covered.
    expect(privateRects([win({ bounds: { x: 640, y: 0, w: 360, h: 500 } })], DISPLAY, map)).toHaveLength(1);
  });

  it('works on a secondary display with a negative origin', () => {
    const d2: DisplayInfo = { id: 2, bounds: { x: -1920, y: 0, w: 1920, h: 1080 }, scale: 1, main: false };
    const out = privateRects([win({ bounds: { x: -400, y: 30, w: 360, h: 80 } })], d2, bundles({ 100: NC }));
    expect(out).toHaveLength(1);
    expect(out[0].rect.x0).toBeCloseTo((1520 - COVER_PAD_PT) / 1920);
  });
});

describe('CoverTracker', () => {
  const A = { x0: 0.7, y0: 0.0, x1: 0.95, y1: 0.1 };
  const B = { x0: 0.75, y0: 0.0, x1: 1.0, y1: 0.1 };

  it('opens a span on first sight, unions moving bounds, closes when gone', () => {
    const t = new CoverTracker();
    t.update(1000, [{ id: 5, rect: A }]);
    t.update(1300, [{ id: 5, rect: B }]);
    expect(t.spans()).toEqual([{ rect: { x0: 0.7, y0: 0, x1: 1, y1: 0.1 }, from: 1000, to: null }]);
    t.update(6000, []);
    expect(t.spans()).toEqual([{ rect: { x0: 0.7, y0: 0, x1: 1, y1: 0.1 }, from: 1000, to: 6000 }]);
    expect(t.opened).toBe(1);
    expect(t.coveredMs).toBe(5000);
  });

  it('drops closed spans once they can no longer touch the ring', () => {
    const t = new CoverTracker();
    t.update(0, [{ id: 1, rect: A }]);
    t.update(1000, []);
    t.update(20_000, []);
    expect(t.spans()).toHaveLength(1);
    t.update(40_000, []);
    expect(t.spans()).toEqual([]);
  });

  it('a union that grows past the cap starts over at the new bounds', () => {
    const t = new CoverTracker();
    t.update(0, [{ id: 1, rect: { x0: 0, y0: 0, x1: 0.2, y1: 0.2 } }]);
    t.update(300, [{ id: 1, rect: { x0: 0.8, y0: 0.8, x1: 1, y1: 1 } }]);
    const s = t.spans();
    expect(s).toHaveLength(2);
    expect(s[0].to).toBe(300);
    expect(s[1]).toEqual({ rect: { x0: 0.8, y0: 0.8, x1: 1, y1: 1 }, from: 300, to: null });
  });
});

function fakeSource(o: { windows?: () => WindowInfo[]; displays?: DisplayInfo[]; apps?: Record<number, AppInfo> } = {}) {
  const calls = { windows: 0, displays: 0, app: 0, disposed: 0 };
  const src: WindowListSource = {
    windows: async () => {
      calls.windows++;
      return o.windows ? o.windows() : [];
    },
    displays: async () => {
      calls.displays++;
      return o.displays ?? [DISPLAY];
    },
    app: async (pid) => {
      calls.app++;
      return o.apps?.[pid] ?? null;
    },
    dispose: () => {
      calls.disposed++;
    },
  };
  return { src, calls };
}

describe('PrivateWindowWatch', () => {
  it('a fresh read finds a banner and looks each pid up once', async () => {
    let list: WindowInfo[] = [win({})];
    const { src, calls } = fakeSource({ windows: () => list, apps: { 100: { pid: 100, bundleId: NC } } });
    let t = 5000;
    const w = new PrivateWindowWatch(src, 1, { now: () => t });
    const s1 = await w.fresh();
    expect(s1).toHaveLength(1);
    expect(s1[0].from).toBe(5000);
    t = 5300;
    await w.fresh();
    expect(calls.app).toBe(1);
    list = [];
    t = 9000;
    const s3 = await w.fresh();
    expect(s3[0].to).toBe(9000);
    w.stop();
    expect(calls.disposed).toBe(1);
  });

  it('an unknown display gives no covers and says so', async () => {
    const { src } = fakeSource({ windows: () => [win({})], displays: [{ ...DISPLAY, id: 7 }] });
    const logs: string[] = [];
    const w = new PrivateWindowWatch(src, 1, { log: (m) => logs.push(m) });
    expect(await w.fresh()).toEqual([]);
    expect(w.state).toBe('no_display');
    expect(logs.join()).toContain('not in the display list');
    w.stop();
  });

  it('a failing window list is counted, not thrown', async () => {
    const { src } = fakeSource({
      windows: () => {
        throw new Error('helper gone');
      },
    });
    const w = new PrivateWindowWatch(src, 1);
    for (let i = 0; i < 3; i++) expect(await w.fresh()).toEqual([]);
    expect(w.state).toBe('failing');
    w.stop();
  });

  it('a slow read is not waited on past the cap', async () => {
    const src: WindowListSource = {
      windows: () => new Promise(() => {}),
      displays: async () => [DISPLAY],
      app: async () => null,
      dispose: () => {},
    };
    const w = new PrivateWindowWatch(src, 1);
    const t0 = Date.now();
    expect(await w.fresh(30)).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(1000);
    w.stop();
  });
});

describe('privateCoverSpans', () => {
  afterEach(() => {
    stopPrivateWatch();
  });

  it('is null off macOS and for window shares', async () => {
    const open = async () => fakeSource().src;
    expect(await privateCoverSpans('screen:1:0', { platform: 'win32', open })).toBeNull();
    expect(await privateCoverSpans('window:5:0', { platform: 'darwin', open })).toBeNull();
  });

  it('a missing helper is null and is not retried for the same share', async () => {
    let opens = 0;
    const open = async () => {
      opens++;
      return null;
    };
    expect(await privateCoverSpans('screen:1:0', { platform: 'darwin', open, log: () => {} })).toBeNull();
    expect(await privateCoverSpans('screen:1:0', { platform: 'darwin', open, log: () => {} })).toBeNull();
    expect(opens).toBe(1);
    expect(takePrivateCoverStats()).toEqual({ private_cover: 'no_helper' });
  });

  it('starts one watch per share, serves fresh spans, and reports on stop', async () => {
    let opens = 0;
    const { src, calls } = fakeSource({ windows: () => [win({})], apps: { 100: { pid: 100, bundleId: NC } } });
    const open = async () => {
      opens++;
      return src;
    };
    const [a, b] = await Promise.all([
      privateCoverSpans('screen:1:0', { platform: 'darwin', open, log: () => {} }),
      privateCoverSpans('screen:1:0', { platform: 'darwin', open, log: () => {} }),
    ]);
    expect(opens).toBe(1);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    const stats = takePrivateCoverStats();
    expect(stats).toMatchObject({ private_cover: 'on', private_cover_spans: 1 });
    expect(calls.disposed).toBe(1);
    // Taken once.
    expect(takePrivateCoverStats()).toBeNull();
  });

  it('a share that ends while the helper starts disposes it', async () => {
    const { src, calls } = fakeSource();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const open = async () => {
      await gate;
      return src;
    };
    const p = privateCoverSpans('screen:1:0', { platform: 'darwin', open, log: () => {} });
    stopPrivateWatch();
    release();
    expect(await p).toBeNull();
    expect(calls.disposed).toBe(1);
  });
});
