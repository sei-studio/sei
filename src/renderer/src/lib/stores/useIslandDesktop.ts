/**
 * The island on the desktop (T904), as the window sees it: whether it is there
 * and where. Null while it is not known, and for good where there is none.
 * The main process decides (src/main/islandDesktop).
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { IslandDesktopChange, IslandDesktopStatus } from '@shared/islandDesktop';
import { sei } from '../ipcClient';
import { readSeason } from '../islandSeason';

export const useIslandDesktopStore = create<{ status: IslandDesktopStatus | null }>(() => ({ status: null }));

let heard = false;
const keep = (status: IslandDesktopStatus | null | undefined): void => {
  if (status) useIslandDesktopStore.setState({ status });
};
/** The dev pages have no such part. */
const api = (): typeof sei.islandDesktop | undefined => sei.islandDesktop;

/** Why it is not where the player put it, in words (to be translated), or null when it is. */
export function islandDesktopNote(d: IslandDesktopStatus): string | null {
  if (d.state === 'failed') return 'The island could not be shown on your desktop. Switch it off and on to try again.';
  if (d.state === 'waiting') return 'A companion is on this screen with WorldLink. The island comes back when they leave it.';
  return d.moved ? 'A companion is on the chosen screen with WorldLink, so the island is on another one.' : null;
}

/** What came of switching it on, once that is known: it takes a moment, and can fail. */
export function islandDesktopNews(d: IslandDesktopStatus | null): string | null {
  if (!d?.on || d.state === 'starting' || d.state === 'off') return null;
  return islandDesktopNote(d) ?? 'The island is on your desktop now, behind your windows.';
}

export async function setIslandDesktop(c: IslandDesktopChange): Promise<void> {
  // The season is kept by the window, so the desktop hears it from here.
  const season = c.season ?? (c.on ? (readSeason() ?? undefined) : undefined);
  keep(await api()?.set?.({ ...c, ...(season ? { season } : {}) }).catch(() => null));
}

export function useIslandDesktop(): IslandDesktopStatus | null {
  useEffect(() => {
    if (!heard) {
      heard = true;
      api()?.onChanged?.(keep);
    }
    // Asked each time: a monitor may have come or gone.
    void api()?.status?.().then(keep, () => {});
  }, []);
  return useIslandDesktopStore((s) => s.status);
}
