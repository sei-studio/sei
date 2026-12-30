/** "Your look" as the player has it: what is saved when, and nothing of it in another account. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type MiniElement, type Page } from '../../lib/miniDom.testutil';

const soon = vi.hoisted(() => ({ sheetNow: vi.fn(), sheetSoon: vi.fn(async () => undefined) }));
vi.mock('../figure/soon', () => ({ ...soon, pictureKept: () => undefined, pictureSoon: () => () => {} }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let page: Page;
let config: Record<string, unknown>;
const saveConfig = vi.fn(async (cfg: Record<string, unknown>) => void (config = cfg));
const look = (): Record<string, unknown> => config.island_look as Record<string, unknown>;
const rest = (ms = 700): Promise<void> => page.act(() => {}).then(() => new Promise((ok) => setTimeout(ok, ms)));
const store = async (): Promise<typeof import('../../lib/stores/useIslandStore')> => import('../../lib/stores/useIslandStore');
const open = async (): Promise<void> => {
  const { YourLook } = await import('./YourLook');
  await page.mount(<YourLook onBack={() => {}} />);
  await page.act();
};
const leave = (): Promise<void> => page.mount(<p />);
/** Another hair than now. */
const change = (): Promise<void> => page.click(page.document.querySelectorAll('[role="radio"]').find((b) => b.getAttribute('aria-checked') === 'false') ?? null);
const undo = (): Promise<void> => page.click(page.find('[data-look-undo]'));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  config = { theme_mode: 'ice', preferred_name: 'Ann' };
  page = await openPage(vi.stubGlobal, { getConfig: async () => config, saveConfig });
});
afterEach(async () => {
  await page.unmount();
  vi.unstubAllGlobals();
});

describe('your look', () => {
  it('is saved a moment after a change, for who quits the app in here', async () => {
    await open();
    await rest();
    expect(saveConfig).not.toHaveBeenCalled();
    await change();
    expect(saveConfig).not.toHaveBeenCalled();
    await rest();
    expect(saveConfig).toHaveBeenCalledTimes(1);
    expect(look().hair).not.toBe('Messy');
    expect(config).toMatchObject({ theme_mode: 'ice', preferred_name: 'Ann' });
    // Leaving has nothing left to write, but the town gets the finished figure.
    await leave();
    expect(saveConfig).toHaveBeenCalledTimes(1);
    expect(soon.sheetNow).toHaveBeenCalledTimes(1);
  });
  it('undone after it was saved, the old one is saved again', async () => {
    await open();
    await change();
    await rest();
    await undo();
    await leave();
    await rest(50);
    expect(look().hair).toBe('Messy');
  });
  it('leaving saves at once, and leaving without a change saves nothing', async () => {
    await open();
    await leave();
    expect(saveConfig).not.toHaveBeenCalled();
    await open();
    await change();
    await leave();
    expect((await store()).useIslandStore.getState().look).toEqual(look());
    expect(saveConfig).toHaveBeenCalledTimes(1);
  });
  it('the name is saved too, and an emptied field is the old name', async () => {
    await open();
    const field = page.find('input') as MiniElement;
    await page.type(field, 'Bo');
    await rest(2300);
    expect(config.preferred_name).toBe('Bo');
    await page.type(field, '');
    await leave();
    await rest(50);
    expect(config.preferred_name).toBe('Ann');
  });
  it('an account switch: neither the wait nor the way out writes into the other account', async () => {
    await open();
    await change();
    config = { theme_mode: 'sunset', preferred_name: 'Bea' };
    await page.act(() => {});
    const { useIslandStore } = await store();
    await page.act(() => useIslandStore.getState().resetForScope());
    await rest();
    expect(saveConfig).not.toHaveBeenCalled();
    await leave();
    await rest(50);
    expect(saveConfig).not.toHaveBeenCalled();
    expect(useIslandStore.getState().look).toBeNull();
    // Who opens it next starts with the figure of that account.
    useIslandStore.getState().hydrate({ island_look: { hair: 'Afro' } });
    await open();
    await change();
    await leave();
    await rest(50);
    expect(config).toMatchObject({ theme_mode: 'sunset', preferred_name: 'Bea' });
  });
});
