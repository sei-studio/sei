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
import type { IslandDesktopTown } from '../../shared/islandDesktop';
import { getCurrentAuthState } from '../auth/authState';
import { getBackseatState } from '../backseat/backseatService';
import { getCharacter } from '../characterStore';
import { BATTLESHIP_GAME_NAME, isBATTLESHIPActive } from '../battleship/battleshipService';
import { isChessActive } from '../chess/chessService';
import { CONNECT4_GAME_NAME, isCONNECT4Active } from '../connect4/connect4Service';
import { loadConfig } from '../configStore';
import { isDrawActive } from '../draw/drawService';
import { paths } from '../paths';
import { isCallActive } from '../voice/callState';
import { growSaved, initGrow, lookFor } from './grow';
import { rowsSince } from './growRows';
import type { QuestPerson } from '../quests/quests';
import { partyCards, type PartyCard } from './partyCards';
import { traitsOf } from './islandFacts';
import { growsFor, initTown, townBuilt, townForDesk, townReport } from './town';

/** `board`: the name of another game of ours that is open with her. */
export function doingFrom(o: { status: BotStatus | undefined; chess: boolean; draw: boolean; board?: string | null; share: boolean; call: boolean }): TownDoing | null {
  if (o.share) return { kind: 'share' };
  const s = o.status;
  if (s?.kind === 'online' || s?.kind === 'connecting') {
    return { kind: 'game', game: gameDisplayName(s.game ?? 'minecraft'), ...(s.kind === 'connecting' ? { waiting: true } : {}) };
  }
  if (o.chess) return { kind: 'chess' };
  if (o.draw) return { kind: 'draw' };
  if (o.board) return { kind: 'board', game: o.board };
  return o.call ? { kind: 'call' } : null;
}

const boardOf = (id: string): string | null => (isCONNECT4Active(id) ? CONNECT4_GAME_NAME : isBATTLESHIPActive(id) ? BATTLESHIP_GAME_NAME : null);

export function wireTown(deps: { statusOf(characterId: string): BotStatus | undefined; send(channel: string, payload: unknown): void; changed?(): void }): { people(): Promise<QuestPerson[]>; forDesk(): Promise<Omit<IslandDesktopTown, 'season'> | null> } {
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
  const doingOf = (id: string): TownDoing | null =>
    doingFrom({ status: deps.statusOf(id), chess: isChessActive(id), draw: isDrawActive(id), board: boardOf(id), share: getBackseatState(id) !== null, call: isCallActive(id) });
  initTown({
    config: loadConfig,
    party: async (cfg) => (await party(cfg)).map((c) => ({ id: c.id, name: c.name, created: c.created, traits: traitsOf(c.id, { look: lookOf(cfg, c.id), about: c.about }) })),
    unread: cards.unread,
    doingOf,
    changed: (s) => {
      deps.send(IpcChannel.town.changed, s);
      deps.changed?.();
    },
    gesture: (e) => deps.send(IpcChannel.town.gesture, e),
  });
  return {
    // For the island on the desktop (main/islandDesktop). It looks and changes nothing.
    forDesk: async () => {
      const cfg = await loadConfig(),
        now = await townForDesk();
      if (!now) return null;
      const all = await party(cfg),
        ids = new Set(all.map((c) => c.id));
      return {
        party: all.map((c) => ({ id: c.id, name: c.name, created: c.created })),
        look: cfg.island_look ?? null,
        looks: Object.fromEntries(Object.entries(cfg.island_looks ?? {}).filter(([id]) => ids.has(id))),
        doing: Object.fromEntries(all.flatMap((c) => { const d = doingOf(c.id); return d ? [[c.id, d.kind] as const] : []; })),
        snapshot: now.snapshot,
        playerAt: now.playerAt,
        growth: now.growth ?? (await growSaved()),
      };
    },
    // For the quest book (main/quests).
    people: async () => {
      const cfg = await loadConfig();
      const all = await party(cfg), auth = getCurrentAuthState();
      const me = auth.kind === 'signed_in' ? auth.user.id : null, housed = new Set([...housesOf(all).values()].map((c) => c.id));
      return all.map((c) => ({
        id: c.id, name: c.name, housed: housed.has(c.id), created: Date.parse(c.created ?? '') || 0,
        own: !c.is_default && !(cfg.added_world_ids ?? []).includes(c.id) && (!c.owner || !me || c.owner === me),
      }));
    },
  };
}
