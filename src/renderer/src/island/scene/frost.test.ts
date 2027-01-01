/** Winter (T904): where snow lies, the colours it adds, and the work beside the window's thread. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Frost } from './frost';
import { iceAt, lieOf, snowOn, winterPalette, winterSky, type Part } from './winter';

/** Cubes facing up; `flags` 8 = fire. */
function plate(cubes: [number, number, number][], flags = 1, up = 127): Part {
  const n = cubes.length;
  return {
    P: new Uint16Array(cubes.flatMap((c) => [...c, 1])),
    N: new Int8Array(cubes.flatMap(() => [up === 127 ? 0 : 127, 0, up, flags])),
    C: new Uint8Array(n * 4).fill(100),
    V: new Int8Array(n * 4),
  };
}
const square = (size: number, z: number, from = 0): [number, number, number][] => Array.from({ length: size * size }, (_, i) => [from + (i % size), from + Math.floor(i / size), z]);
const zs = (p: Part): number[] => Array.from({ length: p.P.length / 4 }, (_, i) => p.P[i * 4 + 2]);

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('snow', () => {
  it('lies on top of what looks up, never under a roof', () => {
    const s = snowOn(plate([...square(30, 5), ...square(30, 40)]));
    expect(s.P.length).toBeGreaterThan(30 * 30);
    // Over the roof, or at its edge: icicles and the side of the snow.
    expect(Math.min(...zs(s))).toBeGreaterThan(20);
    expect(Math.max(...zs(s))).toBeGreaterThan(40);
  });
  it('does not stay on a wall or on a fire', () => {
    expect(snowOn(plate(square(20, 5), 1, 0)).P.length).toBe(0);
    expect(snowOn(plate(square(20, 5), 9)).P.length).toBe(0);
  });
  it('is only a dusting where people walk', () => {
    expect([lieOf('bridge').deep, lieOf('bridge').ice, lieOf('any house').deep]).toEqual([1, false, 3]);
    expect(snowOn(plate([]), lieOf('bridge')).P.length).toBe(0);
  });
  it('a waterfall gets its ice', () => {
    const ice = iceAt({ side: '+y', at: 4, span: [1, 3], top: 2, foot: 0 }, 34);
    expect(ice.P.length).toBeGreaterThan(0);
    expect(ice.lo.every(Number.isFinite)).toBe(true);
  });
});

describe('the cold colours', () => {
  const summer = new Uint8Array(1 + 2 * 3 + 262144);
  summer.set([1, 10, 200, 20, 90, 60, 30], 0);
  it('keep every colour there was and add white', () => {
    const w = winterPalette(summer), n = w[0] + 1;
    expect(w.slice(1, 7)).toEqual(summer.slice(1, 7));
    expect(n).toBeGreaterThan(2);
    const white = w[1 + n * 3 + 262143];
    expect(Array.from(w.slice(1 + white * 3, 4 + white * 3))).toEqual([255, 255, 255]);
    // What was green stays the same green.
    expect(w[1 + n * 3 + ((2 << 12) | (50 << 6) | 5)]).toBe(0);
  });
  it('a sky keeps its size and what is see-through', () => {
    const d = new Uint8Array([90, 140, 200, 255, 250, 250, 250, 7]);
    for (const night of [false, true]) expect([winterSky(d, night).length, winterSky(d, night)[7]]).toEqual([8, 7]);
  });
});

describe('Frost', () => {
  const d = new Uint8Array([90, 140, 200, 255]);
  it('works without workers, and asks for a sky only once', async () => {
    vi.stubGlobal('Worker', undefined);
    const f = new Frost(), a = f.sky(d, false);
    expect(f.sky(d, false)).toBe(a);
    expect(await a).toEqual(winterSky(d, false));
    expect((await f.snow(plate(square(20, 5)), 'thing')).P.length).toBeGreaterThan(0);
  });
  it('a worker that breaks leaves the rest to the window', async () => {
    let made = 0;
    vi.stubGlobal('Worker', class {
      onerror: ((e: unknown) => void) | null = null;
      constructor() { made++; }
      postMessage(): void { setTimeout(() => this.onerror?.({ preventDefault() {} })); }
      terminate(): void {}
    });
    const f = new Frost();
    const all = await Promise.all([f.sky(d, false), f.sky(d, true)]);
    expect([made, all]).toEqual([1, [winterSky(d, false), winterSky(d, true)]]);
  });
  it('lets the worker go when it has nothing to do, and takes a new one later', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    vi.stubGlobal('Worker', class {
      onmessage: ((e: unknown) => void) | null = null;
      constructor() { log.push('start'); }
      postMessage(j: { n: number }): void { queueMicrotask(() => this.onmessage?.({ data: { n: j.n, made: d } })); }
      terminate(): void { log.push('end'); }
    });
    const f = new Frost();
    const first = f.sky(d, false);
    vi.advanceTimersByTime(0);
    await first;
    vi.advanceTimersByTime(10_000);
    const second = f.sky(d, true);
    vi.advanceTimersByTime(0);
    await second;
    f.stop();
    expect(log).toEqual(['start', 'end', 'start', 'end']);
  });
  it('hands over a whole town in small steps and forgets none', async () => {
    let now = 0, sent = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('Worker', class {
      onmessage: ((e: unknown) => void) | null = null;
      postMessage(j: { n: number }): void { sent++; now += 5; setTimeout(() => this.onmessage?.({ data: { n: j.n, made: d } })); }
      terminate(): void {}
    });
    const f = new Frost(), p = plate(square(2, 5));
    const all = Promise.all(Array.from({ length: 9 }, () => f.snow(p, 'thing')));
    expect(sent).toBe(0);
    await new Promise((ok) => setTimeout(ok, 0));
    expect(sent).toBe(2);
    await all;
    expect(sent).toBe(9);
    f.stop();
  });
});
