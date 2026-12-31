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
import { useDataStore } from '../lib/stores/useDataStore';
import { useIslandStore, type WhoAction } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import { residentOf, type PartyMember } from './people';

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

/** The Portal leads to the games of other makers, the Arcade to our own, the Play button to all of them. */
export function openPlay(id: string, at?: TownBuilding): void {
  closeBox();
  ui().openModal({ kind: 'games-picker', characterId: id, shown: at === 'portal' || at === 'arcade' ? at : 'all' });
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

/** Meet, create, import or browse. With a full party only browsing is left. */
export function openTerminal(partyFull: boolean): void {
  closeBox();
  if (partyFull) {
    // The same event the classic home sends when World is opened.
    sei.track('world_browsed');
    ui().setHomeTab('world');
    ui().navigate({ kind: 'home' });
  } else {
    ui().navigate({ kind: 'awaken' });
  }
}

function act(action: WhoAction, id: string, at?: TownBuilding): string | null {
  if (action === 'chat') openChat(id);
  else if (action === 'call') openCall(id);
  else if (action === 'play') openPlay(id, at);
  else return openShare(id);
  return null;
}

/** An action that needs a companion: straight there with one, else ask who. */
export function startAction(action: WhoAction, party: readonly PartyMember[], at?: TownBuilding): string | null {
  if (action === 'call') {
    const { participants, status } = useVoiceStore.getState();
    if (participants.length > 0 && (status === 'live' || status === 'connecting')) {
      closeBox();
      startOrOpenCall(participants[0]);
      return null;
    }
  }
  if (party.length === 0) {
    openTerminal(false);
    return null;
  }
  if (party.length === 1) return act(action, party[0].id, at);
  useIslandStore.getState().setBox({ kind: 'who', action, at });
  return null;
}

export function runWho(action: WhoAction, id: string, at?: TownBuilding): string | null {
  return act(action, id, at);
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
