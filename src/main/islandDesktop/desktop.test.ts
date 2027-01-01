/** The switch, the screen and the rest of the island on the desktop (T904), with a pretended host process. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopRest, IslandDesktopStatus } from '../../shared/islandDesktop';
import { PRIMARY_PREF, type DisplaySnapshot } from '../../shared/seilinkDisplay';
import { IslandDesktop, REST_TICK_MS, TOWN_TICK_MS, type DeskSession, type DesktopWorld } from './desktop';
import type { SessionEvents } from './session';
import type { DesktopSettings } from './settings';

const screenAt = (id: number, x = 0): DisplaySnapshot => ({ id, label: `S${id}`, bounds: { x, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: id === 1 });
class Fake implements DeskSession {
  openedAt = Date.now();
  attached = false;
  restarts = 0;
  shownMs = 120_000;
  facts = {};
  health = { sessionProps: () => ({}) };
  closed = false;
  held: boolean | null = null;
  fps = 0;
  towns: unknown[] = [];
  open = vi.fn(async () => {});
  constructor(
    readonly display: number,
    readonly ev: SessionEvents,
  ) {}
  async close(): Promise<void> { this.closed = true; }
  setTown(t: unknown): void { this.towns.push(t); }
  setFps(n: number): void { this.fps = n; }
  setHeld(b: boolean): void { this.held = b; }
  suspend(): void {}
  resume(): void {}
  /** The host says that it is on the desktop. */
  up(): void { this.attached = true; this.ev.attached('fake', 300); }
}

let saved: DesktopSettings, hosts: Fake[], at: { supported: boolean; home: boolean; switching: boolean; notices: boolean; rest: DesktopRest | null; battery: boolean; displays: DisplaySnapshot[]; room: number | null; breaks: boolean };
let events: [string, Record<string, unknown>][], watched: boolean[], tray: boolean, gone: number, told: number, last: IslandDesktopStatus | null;
const live = (): Fake[] => hosts.filter((h) => !h.closed);

function make(): IslandDesktop {
  const w: DesktopWorld = {
    supported: () => at.supported,
    home: async () => at.home && !at.switching,
    switching: () => at.switching,
    watch: async (on) => void watched.push(on),
    town: async () => ({ party: [], look: null, looks: {}, doing: {}, snapshot: null, playerAt: null, growth: null }),
    rest: () => at.rest,
    power: () => ({ battery: at.battery, idleSeconds: 0 }),
    displays: () => at.displays,
    room: () => at.room,
    read: () => saved,
    write: (s) => void (saved = s),
    session: (display, ev) => {
      const h = new Fake(display, ev);
      if (at.breaks) h.open = vi.fn(async () => { throw new Error('no'); });
      hosts.push(h);
      return h;
    },
    changed: (s) => void (last = s),
    tray: (on) => void (tray = on),
    gone: () => void gone++,
    notice: () => at.notices && !!++told,
    report: (e, p) => void events.push([e, p]),
  };
  return new IslandDesktop(w);
}
const reported = (e: string): Record<string, unknown>[] => events.filter(([n]) => n === e).map(([, p]) => p);

beforeEach(() => {
  vi.useFakeTimers();
  saved = { on: false, display: PRIMARY_PREF, season: null, told: false };
  hosts = []; events = []; watched = []; tray = false; gone = 0; told = 0; last = null;
  at = { supported: true, home: true, switching: false, notices: true, rest: null, battery: false, displays: [screenAt(1), screenAt(2, 1920)], room: null, breaks: false };
});
afterEach(() => {
  vi.useRealTimers();
  // Analytics gets codes and counts, never text.
  for (const [e, p] of events) for (const [k, v] of Object.entries(p)) if (typeof v === 'string') expect(v, `${e}.${k}`).toMatch(/^[a-z][a-z0-9_]*$/);
});

