/**
 * "Open on login" for WorldLink (261107, product call 261107).
 *
 * Shared by main (src/main/seilink/openAtLogin.ts, the OS login item) and the
 * renderer (the "Open on login" step after the guided room setup, and the
 * Settings row). Shape only: these types never carry a path or an OS message.
 */

/**
 * Where the user changed the setting. `setup` = the step after the guided room
 * setup (product call 261107; it was the move-in sheet, `move_in`, before).
 * `os` = turned off in the OS (System Settings, Task Manager), seen at launch.
 * 261231 (T884): `moved_out` = Sei switched it off because the last companion
 * left the desktop, `moved_in` = on again with the next one. Both only when it
 * was on from the setup step, never when the player set it in Settings.
 */
export const OPEN_AT_LOGIN_SURFACES = ['setup', 'settings', 'os', 'moved_out', 'moved_in'] as const;
export type OpenAtLoginSurface = (typeof OPEN_AT_LOGIN_SURFACES)[number];

/** The surfaces the renderer may name (the others are main's own). */
export type OpenAtLoginUiSurface = Extract<OpenAtLoginSurface, 'setup' | 'settings'>;

/**
 * Why registering or reading back the login item went wrong (closed set).
 *  - register_threw / unregister_threw: setLoginItemSettings threw.
 *  - read_threw: getLoginItemSettings threw.
 *  - readback_mismatch: no throw, but the OS does not report the state we set.
 *  - requires_approval: macOS 13+ registered it but waits for the user in
 *    System Settings > General > Login Items.
 *  - not_found: macOS 13+ cannot find the app's service (a moved or broken bundle).
 */
export const OPEN_AT_LOGIN_FAILURES = [
  'register_threw',
  'unregister_threw',
  'read_threw',
  'readback_mismatch',
  'requires_approval',
  'not_found',
] as const;
export type OpenAtLoginFailure = (typeof OPEN_AT_LOGIN_FAILURES)[number];

export interface OpenAtLoginState {
  /** A packaged macOS or Windows build where WorldLink can run. Otherwise the UI hides the setting. */
  supported: boolean;
  /** The user's choice, as Sei keeps it (re-synced with the OS at every launch). */
  enabled: boolean;
  /** macOS: on in Sei, but the OS waits for the user to allow it in System Settings. */
  needsApproval: boolean;
  /** The user has answered once, either way (the setup step, Settings, or the OS): the setup step is not offered again. */
  decided: boolean;
}

export const OPEN_AT_LOGIN_OFF: OpenAtLoginState = { supported: false, enabled: false, needsApproval: false, decided: false };

/** Analytics events (docs/agents/seilink-analytics.md, "Open at login"). */
export const OPEN_AT_LOGIN_CHANGED_EVENT = 'seilink_login_item_changed';
export const OPEN_AT_LOGIN_FAILED_EVENT = 'seilink_login_item_failed';
export const LOGIN_LAUNCH_EVENT = 'seilink_login_launch';
export const LOGIN_LAUNCH_OPENED_EVENT = 'seilink_login_launch_opened';

/**
 * 261230 (T868): why a companion last moved out of a profile, kept next to the
 * cleared move-in (UserConfig `seilink_move_out_reason`) so a later login
 * launch can say it. The last two are not ends of a session:
 *  - character_missing: a start found her file gone.
 *  - settings_reset: "Reset settings" on the safe-mode screen.
 */
export const MOVE_OUT_REASONS = ['user_stop', 'character_removed', 'link_failed', 'character_missing', 'settings_reset'] as const;
export type MoveOutReason = (typeof MOVE_OUT_REASONS)[number];

/**
 * 261230 (T868): why a login launch had nothing to show (closed set,
 * `seilink_login_launch.reason`; docs/agents/seilink-analytics.md).
 *  - closed_by_player: moved out from the app or the dock.
 *  - character_removed: she was deleted or left the library.
 *  - character_missing: her file was gone at a start, with no removal seen.
 *  - link_failed: the first-link intro failed and was closed.
 *  - settings_reset: the safe-mode screen's "Reset settings".
 *  - cleared_earlier: moved out in a build that did not keep the reason.
 *  - settings_recovered: this start found config.json damaged or missing, and what it recovered has no room.
 *  - not_signed_in: the signed-out profile has no room, an account's profile on this computer has one.
 *  - other_profile: this account has no room, another profile on this computer has one.
 *  - no_saved_room: nobody ever moved in here (as far as this profile knows).
 *  - unavailable: WorldLink cannot run on this install (+ failure_class).
 *  - failed_to_start: her room gave up before the launch was judged (+ failure_class).
 *  - restore_error: the restore threw, twice.
 *  - timed_out: the start was still not settled at the limit.
 */
export const LOGIN_EMPTY_REASONS = [
  'closed_by_player',
  'character_removed',
  'character_missing',
  'link_failed',
  'settings_reset',
  'cleared_earlier',
  'settings_recovered',
  'not_signed_in',
  'other_profile',
  'no_saved_room',
  'unavailable',
  'failed_to_start',
  'restore_error',
  'timed_out',
] as const;
export type LoginEmptyReason = (typeof LOGIN_EMPTY_REASONS)[number];
