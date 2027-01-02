import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Crowd } from '../crowd';
import type { Engine } from '../engine';
import { IdleShow, type Stage } from './show';
import { uvOf } from './timeline';
import { IDLE_AFTER, IdleWatch } from './watch';

/** A window that only passes events on, and the app behind it, which hears what the watch lets through. */
class Win extends EventTarget {
  heard: string[] = [];
  constructor() { super(); }
  listen(): void { for (const t of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup', 'wheel', 'mousemove', 'pointermove']) this.addEventListener(t, (e) => { this.heard.push(`${t}${(e as unknown as { code?: string }).code ?? ''}`); }); }
  send(type: string, o: object = {}): Event { const e = Object.assign(new Event(type, { cancelable: true }), o); this.dispatchEvent(e); return e; }
  move(x: number): void { this.send('pointermove', { screenX: x, screenY: 0 }); this.send('mousemove', { screenX: x, screenY: 0 }); }
}

let win: Win, w: IdleWatch, open: boolean;
const start = vi.fn(), stop = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  start.mockClear(); stop.mockClear();
  open = false;
  win = new Win();
  w = new IdleWatch(win as unknown as Window, { start, stop, busy: () => open });
  win.listen();
  w.off(false);
});
afterEach(() => { w.dispose(); vi.useRealTimers(); });
const min = (n: number): void => { vi.advanceTimersByTime(n * 60_000); };

