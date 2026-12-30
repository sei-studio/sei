/**
 * Shared copy helpers for the Stardew surfaces: the install progress line
 * and the ErrorClass lookup for a failed install. Pure; tested.
 */
import { SMAPI_MIN_VERSION, SMAPI_VERSION, STARDEW_MIN_GAME_VERSION, type StardewInstallProgressEvent, type StardewInstallState } from '@shared/stardewIpc';
import type { ErrorClass } from '@shared/errorClasses';
import { ERROR_COPY, userFacingDetail } from '../../lib/errors';

/** English key for the progress stage (translated by the caller's t()). */
export function progressLine(ev: StardewInstallProgressEvent | null): { key: string; pct: number | null } {
  if (!ev) return { key: 'Preparing...', pct: null };
  switch (ev.stage) {
    case 'queued':
    case 'detecting':
      return { key: 'Looking for Stardew Valley...', pct: null };
    case 'smapi-downloading':
      return { key: 'Downloading SMAPI... {pct}%', pct: ev.pct };
    case 'smapi-installing':
      return { key: 'Installing SMAPI...', pct: null };
    case 'mod-placing':
      return { key: 'Adding the Sei companion mod...', pct: null };
    case 'config-writing':
      return { key: 'Writing the companion settings...', pct: null };
    case 'done':
      return { key: 'Setup complete', pct: 100 };
    case 'failed':
      return { key: 'Setup failed', pct: null };
  }
}

/**
 * T873: SMAPI is there but too old to load Sei's helper: the setup's line
 * for it (null = no update needed). Key and params for the caller's t().
 */
export function smapiUpdateCopy(install: StardewInstallState | null): { key: string; params: Record<string, string>; button: string } | null {
  if (!install?.smapiInstalled || install.smapiVersionOk !== false) return null;
  return {
    key: "The SMAPI in your game is version {version}, and Sei's helper needs {min} or newer. This updates SMAPI to {next} (about 42 MB, from its official release), keeps your mods, and adds Sei's helper. The game must be closed.",
    params: { version: install.smapiVersion ?? '?', min: SMAPI_MIN_VERSION, next: SMAPI_VERSION },
    button: "Update SMAPI + Sei's helper",
  };
}

/** "SMAPI_INSTALL_FAILED: detail" -> the ERROR_COPY line for that class (with its t() params), plus the detail. */
export function installErrorCopy(message: string | null): { copy: string; params: Record<string, string>; detail: string } | null {
  if (!message) return null;
  const m = /^([A-Z_]+):\s*(.*)$/s.exec(message);
  const cls = (m?.[1] ?? '') as ErrorClass;
  // The detail line is shown under the copy only when it reads as a sentence
  // for people; a stack, error code or "fetch failed" is dropped (261119).
  const detail = userFacingDetail(m ? m[2] : message) ?? '';
  const copy = (ERROR_COPY as Record<string, string>)[cls] ?? ERROR_COPY.GAME_INSTALL_FAILED;
  return { copy, params: { min: STARDEW_MIN_GAME_VERSION }, detail };
}

/** The one-time Steam achievements note is per install, not per account. */
export const ACHIEVEMENTS_NOTE_KEY = 'sei:stardew-achievements-note:v1';

export function achievementsNoteSeen(): boolean {
  try {
    return localStorage.getItem(ACHIEVEMENTS_NOTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markAchievementsNoteSeen(): void {
  try {
    localStorage.setItem(ACHIEVEMENTS_NOTE_KEY, '1');
  } catch {
    /* storage unavailable: show it again next time, which is harmless */
  }
}
