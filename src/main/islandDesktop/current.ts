/** The island on the desktop of this run, for ipc.ts. Null in a build without the island, or before it is wired. */
import type { IslandDesktop } from './desktop';

let now: IslandDesktop | null = null;
export const islandDesktop = (): IslandDesktop | null => now;
export function setIslandDesktop(d: IslandDesktop | null): void {
  now = d;
}