describe('when it starts', () => {
  it('after five minutes and not before', () => {
    expect(IDLE_AFTER).toBe(300_000);
    vi.advanceTimersByTime(299_900);
    expect(start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(start).toHaveBeenCalledTimes(1);
    min(60);
    expect(start).toHaveBeenCalledTimes(1);
  });
  it.each([['a key', () => win.send('keydown', { code: 'KeyA' })], ['a click', () => win.send('pointerdown')], ['the wheel', () => win.send('wheel')], ['a finger', () => win.send('touchstart')], ['the mouse', () => { win.move(1); win.move(2); }]])('%s starts the time again', (_, touch) => {
    min(4.9); touch(); min(4.9);
    expect(start).not.toHaveBeenCalled();
    min(0.2);
    expect(start).toHaveBeenCalledTimes(1);
  });
  it('a mouse that lies still is no input, whatever the browser says about it', () => {
    win.move(5); min(3); win.move(5); min(2.1);
    expect(start).toHaveBeenCalled();
    win.move(5);
    expect(stop).not.toHaveBeenCalled();
  });
  it('not while it is off, with no clock running, and five full minutes after that', () => {
    min(3); w.off(true);
    expect(vi.getTimerCount()).toBe(0);
    min(60);
    expect(start).not.toHaveBeenCalled();
    w.off(false); min(4.9);
    expect(start).not.toHaveBeenCalled();
    min(0.2);
    expect(start).toHaveBeenCalled();
  });
  it('off while it runs brings the player back', () => {
    min(5.1); w.off(true);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('not while something is open, and it ends when something opens by itself', () => {
    open = true; min(20);
    expect(start).not.toHaveBeenCalled();
    open = false; min(5.1);
    expect(start).toHaveBeenCalledTimes(1);
    open = true; vi.advanceTimersByTime(1100);
    expect(stop).toHaveBeenCalledTimes(1);
  });
  it('the camera ended by itself: the player is back, and five minutes later it starts again', () => {
    w.ended();
    expect(stop).not.toHaveBeenCalled(); // it did not run
    min(5.1); w.ended();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(w.active).toBe(false);
    min(4.9);
    expect(start).toHaveBeenCalledTimes(1);
    min(0.2);
    expect(start).toHaveBeenCalledTimes(2);
  });
  it('again five minutes after it was ended', () => {
    min(5.1); win.send('keydown', { code: 'KeyA' }); win.send('keyup', { code: 'KeyA' }); min(4.9);
    expect(start).toHaveBeenCalledTimes(1);
    min(0.2);
    expect(start).toHaveBeenCalledTimes(2);
  });
  it('the camera hears that the player works in another app, and after twenty minutes of that it may rest', () => {
    min(5.1);
    expect(w.quiet()).toBe(0);
    win.send('blur'); expect(w.quiet()).toBe(1);
    min(19.9); expect(w.quiet()).toBe(1);
    min(0.2); expect(w.quiet()).toBe(2);
    win.send('focus'); expect(w.quiet()).toBe(0);
    win.send('blur'); expect(w.quiet()).toBe(1);
    expect(stop).not.toHaveBeenCalled(); // neither is a touch
  });
  it('a touch from the side starts those twenty minutes again', () => {
    win.send('blur'); min(30);
    expect(w.quiet()).toBe(2);
    win.move(1); win.move(2);
    expect(stop).toHaveBeenCalledTimes(1);
    min(5.1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(w.quiet()).toBe(1);
    min(15); expect(w.quiet()).toBe(2);
  });
  it('knows a window that never had the focus', () => {
    const far = new IdleWatch(Object.assign(new Win(), { document: { hasFocus: () => false } }) as unknown as Window, { start, stop });
    expect(far.quiet()).toBe(1);
    far.dispose();
  });
  it('nothing is left behind', () => {
    w.dispose(); min(10);
    expect(start).not.toHaveBeenCalled();
    win.send('keydown', { code: 'KeyA' });
    expect(win.heard).toEqual(['keydownKeyA']);
  });
});

describe('the first touch', () => {
  beforeEach(() => { win.move(1); min(5.1); win.heard = []; });
  it('a key: brings the player back and nothing hears of it, until it is let go', () => {
    const e = win.send('keydown', { code: 'ArrowUp' });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    win.send('keydown', { code: 'ArrowUp', repeat: true }); win.send('keyup', { code: 'ArrowUp' });
    expect(win.heard).toEqual([]);
    win.send('keydown', { code: 'ArrowUp' });
    expect(win.heard).toEqual(['keydownArrowUp']);
  });
  it('another key right after it counts', () => {
    win.send('keydown', { code: 'MetaLeft' }); win.send('keydown', { code: 'KeyQ' });
    expect(win.heard).toEqual(['keydownKeyQ']);
  });
  it('a key whose end was never told counts when it is pressed again', () => {
    win.send('keydown', { code: 'KeyA' }); win.send('keydown', { code: 'KeyA', repeat: false });
    expect(win.heard).toEqual(['keydownKeyA']);
  });
  it('a click: all of it is taken, the next one counts', () => {
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) win.send(t);
    expect(win.heard).toEqual([]);
    for (const t of ['pointerdown', 'pointerup', 'click']) win.send(t);
    expect(win.heard).toEqual(['pointerdown', 'pointerup', 'click']);
  });
  it.each<[string, () => void]>([
    ['Enter', () => { win.send('keydown', { code: 'Enter' }); win.send('click', { detail: 0 }); win.send('keyup', { code: 'Enter' }); }],
    ['Space', () => { win.send('keydown', { code: 'Space' }); win.send('keyup', { code: 'Space' }); win.send('click', { detail: 0 }); }],
    ['a screen reader', () => win.send('click', { detail: 0 })],
  ])('after a click that woke the town, a click made by %s counts', (_, press) => {
    for (const t of ['pointerdown', 'pointerup', 'click']) win.send(t, { detail: 1 });
    expect(win.heard).toEqual([]);
    press(); press();
    expect(win.heard.filter((t) => t === 'click')).toHaveLength(2);
  });
  it('and when the waking press never became a click: dragged away, or the right button', () => {
    for (const t of ['pointerdown', 'pointerup', 'auxclick', 'contextmenu']) win.send(t, { detail: 1 });
    expect(win.heard).toEqual([]);
    win.send('click', { detail: 0 });
    expect(win.heard).toEqual(['click']);
    win.send('click', { detail: 1 }); // nothing is left over from the press either
    expect(win.heard).toEqual(['click', 'click']);
  });
  it('a click comes with a small move of the mouse: that click is taken too, a later one is not', () => {
    win.move(2);
    expect(stop).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120);
    for (const t of ['pointerdown', 'pointerup', 'click']) win.send(t);
    expect(win.heard.filter((t) => !t.includes('move'))).toEqual([]);
    vi.advanceTimersByTime(600);
    win.send('pointerdown');
    expect(win.heard).toContain('pointerdown');
  });
  it('after a move alone the next click counts as soon as the player is back', () => {
    win.move(2); vi.advanceTimersByTime(450);
    for (const t of ['pointerdown', 'pointerup', 'click']) win.send(t);
    expect(win.heard).toContain('click');
  });
  it('the wheel: all of the roll is taken', () => {
    win.send('wheel'); for (let i = 0; i < 8; i++) { vi.advanceTimersByTime(100); win.send('wheel'); }
    expect(win.heard).toEqual([]);
    vi.advanceTimersByTime(300); win.send('wheel');
    expect(win.heard).toEqual(['wheel']);
  });
});

describe('the view of the player', () => {
  it('is the same after it, whatever the camera did', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const levels: number[] = [];
    const e = { yaw: -45, k: 2, pan: [1.234, -0.5] as [number, number], cw: 1440, ch: 900, fit: 1, most: 3, dirty: false, cam: [1, 0, 1], origin: [7.75, 6.5, 500, 300], reach: () => [-500, 500, -350, 250], look: () => () => ({ id: 255, depth: 99 }), level(k: number) { this.k = k; levels.push(k); } };
    const paint = vi.fn(), show = new IdleShow({ canvas: {} as HTMLCanvasElement, engine: e as unknown as Engine, crowd: { all: new Map() } as unknown as Crowd, grown: () => [], paint } satisfies Stage, { seed: 3 });
    for (let i = 0; i < 30 * 170; i++) show.step(1 / 30);
    expect(new Set(levels).size).toBe(3);
    show.step(1 / 30);
    e.dirty = false;
    paint.mockClear();
    show.end();
    expect(paint).toHaveBeenCalledTimes(1); // the last picture, which fades away
    expect(e).toMatchObject({ yaw: -45, k: 2, pan: [1.234, -0.5] });
    vi.unstubAllGlobals();
  });
  it('does not jump when a large window starts closer than the camera does', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    // engine.ts: the whole town stands lower in the window, and while the camera glides it is seen whole a step further out.
    const e = { yaw: -45, k: 2, pan: [0, 0] as [number, number], cw: 2400, ch: 1322, glides: false, get fit() { return this.glides ? 1 : 2; }, most: 3, get low() { return this.k > this.fit ? 0 : 40; }, dirty: false, cam: [1, 0, 1], origin: [7.75, 6.5, 500, 300], reach: () => [-500, 500, -350, 250], look: () => () => ({ id: 255, depth: 99 }), level(k: number) { this.k = k; } };
    const middle = (): number => uvOf(e.pan, e.yaw)[1] - e.low, before = middle();
    const show = new IdleShow({ canvas: {} as HTMLCanvasElement, engine: e as unknown as Engine, crowd: { all: new Map() } as unknown as Crowd, grown: () => [], paint: vi.fn() } satisfies Stage, { seed: 3 });
    expect((show as unknown as { round: { at: number[] } }).round.at[1]).toBeCloseTo(before, 6);
    show.step(1 / 30);
    show.end();
    expect([e.k, middle()]).toEqual([2, before]);
    vi.unstubAllGlobals();
  });
});
