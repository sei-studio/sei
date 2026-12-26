/**
 * Start Minecraft (R1b, 260929): select the Sei profile in the Minecraft
 * Launcher and open the launcher, so the player only has to press Play.
 *
 * Selection: the launcher preselects the installation with the newest
 * `lastUsed` (launcherProfiles.ts), so the Sei profile is stamped with now in
 * every launcher profile file that has it. The launcher reads the file at
 * startup only; when it is already running it keeps its own selection, and
 * the result says so (`alreadyOpen`) so the UI can tell the player which
 * profile to pick next to Play.
 *
 * T821: an entry that is gone while the rest of the setup is still on disk is
 * written back first (seiProfileRepair.ts). A launcher that was already open
 * when Sei added the entry does not list it and drops it on its next save, so
 * then the first press answers `launcher_open`: the player closes it and presses
 * again. A second press goes on even if it still runs.
 *
 * Launchers:
 *   - macOS: Minecraft.app in /Applications or ~/Applications, then the
 *     bundle id as a last resort. Always launched with `/usr/bin/open -a` /
 *     `-b`, never `shell.openPath` (see macOpenArgs).
 *   - Windows: the Microsoft Store / Xbox app launcher (the package Mojang's
 *     current installer also deploys) opened by its AppUserModelID through
 *     `explorer.exe shell:AppsFolder\...`, and the legacy
 *     `Minecraft Launcher\MinecraftLauncher.exe` in Program Files. When both
 *     exist, the one whose profile file was written last goes first.
 *
 * Nothing here can be verified on Linux beyond the pure helpers (tests); the
 * actual open and the lastUsed preselect need a Mac and a Windows machine.
 */
import { execFile as execFileCb } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { supportedVersions } from 'minecraft-protocol/src/version.js';
import { compareMcVersions } from '../shared/mcSetup';
import type { MinecraftLauncherKind, OpenLauncherResult, StartMinecraftResult } from '../shared/ipc';
import {
  isReadOnly,
  LAUNCHER_PROFILE_FILES,
  listFabricProfiles,
  markProfileSelected,
  readProfilesFile,
  writeProfilesFile,
  samePath,
  seiGameDirFor,
  type LauncherProfilesDoc,
  type SeiProfileRef,
} from './launcherProfiles';
import { askedToClose, entryAddedWhileOpen, launcherPids, launcherPredatesEntry, tasklistLauncherPids } from './launcherProcess';
import { detectCustomSkinLoader, vanillaPaths } from './mcInstallScan';
import { repairSeiProfile, type SeiProfileRepair } from './seiProfileRepair';

const execFile = promisify(execFileCb);

const logger = {
  info: (m: string) => console.log(`[sei] ${m}`),
  warn: (m: string) => console.warn(`[sei] ${m}`),
};

/** Package family of the Microsoft Store / Xbox app Minecraft Launcher. */
export const STORE_PACKAGE_FAMILY = 'Microsoft.4297127D64EC6_8wekyb3d8bbwe';
/** AppUserModelID of that launcher (package family + "!Minecraft"). */
export const STORE_LAUNCHER_AUMID = `${STORE_PACKAGE_FAMILY}!Minecraft`;
/** macOS launcher bundle id, used only when no Minecraft.app is found. */
export const MAC_LAUNCHER_BUNDLE_ID = 'com.mojang.minecraftlauncher';
/** Absolute so a stripped PATH in a Finder-launched app cannot break it. */
export const MAC_OPEN = '/usr/bin/open';

const PROBE_TIMEOUT_MS = 5_000;

export interface LauncherCandidate {
  kind: MinecraftLauncherKind;
  /** 'path': open an app bundle / exe. 'aumid': a packaged Windows app. 'bundle-id': `open -b`. */
  via: 'path' | 'aumid' | 'bundle-id';
  target: string;
}

export interface LauncherEnv {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  exists: (p: string) => Promise<boolean>;
  mtimeMs: (p: string) => Promise<number | null>;
}

function defaultEnv(): LauncherEnv {
  return {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    exists: async (p) => {
      try {
        await fs.access(p);
        return true;
      } catch {
        return false;
      }
    },
    mtimeMs: async (p) => {
      try {
        return (await fs.stat(p)).mtimeMs;
      } catch {
        return null;
      }
    },
  };
}

