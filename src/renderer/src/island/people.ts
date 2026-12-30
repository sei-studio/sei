/**
 * Who stands where in the town (T845), pure. Each party member has a house,
 * and stands at the place that matches what they are doing right now.
 */
import type { BuildingId, Person } from './sceneFactory';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { byJoining, housesOf, type TownMember, type TownSnapshot } from '@shared/town';

export { housesOf };

export const PLAYER_ID = 'player';
export const HOUSES = ['house1', 'house2', 'house3', 'house4', 'house5'] as const satisfies readonly BuildingId[];

export type PartyMember = TownMember;

export type Activity = 'game' | 'call' | 'share' | null;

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
export function standFor(id: string, house: BuildingId, activity: Activity, town: TownSnapshot | null): Pick<Person, 'at' | 'sit' | 'follows'> {
  const f = town?.figures[id];
  if (!f || activity === 'share' || activity === 'game' || (activity === 'call' && f.doing?.kind !== 'call')) return { at: placeFor(house, activity) };
  if (f.follow) return { at: f.at, follows: PLAYER_ID };
  return { at: f.at, ...(f.sit ? { sit: true } : {}) };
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
  town: TownSnapshot | null = null,
): Person[] {
  const figures = figuresFor(party);
  const homes = new Map([...housesOf(party)].map(([house, c]) => [c.id, house]));
  const people = byJoining(party).map(
    (c): Person => ({
      id: c.id,
      name: c.name,
      figure: figures.get(c.id)!,
      // Without a house: by the guild.
      ...standFor(c.id, homes.get(c.id) ?? 'guild', activityOf(c.id), town),
    }),
  );
  // `at` is where a figure stands when it first appears; the player's own
  // never changes, so walking around is never undone by an update.
  return [{ id: PLAYER_ID, name: playerName, figure: PLAYER_FIGURE, isPlayer: true, at: 'yourHouse' }, ...people];
}
