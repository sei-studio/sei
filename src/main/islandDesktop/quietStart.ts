/**
 * A restart into an update that the closed window caused (macOS, T904): the
 * island comes back, and the window the player just closed does not. One small
 * file, `<userData>/island-quiet-start.json`, read once by the next start
 * (seilink/loginLaunchRuntime.ts treats it like a start with the computer:
 * hidden until Sei is opened).
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const QUIET_START_FILE = 'island-quiet-start.json';
/** A start later than this is the player's own. */
export const QUIET_START_MS = 5 * 60_000;

export function askQuietStart(dir: string, version: string, now = Date.now()): void {
  try {
    writeFileSync(path.join(dir, QUIET_START_FILE), JSON.stringify({ from: version, at: now }));
  } catch (err) {
    console.warn(`[island-desktop] the next start opens the window: ${(err as Error).message}`);
  }
}

/** Only a soon start of another version is the restart: after an update that failed the window opens as ever. */
export function takeQuietStart(dir: string, version: string, now = Date.now()): boolean {
  const file = path.join(dir, QUIET_START_FILE);
  try {
    const o = JSON.parse(readFileSync(file, 'utf8')) as { from?: unknown; at?: unknown };
    return typeof o.from === 'string' && o.from !== version && typeof o.at === 'number' && now >= o.at && now - o.at < QUIET_START_MS;
  } catch {
    return false;
  } finally {
    rmSync(file, { force: true });
  }
}
