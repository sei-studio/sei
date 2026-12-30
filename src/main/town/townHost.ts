/**
 * What the town (town.ts) needs from the running app (T845): the party, the
 * home view, and what every companion is doing with the player right now.
 * Only imported in a build that has the island.
 */
import type { BotStatus } from '../../shared/ipc';
import { IpcChannel } from '../../shared/ipc';
import { countsAsHomeSlot } from '../../shared/characterSchema';
import { gameDisplayName } from '../../shared/homeNextStep';
import type { TownDoing } from '../../shared/town';
import { getCurrentAuthState } from '../auth/authState';
import { getBackseatState } from '../backseat/backseatService';
import { getCharacter } from '../characterStore';
import { isChessActive } from '../chess/chessService';
import { loadConfig } from '../configStore';
import { isDrawActive } from '../draw/drawService';
import { paths } from '../paths';
import { isCallActive } from '../voice/callState';
import { partyCards } from './partyCards';
import { initTown } from './town';

export function doingFrom(o: { status: BotStatus | undefined; chess: boolean; draw: boolean; share: boolean; call: boolean }): TownDoing | null {
  if (o.share) return { kind: 'share' };
  const s = o.status;
  if (s?.kind === 'online' || s?.kind === 'connecting') {
    return { kind: 'game', game: gameDisplayName(s.game ?? 'minecraft'), ...(s.kind === 'connecting' ? { waiting: true } : {}) };
  }
  if (o.chess) return { kind: 'chess' };
  if (o.draw) return { kind: 'draw' };
  return o.call ? { kind: 'call' } : null;
}

export function wireTown(deps: { statusOf(characterId: string): BotStatus | undefined; send(channel: string, payload: unknown): void }): void {
  const cards = partyCards({ dir: () => paths.charactersDir(), read: getCharacter });
  initTown({
    config: loadConfig,
    async party(cfg) {
      const auth = getCurrentAuthState();
      const opts = {
        currentUserId: auth.kind === 'signed_in' ? auth.user.id : null,
        addedDefaultIds: new Set(cfg.added_default_ids ?? []),
        addedWorldIds: new Set(cfg.added_world_ids ?? []),
      };
      return (await cards()).filter((c) => countsAsHomeSlot(c, opts)).map((c) => ({ id: c.id, name: c.name, created: c.created }));
    },
    doingOf: (id) =>
      doingFrom({ status: deps.statusOf(id), chess: isChessActive(id), draw: isDrawActive(id), share: getBackseatState(id) !== null, call: isCallActive(id) }),
    changed: (s) => deps.send(IpcChannel.town.changed, s),
    gesture: (e) => deps.send(IpcChannel.town.gesture, e),
  });
}
