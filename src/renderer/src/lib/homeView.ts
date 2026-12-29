/**
 * The home view (T845): 'classic' is the app as it is, 'island' puts a small
 * town behind it and shows every screen as a panel on top.
 *
 * Not for players yet: the choice only exists in a build made with
 * VITE_SEI_ISLAND=1 (`VITE_SEI_ISLAND=1 npm run dev`, same for `npm run
 * build`). Without it Settings shows nothing and a saved 'island' is inert.
 */
import type { UserConfig } from '@shared/characterSchema';

export type HomeViewMode = 'classic' | 'island';

/** True in a build that offers the island at all. */
export function islandOffered(): boolean {
  return import.meta.env.VITE_SEI_ISLAND === '1';
}

/** The home view a config asks for. Anything unknown is classic. */
export function homeViewOf(cfg: Pick<UserConfig, 'home_view'>): HomeViewMode {
  return cfg.home_view === 'island' ? 'island' : 'classic';
}
