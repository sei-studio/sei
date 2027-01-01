/**
 * Does the island on the desktop keep Sei running without a window (T904)? On
 * Windows closing the last window quits Sei otherwise, and the island with it.
 * Its own small file: the start of the app asks, and must not load the rest.
 */
let keeps = false;
export const islandKeepsSei = (): boolean => keeps;
export function setIslandKeepsSei(v: boolean): void {
  keeps = v;
}

let settled: Promise<unknown> = Promise.resolve();
/** The start of the app decides after this whether there is anything to show. */
export const islandSettled = (): Promise<void> => settled.then(
  () => {},
  () => {},
);
export function setIslandSettled(p: Promise<unknown>): void {
  settled = p;
}
