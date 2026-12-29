/** What the town needs to know about the player's companions (T845). */
import { useEffect, useMemo } from 'react';
import type { Character } from '@shared/characterSchema';
import type { HomeNextStep } from '@shared/homeNextStep';
import { sei } from '../lib/ipcClient';
import { activeGameFor } from '../lib/gameLaunch';
import { isHomeCharacter, railParty } from '../lib/homeLibrary';
import { chooseHomeNextStep } from '../lib/homeNextStep';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useBackseatStore } from '../lib/stores/useBackseatStore';
import { useChessStore } from '../lib/stores/useChessStore';
import { useDataStore } from '../lib/stores/useDataStore';
import { isDrawActive, useDrawStore } from '../lib/stores/useDrawStore';
import { useHomeNextStepStore } from '../lib/stores/useHomeNextStepStore';
import { useLibraryStateStore } from '../lib/stores/useLibraryStateStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import type { Activity } from './people';

/** The same party the rail shows, most recently active first. */
export function useParty(): Character[] {
  const characters = useDataStore((s) => s.characters);
  const auth = useAuthStore((s) => s.state);
  const uid = auth.kind === 'signed_in' ? auth.user.id : null;
  const addedDefaultIds = useLibraryStateStore((s) => s.addedDefaultIds);
  const addedWorldIds = useLibraryStateStore((s) => s.addedWorldIds);
  return useMemo(
    () => railParty(characters.filter((c) => isHomeCharacter(c, uid, addedDefaultIds, addedWorldIds))),
    [characters, uid, addedDefaultIds, addedWorldIds],
  );
}

export interface LiveState {
  activityOf: (id: string) => Activity;
  /** Any game is running, with anyone: the town stops drawing for it. */
  gameRunning: boolean;
  sharing: boolean;
}

export function useLive(): LiveState {
  const summons = useDataStore((s) => s.summons);
  const chess = useChessStore((s) => s.games);
  const draw = useDrawStore();
  const callStatus = useVoiceStore((s) => s.status);
  const participants = useVoiceStore((s) => s.participants);
  const sharingFor = useBackseatStore((s) => s.sharingFor);
  const inGame = (id: string): boolean => {
    const kind = summons[id]?.kind;
    if (kind === 'online' || kind === 'connecting') return true;
    const game = chess[id];
    return (game != null && game.status !== 'ended') || isDrawActive(draw, id);
  };
  const onCall = callStatus === 'live' || callStatus === 'connecting' ? participants : [];
  return {
    activityOf: (id) => {
      if (sharingFor === id) return 'share';
      if (inGame(id)) return 'game';
      return onCall.includes(id) ? 'call' : null;
    },
    gameRunning: [...new Set([...Object.keys(summons), ...Object.keys(chess), ...Object.keys(draw.games)])].some(inGame),
    sharing: sharingFor !== null,
  };
}

/** The one "up next" card the classic home would show (lib/homeNextStep.ts). */
export function useQuest(party: readonly Character[]): HomeNextStep | null {
  const steps = useHomeNextStepStore((s) => s.steps);
  const dismissed = useHomeNextStepStore((s) => s.dismissed);
  const load = useHomeNextStepStore((s) => s.load);
  const summons = useDataStore((s) => s.summons);
  const callStatus = useVoiceStore((s) => s.status);
  const participants = useVoiceStore((s) => s.participants);
  const ids = party.map((c) => c.id);
  // Sorted: who chatted last must not re-read the plans (main takes 16 at most).
  const key = [...ids].sort().slice(0, 16).join(',');
  useEffect(() => {
    const list = key ? key.split(',') : [];
    void load(list);
    return sei.onHomeNextStepChanged(({ characterId }) => {
      if (list.includes(characterId)) void load(list);
    });
  }, [key, load]);
  const inCall = callStatus === 'live' || callStatus === 'connecting' ? participants : [];
  return chooseHomeNextStep(
    ids,
    steps,
    (id) =>
      inCall.includes(id) ||
      summons[id]?.kind === 'online' ||
      summons[id]?.kind === 'connecting' ||
      activeGameFor(id) != null,
    dismissed,
  );
}
