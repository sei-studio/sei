/** The one quest book of this app, or null in a build without the island. Without imports, so asking loads nothing: every place that has something to tell calls these, and on the classic home nothing happens. */
import type { Quests } from './quests';

let current: Quests | null = null;
let shown = false;

export function setQuests(q: Quests | null): void {
  current = q;
  if (shown) q?.show(true);
}
/** The window has the island as its home, or no longer (the same word town.ts gets). */
export function questsShown(on: boolean): void {
  shown = on;
  current?.show(on);
}
/** Null while the island is not the home. */
export const quests = (): Quests | null => (shown ? current : null);

/** A row was written into a transcript: something may be proven by it. */
export const questsRow = (row: { role: string; clip?: unknown }): void => {
  if (row.role !== 'companion' || row.clip) quests()?.soon();
};
/** A running game told what happened in it (bot process, `{type:'deed'}`). What cannot be saved now waits there. */
export const questsDeed = (characterId: string, raw: unknown): void => void quests()?.deed(characterId, raw);
/** Older transcripts came to these companions of this profile. They are read from the beginning again, whatever is shown now. */
export const questsImported = (scope: string, ids: readonly string[]): Promise<void> => current?.imported(scope, ids) ?? Promise.resolve();
/** The island of the local profile belongs to this account now, and so does what still waits to be saved there. */
export const questsBrought = (scope: string): void => current?.brought(scope);
/** A transcript is about to be wiped: what is in it is counted now. Also when the classic home is shown, if there is an island. */
export const questsBeforeWipe = (): Promise<void> => current?.beforeWipe() ?? Promise.resolve();
