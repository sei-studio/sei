/**
 * What the town opens (T845). Every one of these goes through the same
 * functions the classic home and the chat header use, so gates (cross-launch,
 * vision, permissions, voice install) hold here too.
 */
import type { TownBuilding } from '@shared/town';
import { sei } from '../lib/ipcClient';
import { t } from '../lib/i18n';
import { isGameSurfaceOpen, startOrOpenCall } from '../lib/callLaunch';
import { launchBackseat } from '../lib/gameLaunch';
import { visionBlocked, visionGateReason } from '../lib/visionGate';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useDataStore } from '../lib/stores/useDataStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import { trackPart } from './hud/track';
import { lastWith, residentOf, type PartyMember } from './people';

const ui = (): ReturnType<typeof useUiStore.getState> => useUiStore.getState();
const closeBox = (): void => useIslandStore.getState().setBox(null);

/** A background freshness check, the same one a classic party card runs. */
function prepare(id: string): void {
  void sei
    .charsOpenPrepare(id)
    .then(() => useDataStore.getState().refreshCharacter(id))
    .catch((err) => {
      console.warn(`[sei] open prepare failed for ${id}: ${(err as Error).message}`);
    });
}

export function openChat(id: string): void {
  closeBox();
  ui().navigate({ kind: 'chat', characterId: id });
  prepare(id);
}

/** The plan page, from the words that the playtime is used up. `topUp`: there is no plan above theirs. */
export function openPlans(topUp: boolean): void {
  closeBox();
  if (topUp) useCreditsStore.getState().requestTopUp();
  ui().navigate({ kind: 'credits', from: 'cap_popup' });
}

export function openPage(id: string): void {
  closeBox();
  // Not opened from a chat, so the page's own back button closes it.
  ui().setChatReturnId(null);
  ui().navigate({ kind: 'character', id });
}

export function openCall(id: string): void {
  closeBox();
  // With a game open the call starts inside that game's screen, so show it.
  if (isGameSurfaceOpen(id)) openChat(id);
  startOrOpenCall(id);
}

/** The Portal has the games of other makers, the Arcade our own, the Play button all of them. */
export function openPlay(id: string, at?: TownBuilding): void {
  closeBox();
  if (at === 'portal' || at === 'arcade') ui().navigate({ kind: at, characterId: id });
  else ui().openModal({ kind: 'games-picker', characterId: id });
}

/** Returns a line to show when the current model cannot look at a screen. */
export function openShare(id: string): string | null {
  closeBox();
  const { llmVision, llmModel } = ui();
  if (visionBlocked(llmVision)) return visionGateReason(t, 'backseat', llmModel);
  launchBackseat(id);
  return null;
}

export function openLook(): void {
  closeBox();
  ui().navigate({ kind: 'look' });
}

export function openQuests(tab?: 'titles'): void {
  closeBox();
  ui().navigate({ kind: 'quests', ...(tab ? { tab } : {}) });
}

/** Meet, create, import or browse. With a full party only browsing is left. */
export function openTerminal(partyFull: boolean): void {
  if (partyFull) return openWorld();
  closeBox();
  ui().navigate({ kind: 'awaken' });
}

/** The companions other people made. */
export function openWorld(): void {
  closeBox();
  // The same event the classic home sends when World is opened.
  sei.track('world_browsed');
  ui().setHomeTab('world');
  ui().navigate({ kind: 'home' });
}

/** The small panel before a call. It never dials by itself. */
export function openCallPanel(id: string): void {
  useIslandStore.getState().setBox({ kind: 'call', characterId: id });
}

/** Opens a box of a corner, or closes it when it is the one that is open. */
function toggle(kind: 'card' | 'letters'): void {
  const { box, setBox } = useIslandStore.getState();
  if (box?.kind === kind) return setBox(null);
  setBox({ kind });
  trackPart(kind, 'opened');
}
export const toggleCard = (): void => toggle('card');
export const toggleLetters = (): void => toggle('letters');

export function toggleLabels(): void {
  const s = useIslandStore.getState();
  if (!s.labels) {
    s.setBox(null);
    trackPart('labels', 'opened');
  }
  s.setLabels(!s.labels);
}

export type TownAction = 'chat' | 'call' | 'play' | 'share';

/** An action that needs a companion opens with the last one (lastWith); the page it opens has the others. Returns a line to show, if any. */
export function startAction(action: TownAction, party: readonly PartyMember[], at?: TownBuilding): string | null {
  const { participants, status } = useVoiceStore.getState();
  const onCall = participants.length > 0 && (status === 'live' || status === 'connecting') ? participants[0] : null;
  if (action === 'call' && onCall) {
    closeBox();
    startOrOpenCall(onCall);
    return null;
  }
  if (action === 'call' && at === undefined && useIslandStore.getState().box?.kind === 'call') {
    closeBox();
    return null;
  }
  // A share belongs to the call that is running.
  const who = (action === 'share' && party.find((c) => c.id === onCall)) || lastWith(party);
  if (!who) openTerminal(false);
  else if (action === 'chat') openChat(who.id);
  else if (action === 'call') openCallPanel(who.id);
  else if (action === 'play') openPlay(who.id, at);
  else return openShare(who.id);
  return null;
}

/** A click on a building: every one opens something, at once. Returns a line to show, if any. */
export function openBuilding(id: TownBuilding, o: { party: readonly PartyMember[]; partyFull: boolean }): string | null {
  const setBox = useIslandStore.getState().setBox;
  switch (id) {
    case 'portal':
    case 'arcade':
      return startAction('play', o.party, id);
    case 'campfire':
      return startAction('call', o.party, id);
    case 'tower':
      return startAction('share', o.party, id);
    case 'terminal':
      openTerminal(o.partyFull);
      return null;
    case 'yourHouse':
      setBox({ kind: 'your-house' });
      return null;
    case 'guild':
      openQuests();
      return null;
    case 'workshop':
      setBox({ kind: id });
      return null;
    default: {
      const who = residentOf(o.party, id);
      if (who) openPage(who.id);
      else setBox({ kind: 'empty-house', at: id });
      return null;
    }
  }
}
