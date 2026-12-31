/** The Arcade and the Portal (T904): whom one plays with and which game is chosen are in the view, so the way back finds both as they were. */
import { useCallback, useEffect } from 'react';
import type { Character } from '@shared/characterSchema';
import { byJoining } from '@shared/town';
import { useT } from '../lib/i18n';
import { useUiStore, type View } from '../lib/stores/useUiStore';
import { gameLockReason } from '../lib/visionGate';
import { closePanel } from './panelNav';
import { lastWith } from './people';
import { useParty } from './useParty';

export type PlaceView = Extract<View, { kind: 'arcade' | 'portal' }>;

export interface Place {
  /** Null for the moment before the page closes: the last companion was removed. */
  who: Character | null;
  party: Character[];
  go: (to: { characterId?: string; game?: string }) => void;
  /** Why this game cannot be played with the model in use, or null. */
  lockOf: (id: string | undefined) => string | null;
}

export function usePlace(view: PlaceView): Place {
  const t = useT();
  const party = useParty();
  const llmVision = useUiStore((s) => s.llmVision);
  const llmModel = useUiStore((s) => s.llmModel);
  const who = party.find((c) => c.id === view.characterId) ?? lastWith(party);
  const nobody = who === null;
  useEffect(() => {
    if (nobody) closePanel();
  }, [nobody]);
  const go = useCallback((to: { characterId?: string; game?: string }): void => useUiStore.getState().navigate({ ...view, ...to }), [view]);
  return { who, party: byJoining(party), go, lockOf: (id) => (id ? gameLockReason(t, id, llmVision, llmModel) : null) };
}
