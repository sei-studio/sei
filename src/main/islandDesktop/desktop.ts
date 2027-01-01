/**
 * The island on the desktop (T904), main process: whether it is there, on
 * which screen, when it rests, and what it shows. host.ts connects it to the
 * running app, session.ts runs the process that draws it.
 *
 * It reads the town and never changes it: what the page shows is what the main
 * process says, and nothing comes back. No model is asked for anything here.
 */
import {
  desktopFps,
  placeIsland,
  type DesktopRest,
  type IslandDesktopChange,
  type IslandDesktopState,
  type IslandDesktopStatus,
  type IslandDesktopTown,
} from '../../shared/islandDesktop';
import type { SeilinkHostFailure } from '../../shared/seilinkHost';
import { displayChoices, prefForKey, resolveRoomDisplay, type DisplaySnapshot } from '../../shared/seilinkDisplay';
import type { SessionEvents } from './session';
import type { DesktopSettings } from './settings';

export const REST_TICK_MS = 2000;
export const TOWN_TICK_MS = 15_000;

/** What desktop.ts needs of a session (session.ts). */
export interface DeskSession {
  readonly display: number;
  readonly openedAt: number;
  attached: boolean;
  restarts: number;
  shownMs: number;
  facts: Record<string, unknown>;
  health: { sessionProps(now: number): Record<string, unknown> };
  open(): Promise<void>;
  close(wait?: boolean): Promise<void>;
  setTown(t: IslandDesktopTown): void;
  setFps(fps: number): void;
  setHeld(held: boolean): void;
  suspend(): void;
  resume(why: string): void;
}

export interface DesktopWorld {
  supported(): boolean;
  /** The island is the home of whoever is signed in, and nobody is signing in or out. */
  home(): Promise<boolean>;
  /** Somebody is signing in or out: who is on the island next is not known yet. */
  switching(): boolean;
  /** The main process keeps the town going while it is on the desktop. */
  watch(on: boolean): Promise<void>;
  town(): Promise<Omit<IslandDesktopTown, 'season'> | null>;
  rest(): DesktopRest | null;
  power(): { battery: boolean; idleSeconds: number };
  displays(): DisplaySnapshot[];
  /** The screen a companion's room has now (WorldLink). */
  room(): number | null;
  read(): DesktopSettings;
  write(s: DesktopSettings): void;
  session(display: number, ev: SessionEvents): DeskSession;
  changed(s: IslandDesktopStatus): void;
  /** Shows or removes the small picture beside the clock. */
  tray(on: boolean): void;
  /** It is gone for good: with no window left, Sei may have nothing to stay for. */
  gone(): void;
  /** Tells the player that Sei goes on without a window. False where the system has no notices. */
  notice(): boolean;
  report(event: string, props: Record<string, unknown>): void;
}

type EndReason = 'user_stop' | 'app_quit' | 'classic' | 'account_switch' | 'moved' | 'room' | 'failed';

export class IslandDesktop {
  private s: DesktopSettings;
  private session: DeskSession | null = null;
  private state: IslandDesktopState = 'off';
  private failure: SeilinkHostFailure | undefined;
  private moved = false;
  private told = '';
  private line: Promise<unknown> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  private asking = false;
  private again = false;
  private quitting = false;
  /** It was there, and nobody was told yet that it is gone. */
  private there = false;
  /** False once the player changed something: what opens then was not simply brought back. */
  private restored = true;

  constructor(private readonly w: DesktopWorld) {
    this.s = w.read();
  }

  status(): IslandDesktopStatus {
    const supported = this.w.supported();
    return {
      supported,
      on: this.s.on,
      state: this.state,
      ...(this.failure ? { failure: this.failure } : {}),
      displays: supported ? displayChoices(this.s.display, this.w.displays()) : null,
      moved: this.moved,
    };
  }

  async set(c: IslandDesktopChange): Promise<IslandDesktopStatus> {
    const was = this.s,
      next = { ...was };
    if (c.season) next.season = c.season;
    const pref = c.display === undefined ? null : prefForKey(c.display, this.w.displays());
    if (pref) next.display = pref;
    if (c.on !== undefined && this.w.supported()) next.on = c.on;
    this.s = next;
    if (JSON.stringify(next) !== JSON.stringify(was)) this.w.write(next);
    if (next.on !== was.on) this.w.report('island_desktop_changed', { to: next.on ? 'on' : 'off', via: c.via ?? 'settings', displays: this.w.displays().length });
    if (pref && JSON.stringify(pref) !== JSON.stringify(was.display)) this.w.report('island_desktop_display', { primary: pref.kind === 'primary', displays: this.w.displays().length, on: next.on });
    // Switched on once more: what failed gets another try.
    if (c.on) this.failure = undefined;
    if (c.on !== undefined || pref) this.restored = false;
    await this.sync();
    if (c.season) void this.show();
    return this.status();
  }

  /** Makes the desktop what it should be now. Cheap when it is that already. */
  sync(): Promise<void> {
    const p = this.line.then(() => this.settle());
    this.line = p.catch((err) => console.warn(`[island-desktop] ${(err as Error).message}`));
    return this.line as Promise<void>;
  }

  /** Somebody else signs in: these companions go at once. */
  async scopeEnds(): Promise<void> {
    await (this.line = this.line.then(() => this.end('account_switch')));
    this.say();
  }

