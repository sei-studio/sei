/**
 * useBATTLESHIPStore: per-character Fleet Battle games (renderer
 * mirror). The authoritative game lives in main
 * (src/main/battleship/); this store caches the last pushed
 * BATTLESHIPGameState per character and holds the panel open intent.
 * No engine download — main's AI fire() lands in the state push and the
 * grids render it directly.
 *
 * Contract: src/shared/battleshipIpc.ts. The preload members may not
 * exist yet in this build, so all access goes through ONE narrow cast
 * (BATTLESHIPApi below).
 */

import { create } from 'zustand';
import type { BATTLESHIPGameState, BATTLESHIPPlacement } from '@shared/battleshipIpc';
import { t } from '../i18n';

interface BATTLESHIPApi {
  BATTLESHIPStart(
    characterId: string,
    opts?: { playerStarts?: boolean },
  ): Promise<BATTLESHIPGameState>;
  BATTLESHIPGetState(characterId: string): Promise<BATTLESHIPGameState | null>;
  BATTLESHIPPlaceFleet(
    characterId: string,
    ships: BATTLESHIPPlacement[] | null,
  ): Promise<BATTLESHIPGameState>;
  BATTLESHIPMove(
    characterId: string,
    cells: Array<{ row: number; col: number }>,
  ): Promise<{ ok: boolean; error?: string; state: BATTLESHIPGameState }>;
  BATTLESHIPResign(characterId: string): Promise<BATTLESHIPGameState>;
  BATTLESHIPRematch(characterId: string): Promise<BATTLESHIPGameState>;
  BATTLESHIPShown(characterId: string, gameId: string, shots: number): Promise<void>;
  BATTLESHIPRetry(characterId: string): Promise<BATTLESHIPGameState>;
  BATTLESHIPEnd(characterId: string): Promise<void>;
  onBATTLESHIPState(cb: (state: BATTLESHIPGameState) => void): () => void;
}

function BATTLESHIPApi(): Partial<BATTLESHIPApi> {
  return window.sei as unknown as Partial<BATTLESHIPApi>;
}

const NOT_AVAILABLE = 'Fleet Battle is not available in this build yet.';

export interface BATTLESHIPStoreState {
  /** characterId → last authoritative snapshot from main. */
  games: Record<string, BATTLESHIPGameState | null>;
  /** Panel open intent BEFORE a game exists (pre-game setup card). */
  panelIntent: Record<string, boolean>;
  /** characterId → BATTLESHIPStart in flight. */
  starting: Record<string, boolean>;
  /** characterId → hydrate (BATTLESHIPGetState) already attempted. */
  hydrated: Record<string, boolean>;

  /** Open the Fleet Battle panel for a character (pre-game card if no game yet). */
  openPanel: (characterId: string) => void;
  /** Fetch any existing game once (resume after navigation / relaunch). */
  hydrate: (characterId: string) => Promise<void>;
  /** Start (or resume) a game. Throws on failure (e.g. Minecraft active). */
  start: (characterId: string, playerStarts?: boolean) => Promise<void>;
  /** The player's turn: every shot it has, in firing order. Returns main's verdict; state applies either way. */
  move: (characterId: string, cells: Array<{ row: number; col: number }>) => Promise<boolean>;
  /** The board has shown the first `shots` shots: main holds the play row and her lines for that. */
  shown: (characterId: string, gameId: string, shots: number) => void;
  /** Confirm the fleet drawn during placement (`null` = random) and start the battle. */
  placeFleet: (characterId: string, ships: BATTLESHIPPlacement[] | null) => Promise<boolean>;
  resign: (characterId: string) => Promise<void>;
  /**
   * New game against the same character (main alternates who fires first).
   * Throws when it is refused, like start: the panel says why.
   */
  rematch: (characterId: string) => Promise<void>;
  /** Run the character's failed turn again (placement or shot). */
  retry: (characterId: string) => Promise<void>;
  /** Close the panel. Ends any game in main (unfinished → 'abandoned'). */
  end: (characterId: string) => Promise<void>;
  /**
   * Account switch (260926): forget every game and open panel without calling
   * main, which already ended the games for the outgoing account.
   */
  resetForScope: () => void;
}

/** Push unsubscribers, torn down on HMR dispose. */
let offState: (() => void) | null = null;

export function isBATTLESHIPOpen(s: BATTLESHIPStoreState, characterId: string): boolean {
  return s.panelIntent[characterId] === true || !!s.games[characterId];
}

