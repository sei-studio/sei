/**
 * useIslandStore (T845): the island home's own small state. The router stays
 * useUiStore.view: a view other than home is drawn as a panel over the island
 * (island/PanelHost.tsx), so nothing that calls navigate() had to change.
 *
 * Imports only types from src/island, so classic never loads the island code.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { UserConfig } from '@shared/characterSchema';
import { keepSeason, readSeason, type Season } from '../islandSeason';
import { setIslandDesktop } from './useIslandDesktop';
import { homeViewOf, islandOffered, type HomeViewMode } from '../homeView';
import { sei } from '../ipcClient';
import { useTutorialStore } from './useTutorialStore';
import type { Look } from '../../island/figure/look';
import type { Place } from '../../island/panelRules';
import type { TownBuilding } from '@shared/town';

/** The one small box open on the bare island, if any. */
export type IslandBox =
  | { kind: 'quick-chat'; characterId: string }
  | { kind: 'guild' }
  | { kind: 'workshop' }
  /** The player's own house: their look, or the settings. */
  | { kind: 'your-house' }
  | { kind: 'empty-house'; at: TownBuilding }
  /** With whom, and whether they see the screen. */
  | { kind: 'call'; characterId: string }
  | { kind: 'card' }
  | { kind: 'letters' };

/** What this player has seen of the island already (UserConfig.island_seen). */
export type IslandSeen = NonNullable<UserConfig['island_seen']>;
export const TOUR_DONE = 'done';

export type FallbackReason = 'scene_failed' | 'load_failed' | 'crashed' | 'context_lost';

interface IslandState {
  homeView: HomeViewMode;
  showRail: boolean;
  /** The island could not run in this session: classic until the next launch. */
  failed: boolean;
  /** The one panel "Back" returns to (never more than one deep). */
  back: Place | null;
  box: IslandBox | null;
  /** The player's own figure as saved; island/figure/look.ts readLook() reads it. Null: the default one. */
  look: Record<string, unknown> | null;
  /** Null until the settings of this account were read. */
  seen: IslandSeen | null;
  /** Changes what was seen and saves it, one after the other. Does nothing before the settings were read. */
  noteSeen: (change: (was: IslandSeen) => IslandSeen) => void;
  /** Every label is shown at once. */
  labels: boolean;
  setLabels: (v: boolean) => void;
  /** Snow or green, once the player chose (lib/islandSeason.ts). */
  season: Season | null;
  setSeason: (v: Season) => void;
  /** What was typed to somebody in the town and not sent, by companion. */
  drafts: Readonly<Record<string, string>>;
  hydrate: (cfg: Pick<UserConfig, 'home_view' | 'island_rail' | 'island_look' | 'island_seen'>) => void;
  /** Saves first, then switches: Settings remounts on the switch and re-reads config. */
  setHomeView: (v: HomeViewMode) => Promise<void>;
  setShowRail: (v: boolean) => Promise<void>;
  /** Saves the figure (and the name next to it), then shows it. */
  setLook: (v: Look, name?: string) => Promise<void>;
  /** Only the name; the town reads it again when `named` changes. */
  setName: (name: string) => Promise<void>;
  named: number;
  /** Counts account switches: a figure from before one is not saved after it. */
  scope: number;
  fail: (reason: FallbackReason) => void;
  setBack: (v: Place | null) => void;
  setBox: (b: IslandBox | null) => void;
  setDraft: (characterId: string, text: string) => void;
  /** Account switch: boxes, drafts and the back place name the old account's people, and the figure is the old player's. */
  resetForScope: () => void;
}

async function save(patch: Partial<UserConfig>, still: () => boolean = () => true): Promise<void> {
  try {
    const cfg = await sei.getConfig();
    if (!still()) return;
    await sei.saveConfig({ ...cfg, ...patch }, Object.keys(patch) as (keyof UserConfig)[]);
  } catch {
    /* the choice still holds for this session */
  }
}

/** One figure is written after the other, or an older one could come last. */
let saving: Promise<void> = Promise.resolve();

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
  look: null,
  seen: null,
  labels: false,
  season: readSeason(),
  drafts: {},
  scope: 0,
  hydrate: (cfg) => set({ homeView: homeViewOf(cfg), showRail: cfg.island_rail === true, look: cfg.island_look ?? null, seen: cfg.island_seen ?? {} }),
  noteSeen: (change) => {
    const { seen: was, scope } = get();
    if (!was) return;
    const seen = change(was);
    if (seen === was) return;
    set({ seen });
    const same = (): boolean => get().scope === scope;
    saving = saving.then(() => (same() ? save({ island_seen: get().seen ?? seen }, same) : undefined));
  },
  setLabels: (v) => set({ labels: v }),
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
  setSeason: (v) => {
    keepSeason(v);
    set({ season: v });
    void setIslandDesktop({ season: v });
    track('island_season_changed', { to: v });
  },
  setLook: async (v, name) => {
    const { scope } = get();
    const look = { ...v };
    const same = (): boolean => get().scope === scope;
    // The town first: it is about to be seen again, and the disk can take its time.
    set({ look });
    saving = saving.then(() => (same() ? save({ island_look: look, ...(name ? { preferred_name: name } : null) }, same) : undefined));
    await saving;
    // The town reads the name again whenever there is a new look, and now it finds the new one.
    if (name && same() && get().look === look) set({ look: { ...look } });
  },
  setName: async (name) => {
    const { scope } = get();
    const same = (): boolean => get().scope === scope;
    saving = saving.then(() => (same() ? save({ preferred_name: name }, same) : undefined));
    await saving;
    if (same()) set({ named: get().named + 1 });
  },
  named: 0,
  fail: (reason) => {
    if (get().failed) return;
    set({ failed: true, back: null, box: null });
    track('island_fallback', { reason });
  },
  setBack: (v) => set({ back: v }),
  setBox: (b) => set(b ? { box: b, labels: false } : { box: b }),
  setDraft: (id, text) => set((s) => ({ drafts: { ...s.drafts, [id]: text } })),
  resetForScope: () => set((s) => ({ back: null, box: null, drafts: {}, look: null, seen: null, labels: false, scope: s.scope + 1 })),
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

/** Tells the main process: the companions know of the town only while it is really there. For App.tsx, once. */
export function useTellIslandShown(on: boolean): void {
  useEffect(() => {
    if (islandOffered()) (sei.town as typeof sei.town | undefined)?.shown(on);
  }, [on]);
}
