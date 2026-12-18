/** The switch dwell (260806): fire once, dwellMs after the LAST change. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSwitchDwell, FAST_SWITCH_DWELL_MS, isBigChange, switchDwellFor, switchWorthWaiting } from './switchDwell';

describe('createSwitchDwell', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires once, dwellMs after a single change', () => {
    const fired: number[] = [];
    const d = createSwitchDwell({ dwellMs: 6000, onFire: (ms) => fired.push(ms) });
    d.change();
    expect(d.pending()).toBe(true);
    vi.advanceTimersByTime(5999);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([6000]);
    expect(d.pending()).toBe(false);
  });

  it('a change inside the window restarts the clock (a fast scroll never fires)', () => {
    const fired: number[] = [];
    const d = createSwitchDwell({ dwellMs: 6000, onFire: (ms) => fired.push(ms) });
    // Swipe, swipe, swipe: 3 s apart, each restarting the dwell.
    d.change();
    vi.advanceTimersByTime(3000);
    d.change();
    vi.advanceTimersByTime(3000);
    d.change();
    // 6 s after the FIRST change: nothing, the clock restarted twice.
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(6000);
    expect(fired).toEqual([6000]);
  });

  it('cancel drops the pending fire and the next change re-arms', () => {
    const fired: number[] = [];
    const d = createSwitchDwell({ dwellMs: 6000, onFire: (ms) => fired.push(ms) });
    d.change();
    d.cancel();
    expect(d.pending()).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(fired).toEqual([]);
    d.change();
    vi.advanceTimersByTime(6000);
    expect(fired).toEqual([6000]);
  });

  it('fires again for a later, separate change', () => {
    const fired: number[] = [];
    const d = createSwitchDwell({ dwellMs: 6000, onFire: (ms) => fired.push(ms) });
    d.change();
    vi.advanceTimersByTime(6000);
    d.change();
    vi.advanceTimersByTime(6000);
    expect(fired).toEqual([6000, 6000]);
  });
});

describe('switchDwellFor (261213, QA R6)', () => {
  it('a hard cut after a calm stretch gets the short dwell', () => {
    expect(switchDwellFor(0.6, 0.18, 60_000, 6_000)).toEqual({ dwellMs: FAST_SWITCH_DWELL_MS, fast: true });
  });
  it('a change near the bar, or one in a run of cuts, keeps the full dwell', () => {
    expect(switchDwellFor(0.3, 0.18, 60_000, 6_000).fast).toBe(false);
    expect(switchDwellFor(0.6, 0.35, 60_000, 6_000).fast).toBe(false);
    expect(switchDwellFor(0.6, 0.18, 4_000, 6_000).fast).toBe(false);
    expect(switchDwellFor(null, null, 60_000, 6_000)).toEqual({ dwellMs: 6_000, fast: false });
  });
});

describe('isBigChange (261213c, QA3 R3)', () => {
  it('a change out of a calm stretch is news, whatever its size', () => {
    expect(isBigChange(0.22, 0.15, 22_000)).toBe(true); // full time after a quiet spell of play
    expect(isBigChange(0.22, 0.15, 4_000)).toBe(false); // the next clip in a scrolled feed
  });
  it('so is a change as big as a hard cut, however soon', () => {
    expect(isBigChange(0.6, 0.2, 3_000)).toBe(true);
    expect(isBigChange(0.5, 0.3, 3_000)).toBe(false); // under twice the bar
  });
  it('needs a colour reading', () => {
    expect(isBigChange(null, 0.2, 60_000)).toBe(false); // a label change
  });
});

describe('switchWorthWaiting (261217, T707)', () => {
  const NEWS = 16_000;
  it('waits for the gap while the change will still be news when it opens', () => {
    expect(switchWorthWaiting(6_000, 2_000, NEWS)).toBe(true);
    expect(switchWorthWaiting(6_000, 9_000, NEWS)).toBe(true);
  });
  it('drops a switch that would be voiced past the news window (quiet backoff, long gap)', () => {
    // Her last line 2 s before the change, gap 8 s + 20 s of quiet backoff:
    // the look would have gone out 26 s after the change.
    expect(switchWorthWaiting(6_000, 20_250, NEWS)).toBe(false);
    expect(switchWorthWaiting(6_000, 10_000, NEWS)).toBe(false);
    expect(switchWorthWaiting(16_000, 0, NEWS)).toBe(false);
  });
});
