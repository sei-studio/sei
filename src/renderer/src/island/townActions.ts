/**
 * What the town opens (T845). Every one of these goes through the same
 * functions the classic home and the chat header use, so gates (cross-launch,
 * vision, permissions, voice install) hold here too.
 */
import type { BuildingId } from './sceneFactory';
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

export function openPlay(id: string): void {
  closeBox();
  ui().openModal({ kind: 'games-picker', characterId: id });
}

/** Returns a line to show when the current model cannot look at a screen. */
export function openShare(id: string): string | null {
  closeBox();
  const { llmVision, llmModel } = ui();
  if (visionBlocked(llmVision)) return visionGateReason(t, 'backseat', llmModel);
  launchBackseat(id);
  return null;
}

/** Meet, create, import or browse. With a full party only browsing is left. */
export function openTerminal(partyFull: boolean): void {
  closeBox();
  if (partyFull) {
    ui().setHomeTab('world');
    ui().navigate({ kind: 'home' });
  } else {
    ui().navigate({ kind: 'awaken' });
  }
}

function act(action: WhoAction, id: string): string | null {
  if (action === 'chat') openChat(id);
  else if (action === 'call') openCall(id);
  else if (action === 'play') openPlay(id);
  else return openShare(id);
  return null;
}

/** An action that needs a companion: straight there with one, else ask who. */
export function startAction(action: WhoAction, party: readonly PartyMember[]): string | null {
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
  if (party.length === 1) return act(action, party[0].id);
  useIslandStore.getState().setBox({ kind: 'who', action });
  return null;
}

export function runWho(action: WhoAction, id: string): string | null {
  return act(action, id);
}

export type BuildingResult = { walk: boolean; note: string | null };

/** A click on a building. `walk`: nothing to open yet, the figure goes there. */
export function openBuilding(
  id: BuildingId,
  o: { party: readonly PartyMember[]; partyFull: boolean; hasQuest: boolean },
): BuildingResult {
  const opened = (note: string | null = null): BuildingResult => ({ walk: false, note });
  switch (id) {
    case 'portal':
      return opened(startAction('play', o.party));
    case 'campfire':
      return opened(startAction('call', o.party));
    case 'tower':
      return opened(startAction('share', o.party));
    case 'terminal':
      openTerminal(o.partyFull);
      return opened();
    case 'yourHouse':
      closeBox();
      ui().navigate({ kind: 'settings' });
      return opened();
    case 'guild':
      if (!o.hasQuest) return { walk: true, note: null };
      useIslandStore.getState().setBox({ kind: 'guild' });
      return opened();
    case 'workshop':
      return { walk: true, note: null };
    default: {
      const who = residentOf(o.party, id);
      if (!who) return { walk: true, note: null };
      openPage(who.id);
      return opened();
    }
  }
}
