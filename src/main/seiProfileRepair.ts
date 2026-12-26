/**
 * Put a lost "Sei <version>" entry back into the launcher's profile files
 * (T821), and say which part of the setup is missing when that is not
 * possible.
 *
 * Players finished the setup, pressed Start Minecraft and got "No Sei profile
 * found". The likely cause is a launcher that was open during the setup and
 * later saved its own older profile list (see launcherProcess.ts). Everything
 * else Sei installed is still on disk then, so Start writes the entry again.
 *
 * Rules for a file that belongs to the player:
 *   - runs only on a Start Minecraft press, never from the scan or at boot, so
 *     a profile the player deleted does not come back by itself;
 *   - only for the version the press asked for (the newest set-up one when it
 *     named none);
 *   - only when that version's Fabric folder, game folder and skin mod are all
 *     there: with a part missing the entry would not start;
 *   - adds one entry and touches no other. An entry the player changed is left
 *     as it is, and so is a file that cannot be parsed or is read-only.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { compareMcVersions } from '../shared/mcSetup';
import type { StartMissingPart } from '../shared/setupTelemetry';
import { writeSeiLauncherProfile } from './fabricInstaller';
import {
  FABRIC_VERSION_ID_RE,
  isProfileMap,
  isReadOnly,
  LAUNCHER_PROFILE_FILES,
  profileGameDir,
  readProfilesFile,
  samePath,
  seiGameDirFor,
  type LauncherProfilesDoc,
} from './launcherProfiles';

const logger = {
  info: (m: string) => console.log(`[sei] ${m}`),
  warn: (m: string) => console.warn(`[sei] ${m}`),
};

export interface SeiProfileRepair {
  /** Version looked at; null when no Sei setup is on disk to look at. */
  mcVersion: string | null;
  /** What was missing before the repair; empty when all was there. */
  missing: StartMissingPart[];
  /** The entry was written back into at least one file. */
  restored: boolean;
}

type EntryState = 'ok' | 'lacks' | 'edited' | 'absent' | 'unreadable';

/** How one profile file stands with the Sei entry for `mcVersion`. */
function entryState(doc: LauncherProfilesDoc, mcDir: string, mcVersion: string): EntryState {
  if (doc.profiles === undefined) return 'lacks';
  // `profiles` of another type: not a file Sei understands, so not one to rewrite.
  if (!isProfileMap(doc.profiles)) return 'unreadable';
  const gameDir = seiGameDirFor(mcDir, mcVersion);
  let edited = false;
  for (const [key, p] of Object.entries(doc.profiles)) {
    if (!p || typeof p !== 'object') continue;
    const inSeiDir = samePath(profileGameDir(mcDir, p), gameDir);
    const m = typeof p.lastVersionId === 'string' ? FABRIC_VERSION_ID_RE.exec(p.lastVersionId) : null;
    if (inSeiDir && m?.[1] === mcVersion) return 'ok';
    // Another Fabric version in this folder is the pre-260929 misfiling, not
    // an edit of this entry (see upsertSeiProfile).
    if (key === `sei-${mcVersion}` || (inSeiDir && !m)) edited = true;
  }
  return edited ? 'edited' : 'lacks';
}

async function isDirectory(p: string): Promise<boolean> {
  return fs.stat(p).then((s) => s.isDirectory(), () => false);
}

/** Newest usable `versions/fabric-loader-<loader>-<mcVersion>` id, or null. */
async function fabricVersionFor(mcDir: string, mcVersion: string): Promise<string | null> {
  const names = await fs.readdir(path.join(mcDir, 'versions')).catch(() => [] as string[]);
  const loader = (id: string): string => id.slice('fabric-loader-'.length, -(mcVersion.length + 1));
  const ids = names
    .filter((n) => FABRIC_VERSION_ID_RE.exec(n)?.[1] === mcVersion)
    .sort((a, b) => compareMcVersions(loader(b), loader(a)));
  for (const id of ids) {
    try {
      const json = JSON.parse(await fs.readFile(path.join(mcDir, 'versions', id, `${id}.json`), 'utf8')) as { id?: unknown };
      if (json?.id === id) return id;
    } catch {
      /* no version file, or a broken one: the launcher could not start it */
    }
  }
  return null;
}

