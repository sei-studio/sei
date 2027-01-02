import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollFor } from './pollFor';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('pollFor', () => {
  it('asks every ten seconds and ends by itself after three minutes', () => {
    const ask = vi.fn();
    pollFor(ask);
    vi.advanceTimersByTime(30_000);
    expect(ask).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60 * 60_000);
    expect(ask).toHaveBeenCalledTimes(18);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the stop ends it at once', () => {
    const ask = vi.fn();
    pollFor(ask)();
    vi.advanceTimersByTime(60_000);
    expect(ask).not.toHaveBeenCalled();
  });
});
