import { describe, expect, it } from 'vitest';
import { DESKTOP_AWAY_S, DESKTOP_CALM_FPS, DESKTOP_FPS, desktopFps, paceFor, placeIsland, restFor } from './islandDesktop';

describe('when the island rests (T904)', () => {
  it('during a game and while the screen is shared', () => {
    expect(restFor({ backseat: false, game: false })).toBeNull();
    expect(restFor({ backseat: false, game: true })).toBe('game');
    expect(restFor({ backseat: true, game: false })).toBe('backseat');
  });
  it('is calm on battery and when nobody is at the computer', () => {
    expect(desktopFps({ battery: false, idleSeconds: 0 })).toBe(DESKTOP_FPS);
    expect(desktopFps({ battery: true, idleSeconds: 0 })).toBe(DESKTOP_CALM_FPS);
    expect(desktopFps({ battery: false, idleSeconds: DESKTOP_AWAY_S })).toBe(DESKTOP_CALM_FPS);
    expect(desktopFps({ battery: false, idleSeconds: DESKTOP_AWAY_S - 1 })).toBe(DESKTOP_FPS);
  });
});

describe('what this computer can carry', () => {
  it('everything until something is known, and on a quick one', () => {
    expect(paceFor(30, null)).toEqual({ perSecond: 30, quiet: 0 });
    expect(paceFor(30, 4)).toEqual({ perSecond: 30, quiet: 0 });
  });
  it('no turns on a slower one, and only the wide look on a slow one', () => {
    expect(paceFor(30, 25)).toEqual({ perSecond: 20, quiet: 1 });
    expect(paceFor(30, 50)).toEqual({ perSecond: 4, quiet: 2 });
  });
  it('never works more than a fifth of the time', () => {
    for (const ms of [46, 60, 100, 250, 399, 2000, 5000]) expect(paceFor(30, ms).perSecond * ms).toBeLessThanOrEqual(200.001);
    expect(paceFor(30, 60_000).perSecond).toBe(1 / 60);
  });
  it('and no more than half of it on one that is only a little slow', () => {
    for (const ms of [5, 16, 17, 25, 30, 44]) expect(paceFor(30, ms).perSecond * ms).toBeLessThanOrEqual(500.001);
  });
  it('rests the camera on battery, however quick the computer is', () => {
    expect(paceFor(DESKTOP_CALM_FPS, 1)).toEqual({ perSecond: DESKTOP_CALM_FPS, quiet: 2 });
  });
});

describe('which screen', () => {
  const two = [
    { id: 1, primary: true },
    { id: 2, primary: false },
  ];
  it('the chosen one, or the main one when that is not connected', () => {
    expect(placeIsland(2, two, null)).toEqual({ display: 2, moved: false });
    expect(placeIsland(9, two, null)).toEqual({ display: 1, moved: false });
  });
  it('another one while a companion is there', () => {
    expect(placeIsland(1, two, 1)).toEqual({ display: 2, moved: true });
    expect(placeIsland(2, two, 2)).toEqual({ display: 1, moved: true });
    expect(placeIsland(2, two, 1)).toEqual({ display: 2, moved: false });
  });
  it('none while she has the only one', () => {
    expect(placeIsland(1, two.slice(0, 1), 1)).toEqual({ display: null, moved: false });
    expect(placeIsland(1, [], null)).toEqual({ display: null, moved: false });
  });
});
