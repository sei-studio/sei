/**
 * Who stands where in the town (T845), pure. Each party member has a house,
 * and stands at the place that matches what they are doing right now.
 */
import type { Look } from './figure/look';
import type { BuildingId, Person } from './sceneFactory';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';

export const PLAYER_ID = 'player';
export const HOUSES = ['house1', 'house2', 'house3', 'house4', 'house5'] as const satisfies readonly BuildingId[];

export interface PartyMember {
  id: string;
  name: string;
  created?: string | null;
}

export type Activity = 'game' | 'call' | 'share' | null;

/** House 1 is drawn as Sui's: her cloak is the roof. */
const SUI_HOUSE = 'house1';
/** The order the others move in; hers comes last, so nobody has to leave it when she joins later. */
const FREE_HOUSES: readonly BuildingId[] = ['house2', 'house3', 'house4', 'house5', SUI_HOUSE];

function byJoining<T extends PartyMember>(party: readonly T[]): T[] {
  return party.slice().sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
}

/**
 * Whose house is whose. Follows who joined first, so nobody moves when
 * somebody chats. A party over the houses (an old import) leaves the
 * last ones without.
 */
export function housesOf<T extends PartyMember>(party: readonly T[]): Map<BuildingId, T> {
  const homes = new Map<BuildingId, T>();
  const sui = party.find((c) => c.id === DEFAULT_CHARACTER_UUIDS.sui);
  if (sui) homes.set(SUI_HOUSE, sui);
  const free = FREE_HOUSES.filter((h) => !homes.has(h));
  byJoining(party.filter((c) => c !== sui)).forEach((c, i) => {
    if (free[i]) homes.set(free[i], c);
  });
  return homes;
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
): Person[] {
  const homes = new Map([...housesOf(party)].map(([house, c]) => [c.id, house]));
  const people = byJoining(party).flatMap((c): Person[] => {
    const look = looks.companions.get(c.id);
    const figure = OWN_FIGURES[c.id] ?? (look && JSON.stringify(look));
    if (!figure) return [];
    // Without a house: by the guild.
    return [{ id: c.id, name: c.name, figure, at: placeFor(homes.get(c.id) ?? 'guild', activityOf(c.id)) }];
  });
  // `at` is where a figure stands when it first appears; the player's own
  // never changes, so walking around is never undone by an update.
  return [{ id: PLAYER_ID, name: playerName, figure: looks.you ? JSON.stringify(looks.you) : PLAYER_FIGURE, isPlayer: true, at: 'yourHouse' }, ...people];
}
