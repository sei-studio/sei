/**
 * Which Minecraft launcher was running while Sei waited for a world
 * (`launcher_seen` on `world_wait_ended`, T813). The install scan says what
 * is on disk, not what the player uses, and a launcher Sei has never heard of
 * does not show there at all.
 *
 * Fed by the `tasklist` readings listeningPorts.ts already takes (Windows
 * only); it never runs a process listing of its own. A raw image name is
 * matched here and dropped: only the ids below can leave this file.
 *
 * "Seen" is not "used": some launchers start with Windows (Dawn does) and
 * stay in the tray. The image names come from the launchers' own naming and
 * were not checked on a Windows machine; a wrong one reads `unrecognised`.
 */
import { getLanDiagnosis } from './lanSources';
import type { LanDiscoveryClass } from '../shared/setupTelemetry';

const LAUNCHERS = {
  official: /^minecraft(launcher)?\.exe$/,
  curseforge: /^curseforge\.exe$/,
  lunar: /^lunar ?client\.exe$/,
  prism: /^prismlauncher\.exe$/,
  multimc: /^multimc\.exe$/,
  modrinth: /^(modrinth[ -]?app|theseus_gui)\.exe$/,
  atlauncher: /^atlauncher\.exe$/,
  // Dawn (dawn.gg) was Feather until 2026.
  dawn: /^(dawn|feather)([ -]?(launcher|client))?\.exe$/,
  badlion: /^badlion ?client\.exe$/,
  gdlauncher: /^@?gdlauncher[\w -]*\.exe$/,
  ftb: /^ftb[\w -]*app\.exe$/,
  technic: /^technic ?launcher\.exe$/,
  labymod: /^labymod[\w -]*\.exe$/,
  tlauncher: /^tlauncher[\w.-]*\.exe$/,
  sklauncher: /^sklauncher[\w.-]*\.exe$/,
} as const satisfies Record<string, RegExp>;

export type LauncherId = keyof typeof LAUNCHERS;
export const LAUNCHER_IDS = Object.keys(LAUNCHERS) as LauncherId[];

/** Readings this long before the wait began still count: the slowest refresh
 *  while Java runs (winLanFallback STATELESS_SLOW_INTERVAL_MS). */
export const LOOKBACK_MS = 30_000;

let readAt = -Infinity;
let javaAt = -Infinity;
const seenAt = new Map<LauncherId, number>();

/** The launcher an image name belongs to, or null. */
export function launcherFor(imageName: string): LauncherId | null {
  const name = imageName.trim().toLowerCase();
  return LAUNCHER_IDS.find((id) => LAUNCHERS[id].test(name)) ?? null;
}

/** One process list reading (image names). An empty one told us nothing. */
export function noteProcessNames(names: Iterable<string>, at: number = Date.now()): void {
  let any = false;
  for (const name of names) {
    any = true;
    if (/^javaw?\.exe$/i.test(name.trim())) javaAt = at;
    const id = launcherFor(name);
    if (id) seenAt.set(id, at);
  }
  if (any) readAt = at;
}

/**
 * Launchers seen since `since`: ids sorted and comma-joined, `unrecognised`
 * when only Java ran, `none` when neither did, null when no process list was
 * read in that time (macOS, Linux, or tasklist is blocked).
 */
export function launcherSeen(since: number): string | null {
  if (readAt < since) return null;
  const ids = LAUNCHER_IDS.filter((id) => (seenAt.get(id) ?? -Infinity) >= since).sort();
  if (ids.length) return ids.join(',');
  return javaAt >= since ? 'unrecognised' : 'none';
}

/** Tests only. */
export function resetLauncherSeen(): void {
  readAt = -Infinity;
  javaAt = -Infinity;
  seenAt.clear();
}

/** The extra `world_wait_ended` properties of a Minecraft wait. */
export function worldWaitCauseProps(
  ev: { game: string; worldOpened: boolean; waitMs: number },
  now: number = Date.now(),
): { launcher_seen?: string; discovery?: LanDiscoveryClass } {
  if (ev.game !== 'minecraft') return {};
  const launcher = launcherSeen(now - Math.max(0, ev.waitMs) - LOOKBACK_MS);
  // Why the latest pass found no world: only meaningful while there is none.
  const discovery = ev.worldOpened ? null : getLanDiagnosis()?.discovery;
  return {
    ...(launcher ? { launcher_seen: launcher } : {}),
    ...(discovery ? { discovery } : {}),
  };
}
