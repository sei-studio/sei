/**
 * Who stands where in the town (T845), pure. Each party member has a house,
 * and stands at the place that matches what they are doing right now.
 */
import type { BuildingId, Person } from './sceneFactory';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';

export const PLAYER_ID = 'player';
export const HOUSES = ['house1', 'house2', 'house3', 'house4'] as const satisfies readonly BuildingId[];

export interface PartyMember {
  id: string;
  name: string;
  created?: string | null;
}

export type Activity = 'game' | 'call' | 'share' | null;

/** Houses follow who joined first, so nobody moves when somebody chats. */
export function houseOrder<T extends PartyMember>(party: readonly T[]): T[] {
  return party.slice().sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
}

/** The party member living in this house, or null when it stands empty. */
export function residentOf<T extends PartyMember>(party: readonly T[], house: BuildingId): T | null {
  const i = (HOUSES as readonly BuildingId[]).indexOf(house);
  return i < 0 ? null : (houseOrder(party)[i] ?? null);
}

function placeFor(house: BuildingId, activity: Activity): BuildingId {
  if (activity === 'share') return 'tower';
  if (activity === 'call') return 'campfire';
  if (activity === 'game') return 'portal';
  return house;
}

const FIGURES: Record<string, string> = {
  [DEFAULT_CHARACTER_UUIDS.sui]: 'sui',
  [DEFAULT_CHARACTER_UUIDS.lyra]: 'lyra',
  [DEFAULT_CHARACTER_UUIDS.marv]: 'marv',
};

/** The figure's sprite name. Companions without one share 'companion'. */
export function figureFor(id: string): string {
  return FIGURES[id] ?? 'companion';
}

export function townPeople(
  party: readonly PartyMember[],
  playerName: string,
  activityOf: (id: string) => Activity,
): Person[] {
  const people = houseOrder(party).map(
    (c, i): Person => ({
      id: c.id,
      name: c.name,
      figure: figureFor(c.id),
      // A party over the four houses (an old import) waits by the guild.
      at: placeFor(HOUSES[i] ?? 'guild', activityOf(c.id)),
    }),
  );
  // `at` is where a figure stands when it first appears; the player's own
  // never changes, so walking around is never undone by an update.
  return [{ id: PLAYER_ID, name: playerName, figure: 'player', isPlayer: true, at: 'yourHouse' }, ...people];
}
