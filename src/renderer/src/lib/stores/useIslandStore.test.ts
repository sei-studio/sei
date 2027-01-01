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
    expect(saveConfig).toHaveBeenCalledWith({ theme_mode: 'ice', home_view: 'island' }, ['home_view']);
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

describe('your look', () => {
  const look = { hair: 'Afro', topColor: '#4f8fd8' };
  it('comes with the profile and is not there for a profile without one', async () => {
    const { useIslandStore } = await import('./useIslandStore');
    useIslandStore.getState().hydrate({ island_look: look });
    expect(useIslandStore.getState().look).toEqual(look);
    useIslandStore.getState().hydrate({});
    expect(useIslandStore.getState().look).toBeNull();
  });
  it('is saved on top of the current config, with the name only when that changed', async () => {
    const { useIslandStore } = await import('./useIslandStore');
    await useIslandStore.getState().setLook(look);
    expect(saveConfig).toHaveBeenLastCalledWith({ theme_mode: 'ice', island_look: look }, ['island_look']);
    await useIslandStore.getState().setLook(look, 'Ann');
    expect(saveConfig).toHaveBeenLastCalledWith({ theme_mode: 'ice', island_look: look, preferred_name: 'Ann' }, ['island_look', 'preferred_name']);
    expect(useIslandStore.getState().look).toEqual(look);
    expect(track).not.toHaveBeenCalled();
  });
  it('is in the town at once, before the file is written', async () => {
    const { useIslandStore } = await import('./useIslandStore');
    const saving = useIslandStore.getState().setLook(look, 'Ann');
    expect(useIslandStore.getState().look).toEqual(look);
    expect(saveConfig).not.toHaveBeenCalled();
    const first = useIslandStore.getState().look;
    await saving;
    // a new object, which is what makes the town read the name again
    expect(useIslandStore.getState().look).not.toBe(first);
  });
  it('two saves in a row end with the later one, however slow the first is', async () => {
    const { useIslandStore } = await import('./useIslandStore');
    const saved: unknown[] = [];
    saveConfig.mockImplementation(async (cfg) => void saved.push((cfg as { island_look: unknown }).island_look));
    getConfig.mockImplementationOnce(async () => {
      await new Promise((ok) => setTimeout(ok, 60));
      return { theme_mode: 'ice' };
    });
    const later = { hair: 'Bob' };
    await Promise.all([useIslandStore.getState().setLook(look), useIslandStore.getState().setLook(later)]);
    saveConfig.mockImplementation(async () => undefined);
    expect(saved).toEqual([look, later]);
    expect(useIslandStore.getState().look).toEqual(later);
  });
  it('an account switch takes it away, also one that comes while it is being saved', async () => {
    const { useIslandStore } = await import('./useIslandStore');
    const s = useIslandStore.getState();
    s.hydrate({ island_look: look });
    s.resetForScope();
    expect(useIslandStore.getState().look).toBeNull();
    saveConfig.mockImplementationOnce(async () => {
      s.resetForScope();
      return undefined;
    });
    await s.setLook(look);
    expect(useIslandStore.getState().look).toBeNull();
  });
  it('an account switch before the save begins writes nothing into the new profile', async () => {
    const { useIslandStore } = await import('./useIslandStore');
    const s = useIslandStore.getState();
    getConfig.mockImplementationOnce(async () => {
      s.resetForScope();
      return { theme_mode: 'ice' };
    });
    await s.setLook(look);
    expect(saveConfig).not.toHaveBeenCalled();
  });
});

describe('the fallback', () => {
  it('puts classic back for the session, keeps the saved choice, counts once', async () => {
    offered();
    const { useIslandStore, isIslandOn } = await import('./useIslandStore');
    const s = useIslandStore.getState();
    s.hydrate({ home_view: 'island' });
    s.setBox({ kind: 'workshop' });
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
  it('the scene refuses to start without WebGL', async () => {
    const { createIslandScene } = await import('../../island/sceneFactory');
    await expect(createIslandScene({ getContext: () => null } as unknown as HTMLCanvasElement)).rejects.toThrow('WebGL');
  });
});

describe('buildings', () => {
  it('every building opens something at once', async () => {
    offered();
    const { useIslandStore } = await import('./useIslandStore');
    const { useUiStore } = await import('./useUiStore');
    const { openBuilding } = await import('../../island/townActions');
    const { BUILDING_IDS } = await import('../../island/scene/layout');
    const party = [
      { id: 'a', name: 'Al', created: '2026-01-01' },
      { id: 'b', name: 'Bo', created: '2026-02-01' },
    ];
    const opened: Record<string, unknown> = {};
    for (const id of BUILDING_IDS) {
      useIslandStore.getState().setBox(null);
      useUiStore.getState().navigate({ kind: 'home' });
      useUiStore.setState({ modal: null });
      openBuilding(id, { party, partyFull: false });
      opened[id] = useIslandStore.getState().box ?? useUiStore.getState().modal ?? useUiStore.getState().view;
    }
    expect(opened).toEqual({
      portal: { kind: 'portal', characterId: 'a' },
      arcade: { kind: 'arcade', characterId: 'a' },
      campfire: { kind: 'call', characterId: 'a' },
      tower: { kind: 'share-screen', characterId: 'a' },
      terminal: { kind: 'awaken' },
      yourHouse: { kind: 'your-house' },
      guild: { kind: 'quests' },
      workshop: { kind: 'workshop' },
      house1: { kind: 'empty-house', at: 'house1' },
      house2: { kind: 'character', id: 'a' },
      house3: { kind: 'character', id: 'b' },
      house4: { kind: 'empty-house', at: 'house4' },
      house5: { kind: 'empty-house', at: 'house5' },
    });
  }, 30_000);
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

describe('what is typed on the town', () => {
  it('is kept per companion and goes with the account', async () => {
    offered();
    const { useIslandStore } = await import('./useIslandStore');
    useIslandStore.getState().setDraft('a', 'hello');
    useIslandStore.getState().setDraft('b', 'you there');
    expect(useIslandStore.getState().drafts).toEqual({ a: 'hello', b: 'you there' });
    useIslandStore.getState().resetForScope();
    expect(useIslandStore.getState().drafts).toEqual({});
  });
});
