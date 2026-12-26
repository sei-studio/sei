/**
 * Which official Minecraft Launcher processes are running, and which of them
 * were already running when Sei added a profile to the launcher's files (T821).
 *
 * The launcher reads its profile file at startup, keeps the list in memory and
 * writes the whole list back when something in it changes. So a launcher that
 * was open while Sei added an entry does not show that entry, and its next
 * save drops it again. (Mojang documents none of this. Fabric's own installer
 * asks people to close the launcher first for the same reason.) Only a
 * launcher started AFTER the write knows the entry, and process ids tell the
 * two apart without reading start times.
 *
 * In memory only: after a Sei restart nothing is known and Start Minecraft
 * behaves as if the launcher had read the entry.
 */
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);
const PROBE_TIMEOUT_MS = 5_000;

/** Process ids of the launcher in `tasklist /FO CSV /NH` output. */
export function tasklistLauncherPids(csv: string): number[] {
  return [...csv.matchAll(/^"(?:MinecraftLauncher|Minecraft)\.exe","(\d+)"/gim)].map((m) => Number(m[1]));
}

/** Best-effort: the running launcher's process ids. Empty when unsure. */
export async function launcherPids(platform: NodeJS.Platform = process.platform): Promise<number[]> {
  try {
    if (platform === 'darwin') {
      const { stdout } = await execFile('pgrep', ['-f', 'Minecraft( Launcher)?\\.app/Contents/MacOS/'], {
        timeout: PROBE_TIMEOUT_MS,
      });
      return stdout.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }
    if (platform === 'win32') {
      const { stdout } = await execFile('tasklist', ['/FO', 'CSV', '/NH'], {
        timeout: PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      return tasklistLauncherPids(stdout);
    }
  } catch {
    /* no match, or the probe is unavailable */
  }
  return [];
}

/** Minecraft version -> launcher processes that were running when its entry was added. */
const addedWhileRunning = new Map<string, Set<number>>();
/** Minecraft version -> the stale launcher the player was already asked to close. */
const asked = new Map<string, Set<number>>();

/** Sei just added the profile entry for `mcVersion` while `pids` were running. */
export function noteEntryAdded(mcVersion: string, pids: readonly number[]): void {
  addedWhileRunning.set(mcVersion, new Set(pids));
}

/** Was the launcher open when Sei added this entry? null when Sei did not add it in this app session. */
export function entryAddedWhileOpen(mcVersion: string): boolean | null {
  const pids = addedWhileRunning.get(mcVersion);
  return pids ? pids.size > 0 : null;
}

/** One of `pids` was already running when the entry was added, so it does not show it. */
export function launcherPredatesEntry(mcVersion: string, pids: readonly number[]): boolean {
  const before = addedWhileRunning.get(mcVersion);
  return !!before && pids.some((p) => before.has(p));
}

/** Record that the player is asked to close these; true when they already were. */
export function askedToClose(mcVersion: string, pids: readonly number[]): boolean {
  const before = asked.get(mcVersion);
  asked.set(mcVersion, new Set(pids));
  return !!before && pids.some((p) => before.has(p));
}

/** Tests only. */
export function resetLauncherProcessState(): void {
  addedWhileRunning.clear();
  asked.clear();
}
