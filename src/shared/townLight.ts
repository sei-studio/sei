/**
 * What the classic app and every chat turn need of the town (T904): this file is in the first load of everybody, town.ts with all it knows
 * of the days there only where the island is really the home.
 */
export interface TownMember {
  id: string;
  name: string;
  created?: string | null;
}

/** The order everywhere: who joined first. */
export function byJoining<T extends TownMember>(party: readonly T[]): T[] {
  return party.slice().sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
}

/** What the tool of the town is called in a turn. */
export const TOWN_TOOL_NAME = 'island';
