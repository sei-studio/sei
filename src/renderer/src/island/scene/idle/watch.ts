/**
 * Knows when nobody touched anything for a while (T845), and takes the first touch after that for itself: it brings the player
 * back and does nothing else. No scene and no React here.
 */

import type { Quiet } from './timeline';

/** ms without a key, the mouse or a finger until the camera moves by itself */
export const IDLE_AFTER = 5 * 60_000;
/** ms the player may be in another app, without a touch here, until the camera rests */
export const REST_AFTER = 20 * 60_000;
/** A click so soon after the mouse moved was meant to wake the town up, too. */
const SAME_TOUCH = 400;
/** The wheel rolls on by itself; it has stopped when nothing came for this long. */
const ROLLS = 180;
/** How often a running camera looks whether something opened by itself. */
const LOOK_EVERY = 1000;

const MOVES = ['pointermove', 'mousemove'];
const PRESS = ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchstart', 'touchmove', 'touchend'];
const KEYS = ['keydown', 'keypress', 'keyup'];
const EVENTS = [...MOVES, ...PRESS, ...KEYS, 'wheel', 'dragenter'];

export interface WatchOptions {
  start(): void;
  stop(): void;
  /** Something is open that no `off` told about. */
  busy?(): boolean;
  after?: number;
}
type Win = Pick<Window, 'addEventListener' | 'removeEventListener'> & { document?: Pick<Document, 'hasFocus'> };

export class IdleWatch {
  /** The camera moves by itself now. */
  active = false;
  private last = performance.now();
  private isOff = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private where: string | null = null;
  private readonly held = new Set<string>();
  private pressed = false;
  private woke = -Infinity;
  private rolling = -Infinity;
  /** Since when the player works in another app; null: they are here. */
  private away: number | null;
  private readonly after: number;

  constructor(private readonly win: Win, private readonly o: WatchOptions) {
    this.after = o.after ?? IDLE_AFTER;
    this.away = win.document?.hasFocus() === false ? this.last : null;
    win.addEventListener('blur', this.left);
    win.addEventListener('focus', this.came);
    // First in line, so that nothing else hears of a touch that only wakes up.
    for (const e of EVENTS) win.addEventListener(e, this.on, { capture: true, passive: false });
  }

  /** While true there is no idle camera: a call, a game, something open, a hidden window. The time starts again after it. */
  off(b: boolean): void {
    if (b === this.isOff) return;
    this.isOff = b;
    if (b && this.active) this.end();
    this.last = performance.now();
    this.arm();
  }

  /** The camera has ended by itself: the player is back, and the time starts again. */
  ended(): void {
    if (!this.active) return;
    this.end();
    this.last = performance.now();
    this.arm();
  }

  /** For the camera, while it runs: the player sees it beside their work, or has not looked for long. */
  quiet(): Quiet {
    return this.away === null ? 0 : performance.now() - Math.max(this.away, this.last) < REST_AFTER ? 1 : 2;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.win.removeEventListener('blur', this.left);
    this.win.removeEventListener('focus', this.came);
    for (const e of EVENTS) this.win.removeEventListener(e, this.on, { capture: true });
    this.active = false;
  }

  private readonly left = (): void => { this.away ??= performance.now(); };
  private readonly came = (): void => { this.away = null; };

  private arm(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.isOff) return;
    this.timer = setTimeout(this.look, this.active ? LOOK_EVERY : Math.max(20, this.last + this.after - performance.now()));
  }
  private readonly look = (): void => {
    const now = performance.now(), busy = this.o.busy?.() ?? false;
    if (busy) { this.last = now; if (this.active) this.end(); }
    else if (!this.active && now - this.last >= this.after) { this.active = true; this.o.start(); }
    this.arm();
  };
  private end(): void {
    this.active = false;
    this.o.stop();
  }

  private readonly on = (e: Event): void => {
    const now = performance.now(), t = e.type;
    if (MOVES.includes(t)) {
      // The browser also tells of a move when something under a resting mouse changed.
      const m = e as MouseEvent, at = `${m.screenX} ${m.screenY}`, moved = this.where !== null && this.where !== at;
      this.where = at;
      if (!moved) return;
    }
    if (this.active) {
      this.end();
      this.last = now;
      this.arm();
      if (MOVES.includes(t)) this.woke = now;
      this.take(e, now);
      return;
    }
    this.last = now;
    if (this.mine(e, now)) { this.take(e, now); return; }
    if (t === 'pointerdown' || t === 'keydown' || byKey(e)) this.pressed = false;
    if (t === 'keydown') this.held.delete((e as KeyboardEvent).code);
  };

  /** It belongs to the touch that woke the town. */
  private mine(e: Event, now: number): boolean {
    // A new press of a key whose end was never told (the window lost it) is a new press.
    if (KEYS.includes(e.type)) return this.held.has((e as KeyboardEvent).code) && (e.type !== 'keydown' || (e as KeyboardEvent).repeat);
    if (e.type === 'wheel') return now - this.rolling < ROLLS;
    if (e.type === 'pointerdown') return now - this.woke < SAME_TOUCH;
    return PRESS.includes(e.type) && this.pressed && !byKey(e);
  }
  private take(e: Event, now: number): void {
    if (e.type === 'dragenter') return; // what is dragged in is no click
    e.stopImmediatePropagation();
    if (e.cancelable) e.preventDefault();
    if (e.type === 'keydown') this.held.add((e as KeyboardEvent).code);
    if (e.type === 'keyup') this.held.delete((e as KeyboardEvent).code);
    if (e.type === 'pointerdown') { this.pressed = true; this.woke = -Infinity; }
    if (e.type === 'click') this.pressed = false; // the last of the touch
    if (e.type === 'wheel') this.rolling = now;
  }
}

/** Enter, Space, a screen reader or a script: such a click never belongs to a touch. */
const byKey = (e: Event): boolean => e.type === 'click' && (e as MouseEvent).detail === 0;