  /** The last window was closed while Sei goes on for the island. Told once, ever. */
  windowClosed(): void {
    if (!this.there || this.s.told || !this.w.notice()) return;
    this.s = { ...this.s, told: true };
    this.w.write(this.s);
    this.w.report('island_desktop_notice', { state: this.state });
  }

  suspend(): void {
    this.session?.suspend();
  }
  resume(why: string): void {
    this.session?.resume(why);
  }

  quit(): void {
    this.quitting = true;
    void this.end('app_quit');
  }

  private async settle(): Promise<void> {
    if (this.quitting) return;
    const wanted = this.s.on && this.w.supported(),
      home = wanted && (await this.w.home());
    const place = home ? this.place() : null;
    // Another settle comes when they are in. Until then Sei stays, with no window too.
    if (wanted && !home && this.w.switching()) return this.end('account_switch');
    if (!home) {
      await this.end(wanted ? 'classic' : 'user_stop');
      this.moved = false;
      this.state = 'off';
      if (!wanted) this.failure = undefined;
      // The player can come back to it without touching the switch.
      if (wanted) this.watchHome();
      else this.still();
      this.say();
      return this.leave();
    }
    this.watchHome();
    this.moved = place!.moved;
    if (place!.display === null) {
      await this.end('room');
      this.state = 'waiting';
      this.there = true;
      return this.say();
    }
    if (this.failure && !this.session) {
      this.state = 'failed';
      this.say();
      return this.leave();
    }
    if (this.session?.display === place!.display) return this.say();
    await this.end('moved');
    await this.begin(place!.display);
    this.say();
  }

  private place(): ReturnType<typeof placeIsland> {
    const all = this.w.displays();
    return placeIsland(resolveRoomDisplay(this.s.display, all)?.display.id ?? NaN, all, this.w.room());
  }

  private async begin(display: number): Promise<void> {
    const restored = this.restored;
    await this.w.watch(true);
    // Nothing may start once Sei quits: nobody would end it.
    if (this.quitting) return;
    this.there = true;
    const mine: DeskSession = this.w.session(display, {
      attached: (layout, ms) => {
        if (this.session !== mine) return;
        this.state = 'on';
        this.w.report('island_desktop_started', { layout, attach_ms: ms, restored, moved: this.moved, displays: this.w.displays().length });
        this.say();
      },
      failed: (failure_class, from_host) => this.w.report('island_desktop_failed', { failure_class, from_host, shown: mine.attached }),
      over: (f) => {
        if (this.session !== mine) return;
        this.failure = f;
        void (this.line = this.line.then(() => this.end('failed')).then(() => {
          this.state = 'failed';
          this.say();
          this.leave();
        }));
      },
    });
    this.session = mine;
    this.state = 'starting';
    this.care();
    await this.show();
    try {
      await mine.open();
    } catch (err) {
      console.warn(`[island-desktop] not started: ${(err as Error).message}`);
      this.failure = 'spawn_failed';
      this.w.report('island_desktop_failed', { failure_class: 'spawn_failed', from_host: false, shown: false });
      await this.end('failed');
      this.state = 'failed';
      this.say();
      this.leave();
    }
  }

  /** After the tray went: with no window left, Sei may have nothing to stay for. Not while somebody signs in: their island may come. */
  private leave(): void {
    if (!this.there || this.w.switching()) return;
    this.there = false;
    this.w.gone();
  }

  private async end(reason: EndReason): Promise<void> {
    const s = this.session;
    if (!s) return;
    this.session = null;
    const now = Date.now();
    this.w.report('island_desktop_ended', {
      reason,
      duration_ms: now - s.openedAt,
      shown_ms: Math.round(s.shownMs),
      minutes_shown: Math.round(s.shownMs / 60_000),
      attached: s.attached,
      restarts: s.restarts,
      ...(reason === 'failed' && this.failure ? { failure_class: this.failure } : {}),
      ...s.health.sessionProps(now),
      ...s.facts,
    });
    if (reason === 'app_quit') return void s.close(false);
    await s.close();
    await this.w.watch(false);
  }

  /** Rests or not, and how many pictures. */
  private care(): void {
    const s = this.session;
    if (!s) return;
    s.setHeld(this.w.rest() !== null);
    s.setFps(desktopFps(this.w.power()));
  }

  /** The town changed, or may have. Several calls in a row are one look. */
  async show(): Promise<void> {
    if (!this.session) return;
    if (this.asking) {
      this.again = true;
      return;
    }
    this.asking = true;
    try {
      do {
        this.again = false;
        const s: DeskSession | null = this.session;
        const town = await this.w.town().catch((err: Error) => {
            console.warn(`[island-desktop] the town could not be read: ${err.message}`);
            return null;
          });
        if (town && s && s === this.session) s.setTown({ ...town, season: this.s.season });
      } while (this.again && this.session);
    } finally {
      this.asking = false;
    }
    this.care();
  }

  private watchHome(): void {
    if (this.timers.length) return;
    const rest = setInterval(() => this.care(), REST_TICK_MS);
    // Names, looks, what grew, and whether the island is still the home.
    const look = setInterval(() => void this.sync().then(() => this.show()), TOWN_TICK_MS);
    for (const t of [rest, look]) t.unref?.();
    this.timers = [rest, look];
  }
  private still(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private say(): void {
    this.w.tray(this.state !== 'off' && this.state !== 'failed');
    const s = this.status(),
      key = JSON.stringify(s);
    if (key === this.told) return;
    this.told = key;
    this.w.changed(s);
  }
}
