/**
 * Who stands where in the town (T845), pure. Each party member has a house,
 * and stands at the place that matches what they are doing right now.
 */
import type { Look } from './figure/look';
import type { BuildingId, Person } from './sceneFactory';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { byJoining, housesOf, placeOfDoing, rosterOf, type Roster, type TownMember, type TownSnapshot } from '@shared/town';
import { playOf } from '@shared/townActs';

export { byJoining, housesOf };

export const PLAYER_ID = 'player';
export const HOUSES = ['house1', 'house2', 'house3', 'house4', 'house5'] as const satisfies readonly BuildingId[];

export type PartyMember = TownMember;

export type Activity = 'game' | 'call' | 'share' | null;

/**
 * Whom a button means that names nobody: the companion the player was with
 * last (the party comes in that order). Before the first chat that is Sui.
 */
export function lastWith<T extends PartyMember & { last_launched?: string | null; last_chatted?: string | null }>(party: readonly T[]): T | null {
  const first = party[0] ?? null;
  if (!first || first.last_chatted || first.last_launched) return first;
  return party.find((c) => c.id === DEFAULT_CHARACTER_UUIDS.sui) ?? first;
}

/** The party member living in this house, or null when it stands empty. */
export function residentOf<T extends PartyMember>(party: readonly T[], house: BuildingId): T | null {
  return housesOf(party).get(house) ?? null;
}

function placeFor(house: BuildingId, activity: Activity): BuildingId {
  if (activity === 'share') return 'tower';
  if (activity === 'call') return 'campfire';
  if (activity === 'game') return 'portal';
  return house;
}

/**
 * Where a companion belongs now. The main process says it (town), but a game,
 * a share or a call it has not heard of yet counts at once.
 */
export function standFor(id: string, house: BuildingId, activity: Activity, town: TownSnapshot | null, roster?: Roster): Pick<Person, 'at' | 'sit' | 'follows' | 'own'> {
  const f = town?.figures[id];
  // Our own games are played at the Arcade, every other one behind the Portal.
  if (activity === 'game' && f?.doing && placeOfDoing(f.doing) === 'arcade') return { at: f.at };
  if (!f || activity === 'share' || activity === 'game' || (activity === 'call' && f.doing?.kind !== 'call')) return { at: placeFor(house, activity) };
  if (f.follow) return { at: f.at, follows: PLAYER_ID };
  if (f.to !== undefined) return { at: f.at, follows: f.to };
  const own = f.own && roster ? playOf(f.own, id, roster) : null;
  return { at: f.at, ...(f.sit ? { sit: true } : {}), ...(own ? { own } : {}) };
}

/** The player, until they make their own. */
export const PLAYER_FIGURE = 'kai';

/** Companions with a figure drawn for them. */
export const OWN_FIGURES: Record<string, string> = {
  [DEFAULT_CHARACTER_UUIDS.sui]: 'sui',
  [DEFAULT_CHARACTER_UUIDS.lyra]: 'lyra',
};

/** What the people wear: `you` is the player's own look, null until they made one. */
export interface Looks {
  you: Look | null;
  /** Without one here a companion is still being looked at, and comes into the town a moment later. */
  companions: ReadonlyMap<string, Look>;
}

export function townPeople(
  party: readonly PartyMember[],
  playerName: string,
  activityOf: (id: string) => Activity,
  looks: Looks,
  town: TownSnapshot | null = null,
): Person[] {
  const homes = new Map([...housesOf(party)].map(([house, c]) => [c.id, house]));
  const roster = rosterOf(party, playerName);
  const people = byJoining(party).flatMap((c): Person[] => {
    const look = looks.companions.get(c.id);
    const figure = OWN_FIGURES[c.id] ?? (look && JSON.stringify(look));
    if (!figure) return [];
    // Without a house: by the guild.
    return [{ id: c.id, name: c.name, figure, ...standFor(c.id, homes.get(c.id) ?? 'guild', activityOf(c.id), town, roster) }];
  });
  // `at` is where a figure stands when it first appears; the player's own
  // never changes, so walking around is never undone by an update.
  return [{ id: PLAYER_ID, name: playerName, figure: looks.you ? JSON.stringify(looks.you) : PLAYER_FIGURE, isPlayer: true, at: 'yourHouse' }, ...people];
}