/** Newest supported version with a Sei game folder, or null. */
async function newestSeiVersion(mcDir: string, supported: readonly string[]): Promise<string | null> {
  const names = await fs.readdir(path.join(mcDir, 'sei')).catch(() => [] as string[]);
  return names.filter((n) => supported.includes(n)).sort(compareMcVersions).at(-1) ?? null;
}

export async function repairSeiProfile(
  mcDir: string,
  opts: {
    /** The version the press asked for. */
    requested?: string;
    supported: readonly string[];
    hasSkinMod: (modsDir: string) => Promise<boolean>;
    /** Launcher processes running now, for launcherProcess.noteEntryAdded. */
    launcherPids: readonly number[];
    now?: Date;
  },
): Promise<SeiProfileRepair> {
  const mcVersion = opts.requested ?? (await newestSeiVersion(mcDir, opts.supported));
  const missing: StartMissingPart[] = [];
  const states: Array<{ file: string; state: EntryState }> = [];
  for (const name of LAUNCHER_PROFILE_FILES) {
    const file = path.join(mcDir, name);
    try {
      const doc = await readProfilesFile(file);
      states.push({ file, state: !doc ? 'absent' : mcVersion ? entryState(doc, mcDir, mcVersion) : 'lacks' });
    } catch {
      states.push({ file, state: 'unreadable' });
    }
  }
  const has = (s: EntryState): boolean => states.some((x) => x.state === s);
  const noFile = states.every((x) => x.state === 'absent');
  if (noFile) missing.push('profile_file');
  if (has('unreadable')) missing.push('profile_file_unreadable');
  if (has('edited')) missing.push('profile_edited');
  if (has('lacks')) missing.push(has('ok') ? 'profile_entry_one_file' : 'profile_entry');

  if (!mcVersion) return { mcVersion, missing: [...missing, 'version_folder', 'game_folder'], restored: false };

  const gameDir = seiGameDirFor(mcDir, mcVersion);
  const versionId = await fabricVersionFor(mcDir, mcVersion);
  const gameFolder = await isDirectory(gameDir);
  const skinMod = gameFolder && (await opts.hasSkinMod(path.join(gameDir, 'mods')));
  if (!versionId) missing.push('version_folder');
  if (!gameFolder) missing.push('game_folder');
  else if (!skinMod) missing.push('skin_mod');

  let targets = noFile ? [states[0].file] : states.filter((x) => x.state === 'lacks').map((x) => x.file);
  if (!versionId || !skinMod || !opts.supported.includes(mcVersion) || targets.length === 0) {
    return { mcVersion, missing, restored: false };
  }
  if (!noFile) {
    const writable: string[] = [];
    for (const f of targets) if (!(await isReadOnly(f))) writable.push(f);
    if (writable.length < targets.length) missing.push('profile_file_read_only');
    targets = writable;
    if (targets.length === 0) return { mcVersion, missing, restored: false };
  }
  try {
    const { files } = await writeSeiLauncherProfile({
      mcDir,
      mcVersion,
      versionId,
      profileName: `Sei ${mcVersion}`,
      gameDir,
      now: opts.now,
      files: targets,
      launcherPids: async () => [...opts.launcherPids],
    });
    logger.info(`seiProfileRepair: wrote 'Sei ${mcVersion}' back into ${files.map((f) => path.basename(f)).join(', ')}`);
    return { mcVersion, missing, restored: true };
  } catch (err) {
    logger.warn(`seiProfileRepair: could not write the entry: ${(err as Error).message}`);
    return { mcVersion, missing: [...missing, 'write_failed'], restored: false };
  }
}
