/** What the town needs to know about the player's companions (T845). */
import { useEffect } from 'react';
import type { Character } from '@shared/characterSchema';
import type { HomeNextStep } from '@shared/homeNextStep';
import { sei } from '../lib/ipcClient';
import { activeGameFor } from '../lib/gameLaunch';
import { chooseHomeNextStep } from '../lib/homeNextStep';
import { useBackseatStore } from '../lib/stores/useBackseatStore';
import { useBattleshipStore } from '../lib/stores/useBattleshipStore';
import { useChessStore } from '../lib/stores/useChessStore';
import { useConnect4Store } from '../lib/stores/useConnect4Store';
import { useDataStore } from '../lib/stores/useDataStore';
import { isDrawActive, useDrawStore } from '../lib/stores/useDrawStore';
import { useHomeNextStepStore } from '../lib/stores/useHomeNextStepStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import type { Activity } from './people';

export { useParty } from '../lib/useHomeParty';

export interface LiveState {
  activityOf: (id: string) => Activity;
  /** Any game is running, with anyone: the town stops drawing for it. */
  gameRunning: boolean;
  sharing: boolean;
}

export function useLive(): LiveState {
  const summons = useDataStore((s) => s.summons);
  const chess = useChessStore((s) => s.games);
  const four = useConnect4Store((s) => s.games);
  const fleet = useBattleshipStore((s) => s.games);
  const draw = useDrawStore();
  const callStatus = useVoiceStore((s) => s.status);
  const participants = useVoiceStore((s) => s.participants);
  const sharingFor = useBackseatStore((s) => s.sharingFor);
  const inGame = (id: string): boolean => {
    const kind = summons[id]?.kind;
    if (kind === 'online' || kind === 'connecting') return true;
    return [chess[id], four[id], fleet[id]].some((game) => game != null && game.status !== 'ended') || isDrawActive(draw, id);
  };
  const onCall = callStatus === 'live' || callStatus === 'connecting' ? participants : [];
  return {
    activityOf: (id) => {
      if (sharingFor === id) return 'share';
      if (inGame(id)) return 'game';
      return onCall.includes(id) ? 'call' : null;
    },
    gameRunning: [...new Set([summons, chess, four, fleet, draw.games].flatMap((all) => Object.keys(all)))].some(inGame),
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