describe('the switch', () => {
  it('shows nothing until it is switched on, then the island, the tray and the town that goes on', async () => {
    const d = make();
    await d.sync();
    expect(hosts).toHaveLength(0);
    expect(tray).toBe(false);
    await d.set({ on: true, via: 'settings' });
    expect(live().map((h) => h.display)).toEqual([1]);
    expect(d.status().state).toBe('starting');
    hosts[0].up();
    expect(last).toMatchObject({ on: true, state: 'on' });
    expect({ tray, watched }).toEqual({ tray: true, watched: [true] });
    expect(hosts[0].towns.length).toBeGreaterThan(0);
    expect(reported('island_desktop_changed')).toEqual([{ to: 'on', via: 'settings', displays: 2 }]);
    expect(reported('island_desktop_started')[0]).toMatchObject({ restored: false, layout: 'fake' });
  });
  it('takes it away, tells how long it was seen, and lets Sei go', async () => {
    const d = make();
    await d.set({ on: true });
    hosts[0].up();
    await d.set({ on: false, via: 'tray' });
    expect(live()).toHaveLength(0);
    expect({ tray, watched, gone }).toEqual({ tray: false, watched: [true, false], gone: 1 });
    expect(reported('island_desktop_ended')[0]).toMatchObject({ reason: 'user_stop', minutes_shown: 2, attached: true });
  });
  it('comes back after a restart', async () => {
    saved = { ...saved, on: true };
    const d = make();
    await d.sync();
    hosts[0].up();
    expect(reported('island_desktop_started')[0]).toMatchObject({ restored: true });
  });
  it('is kept but shows nothing with the classic home, and follows the home', async () => {
    const d = make();
    await d.set({ on: true });
    at.home = false;
    await vi.advanceTimersByTimeAsync(TOWN_TICK_MS);
    expect(live()).toHaveLength(0);
    expect(d.status()).toMatchObject({ on: true, state: 'off' });
    expect(reported('island_desktop_ended')[0].reason).toBe('classic');
    at.home = true;
    await vi.advanceTimersByTimeAsync(TOWN_TICK_MS);
    expect(live()).toHaveLength(1);
  });
  it('cannot be switched on where there is no place behind the windows', async () => {
    at.supported = false;
    const d = make();
    expect(await d.set({ on: true })).toMatchObject({ supported: false, on: false, state: 'off', displays: null });
    expect(hosts).toHaveLength(0);
  });
  it('goes at once when another account signs in', async () => {
    const d = make();
    await d.set({ on: true });
    at.home = false;
    await d.scopeEnds();
    expect(live()).toHaveLength(0);
    expect(reported('island_desktop_ended')[0].reason).toBe('account_switch');
  });
  it('is never there twice, however often it is asked for', async () => {
    const d = make();
    await Promise.all([d.set({ on: true }), d.sync(), d.sync(), d.set({ on: true })]);
    expect(hosts).toHaveLength(1);
  });
});

describe('with no window left', () => {
  const shown = async (): Promise<IslandDesktop> => {
    const d = make();
    await d.set({ on: true });
    hosts[0].up();
    return d;
  };
  it('lets Sei go when the session ended and nobody is signed in any more', async () => {
    const d = await shown();
    // As host.ts does it: the switch begins, and settles once they are out.
    at.switching = true;
    await d.scopeEnds();
    await vi.advanceTimersByTimeAsync(TOWN_TICK_MS);
    expect({ gone, tray, live: live().length }).toEqual({ gone: 0, tray: true, live: 0 });
    at.switching = false;
    at.home = false;
    await d.sync();
    expect({ gone, tray, state: d.status().state }).toEqual({ gone: 1, tray: false, state: 'off' });
    await vi.advanceTimersByTimeAsync(2 * TOWN_TICK_MS);
    expect(gone).toBe(1);
  });
  it('lets Sei go when the profile has the classic home', async () => {
    await shown();
    at.home = false;
    await vi.advanceTimersByTimeAsync(TOWN_TICK_MS);
    expect({ gone, tray, live: live().length }).toEqual({ gone: 1, tray: false, live: 0 });
  });
  it('keeps Sei when the next account has the island too', async () => {
    const d = await shown();
    at.switching = true;
    await d.scopeEnds();
    await d.sync();
    at.switching = false;
    await d.sync();
    expect({ gone, tray, live: live().length }).toEqual({ gone: 0, tray: true, live: 1 });
  });
  it('waits for the sign-in when it is switched off meanwhile', async () => {
    const d = await shown();
    at.switching = true;
    await d.scopeEnds();
    await d.set({ on: false });
    expect({ gone, tray }).toEqual({ gone: 0, tray: false });
    at.switching = false;
    await d.sync();
    expect(gone).toBe(1);
  });
  it('never was there: nothing to let go', async () => {
    saved = { ...saved, on: true };
    at.home = false;
    await make().sync();
    expect(gone).toBe(0);
  });
  it('tells once, ever, that Sei goes on', async () => {
    const d = await shown();
    at.notices = false;
    d.windowClosed();
    expect([told, saved.told]).toEqual([0, false]);
    at.notices = true;
    d.windowClosed();
    d.windowClosed();
    expect([told, saved.told]).toEqual([1, true]);
    expect(reported('island_desktop_notice')).toEqual([{ state: 'on' }]);
    await d.set({ on: false });
    expect(saved).toMatchObject({ on: false, told: true });
    const next = make();
    await next.set({ on: true });
    next.windowClosed();
    expect(told).toBe(1);
  });
  it('tells nothing while the island is off', async () => {
    const d = make();
    await d.sync();
    d.windowClosed();
    expect(told).toBe(0);
  });
  it('starts nothing once Sei quits', async () => {
    saved = { ...saved, on: true };
    const d = make();
    const settling = d.sync();
    await Promise.resolve();
    d.quit();
    await settling;
    expect(hosts).toHaveLength(0);
  });
});

