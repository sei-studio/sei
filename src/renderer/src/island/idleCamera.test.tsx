/**
 * The idle camera in the app (T845): what keeps it off, what it does to the controls, and that a hidden window and reduced
 * motion are left in peace. When it starts and what a touch does is in scene/idle/watch.test.ts.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type Page } from '../lib/miniDom.testutil';

const seen = vi.hoisted(() => ({ idle: [] as unknown[], still: [] as boolean[], note: null as null | ((n: string) => void), moves: true, watch: null as null | { isOff: boolean; o: { start(): void; stop(): void; busy(): boolean; after?: number }; away: 0 | 1 | 2 }, shown: null as null | ((v: boolean) => void) }));
vi.mock('./scene/idle/watch', () => ({
  IdleWatch: class {
    isOff = true;
    away = 0 as 0 | 1 | 2;
    constructor(_: unknown, readonly o: { start(): void; stop(): void; busy(): boolean }) { seen.watch = this; }
    off(b: boolean): void { this.isOff = b; }
    quiet(): 0 | 1 | 2 { return this.away; }
    ended(): void { this.o.stop(); }
    dispose(): void {}
  },
}));
vi.mock('./sceneFactory', () => ({
  createIslandScene: async () => {
    const none = (): void => {};
    return {
      setPeople: none, where: () => null, placeAt: () => null, gesture: none, iconOf: () => null, stride: none, turn: none, setView: none, focus: none, setTime: none, setWinter: none, setPaused: none, dispose: none, setReducedMotion: (b: boolean) => { seen.still.push(b); },
      setGrowth: async () => {}, firstPicture: async () => {}, walk: async () => 'arrived', view: () => 'diagonal', screenPos: () => ({ x: 640, y: 300 }), buildingRects: () => [], on: () => none,
      setIdle: (o: unknown) => { seen.idle.push(o); return seen.moves; },
    };
  },
}));
vi.mock('./growth/useGrowth', async (real) => ({ ...(await real<object>()), useGrowth: (o: { say(n: string): void }) => { seen.note = o.say; } }));
vi.mock('../components/UpdateRailButton', () => ({ UpdateRailButton: () => null }));
vi.mock('../components/PixelPortrait', () => ({ PixelPortrait: () => null }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let page: Page;
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_SEI_ISLAND', '1');
  Object.assign(seen, { idle: [], still: [], moves: true, watch: null, shown: null });
  page = await openPage(vi.stubGlobal, {
    track: vi.fn(), town: undefined, islandAccount: undefined, quests: undefined, charsListMerged: async () => ({ characters: [] }), getConfig: async () => ({ has_been_welcomed: true }), saveConfig: async () => {},
    onWindowShownChanged: (f: (v: boolean) => void) => { seen.shown = f; return () => {}; },
  });
});
afterEach(async () => {
  await page.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function open() {
  const ui = (await import('../lib/stores/useUiStore')).useUiStore, island = (await import('../lib/stores/useIslandStore')).useIslandStore, data = (await import('../lib/stores/useDataStore')).useDataStore;
  const voice = (await import('../lib/stores/useVoiceStore')).useVoiceStore, auth = (await import('../lib/stores/useAuthStore')).useAuthStore, share = (await import('../lib/stores/useBackseatStore')).useBackseatStore;
  const { default: IslandRoot } = await import('./IslandRoot');
  auth.setState({ state: { kind: 'signed_in', user: { id: 'me' } } } as never);
  data.setState({ characters: [{ id: 'a', name: 'Ann', owner: 'me', is_default: false, created: '2026-01-01' }] } as never);
  island.setState({ homeView: 'island' });
  ui.setState({ view: { kind: 'home' }, homeTab: 'home' });
  await page.mount(<IslandRoot><input data-form="true" /></IslandRoot>);
  return { ui, island, data, voice, share };
}
const off = (): boolean => seen.watch!.isOff;

describe('what keeps it off', () => {
  it('nothing on the bare town', async () => {
    await open();
    expect(off()).toBe(false);
    expect(seen.watch!.o.after).toBeUndefined();
    expect(seen.watch!.o.busy()).toBe(false);
  });
  it('a panel, a box, a dialog, a call, a game, a share, a hidden window; and it may start again after each', async () => {
    const s = await open();
    const each: [string, () => void, () => void][] = [
      ['panel', () => s.ui.getState().navigate({ kind: 'settings' }), () => s.ui.getState().navigate({ kind: 'home' })],
      ['box', () => s.island.getState().setBox({ kind: 'workshop' }), () => s.island.getState().setBox(null)],
      ['quick chat', () => s.island.getState().setBox({ kind: 'quick-chat', characterId: 'a' }), () => s.island.getState().setBox(null)],
      ['dialog', () => s.ui.setState({ modal: { kind: 'x' } } as never), () => s.ui.setState({ modal: null })],
      ['ringing', () => s.voice.setState({ status: 'connecting', participants: ['a'] } as never), () => s.voice.setState({ status: 'idle', participants: [] } as never)],
      ['call', () => s.voice.setState({ status: 'live', participants: ['a'] } as never), () => s.voice.setState({ status: 'idle', participants: [] } as never)],
      ['game', () => s.data.setState({ summons: { a: { kind: 'online' } } } as never), () => s.data.setState({ summons: {} } as never)],
      ['share', () => s.share.setState({ sharingFor: 'a' } as never), () => s.share.setState({ sharingFor: null } as never)],
      ['hidden window', () => seen.shown!(false), () => seen.shown!(true)],
    ];
    for (const [name, on, end] of each) {
      await page.act(on);
      expect(off(), name).toBe(true);
      await page.act(end);
      expect(off(), `after ${name}`).toBe(false);
    }
  });
  it('a text field with the caret in it, and anything that opened by itself', async () => {
    await open();
    const el = page.document.createElement('div');
    el.setAttribute('role', 'dialog');
    page.document.body.appendChild(el);
    expect(seen.watch!.o.busy()).toBe(true);
    page.document.body.removeChild(el);
    expect(seen.watch!.o.busy()).toBe(false);
    const field = page.document.createElement('textarea');
    page.document.body.appendChild(field);
    field.focus();
    expect(seen.watch!.o.busy()).toBe(true);
  });
});

describe('the controls', () => {
  it.each([['with', true], ['without', false]])('are gone while it runs and back after it, %s camera moves', async (_, moves) => {
    seen.moves = moves as boolean; // reduced motion: the scene says no
    await open();
    const stage = page.find('[data-island-paused]')!, was = stage.getAttribute('class');
    await page.act(() => seen.watch!.o.start());
    expect(stage.getAttribute('class')).not.toBe(was);
    const o = seen.idle[0] as { seconds?: number; quiet(): number };
    expect(seen.idle).toHaveLength(1);
    expect(o.seconds).toBeUndefined();
    for (const q of [0, 1, 2] as const) { seen.watch!.away = q; expect(o.quiet()).toBe(q); } // the scene hears whether the player is in another app
    await page.act(() => seen.watch!.o.stop());
    expect(stage.getAttribute('class')).toBe(was);
    expect(seen.idle).toEqual([o, null]);
  });
});

describe('back in the town', () => {
  it('the camera ended by itself (a new size, lost graphics): the controls are back', async () => {
    await open();
    const stage = page.find('[data-island-paused]')!, was = stage.getAttribute('class');
    await page.act(() => seen.watch!.o.start());
    expect(stage.getAttribute('class')).not.toBe(was);
    await page.act(() => (seen.idle[0] as { ended(): void }).ended());
    expect(stage.getAttribute('class')).toBe(was);
  });
  it('notes that came meanwhile are shown then, one after the other', async () => {
    await open();
    // Only the clock of a note: the page itself needs real timers.
    const later: (() => void)[] = [], real = window.setTimeout;
    const w = window as unknown as { setTimeout: unknown };
    w.setTimeout = (f: () => void, ms?: number) => (ms === 5000 ? later.push(f) : real(f, ms));
    const text = (): string | undefined => page.find('[role="status"]')?.textContent;
    const pass = (): Promise<void> => page.act(() => later.splice(0).forEach((f) => f()));
    await page.act(() => seen.watch!.o.start());
    await page.act(() => seen.note!('One'));
    await page.act(() => seen.note!('Two'));
    expect([text(), later.length]).toEqual([undefined, 0]);
    await page.act(() => seen.watch!.o.stop());
    expect(text()).toBe('One');
    await pass();
    expect(text()).toBe('Two');
    await pass();
    expect(text()).toBeUndefined();
    // With the player here the newest one is shown at once.
    await page.act(() => seen.note!('Three'));
    await page.act(() => seen.note!('Four'));
    expect(text()).toBe('Four');
  });
  it('reduced motion switched on or off while the town is open reaches the scene', async () => {
    let change = (): void => {};
    const mq = { matches: false, addEventListener: (_: string, f: () => void) => { change = f; }, removeEventListener() {} };
    (window as unknown as { matchMedia: unknown }).matchMedia = () => mq;
    await open();
    seen.still.length = 0;
    mq.matches = true; change();
    mq.matches = false; change();
    expect(seen.still).toEqual([true, false]);
  });
});