export const useBattleshipStore = create<BATTLESHIPStoreState>((set, get) => {
  const applyState = (state: BATTLESHIPGameState): void => {
    set((s) => {
      const prev = s.games[state.characterId];
      if (state.status === 'ended' && !prev && s.panelIntent[state.characterId] !== true) {
        return s;
      }
      return {
        games: { ...s.games, [state.characterId]: state },
      };
    });
  };

  try {
    offState = BATTLESHIPApi().onBATTLESHIPState?.(applyState) ?? null;
  } catch {
    /* preload without the Fleet Battle bridge — pushes just won't stream */
  }

  return {
    games: {},
    panelIntent: {},
    starting: {},
    hydrated: {},

    openPanel: (characterId) => {
      // Funnel step 1 (shape only). Once per open, not per re-render.
      if (get().panelIntent[characterId] !== true) {
        try {
          window.sei.track('battleship_panel_opened', { character_id: characterId });
        } catch {
          /* analytics is never load-bearing */
        }
      }
      set((s) => ({ panelIntent: { ...s.panelIntent, [characterId]: true } }));
      void get().hydrate(characterId);
    },

    hydrate: async (characterId) => {
      // Stopped on a model without tools: asking again is what lets her play on
      // once another one is picked (main, resumeWithNewModel).
      if (get().hydrated[characterId] && get().games[characterId]?.aiTurnFailed?.reason !== 'no_tools') return;
      set((s) => ({ hydrated: { ...s.hydrated, [characterId]: true } }));
      const fn = BATTLESHIPApi().BATTLESHIPGetState;
      if (!fn) return;
      try {
        const state = await fn(characterId);
        if (state) applyState(state);
      } catch {
        set((s) => ({ hydrated: { ...s.hydrated, [characterId]: false } }));
      }
    },

    start: async (characterId, playerStarts) => {
      const fn = BATTLESHIPApi().BATTLESHIPStart;
      if (!fn) throw new Error(t(NOT_AVAILABLE));
      set((s) => ({ starting: { ...s.starting, [characterId]: true } }));
      try {
        const state = await fn(characterId, { playerStarts });
        applyState(state);
        set((s) => ({ starting: { ...s.starting, [characterId]: false } }));
      } catch (err) {
        set((s) => ({ starting: { ...s.starting, [characterId]: false } }));
        throw err;
      }
    },

    move: async (characterId, cells) => {
      const fn = BATTLESHIPApi().BATTLESHIPMove;
      if (!fn) return false;
      try {
        const res = await fn(characterId, cells);
        applyState(res.state);
        return res.ok;
      } catch {
        return false;
      }
    },

    shown: (characterId, gameId, shots) => {
      // Never load-bearing: main stops waiting on its own.
      void Promise.resolve(BATTLESHIPApi().BATTLESHIPShown?.(characterId, gameId, shots)).catch(() => {});
    },

    placeFleet: async (characterId, ships) => {
      const fn = BATTLESHIPApi().BATTLESHIPPlaceFleet;
      if (!fn) return false;
      try {
        applyState(await fn(characterId, ships));
        return true;
      } catch {
        return false;
      }
    },

    resign: async (characterId) => {
      const fn = BATTLESHIPApi().BATTLESHIPResign;
      if (!fn) return;
      try {
        applyState(await fn(characterId));
      } catch {
        /* next push reconciles */
      }
    },

    rematch: async (characterId) => {
      const fn = BATTLESHIPApi().BATTLESHIPRematch;
      if (!fn) throw new Error(t(NOT_AVAILABLE));
      applyState(await fn(characterId));
    },

    retry: async (characterId) => {
      const fn = BATTLESHIPApi().BATTLESHIPRetry;
      if (!fn) return;
      try {
        applyState(await fn(characterId));
      } catch {
        /* next push reconciles */
      }
    },

    end: async (characterId) => {
      set((s) => ({
        panelIntent: { ...s.panelIntent, [characterId]: false },
        games: { ...s.games, [characterId]: null },
        hydrated: { ...s.hydrated, [characterId]: false },
      }));
      const fn = BATTLESHIPApi().BATTLESHIPEnd;
      if (!fn) return;
      try {
        await fn(characterId);
      } catch {
        /* already gone in main */
      }
    },

    resetForScope: () =>
      set({ games: {}, panelIntent: {}, starting: {}, hydrated: {} }),
  };
});

// Dev-only (Vite HMR): drop the stale instance's push listener before the
// re-executed module registers fresh ones.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    offState?.();
    offState = null;
  });
}
