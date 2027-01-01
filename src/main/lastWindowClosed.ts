/**
 * The last window was closed (index.ts `window-all-closed`).
 *
 * Windows and Linux quit, unless her desktop room or the island on the desktop
 * (T904) keeps Sei. Closing the window has always ended calls, games and
 * companions in games there, so with the island on it still does, in the way a
 * quit does (product call 270102): nobody plays on, and uses the allowance,
 * behind a window that is gone.
 *
 * macOS stays as it is, except with a downloaded update and nobody in a game:
 * an update is installed when the process ends, and closing the window ends
 * nothing, so Sei quits for it (260909). With the island on it restarts
 * instead, so that the island comes back, without the window.
 */
import type { QuitReason } from './quitReason';

export interface LastWindowDeps {
  platform: NodeJS.Platform;
  /** Her room or the island keeps Sei running (not macOS). */
  keepRunning(): boolean;
  islandOn(): boolean;
  /** Sei is on its way out already: a restart into an update closes the windows itself. */
  leaving(): boolean;
  /** Ends calls, chats, games and the companions in games, as a quit does. */
  endSessions(): Promise<void>;
  /** The one notice that Sei goes on without its window. */
  tellOnce(): void;
  updateReady(): boolean;
  companionsInGame(): boolean;
  quit(reason: QuitReason): void;
  /** Into the update, with the island and without the window. */
  restartForIsland(reason: QuitReason): Promise<void>;
}

export async function lastWindowClosed(d: LastWindowDeps): Promise<void> {
  const island = d.islandOn() && !d.leaving();
  if (d.platform !== 'darwin') {
    if (!d.keepRunning() || (d.islandOn() && d.leaving())) return d.quit('window_closed');
    if (!island) return;
    d.tellOnce();
    return d.endSessions();
  }
  if (d.updateReady() && !d.companionsInGame()) {
    if (!island) return d.quit('update_ready_window_closed');
    return d.restartForIsland('update_ready_window_closed');
  }
  if (island) d.tellOnce();
}
