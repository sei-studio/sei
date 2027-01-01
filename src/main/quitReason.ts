/**
 * Why the app is quitting (261221, T753): `app_quit.reason`.
 *
 * app_quit carried only session length and the last surface, so a player
 * closing the window, an update restart, a factory reset and the OS shutting
 * down all looked the same. Each quit path notes its reason right before it
 * quits; the first note wins (an update that quits through the window-close
 * path stays 'update'). No note means the player quit from the app menu,
 * Cmd+Q, the Dock / taskbar menu, or the icon beside the clock that Sei has
 * while the island is on the desktop: 'user_quit'.
 *
 * No imports: every quit path can afford it, boot.ts included.
 */
export type QuitReason =
  /** Last window closed on Windows / Linux (closing quits there). */
  | 'window_closed'
  /** macOS: last window closed while an update was staged, so Sei quit to install it (with the island on the desktop: restarted). */
  | 'update_ready_window_closed'
  /** A restart into a downloaded update (any updater path). */
  | 'update'
  /** The OS is shutting down or restarting (powerMonitor / Windows session-end). */
  | 'system_shutdown'
  /** Windows: the user is logging off. */
  | 'os_logoff'
  /** Settings > danger zone factory reset. */
  | 'factory_reset'
  /** Restart to pick up a permission the user just granted. */
  | 'permissions_restart'
  /** The first-run scene's close button. */
  | 'onboarding_close'
  /** Windows login launch: her desktop room closed with no window open. */
  | 'desktop_room_closed'
  /** The island on the desktop was switched off (or failed) with no window open. */
  | 'desktop_island_closed'
  /** Nothing noted: app menu, Cmd+Q, Dock or taskbar Quit. */
  | 'user_quit';

let noted: QuitReason | null = null;

/** Record why the app is about to quit. The first reason noted wins. */
export function noteQuitReason(reason: QuitReason): void {
  noted ??= reason;
}

/** A quit or a restart is under way (an update's restart closes the windows itself). */
export function isQuitNoted(): boolean {
  return noted !== null;
}

/** The reason for app_quit. */
export function quitReason(): QuitReason {
  return noted ?? 'user_quit';
}

/** Windows session-end reasons → ours. */
export function sessionEndQuitReason(reasons: readonly string[] | undefined): QuitReason {
  return reasons?.includes('logoff') ? 'os_logoff' : 'system_shutdown';
}

export function _resetQuitReasonForTests(): void {
  noted = null;
}
