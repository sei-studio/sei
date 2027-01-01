/**
 * What the player chose for the island on the desktop (T904): a small file of
 * its own, `<userData>/island-desktop.json`, for this computer. Not in the
 * config: Settings writes that one back whole, with what it read earlier.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseRoomDisplayPref, PRIMARY_PREF, type RoomDisplayPref } from '../../shared/seilinkDisplay';

export interface DesktopSettings {
  on: boolean;
  display: RoomDisplayPref;
  season: 'winter' | 'green' | null;
  /** They were told that Sei goes on without its window. */
  told: boolean;
}
export const DESKTOP_SETTINGS_FILE = 'island-desktop.json';

/** Anything odd is the plain start: off, on the main screen. */
export function parseDesktopSettings(raw: unknown): DesktopSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    on: o.on === true,
    display: o.display ? parseRoomDisplayPref(o.display) : PRIMARY_PREF,
    season: o.season === 'winter' || o.season === 'green' ? o.season : null,
    told: o.told === true,
  };
}
export function readDesktopSettings(dir: string): DesktopSettings {
  try {
    return parseDesktopSettings(JSON.parse(readFileSync(path.join(dir, DESKTOP_SETTINGS_FILE), 'utf8')));
  } catch {
    return parseDesktopSettings(null);
  }
}
export function writeDesktopSettings(dir: string, s: DesktopSettings): void {
  const file = path.join(dir, DESKTOP_SETTINGS_FILE);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(s));
    renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.warn(`[island-desktop] the choice was not saved: ${(err as Error).message}`);
  }
}