/** Launchers to try, best first. Pure apart from the injected fs probes. */
export async function launcherCandidates(e: LauncherEnv, mcDir: string | null): Promise<LauncherCandidate[]> {
  const out: LauncherCandidate[] = [];
  if (e.platform === 'darwin') {
    const apps = [
      '/Applications/Minecraft.app',
      path.join(e.home, 'Applications', 'Minecraft.app'),
      '/Applications/Minecraft Launcher.app',
    ];
    for (const app of apps) {
      if (await e.exists(app)) out.push({ kind: 'mac', via: 'path', target: app });
    }
    out.push({ kind: 'mac', via: 'bundle-id', target: MAC_LAUNCHER_BUNDLE_ID });
    return out;
  }
  if (e.platform !== 'win32') return out;

  const win = path.win32;
  const localAppData = e.env.LOCALAPPDATA ?? win.join(e.home, 'AppData', 'Local');
  const storeSignals = [
    win.join(localAppData, 'Packages', STORE_PACKAGE_FAMILY),
    win.join(e.env.SystemDrive ?? 'C:', 'XboxGames', 'Minecraft Launcher'),
    ...(mcDir ? [win.join(mcDir, LAUNCHER_PROFILE_FILES[1])] : []),
  ];
  let store: LauncherCandidate | null = null;
  for (const s of storeSignals) {
    if (await e.exists(s)) {
      store = { kind: 'windows-store', via: 'aumid', target: STORE_LAUNCHER_AUMID };
      break;
    }
  }
  const legacyExes = [
    e.env['ProgramFiles(x86)'] ? win.join(e.env['ProgramFiles(x86)'], 'Minecraft Launcher', 'MinecraftLauncher.exe') : null,
    e.env.ProgramFiles ? win.join(e.env.ProgramFiles, 'Minecraft Launcher', 'MinecraftLauncher.exe') : null,
  ].filter((p): p is string => !!p);
  let legacy: LauncherCandidate | null = null;
  for (const exe of legacyExes) {
    if (await e.exists(exe)) {
      legacy = { kind: 'windows', via: 'path', target: exe };
      break;
    }
  }
  if (store && legacy && mcDir) {
    // Both installed: the launcher the player used last wrote its files last.
    // The accounts files come first because Sei never writes them; Sei's own
    // setup writes BOTH profile files, which leaves their mtimes saying
    // nothing about the player. Profile files are the fallback when neither
    // accounts file exists.
    for (const [legacyName, storeName] of [
      ['launcher_accounts.json', 'launcher_accounts_microsoft_store.json'],
      [LAUNCHER_PROFILE_FILES[0], LAUNCHER_PROFILE_FILES[1]],
    ] as const) {
      const storeT = await e.mtimeMs(win.join(mcDir, storeName));
      const legacyT = await e.mtimeMs(win.join(mcDir, legacyName));
      if (storeT == null && legacyT == null) continue;
      return (legacyT ?? 0) > (storeT ?? 0) ? [legacy, store] : [store, legacy];
    }
    return [store, legacy];
  }
  if (store) out.push(store);
  if (legacy) out.push(legacy);
  return out;
}

export interface FoundSeiProfile extends SeiProfileRef {
  /** Launcher profile files (absolute) that carry this profile, with its key in each. */
  files: Array<{ file: string; key: string }>;
}

/**
 * The Sei-ready profile to start: a Fabric profile for a version Sei can join
 * whose own mods folder has the skin mod. `preferred` wins when present;
 * otherwise the newest version, then a "Sei ..." name, then the latest used.
 */
