/**
 * What the town (town.ts) needs from the running app (T845): the party, the
 * home view, and what every companion is doing with the player right now.
 * Only imported in a build that has the island.
 */
import type { BotStatus } from '../../shared/ipc';
import { IpcChannel } from '../../shared/ipc';
import { countsAsHomeSlot } from '../../shared/characterSchema';
import { gameDisplayName } from '../../shared/homeNextStep';
import { housesOf, type TownDoing } from '../../shared/town';
import path from 'node:path';
import type { UserConfig } from '../../shared/characterSchema';
import { getCurrentAuthState } from '../auth/authState';
import { getBackseatState } from '../backseat/backseatService';
import { getCharacter } from '../characterStore';
import { isChessActive } from '../chess/chessService';
import { loadConfig } from '../configStore';
import { isDrawActive } from '../draw/drawService';
import { paths } from '../paths';
import { isCallActive } from '../voice/callState';
import { initGrow, lookFor } from './grow';
import { rowsSince } from './growRows';
import { partyCards, type PartyCard } from './partyCards';
import { traitsOf } from './islandFacts';
import { growsFor, initTown, townBuilt, townReport } from './town';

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
  const party = async (cfg: Pick<UserConfig, 'added_default_ids' | 'added_world_ids'>): Promise<PartyCard[]> => {
    const auth = getCurrentAuthState();
    const opts = {
      currentUserId: auth.kind === 'signed_in' ? auth.user.id : null,
      addedDefaultIds: new Set(cfg.added_default_ids ?? []),
      addedWorldIds: new Set(cfg.added_world_ids ?? []),
    };
    return (await cards()).filter((c) => countsAsHomeSlot(c, opts));
  };
  const lookOf = (cfg: Pick<UserConfig, 'island_looks'>, id: string): Record<string, unknown> | null =>
    lookFor(id, (cfg.island_looks?.[id] as { look?: Record<string, unknown> } | undefined)?.look);
  initGrow({
    ...growsFor(async () => {
      const cfg = await loadConfig();
      const all = await party(cfg);
      const housed = new Map([...housesOf(all)].map(([house, c]) => [c.id, house]));
      return all.map((c) => ({ id: c.id, housed: housed.has(c.id), house: housed.get(c.id), look: lookOf(cfg, c.id), about: c.about }));
    }),
    unread: cards.unread,
    rows: (id, from) => rowsSince(path.join(paths.memoryDir(id), 'chat.jsonl'), from),
    told: (news, by) => void townBuilt(news, by).catch(() => {}),
    report: townReport,
  });
  initTown({
    config: loadConfig,
    party: async (cfg) => (await party(cfg)).map((c) => ({ id: c.id, name: c.name, created: c.created, traits: traitsOf(c.id, { look: lookOf(cfg, c.id), about: c.about }) })),
    unread: cards.unread,
    doingOf: (id) =>
      doingFrom({ status: deps.statusOf(id), chess: isChessActive(id), draw: isDrawActive(id), share: getBackseatState(id) !== null, call: isCallActive(id) }),
    changed: (s) => deps.send(IpcChannel.town.changed, s),
    gesture: (e) => deps.send(IpcChannel.town.gesture, e),
  });
}