describe('rest', () => {
  it('draws nothing during a game or a shared screen, and goes on after it', async () => {
    const d = make();
    await d.set({ on: true });
    expect(hosts[0]).toMatchObject({ held: false, fps: 30 });
    for (const why of ['game', 'backseat'] as const) {
      at.rest = why;
      await vi.advanceTimersByTimeAsync(REST_TICK_MS);
      expect(hosts[0].held).toBe(true);
      at.rest = null;
      await vi.advanceTimersByTimeAsync(REST_TICK_MS);
      expect(hosts[0].held).toBe(false);
    }
    expect(hosts).toHaveLength(1);
  });
  it('takes few pictures on battery', async () => {
    const d = make();
    await d.set({ on: true });
    at.battery = true;
    await vi.advanceTimersByTimeAsync(REST_TICK_MS);
    expect(hosts[0].fps).toBe(10);
  });
});

describe('the screen', () => {
  it('is the chosen one, and the main one while that is unplugged', async () => {
    const d = make();
    await d.set({ on: true });
    await d.set({ display: 'display:2' });
    expect(live().map((h) => h.display)).toEqual([2]);
    at.displays = [screenAt(1)];
    await d.sync();
    expect(live().map((h) => h.display)).toEqual([1]);
    at.displays = [screenAt(1), screenAt(2, 1920)];
    await d.sync();
    expect(live().map((h) => h.display)).toEqual([2]);
  });
  it('is another one while a companion is there, and waits when there is none', async () => {
    const d = make();
    await d.set({ on: true });
    at.room = 1;
    await d.sync();
    expect(live().map((h) => h.display)).toEqual([2]);
    expect(d.status().moved).toBe(true);
    at.displays = [screenAt(1)];
    await d.sync();
    expect(live()).toHaveLength(0);
    expect(d.status().state).toBe('waiting');
    // Still to be switched off without the window.
    expect(tray).toBe(true);
    at.room = null;
    await d.sync();
    expect(live().map((h) => h.display)).toEqual([1]);
    expect(d.status()).toMatchObject({ moved: false });
  });
});

describe('when it does not work', () => {
  it('says so, does not try again by itself, and does with the switch', async () => {
    const d = make();
    await d.set({ on: true });
    hosts[0].ev.failed('attach_failed', true);
    hosts[0].ev.over('attach_failed');
    await vi.advanceTimersByTimeAsync(TOWN_TICK_MS * 3);
    expect(hosts).toHaveLength(1);
    expect(d.status()).toMatchObject({ on: true, state: 'failed', failure: 'attach_failed' });
    expect({ tray, gone }).toEqual({ tray: false, gone: 1 });
    expect(reported('island_desktop_failed')[0]).toMatchObject({ failure_class: 'attach_failed' });
    expect(reported('island_desktop_ended')[0]).toMatchObject({ reason: 'failed', failure_class: 'attach_failed' });
    await d.set({ on: false });
    await d.set({ on: true });
    expect(live()).toHaveLength(1);
    expect(d.status().failure).toBeUndefined();
  });
  it('tells of a process that cannot be started', async () => {
    at.breaks = true;
    const d = make();
    await d.set({ on: true });
    expect(d.status()).toMatchObject({ state: 'failed', failure: 'spawn_failed' });
    expect(watched).toEqual([true, false]);
  });
});