export async function findSeiProfile(
  mcDir: string,
  opts: {
    preferred?: string;
    supported?: readonly string[];
    hasSkinMod?: (modsDir: string) => Promise<boolean>;
  } = {},
): Promise<FoundSeiProfile | null> {
  const supported = opts.supported ?? supportedVersions;
  const hasSkinMod =
    opts.hasSkinMod ?? (async (dir: string) => (await detectCustomSkinLoader(dir)).installed);
  const byId = new Map<string, FoundSeiProfile>();
  for (const name of LAUNCHER_PROFILE_FILES) {
    const file = path.join(mcDir, name);
    let doc: LauncherProfilesDoc | null;
    try {
      doc = await readProfilesFile(file);
    } catch {
      continue;
    }
    if (!doc) continue;
    for (const p of listFabricProfiles(doc, mcDir)) {
      if (!supported.includes(p.mcVersion)) continue;
      const id = `${p.mcVersion}\u0000${path.resolve(p.gameDir)}`;
      const seen = byId.get(id);
      if (seen) {
        seen.files.push({ file, key: p.key });
        if ((p.lastUsed ?? '') > (seen.lastUsed ?? '')) seen.lastUsed = p.lastUsed;
        continue;
      }
      if (!(await hasSkinMod(path.join(p.gameDir, 'mods')))) continue;
      byId.set(id, { ...p, files: [{ file, key: p.key }] });
    }
  }
  const all = [...byId.values()];
  if (all.length === 0) return null;
  const rank = (a: FoundSeiProfile, b: FoundSeiProfile): number => {
    if (opts.preferred) {
      const pa = a.mcVersion === opts.preferred ? 1 : 0;
      const pb = b.mcVersion === opts.preferred ? 1 : 0;
      if (pa !== pb) return pb - pa;
    }
    const v = compareMcVersions(b.mcVersion, a.mcVersion);
    if (v !== 0) return v;
    const sa = /^sei\b/i.test(a.name) ? 1 : 0;
    const sb = /^sei\b/i.test(b.name) ? 1 : 0;
    if (sa !== sb) return sb - sa;
    return (b.lastUsed ?? '').localeCompare(a.lastUsed ?? '');
  };
  return all.sort(rank)[0];
}

/**
 * Stamp lastUsed = now on the profile in every file that has it. A read-only
 * file is left alone: the rename would replace it with a writable one.
 */
export async function selectSeiProfile(found: FoundSeiProfile, now = new Date()): Promise<number> {
  let n = 0;
  for (const { file, key } of found.files) {
    try {
      if (await isReadOnly(file)) continue;
      const doc = await readProfilesFile(file);
      if (!doc || !markProfileSelected(doc, key, now)) continue;
      await writeProfilesFile(file, doc);
      n++;
    } catch (err) {
      logger.warn(`mcLauncher: could not select profile in ${file}: ${(err as Error).message}`);
    }
  }
  return n;
}

/** `tasklist /FO CSV /NH` output contains a launcher process. */
export function tasklistHasLauncher(csv: string): boolean {
  return tasklistLauncherPids(csv).length > 0;
}

/**
 * macOS `pgrep -f` pattern for "the launcher, or a game it started": the
 * launcher app itself, the vanilla client main class, Fabric's Knot (every
 * Sei profile is Fabric) or the launcher's brand property on the java line.
 * The launcher can close itself once the game starts, so the game counts.
 */
export const MAC_MINECRAFT_PGREP =
  'Minecraft( Launcher)?\\.app/Contents/MacOS/|minecraft\\.launcher\\.brand|net\\.minecraft\\.client\\.main\\.Main|net\\.fabricmc\\.loader\\.impl\\.launch\\.knot\\.KnotClient';

/**
 * `tasklist` output with a launcher or a game it may have started. Windows
 * shows no java arguments, so any javaw.exe counts: a false "running" only
 * keeps the old hint, which is the safe side.
 */
export function tasklistHasLauncherOrGame(csv: string): boolean {
  return tasklistHasLauncher(csv) || /^"javaw\.exe"/im.test(csv);
}

/**
 * Best-effort, for the hint after Start Minecraft (260929): is the launcher
 * (or a game it started) still running? null when the probe cannot tell
 * (no pgrep / tasklist, a timeout, another platform), so the caller keeps
 * what it already says. One process listing per call; the renderer asks a
 * handful of times after a press, never on a loop.
 */
