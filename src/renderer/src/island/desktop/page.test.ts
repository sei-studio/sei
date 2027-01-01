/** The camera of the desktop's island goes round after round, also after one that was refused (T904). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const scene = vi.hoisted(() => ({ goes: [] as boolean[], asked: 0, ended: (): void => {}, lost: null as null | (() => void) }));
vi.mock('../sceneFactory', () => ({
  createIslandScene: async () => ({
    setIdle: (o: { ended(): void }) => { scene.asked++; scene.ended = o.ended; return scene.goes.shift() ?? true; },
    firstPicture: async () => {}, setPeople() {}, setGrowth: async () => {}, setTime() {}, setWinter: async () => {}, setPace() {}, setPaused() {}, setReducedMotion() {}, dispose() {}, on: () => () => {},
  }),
}));
import { DesktopIsland } from './page';

const ROUND = 4000;
let still: boolean, fps: (n: number) => void;
async function start(): Promise<void> {
  const page = new DesktopIsland({ replaceChildren() {} } as never, { onTown: (f: (t: unknown) => void) => f({ party: [], looks: {}, doing: {} }), onFps: (f: typeof fps) => (fps = f), frames() {}, firstFrame() {}, ready() {} } as never);
  page.start();
  fps(30);
  await vi.advanceTimersByTimeAsync(0);
}
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(scene, { goes: [], asked: 0 });
  still = false;
  vi.stubGlobal('window', { matchMedia: () => ({ get matches() { return still; }, addEventListener() {} }) });
  vi.stubGlobal('document', { createElement: () => ({ addEventListener: (_: string, f: (e: { preventDefault(): void }) => void) => (scene.lost = () => f({ preventDefault() {} })) }) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('asks again when it was refused, and not while a round goes on', async () => {
  scene.goes = [false, false, true];
  await start();
  await vi.advanceTimersByTimeAsync(3 * ROUND);
  expect(scene.asked).toBe(3);
  await vi.advanceTimersByTimeAsync(10 * ROUND);
  expect(scene.asked).toBe(3);
  scene.ended();
  await vi.advanceTimersByTimeAsync(ROUND);
  expect(scene.asked).toBe(4);
});
it('goes on after a pause, and with a new picture after the graphics card was lost', async () => {
  await start();
  await vi.advanceTimersByTimeAsync(ROUND);
  fps(0);
  await vi.advanceTimersByTimeAsync(5 * ROUND);
  expect(scene.asked).toBe(1);
  fps(30);
  await vi.advanceTimersByTimeAsync(ROUND);
  expect(scene.asked).toBe(2);
  scene.lost!();
  await vi.advanceTimersByTimeAsync(1000 + ROUND);
  expect(scene.asked).toBe(3);
});
it('does not keep asking with animations switched off', async () => {
  still = true;
  scene.goes = [false];
  await start();
  await vi.advanceTimersByTimeAsync(10 * ROUND);
  expect(scene.asked).toBe(1);
});
