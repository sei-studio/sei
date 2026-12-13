import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  WORLD_WAIT_FIRST_POLL_MS,
  WORLD_WAIT_MAX_POLL_MS,
  WORLD_WAIT_REFRESH_TIMEOUT_MS,
  QUICK_SESSION_MS,
  isQuickSilentEnd,
  isWorldClosedError,
  nextPollMs,
  rejoinBackoffMs,
  waitForWorld,
  worldWaitBucket,
} from './worldWait';

afterEach(() => {
  vi.useRealTimers();
});

describe('nextPollMs', () => {
  it('backs off from the first poll and caps', () => {
    let gap = WORLD_WAIT_FIRST_POLL_MS;
    const seen: number[] = [gap];
    for (let i = 0; i < 6; i++) {
      gap = nextPollMs(gap);
      seen.push(gap);
    }
    expect(seen[1]).toBeGreaterThan(seen[0]);
    expect(Math.max(...seen)).toBe(WORLD_WAIT_MAX_POLL_MS);
    expect(seen.at(-1)).toBe(WORLD_WAIT_MAX_POLL_MS);
  });
});

describe('waitForWorld', () => {
  it('resolves at once when the world is already open, without announcing', async () => {
    const onWaiting = vi.fn();
    const r = await waitForWorld({ probe: () => 'port', maxMs: 60_000, armCancel: () => {}, onWaiting });
    expect(r.kind).toBe('open');
    expect(r.kind === 'open' && r.target).toBe('port');
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it('runs one fresh read before the first probe', async () => {
    const order: string[] = [];
    let open = false;
    const r = await waitForWorld({
      probe: () => {
        order.push('probe');
        return open ? 1 : null;
      },
      refresh: async () => {
        order.push('refresh');
        open = true;
      },
      maxMs: 60_000,
      armCancel: () => {},
    });
    expect(order).toEqual(['refresh', 'probe']);
    expect(r.kind).toBe('open');
  });

  it('announces once, then joins when the world opens', async () => {
    vi.useFakeTimers();
    let target: number | null = null;
    const onWaiting = vi.fn();
    const p = waitForWorld({ probe: () => target, maxMs: 60_000, armCancel: () => {}, onWaiting });
    await vi.advanceTimersByTimeAsync(0);
    expect(onWaiting).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onWaiting).toHaveBeenCalledTimes(1);
    target = 25565;
    await vi.advanceTimersByTimeAsync(WORLD_WAIT_MAX_POLL_MS);
    const r = await p;
    expect(r).toMatchObject({ kind: 'open', target: 25565 });
  });

  it('gives up at the cap', async () => {
    vi.useFakeTimers();
    const p = waitForWorld({ probe: () => null, maxMs: 30_000, armCancel: () => {} });
    await vi.advanceTimersByTimeAsync(30_000 + WORLD_WAIT_MAX_POLL_MS);
    const r = await p;
    expect(r.kind).toBe('gave_up');
    expect(r.waitedMs).toBeGreaterThanOrEqual(30_000);
  });

  it('cancels at once and stops polling', async () => {
    vi.useFakeTimers();
    let cancel: (() => void) | null = null;
    const probe = vi.fn(() => null);
    const p = waitForWorld({ probe, maxMs: 60_000, armCancel: (c) => { cancel = c; } });
    await vi.advanceTimersByTimeAsync(5_000);
    const calls = probe.mock.calls.length;
    expect(cancel).not.toBeNull();
    cancel!();
    const r = await p;
    expect(r.kind).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(probe.mock.calls.length).toBe(calls);
  });

  it('does not let a hung refresh hold the wait', async () => {
    vi.useFakeTimers();
    const p = waitForWorld({
      probe: () => 'x',
      refresh: () => new Promise(() => {}),
      maxMs: 60_000,
      armCancel: () => {},
    });
    await vi.advanceTimersByTimeAsync(WORLD_WAIT_REFRESH_TIMEOUT_MS);
    expect((await p).kind).toBe('open');
  });

  it('reads a throwing probe or refresh as still closed', async () => {
    vi.useFakeTimers();
    let n = 0;
    const p = waitForWorld({
      probe: () => {
        n++;
        if (n < 3) throw new Error('boom');
        return 'ok';
      },
      refresh: async () => {
        throw new Error('nope');
      },
      maxMs: 60_000,
      armCancel: () => {},
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await p).kind).toBe('open');
  });
});

describe('worldWaitBucket', () => {
  it('buckets wait durations', () => {
    expect(worldWaitBucket(0)).toBe('lt_10s');
    expect(worldWaitBucket(30_000)).toBe('10s_1m');
    expect(worldWaitBucket(2 * 60_000)).toBe('1_3m');
    expect(worldWaitBucket(5 * 60_000)).toBe('3_6m');
    expect(worldWaitBucket(10 * 60_000)).toBe('6m_plus');
  });
});

describe('isWorldClosedError', () => {
  it('matches only a tagged world closure', () => {
    expect(isWorldClosedError({ error: 'LAN_NOT_OPEN', endReason: 'world_closed' })).toBe(true);
    expect(isWorldClosedError({ error: 'GAME_WORLD_NOT_OPEN', endReason: 'world_closed' })).toBe(true);
    expect(isWorldClosedError({ error: 'LAN_NOT_OPEN' })).toBe(false);
    expect(isWorldClosedError({ error: 'KICKED', endReason: 'world_closed' })).toBe(false);
  });
});

describe('rejoin backoff (261213)', () => {
  it('a quick silent end is short AND link-silent', () => {
    expect(isQuickSilentEnd({ liveMs: 12_000, linkSilent: true })).toBe(true);
    expect(isQuickSilentEnd({ liveMs: QUICK_SESSION_MS, linkSilent: true })).toBe(false);
    expect(isQuickSilentEnd({ liveMs: 12_000, linkSilent: false })).toBe(false);
  });

  it('steps 0, 5 s, 15 s, 45 s, then stops', () => {
    expect([0, 1, 2, 3].map(rejoinBackoffMs)).toEqual([0, 5_000, 15_000, 45_000]);
    expect(rejoinBackoffMs(4)).toBeNull();
  });

  it('waitForWorld waits delayMs before the first look, and a cancel during it ends the wait', async () => {
    vi.useFakeTimers();
    const probe = vi.fn(() => 'world');
    const done = waitForWorld({ probe, delayMs: 5_000, maxMs: 60_000, armCancel: () => {} });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await expect(done).resolves.toMatchObject({ kind: 'open', target: 'world' });

    let cancel: () => void = () => {};
    const probe2 = vi.fn(() => 'world');
    const cancelled = waitForWorld({ probe: probe2, delayMs: 5_000, maxMs: 60_000, armCancel: (c) => { cancel = c; } });
    await vi.advanceTimersByTimeAsync(1_000);
    cancel();
    await expect(cancelled).resolves.toMatchObject({ kind: 'cancelled' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe2).not.toHaveBeenCalled();
  });

  it('armSkipDelay ends the delay at once (the player pressed Play)', async () => {
    vi.useFakeTimers();
    let skip: () => void = () => {};
    const probe = vi.fn(() => 'world');
    const done = waitForWorld({ probe, delayMs: 45_000, maxMs: 60_000, armCancel: () => {}, armSkipDelay: (s) => { skip = s; } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(probe).not.toHaveBeenCalled();
    skip();
    await vi.advanceTimersByTimeAsync(10);
    await expect(done).resolves.toMatchObject({ kind: 'open' });
    skip(); // a second skip is harmless
  });
});
