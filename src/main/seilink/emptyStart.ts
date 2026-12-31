/**
 * Why a login launch had nothing to show (261230, T868): one closed reason
 * (shared/openAtLogin.ts LOGIN_EMPTY_REASONS) for `seilink_login_launch`.
 * Pure: loginLaunchRuntime.ts feeds it. Never throws.
 */
import type { UserConfig } from '../../shared/characterSchema';
import type { LoginEmptyReason, MoveOutReason } from '../../shared/openAtLogin';
import type { SeilinkHostFailure, SeilinkHostStatus } from '../../shared/seilinkHost';
import type { SeilinkRestoreOutcome } from './host/seilinkHost';

export interface EmptyStart {
  reason: LoginEmptyReason;
  /** With unavailable and failed_to_start. */
  failure?: SeilinkHostFailure;
}

const MOVED_OUT: Record<MoveOutReason, LoginEmptyReason> = {
  user_stop: 'closed_by_player',
  character_removed: 'character_removed',
  link_failed: 'link_failed',
  character_missing: 'character_missing',
  settings_reset: 'settings_reset',
};

/** She left, as opposed to a room that is saved but did not come up. */
export const isMoveOut = (reason: LoginEmptyReason): boolean => Object.values(MOVED_OUT).includes(reason);

export async function emptyStartReason(i: {
  /** The start was still not settled at the limit. */
  timedOut: boolean;
  status: SeilinkHostStatus;
  restore: SeilinkRestoreOutcome;
  config: () => Promise<Pick<UserConfig, 'seilink_moved_in' | 'seilink_move_out_reason'>>;
  /** This process recovered the active profile's config.json. */
  configRecovered: () => boolean;
  /** The active profile is the signed-out one. */
  signedOut: () => boolean;
  /** Another profile on this computer has a saved move-in. */
  otherProfileHasRoom: () => Promise<boolean>;
}): Promise<EmptyStart> {
  if (i.timedOut) return { reason: 'timed_out' };
  if (i.status.state === 'failed') return { reason: 'failed_to_start', ...(i.status.failure ? { failure: i.status.failure } : {}) };
  if (i.restore === 'unavailable') return { reason: 'unavailable', ...(i.status.failure ? { failure: i.status.failure } : {}) };
  if (i.restore === 'error') return { reason: 'restore_error' };
  try {
    const cfg = await i.config();
    // Saved, yet no room and no failure seen: not a known way to end up here.
    if (cfg.seilink_moved_in) return { reason: 'restore_error' };
    if (cfg.seilink_move_out_reason) return { reason: MOVED_OUT[cfg.seilink_move_out_reason] };
    if (cfg.seilink_moved_in === null) return { reason: 'cleared_earlier' };
    if (i.configRecovered()) return { reason: 'settings_recovered' };
    if (await i.otherProfileHasRoom()) return { reason: i.signedOut() ? 'not_signed_in' : 'other_profile' };
    return { reason: 'no_saved_room' };
  } catch {
    return { reason: 'restore_error' };
  }
}
