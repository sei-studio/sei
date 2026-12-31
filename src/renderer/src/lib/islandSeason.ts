/**
 * The island in snow or green (T904): the same for everybody, kept on this computer. Until the player chose, it is winter from December to
 * February.
 */
export type Season = 'winter' | 'green';
const KEY = 'sei.islandSeason';

export function readSeason(): Season | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'winter' || v === 'green' ? v : null;
  } catch {
    return null;
  }
}

export function keepSeason(v: Season): void {
  try {
    window.localStorage.setItem(KEY, v);
  } catch {
    /* the choice still holds until the app closes */
  }
}

export function seasonAt(chosen: Season | null, now = new Date()): Season {
  return chosen ?? (now.getMonth() === 11 || now.getMonth() < 2 ? 'winter' : 'green');
}