export async function isLauncherOrGameRunning(platform: NodeJS.Platform = process.platform): Promise<boolean | null> {
  try {
    if (platform === 'darwin') {
      await execFile('/usr/bin/pgrep', ['-f', MAC_MINECRAFT_PGREP], { timeout: PROBE_TIMEOUT_MS });
      return true; // pgrep exits 0 only on a match
    }
    if (platform === 'win32') {
      const { stdout } = await execFile('tasklist', ['/FO', 'CSV', '/NH'], {
        timeout: PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      return tasklistHasLauncherOrGame(stdout);
    }
  } catch (err) {
    // pgrep: exit status 1 is "no process matched"; anything else is a failure.
    if (platform === 'darwin' && (err as { code?: unknown }).code === 1) return false;
  }
  return null;
}

/**
 * `/usr/bin/open` arguments that launch a macOS candidate as an application.
 *
 * Opening the bundle path as a URL (Electron `shell.openPath` /
 * `shell.openExternal`, NSWorkspace openURL, or a bare `open <path>`) treats
 * the .app as a document, and LaunchServices then tries to modify the bundle
 * from Sei's process. macOS gates that behind App Management
 * (kTCCServiceSystemPolicyAppBundles): the write is denied and, on a Mac where
 * Sei has no App Management decision yet, a "Sei was prevented from modifying
 * apps on your Mac" notification appears. `open -a` / `open -b` launch the app
 * without touching its bundle and make no such request (verified on macOS
 * 26.4, 260929).
 */
export function macOpenArgs(c: LauncherCandidate): string[] {
  return c.via === 'bundle-id' ? ['-b', c.target] : ['-a', c.target];
}

type RunFile = (file: string, args: string[]) => Promise<unknown>;
const runFile: RunFile = (file, args) => execFile(file, args, { timeout: PROBE_TIMEOUT_MS });

export async function openCandidate(c: LauncherCandidate, run: RunFile = runFile): Promise<void> {
  if (c.kind === 'mac') {
    await run(MAC_OPEN, macOpenArgs(c));
    return;
  }
  if (c.via === 'aumid') {
    // explorer.exe exits 1 even on success, so only a spawn failure counts.
    await new Promise<void>((resolve, reject) => {
      const child = execFileCb('explorer.exe', [`shell:AppsFolder\\${c.target}`], { windowsHide: true }, () => resolve());
      child.once('error', reject);
    });
    return;
  }
  // Windows legacy exe.
  const { shell } = await import('electron');
  const err = await shell.openPath(c.target);
  if (err) throw new Error(err);
}

/**
 * Open the official Minecraft Launcher with no Sei profile (261104): the
 * Bedrock-only and never-played-Java notes send the player there to pick
 * Java Edition. Never throws.
 */
export async function openMinecraftLauncher(
  deps: { env?: LauncherEnv; open?: (c: LauncherCandidate) => Promise<void> } = {},
): Promise<OpenLauncherResult> {
  const env = deps.env ?? defaultEnv();
  try {
    const candidates = await launcherCandidates(env, null);
    if (candidates.length === 0) return { ok: false, reason: 'no_launcher' };
    const open = deps.open ?? openCandidate;
    for (const c of candidates) {
      try {
        await open(c);
        return { ok: true, launcher: c.kind };
      } catch (err) {
        logger.warn(`mcLauncher: could not open ${c.kind}/${c.via}: ${(err as Error).message}`);
      }
    }
    return { ok: false, reason: 'launch_failed' };
  } catch (err) {
    logger.warn(`mcLauncher: openMinecraftLauncher failed: ${(err as Error).message}`);
    return { ok: false, reason: 'launch_failed' };
  }
}

export interface StartMinecraftDeps {
  env?: LauncherEnv;
  mcDir?: string | null;
  /** Process ids of the running launcher. */
  launcherPids?: () => Promise<number[]>;
  open?: (c: LauncherCandidate) => Promise<void>;
  supported?: readonly string[];
  hasSkinMod?: (modsDir: string) => Promise<boolean>;
  now?: Date;
}

type StartFacts = Pick<StartMinecraftResult, 'missing' | 'restored' | 'launcherAtSetup'>;

function factsAboutLauncher(mcVersion: string | undefined): StartFacts {
  const open = mcVersion ? entryAddedWhileOpen(mcVersion) : null;
  return open == null ? {} : { launcherAtSetup: open };
}

/**
 * A profile was found, but not quite the one to start: it is another version
 * than the press asked for, or it is Sei's own and one of the launcher files
 * does not have it (the Store and the standalone launcher keep separate
 * lists). A Fabric profile of the player's own with the skin mod is left as is.
 */
function needsRepair(found: FoundSeiProfile, mcDir: string, requested: string | undefined): boolean {
  if (requested && found.mcVersion !== requested) return true;
  return found.files.length < LAUNCHER_PROFILE_FILES.length && samePath(found.gameDir, seiGameDirFor(mcDir, found.mcVersion));
}

/** Select the Sei profile and open the launcher. Never throws. */
export async function startMinecraft(
  args: { mcVersion?: string } = {},
  deps: StartMinecraftDeps = {},
): Promise<StartMinecraftResult> {
  const env = deps.env ?? defaultEnv();
  try {
    let mcDir = deps.mcDir === undefined ? null : deps.mcDir;
    if (deps.mcDir === undefined) {
      for (const p of vanillaPaths({ platformOverride: env.platform, homedirOverride: env.home })) {
        if (await env.exists(p)) {
          mcDir = p;
          break;
        }
      }
    }
    if (!mcDir) return { ok: false, reason: 'no_profile', missing: ['mc_folder'] };

    // Order the launchers before anything is written: writing the profile
    // files moves their mtimes, which is what the Windows ordering reads.
    const candidates = await launcherCandidates(env, mcDir);
    const pids = await (deps.launcherPids ?? (() => launcherPids(env.platform)))();
    const alreadyOpen = pids.length > 0;
    const supported = deps.supported ?? supportedVersions;
    const hasSkinMod = deps.hasSkinMod ?? (async (dir: string) => (await detectCustomSkinLoader(dir)).installed);

    const find = (dir: string) => findSeiProfile(dir, { preferred: args.mcVersion, supported, hasSkinMod });
    let found = await find(mcDir);
    let repair: SeiProfileRepair | null = null;
    if (!found || needsRepair(found, mcDir, args.mcVersion)) {
      repair = await repairSeiProfile(mcDir, {
        requested: args.mcVersion ?? found?.mcVersion,
        supported,
        hasSkinMod,
        launcherPids: pids,
        now: deps.now,
      });
      if (repair.restored) found = await find(mcDir);
    }
    const facts: StartFacts = {
      ...(repair?.missing.length ? { missing: repair.missing, restored: repair.restored } : {}),
      ...factsAboutLauncher(repair?.mcVersion ?? found?.mcVersion ?? args.mcVersion),
    };
    if (!found) return { ok: false, reason: 'no_profile', alreadyOpen, ...facts };
    await selectSeiProfile(found, deps.now);

    // Asked once per launcher process, never twice: a Mac keeps the launcher
    // running after its window is closed, and that the launcher drops the entry
    // is likely, not proven. The next press opens it as usual.
    if (launcherPredatesEntry(found.mcVersion, pids) && !askedToClose(found.mcVersion, pids)) {
      return { ok: false, reason: 'launcher_open', profileName: found.name, alreadyOpen, ...facts };
    }

    if (candidates.length === 0) {
      return { ok: false, reason: 'no_launcher', profileName: found.name, alreadyOpen, ...facts };
    }
    const open = deps.open ?? openCandidate;
    const errors: string[] = [];
    for (const c of candidates) {
      try {
        await open(c);
        logger.info(`mcLauncher: opened ${c.kind} launcher (${c.via}) with profile '${found.name}'`);
        return { ok: true, profileName: found.name, mcVersion: found.mcVersion, launcher: c.kind, alreadyOpen, ...facts };
      } catch (err) {
        errors.push(`${c.kind}/${c.via}: ${(err as Error).message}`);
      }
    }
    logger.warn(`mcLauncher: could not open a launcher: ${errors.join('; ')}`);
    return { ok: false, reason: 'launch_failed', profileName: found.name, detail: errors.join('; '), alreadyOpen, ...facts };
  } catch (err) {
    logger.warn(`mcLauncher: startMinecraft failed: ${(err as Error).message}`);
    return { ok: false, reason: 'launch_failed', detail: (err as Error).message };
  }
}
