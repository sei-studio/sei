import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { deferUntilRendererReady, startAfterPreread, UPDATER_BACKEND_FALLBACK_MS, UPDATER_BACKEND_SETTLE_MS } from './updaterDefer';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('deferUntilRendererReady (T614)', () => {
  it('runs nothing synchronously', () => {
    const run = vi.fn();
    deferUntilRendererReady(run);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the settle time after the renderer is ready, once', () => {
    const run = vi.fn();
    const d = deferUntilRendererReady(run);
    vi.advanceTimersByTime(1_000);
    d.rendererReady();
    vi.advanceTimersByTime(UPDATER_BACKEND_SETTLE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    d.rendererReady(); // a second ping (renderer reload) does not restart or double it
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('renderer_ready');
    vi.advanceTimersByTime(UPDATER_BACKEND_FALLBACK_MS * 2);
    d.rendererReady();
    vi.advanceTimersByTime(UPDATER_BACKEND_SETTLE_MS * 2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('falls back when the renderer never reports ready', () => {
    const run = vi.fn();
    deferUntilRendererReady(run);
    vi.advanceTimersByTime(UPDATER_BACKEND_FALLBACK_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledWith('fallback');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a ready ping close to the fallback runs it once', () => {
    const run = vi.fn();
    const d = deferUntilRendererReady(run, { settleMs: 3_000, fallbackMs: 10_000 });
    vi.advanceTimersByTime(9_000);
    d.rendererReady();
    vi.advanceTimersByTime(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('fallback');
  });
});

describe('startAfterPreread (T870)', () => {
  const flush = () => vi.advanceTimersByTimeAsync(0);
  function setup() {
    const app = new EventEmitter();
    let settle!: (how?: 'fail') => void;
    const preread = vi.fn(
      (_quit: AbortSignal) =>
        new Promise<void>((res, rej) => {
          settle = (how) => (how ? rej(new Error('x')) : res());
        }),
    );
    const start = vi.fn();
    return { app, preread, start, settle: (how?: 'fail') => settle(how) };
  }

  it('starts at once when there is nothing to read', () => {
    const { app, start } = setup();
    startAfterPreread(app, () => null, start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(app.listenerCount('before-quit')).toBe(0);
  });

  it.each([undefined, 'fail'] as const)('starts once after the read (%s), and keeps no listener', async (how) => {
    const { app, preread, start, settle } = setup();
    startAfterPreread(app, preread, start);
    await flush();
    expect(start).not.toHaveBeenCalled();
    settle(how);
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(app.listenerCount('before-quit')).toBe(0);
    app.emit('before-quit');
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('a quit during the read ends it and starts nothing', async () => {
    const { app, preread, start, settle } = setup();
    startAfterPreread(app, preread, start);
    app.emit('before-quit');
    expect(preread.mock.calls[0][0].aborted).toBe(true);
    settle();
    await flush();
    expect(start).not.toHaveBeenCalled();
    expect(app.listenerCount('before-quit')).toBe(0);
  });
});
