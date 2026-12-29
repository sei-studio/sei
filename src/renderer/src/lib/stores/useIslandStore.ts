/**
 * useIslandStore (T845): the island home's own small state. The router stays
 * useUiStore.view: a view other than home is drawn as a panel over the island
 * (island/PanelHost.tsx), so nothing that calls navigate() had to change.
 *
 * Imports only types from src/island, so classic never loads the island code.
 */
import { create } from 'zustand';
import type { UserConfig } from '@shared/characterSchema';
import { homeViewOf, islandOffered, type HomeViewMode } from '../homeView';
import { sei } from '../ipcClient';
import { useTutorialStore } from './useTutorialStore';
import type { Place } from '../../island/panelRules';
import type { BuildingId } from '../../island/sceneFactory';

/** Actions that first need to know which companion. */
export type WhoAction = 'chat' | 'call' | 'play' | 'share';

/** The one small box open on the bare island, if any. */
export type IslandBox =
  | { kind: 'quick-chat'; characterId: string }
  /** `at`: the building that asked; without one it opens over the buttons. */
  | { kind: 'who'; action: WhoAction; at?: BuildingId }
  | { kind: 'menu' }
  | { kind: 'guild' }
  | { kind: 'workshop' }
  | { kind: 'empty-house'; at: BuildingId };

export type FallbackReason = 'scene_failed' | 'load_failed' | 'crashed' | 'context_lost';

interface IslandState {
  homeView: HomeViewMode;
  showRail: boolean;
  /** The island could not run in this session: classic until the next launch. */
  failed: boolean;
  /** The one panel "Back" returns to (never more than one deep). */
  back: Place | null;
  box: IslandBox | null;
  /** What was typed to somebody in the town and not sent, by companion. */
  drafts: Readonly<Record<string, string>>;
  hydrate: (cfg: Pick<UserConfig, 'home_view' | 'island_rail'>) => void;
  /** Saves first, then switches: Settings remounts on the switch and re-reads config. */
  setHomeView: (v: HomeViewMode) => Promise<void>;
  setShowRail: (v: boolean) => Promise<void>;
  fail: (reason: FallbackReason) => void;
  setBack: (v: Place | null) => void;
  setBox: (b: IslandBox | null) => void;
  setDraft: (characterId: string, text: string) => void;
  /** Account switch: boxes, drafts and the back place name the old account's people. */
  resetForScope: () => void;
}

async function save(patch: Partial<UserConfig>): Promise<void> {
  try {
    const cfg = await sei.getConfig();
    await sei.saveConfig({ ...cfg, ...patch });
  } catch {
    /* the choice still holds for this session */
  }
}

function track(event: string, props: Record<string, string | boolean>): void {
  try {
    sei.track(event, props);
  } catch {
    /* analytics must never disrupt the flow */
  }
}

export const useIslandStore = create<IslandState>((set, get) => ({
  homeView: 'classic',
  showRail: false,
  failed: false,
  back: null,
  box: null,
  drafts: {},
  hydrate: (cfg) => set({ homeView: homeViewOf(cfg), showRail: cfg.island_rail === true }),
  setHomeView: async (v) => {
    if (v === get().homeView && !get().failed) return;
    await save({ home_view: v });
    // Picking the island again is also "try again" after a fallback.
    set({ homeView: v, failed: false, back: null, box: null });
    track('home_view_changed', { to: v });
  },
  setShowRail: async (v) => {
    await save({ island_rail: v });
    set({ showRail: v });
  },
  fail: (reason) => {
    if (get().failed) return;
    set({ failed: true, back: null, box: null });
    track('island_fallback', { reason });
  },
  setBack: (v) => set({ back: v }),
  setBox: (b) => set({ box: b }),
  setDraft: (id, text) => set((s) => ({ drafts: { ...s.drafts, [id]: text } })),
  resetForScope: () => set({ back: null, box: null, drafts: {} }),
}));

/** Pure: is the island the home right now? */
export function islandActive(
  s: { homeView: HomeViewMode; failed: boolean },
  offered: boolean,
  tourActive: boolean,
): boolean {
  // The guided tours point at buttons only the classic home has.
  return offered && s.homeView === 'island' && !s.failed && !tourActive;
}

export function isIslandOn(): boolean {
  return islandActive(useIslandStore.getState(), islandOffered(), useTutorialStore.getState().active);
}

export function useIslandOn(): boolean {
  const homeView = useIslandStore((s) => s.homeView);
  const failed = useIslandStore((s) => s.failed);
  const tour = useTutorialStore((s) => s.active);
  return islandActive({ homeView, failed }, islandOffered(), tour);
}
