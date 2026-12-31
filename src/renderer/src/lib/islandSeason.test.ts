/** Snow or green (T904): by the month until the player chose, and what they chose stays. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepSeason, readSeason, seasonAt } from './islandSeason';

afterEach(() => vi.unstubAllGlobals());

describe('the season of the island', () => {
  it('is winter from December to February', () => {
    const winter = Array.from({ length: 12 }, (_, m) => m).filter((m) => seasonAt(null, new Date(2027, m, 15)) === 'winter');
    expect(winter).toEqual([0, 1, 11]);
  });
  it('is what the player chose at any time of the year', () => {
    expect([seasonAt('green', new Date(2027, 0, 1)), seasonAt('winter', new Date(2027, 6, 1))]).toEqual(['green', 'winter']);
  });
  it('is kept, and an unknown word counts as no choice', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) } });
    expect(readSeason()).toBeNull();
    keepSeason('green');
    expect(readSeason()).toBe('green');
    kept.set([...kept.keys()][0], 'autumn');
    expect(readSeason()).toBeNull();
  });
  it('works where nothing can be kept', () => {
    vi.stubGlobal('window', {});
    keepSeason('winter');
    expect(readSeason()).toBeNull();
  });
});
