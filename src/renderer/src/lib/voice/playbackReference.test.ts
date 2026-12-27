/** What was played and when (261227, T847), from the clip and its clock. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENV_STEP_MS } from './echoGate';
import { createPlaybackReference } from './playbackReference';

/** An element whose position follows the clock while it plays. */
function fakeElement() {
  let from = 0;
  let pos = 0;
  const el = {
    paused: true,
    muted: false,
    volume: 1,
    get currentTime() {
      return (el.paused ? pos : pos + Date.now() - from) / 1000;
    },
    play() {
      from = Date.now();
      el.paused = false;
    },
    pause() {
      pos += Date.now() - from;
      el.paused = true;
    },
  };
  return el;
}
/** Level n is -n, so each says which part of the clip it is. */
const CLIP = Array.from({ length: 125 }, (_, i) => -i);

describe('playbackReference', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  function follow(decode = async (): Promise<number[] | null> => CLIP) {
    const got: Array<{ t: number; i: number }> = [];
    const el = fakeElement();
    const ref = createPlaybackReference((t, db) => got.push({ t: t - 1_000_000, i: -db }), decode)(el as unknown as HTMLAudioElement);
    return { got, el, ref };
  }
  const late = (g: { t: number; i: number }): number => Math.round(g.t - (g.i + 1) * ENV_STEP_MS);

  it('stamps every level with when it was played', async () => {
    const { got, el, ref } = follow();
    ref.audio([]);
    await vi.advanceTimersByTimeAsync(700); // waiting for its first sound
    el.play();
    await vi.advanceTimersByTimeAsync(4_000);
    ref.stop();
    expect(got.length).toBeGreaterThan(110);
    expect(new Set(got.map(late))).toEqual(new Set([700]));
  });

  it('leaves out a pause and what a duck silenced, and goes on after it', async () => {
    const { got, el, ref } = follow();
    ref.audio([]);
    el.play();
    await vi.advanceTimersByTimeAsync(1_000);
    el.volume = 0;
    await vi.advanceTimersByTimeAsync(100);
    el.pause();
    await vi.advanceTimersByTimeAsync(900);
    el.volume = 1;
    el.play();
    await vi.advanceTimersByTimeAsync(2_000);
    ref.stop();
    expect(new Set(got.map(late))).toEqual(new Set([0, 900]));
    expect(got.filter((g) => g.t > 1_000 && g.t < 2_000)).toEqual([]);
    expect(got.length).toBeGreaterThan(75);
  });

  it('leaves out what a deafened player did not hear, and a stall', async () => {
    const { got, el, ref } = follow();
    ref.audio([]);
    el.play();
    el.muted = true;
    await vi.advanceTimersByTimeAsync(2_000);
    ref.stop();
    expect(got).toEqual([]);
    const stalled = follow();
    stalled.ref.audio([]);
    stalled.el.paused = false; // says it plays, but the position stands still
    Object.defineProperty(stalled.el, 'currentTime', { value: 0.5 });
    await vi.advanceTimersByTimeAsync(2_000);
    stalled.ref.stop();
    expect(stalled.got).toEqual([]);
  });

  it('catches up when the clip is only whole at the end, and lives with one it cannot decode', async () => {
    const { got, el, ref } = follow();
    el.play();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(got).toEqual([]);
    ref.stop();
    ref.audio([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(got.length).toBeGreaterThan(85);
    expect(new Set(got.map(late))).toEqual(new Set([0]));
    const bad = follow(async () => null);
    bad.ref.audio([]);
    bad.el.play();
    await vi.advanceTimersByTimeAsync(3_000);
    bad.ref.stop();
    expect(bad.got).toEqual([]);
  });
});
