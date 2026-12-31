/** The one island account of this app, or null in a build without the island. Without imports, so asking loads nothing. */
import type { IslandAccount } from './account';

let current: IslandAccount | null = null;
let shown = false;

export function setIslandAccount(a: IslandAccount | null): void {
  current = a;
  if (shown) a?.show(true);
}
export const islandAccount = (): IslandAccount | null => current;
/** The window has the island as its home, or no longer (the same word town.ts gets). It may say so before all is loaded. */
export function islandAccountShown(on: boolean): void {
  shown = on;
  current?.show(on);
}
/** For the window: nothing is answered while the island is not its home. */
export const islandAccountShowing = (): IslandAccount | null => (shown ? current : null);
