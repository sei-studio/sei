/** The arrow keys walk the player, and stay out of the way of everything else that wants them. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniEvent, openPage, type MiniElement, type Page } from '../lib/miniDom.testutil';
import { heading } from './useArrowKeys';

// The first mount loads React; a busy machine needs a while for that.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe('the arrow keys', () => {
  it('point to a side of the screen, two at once to a corner, opposite ones nowhere', () => {
    expect(heading(['ArrowUp'])).toEqual([0, -1]);
    expect(heading(['ArrowRight', 'ArrowDown'])).toEqual([1, 1]);
    expect(heading(['ArrowLeft', 'ArrowRight'])).toBeNull();
    expect(heading(['ArrowLeft', 'ArrowRight', 'ArrowUp'])).toEqual([0, -1]);
    expect(heading([])).toBeNull();
  });
});

describe('a held arrow key', () => {
  let page: Page;
  const step = vi.fn((_right: number, _down: number) => true);
  const press = (type: string, key: string, more: Record<string, unknown> = {}): Promise<void> =>
    page.act(() => void (page.document.activeElement as MiniElement).dispatchEvent(new MiniEvent(type, true, true, { key, isComposing: false, ...more })));
  /** How many steps are taken while a key would repeat three times. */
  const steps = async (): Promise<number> => {
    step.mockClear();
    await new Promise((ok) => setTimeout(ok, 400));
    return step.mock.calls.length;
  };
  const mount = async (on = true): Promise<void> => {
    const { useArrowKeys } = await import('./useArrowKeys');
    const Walks = (p: { on: boolean }): React.ReactElement => {
      useArrowKeys(p.on, step);
      return (
        <>
          <input id="field" />
          <textarea id="text" />
          <div role="menu"><button id="menu" /></div>
          <div role="slider" id="slider" tabIndex={0} />
          <div role="radiogroup"><button id="radio" /></div>
          <div contentEditable="true" suppressContentEditableWarning id="editable" tabIndex={0} />
          <button id="plain" />
        </>
      );
    };
    await page.mount(<Walks on={on} />);
  };
  const focus = (id: string): Promise<void> => page.act(() => page.document.querySelector(`[id="${id}"]`)!.focus());

  beforeEach(async () => {
    vi.resetModules();
    step.mockClear();
    step.mockReturnValue(true);
    page = await openPage(vi.stubGlobal, {});
  });
  afterEach(async () => {
    await page.unmount();
    vi.unstubAllGlobals();
  });

  it('walks until it is let go', async () => {
    await mount();
    await focus('plain');
    await press('keydown', 'ArrowRight');
    expect(step).toHaveBeenLastCalledWith(1, 0);
    expect(await steps()).toBeGreaterThan(1);
    await press('keyup', 'ArrowRight');
    expect(await steps()).toBe(0);
  });
  it('does nothing in fields, menus, sliders and rows of choices, and leaves them the key', async () => {
    await mount();
    for (const id of ['field', 'text', 'menu', 'slider', 'radio', 'editable']) {
      await focus(id);
      expect((page.document.activeElement as MiniElement).id).toBe(id);
      const e = new MiniEvent('keydown', true, true, { key: 'ArrowRight', isComposing: false });
      await page.act(() => void page.document.activeElement.dispatchEvent(e));
      expect(step, id).not.toHaveBeenCalled();
      expect(e.defaultPrevented, id).toBe(false);
    }
  });
  it('stops when a field takes the focus on the way, and under a dialog', async () => {
    await mount();
    await focus('plain');
    await press('keydown', 'ArrowUp');
    await focus('field');
    await new Promise((ok) => setTimeout(ok, 150));
    expect(await steps()).toBe(0);
    await press('keyup', 'ArrowUp');
    await focus('plain');
    const { useUiStore } = await import('../lib/stores/useUiStore');
    await page.act(() => useUiStore.setState({ modal: { kind: 'test' } as never }));
    step.mockClear();
    await press('keydown', 'ArrowUp');
    expect(step).not.toHaveBeenCalled();
  });
  it('stops when Cmd goes down: a Mac never says that the arrow was let go then', async () => {
    await mount();
    await press('keydown', 'ArrowLeft');
    await press('keydown', 'Meta', { metaKey: true });
    expect(await steps()).toBe(0);
    // Still held after Cmd is up: the key repeats, and walks on.
    await press('keyup', 'Meta');
    await press('keydown', 'ArrowLeft', { repeat: true });
    expect(await steps()).toBeGreaterThan(1);
  });
  it('stops when the window loses the focus or is hidden', async () => {
    await mount();
    await press('keydown', 'ArrowDown');
    await page.act(() => void page.window.dispatchEvent(new MiniEvent('blur', false)));
    expect(await steps()).toBe(0);
    await press('keydown', 'ArrowDown');
    await page.act(() => void page.document.dispatchEvent(new MiniEvent('visibilitychange')));
    expect(await steps()).toBe(0);
    await press('keydown', 'ArrowDown');
    await mount(false);
    expect(await steps()).toBe(0);
  });
});
