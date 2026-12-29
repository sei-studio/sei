/** The home view setting, the fallback, and how the island follows navigate() (T845). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getConfig = vi.fn(async (): Promise<Record<string, unknown>> => ({ theme_mode: 'ice' }));
const saveConfig = vi.fn(async (_cfg: unknown) => undefined);
const track = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  (globalThis as unknown as { window: unknown }).window = {
    sei: { getConfig, saveConfig, track, onChatMessage: () => () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1280,
  };
});
afterEach(() => vi.unstubAllEnvs());

const offered = (): void => {
  vi.stubEnv('VITE_SEI_ISLAND', '1');
};

describe('the setting', () => {
  it('is classic by default and for anything it does not know', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    expect(isIslandOn()).toBe(false);
    useIslandStore.getState().hydrate({});
    expect(useIslandStore.getState().homeView).toBe('classic');
    useIslandStore.getState().hydrate({ home_view: 'moon' as never });
    expect(isIslandOn()).toBe(false);
  });
  it('a saved island is inert in a build without the flag', async () => {
    vi.stubEnv('VITE_SEI_ISLAND', '');
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    useIslandStore.getState().hydrate({ home_view: 'island', island_rail: true });
    expect(isIslandOn()).toBe(false);
  });
  it('hydrates from the profile, and the next profile replaces it', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    useIslandStore.getState().hydrate({ home_view: 'island', island_rail: true });
    expect(isIslandOn()).toBe(true);
    expect(useIslandStore.getState().showRail).toBe(true);
    useIslandStore.getState().hydrate({});
    expect(isIslandOn()).toBe(false);
    expect(useIslandStore.getState().showRail).toBe(false);
  });
  it('saves on top of the current config before it switches', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    saveConfig.mockImplementationOnce(async () => {
      expect(isIslandOn()).toBe(false);
      return undefined;
    });
    await useIslandStore.getState().setHomeView('island');
    expect(saveConfig).toHaveBeenCalledWith({ theme_mode: 'ice', home_view: 'island' });
    expect(isIslandOn()).toBe(true);
    expect(track).toHaveBeenCalledWith('home_view_changed', { to: 'island' });
  });
  it('still switches for this session when the save fails', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    saveConfig.mockRejectedValueOnce(new Error('disk'));
    await useIslandStore.getState().setHomeView('island');
    expect(isIslandOn()).toBe(true);
  });
  it('the guided tour runs on the classic home', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    const { useTutorialStore } = await import('./useTutorialStore');
    useIslandStore.getState().hydrate({ home_view: 'island' });
    useTutorialStore.setState({ active: true });
    expect(isIslandOn()).toBe(false);
    useTutorialStore.setState({ active: false });
    expect(isIslandOn()).toBe(true);
  });
});

describe('the fallback', () => {
  it('puts classic back for the session, keeps the saved choice, counts once', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    const s = useIslandStore.getState();
    s.hydrate({ home_view: 'island' });
    s.setBox({ kind: 'menu' });
    s.fail('scene_failed');
    s.fail('context_lost');
    expect(isIslandOn()).toBe(false);
    expect(useIslandStore.getState()).toMatchObject({ homeView: 'island', box: null });
    expect(saveConfig).not.toHaveBeenCalled();
    expect(track.mock.calls).toEqual([['island_fallback', { reason: 'scene_failed' }]]);
    // Picking the island again is a retry.
    await s.setHomeView('island');
    expect(isIslandOn()).toBe(true);
  });
  it('the stand-in scene refuses to start without WebGL', async () => {
    (globalThis as unknown as { document: unknown }).document = { createElement: () => ({ getContext: () => null }) };
    try {
      const { createIslandScene } = await import('../../island/sceneFactory');
      await expect(createIslandScene({} as HTMLCanvasElement)).rejects.toThrow('WebGL');
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });
});

describe('panels follow navigate()', () => {
  it('Back, close and the box follow plain navigate() calls', async () => {
    offered();
    const { useIslandStore } = await import('./useIslandStore');
    const { useUiStore } = await import('./useUiStore');
    const { trackBack, goBack, closePanel } = await import('../../island/panelNav');
    const ui = useUiStore.getState();
    ui.navigate({ kind: 'home' });
    const off = trackBack();
    useIslandStore.getState().setBox({ kind: 'quick-chat', characterId: 'a' });

    ui.navigate({ kind: 'chat', characterId: 'a' });
    expect(useIslandStore.getState().box).toBeNull();
    expect(useIslandStore.getState().back).toBeNull();
    ui.navigate({ kind: 'character', id: 'a' });
    goBack();
    expect(useUiStore.getState().view).toEqual({ kind: 'chat', characterId: 'a' });
    expect(useIslandStore.getState().back).toBeNull();
    goBack(); // nothing behind: closes
    expect(useUiStore.getState().view).toEqual({ kind: 'home' });

    // World is Home's other tab: it is a panel, and closing leaves the tab.
    ui.setHomeTab('world');
    ui.navigate({ kind: 'character', id: 'b' });
    expect(useIslandStore.getState().back).toMatchObject({ world: true });
    goBack();
    expect(useUiStore.getState()).toMatchObject({ view: { kind: 'home' }, homeTab: 'world' });
    closePanel();
    expect(useUiStore.getState()).toMatchObject({ view: { kind: 'home' }, homeTab: 'home', chatReturnId: null });
    off();
  });
});
