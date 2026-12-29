/**
 * Who stands where in the town (T845), pure. Each party member has a house,
 * and stands at the place that matches what they are doing right now.
 */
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

/** The player, until they can make their own. */
export const PLAYER_FIGURE = 'kai';

/** Companions with a figure of their own. Marv has none yet: the knight in red armour is the nearest. */
export const OWN_FIGURES: Record<string, string> = {
  [DEFAULT_CHARACTER_UUIDS.sui]: 'sui',
  [DEFAULT_CHARACTER_UUIDS.lyra]: 'lyra',
  [DEFAULT_CHARACTER_UUIDS.marv]: 'dag',
};

/** Townspeople who stand in for everybody else until companions get their own. */
export const STAND_INS: readonly string[] = [
  'amara', 'bea', 'bo', 'elio', 'finn', 'greta', 'hana', 'ines', 'jude', 'kit', 'leila',
  'moe', 'noor', 'otto', 'pavel', 'rafi', 'suri', 'theo', 'vera', 'wren', 'yusuf',
];

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

/** A figure per companion: always the same one for the same companion, and no two alike in one party. */
export function figuresFor(party: readonly PartyMember[]): Map<string, string> {
  const figures = new Map<string, string>();
  const used = new Set<string>();
  for (const c of byJoining(party)) {
    let figure = OWN_FIGURES[c.id];
    for (let i = 0; !figure && i < STAND_INS.length; i++) {
      const next = STAND_INS[(hash(c.id) + i) % STAND_INS.length];
      if (!used.has(next)) figure = next;
    }
    figure ??= STAND_INS[hash(c.id) % STAND_INS.length];
    used.add(figure);
    figures.set(c.id, figure);
  }
  return figures;
}

export function townPeople(
  party: readonly PartyMember[],
  playerName: string,
  activityOf: (id: string) => Activity,
): Person[] {
  const figures = figuresFor(party);
  const homes = new Map([...housesOf(party)].map(([house, c]) => [c.id, house]));
  const people = byJoining(party).map(
    (c): Person => ({
      id: c.id,
      name: c.name,
      figure: figures.get(c.id)!,
      // Without a house: by the guild.
      at: placeFor(homes.get(c.id) ?? 'guild', activityOf(c.id)),
    }),
  );
  // `at` is where a figure stands when it first appears; the player's own
  // never changes, so walking around is never undone by an update.
  return [{ id: PLAYER_ID, name: playerName, figure: PLAYER_FIGURE, isPlayer: true, at: 'yourHouse' }, ...people];
}
