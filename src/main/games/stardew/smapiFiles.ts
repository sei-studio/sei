/**
 * Puts SMAPI into the game folder on Windows (T873), from the package its
 * official installer carries: internal/windows/install.dat inside the
 * installer zip, itself a zip of exactly the files the installer copies.
 *
 * Why not run the installer here, like on macOS and Linux: SMAPI.Installer
 * calls Console.Clear() three times whatever its arguments are, and on
 * Windows .NET throws an IOException there unless stdout is a real console.
 * Started from Sei it never is, so the setup could not work there (measured
 * 261230 on windows-latest). A hidden console of its own would get past
 * that, but its words are lost with it, any error then waits forever for a
 * key press nobody can make, a file it cannot delete is retried forever, and
 * a failure half way leaves the player with half a SMAPI.
 *
 * These are the steps of InteractiveInstaller.Run for an install on Windows
 * (SMAPI 4.5.2): keep smapi-internal/config.user.json, clear away the old
 * SMAPI files, copy the new ones, copy the game's deps.json, add or replace
 * the two mods SMAPI ships. scripts/stardew-ci/check.mjs runs both the real
 * installer and this on Windows and compares the game folders byte for byte:
 * bump SMAPI_VERSION only with that job green. Left out on purpose: moving
 * the pre-3.2 save data folder (SMAPI from 2020, for a game Sei cannot join)
 * and deleting pre-1.0 error logs from AppData.
 *
 * Old files are renamed next to themselves (`.sei-old-<name>`) and removed
 * at the end, so any failure puts the player's SMAPI back as it was.
 * StardewModdingAPI.exe is written last: until it is there nothing takes the
 * folder for a finished install.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadJSZip } from '../../lazyJszip';
import type { FailReason } from '../../../shared/setupTelemetry';
import type { StardewInstallErrorClass } from '../../../shared/stardewIpc';

const OLD_PREFIX = '.sei-old-';
const LAUNCHER = 'StardewModdingAPI.exe';
const USER_CONFIG = 'smapi-internal/config.user.json';
/** How deep to look for SMAPI's own mods inside Mods (people sort mods into folders). */
const MODS_DEPTH = 6;
/** Waits between tries on a held file: an antivirus lets go within a second or two. */
const RETRY_WAITS_MS = [100, 250, 500, 1000];

/** InteractiveInstaller.GetUninstallPaths: what an older SMAPI may have left, relative to the game folder. */
const OLD_SMAPI_PATHS = [
  'StardewModdingAPI.deps.json',
  'StardewModdingAPI.dll',
  'StardewModdingAPI.exe',
  'StardewModdingAPI.exe.config',
  'StardewModdingAPI.exe.mdb',
  'StardewModdingAPI.pdb',
  'StardewModdingAPI.runtimeconfig.json',
  'StardewModdingAPI.xml',
  'smapi-internal',
  'steam_appid.txt',
  'libgdiplus.dylib',
  'Mods/.cache',
  'Mods/ErrorHandler',
  'Mods/TrainerMod',
  'Mono.Cecil.Rocks.dll',
  'StardewModdingAPI-settings.json',
  'StardewModdingAPI.AssemblyRewriters.dll',
  '0Harmony.dll',
  '0Harmony.pdb',
  'Mono.Cecil.dll',
  'Newtonsoft.Json.dll',
  'StardewModdingAPI.config.json',
  'StardewModdingAPI.crash.marker',
  'StardewModdingAPI.metadata.json',
  'StardewModdingAPI.update.marker',
  'StardewModdingAPI.Toolkit.dll',
  'StardewModdingAPI.Toolkit.pdb',
  'StardewModdingAPI.Toolkit.xml',
  'StardewModdingAPI.Toolkit.CoreInterfaces.dll',
  'StardewModdingAPI.Toolkit.CoreInterfaces.pdb',
  'StardewModdingAPI.Toolkit.CoreInterfaces.xml',
  'StardewModdingAPI-x64.exe',
];

/** Why SMAPI could not be put in place, with its class and telemetry reason decided where it happened. */
export class SmapiPlaceError extends Error {
  constructor(
    readonly errorClass: StardewInstallErrorClass,
    readonly reason: FailReason,
    message: string,
  ) {
    super(message);
    this.name = 'SmapiPlaceError';
  }
}

export interface PlaceSmapiOpts {
  gamePath: string;
  /** Asked again when a file is held: the game may have been started meanwhile. */
  isGameRunning?: () => Promise<boolean | null>;
  /** Is a complete SMAPI in the folder? (install.ts smapiInstalledIn, injected to avoid a cycle.) */
  isComplete: () => Promise<boolean>;
  /**
   * Checks the folder once everything is written (throws when it is not
   * right). Runs before the old files go, so an update that an antivirus
   * spoils gives the player their old SMAPI back.
   */
  verify?: () => Promise<void>;
  /** Tests pass []. */
  retryWaitsMs?: readonly number[];
}

interface PackageFile {
  /** Relative path with forward slashes. */
  rel: string;
  bytes: Buffer;
}

const codeOf = (err: unknown): string => String((err as { code?: unknown })?.code ?? '');
const messageOf = (err: unknown): string => String((err as Error)?.message ?? err);
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);

async function lexists(p: string): Promise<boolean> {
  return fs.lstat(p).then(
    () => true,
    () => false,
  );
}

/** The files of the Windows package inside the installer zip, checked and unpacked in memory. */
export async function readSmapiPackage(installerZip: Buffer): Promise<PackageFile[]> {
  const JSZip = await loadJSZip();
  const broken = (what: string): SmapiPlaceError => new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'not_found', `SMAPI's installer package ${what}`);
  const outer = await JSZip.loadAsync(installerZip);
  const dat = Object.values(outer.files).find((f) => !f.dir && /^(?:[^/]+\/)?internal\/windows\/install\.dat$/.test(f.name.replace(/\\/g, '/')));
  if (!dat) throw broken('has no internal/windows/install.dat');
  const inner = await JSZip.loadAsync(await dat.async('nodebuffer'));
  const files: PackageFile[] = [];
  for (const entry of Object.values(inner.files)) {
    if (entry.dir) continue;
    const rel = entry.name.replace(/\\/g, '/');
    // A drive letter, an absolute path or `..` would write outside the game folder.
    if (rel.includes(':') || rel.split('/').some((s) => s === '' || s === '.' || s === '..')) throw broken('has an unsafe file name');
    files.push({ rel, bytes: await entry.async('nodebuffer') });
  }
  const names = new Set(files.map((f) => f.rel));
  for (const need of [LAUNCHER, 'StardewModdingAPI.dll', 'StardewModdingAPI.runtimeconfig.json']) {
    if (!names.has(need)) throw broken(`has no ${need}`);
  }
  return files;
}

/**
 * The mod's own UniqueID in a manifest.json, lower case. SMAPI allows
 * comments and trailing commas there, so this reads tokens, not JSON. Only
 * the top level counts: Dependencies and ContentPackFor hold the UniqueID of
 * OTHER mods, and taking one of those would replace a player's mod.
 */
export function manifestUniqueId(manifest: string): string | null {
  const tokens = manifest.match(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}[\]:]/g)?.filter((t) => !t.startsWith('/')) ?? [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '{' || tok === '[') depth++;
    else if (tok === '}' || tok === ']') depth--;
    else if (depth === 1 && tok.toLowerCase() === '"uniqueid"' && tokens[i + 1] === ':' && tokens[i + 2]?.startsWith('"')) {
      return tokens[i + 2].slice(1, -1).trim().toLowerCase() || null;
    }
  }
  return null;
}

/**
 * Walk Mods the way SMAPI does: a folder with a manifest.json is a mod, a
 * folder starting with a dot is ignored. Linked folders are not followed.
 */
async function scanMods(modsDir: string): Promise<{ byId: Map<string, string>; leftovers: string[] }> {
  const byId = new Map<string, string>();
  const leftovers: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.name.startsWith(OLD_PREFIX)) leftovers.push(p);
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const manifest = await fs.readFile(path.join(p, 'manifest.json'), 'utf8').catch(() => null);
      if (manifest != null) {
        const id = manifestUniqueId(manifest);
        if (id && !byId.has(id)) byId.set(id, p);
      } else if (depth < MODS_DEPTH) {
        await walk(p, depth + 1);
      }
    }
  };
  await walk(modsDir, 1);
  return { byId, leftovers };
}

async function removeQuietly(p: string): Promise<void> {
  await fs.rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}

const oldNameOf = (p: string): string => path.join(path.dirname(p), OLD_PREFIX + path.basename(p));
const originalOf = (old: string): string => path.join(path.dirname(old), path.basename(old).slice(OLD_PREFIX.length));

/** Put one renamed entry back, replacing whatever took its place. */
async function putBack(original: string): Promise<void> {
  await removeQuietly(original);
  await fs.rename(oldNameOf(original), original).catch(() => {});
}

/**
 * Install or update SMAPI in `gamePath`. Resolves when every file is written
 * and `verify` is happy. Throws SmapiPlaceError with the folder as it was
 * (a failed `verify` of a first install leaves what is there: the setup
 * reads a missing launcher next to SMAPI's other files as an antivirus).
 */
export async function placeSmapi(files: readonly PackageFile[], opts: PlaceSmapiOpts): Promise<void> {
  const { gamePath } = opts;
  const waits = opts.retryWaitsMs ?? RETRY_WAITS_MS;
  const modsDir = path.join(gamePath, 'Mods');
  const at = (rel: string): string => path.join(gamePath, ...rel.split('/'));

  /** One file operation, tried again while something holds the file. */
  const held = async <T>(op: () => Promise<T>): Promise<T> => {
    for (let i = 0; ; i++) {
      try {
        return await op();
      } catch (err) {
        if (i >= waits.length || !HELD.has(codeOf(err))) throw err;
        await new Promise((r) => setTimeout(r, waits[i]));
      }
    }
  };

  let gameDeps: Buffer;
  try {
    gameDeps = await fs.readFile(at('Stardew Valley.deps.json'));
  } catch (err) {
    // Missing: a broken game install. Unreadable: the folder is closed to Sei.
    throw classify(err, 'probe');
  }

  // Can Sei write here at all? Asked with a plain file first, so a refusal
  // later is about that one file (held by the game, or blocked by an
  // antivirus) and not about the folder.
  const probe = path.join(gamePath, '.sei-write-test');
  try {
    await fs.writeFile(probe, 'x');
    await fs.unlink(probe);
  } catch (err) {
    throw classify(err, 'probe');
  }

  // A run that was cut off (power loss, Sei closed) left the old files
  // renamed. Finished: they are rubbish. Not finished: they are the player's SMAPI.
  const rootLeftovers = (await fs.readdir(gamePath)).filter((n) => n.startsWith(OLD_PREFIX)).map((n) => path.join(gamePath, n));
  const leftovers = [...rootLeftovers, ...(await scanMods(modsDir)).leftovers];
  if (leftovers.length) {
    const finished = await opts.isComplete();
    for (const old of leftovers) await (finished ? removeQuietly(old) : putBack(originalOf(old)));
  }

  const { byId } = await scanMods(modsDir);
  const userConfig = await fs.readFile(at(USER_CONFIG)).catch(() => null);
  const hadMods = await lexists(modsDir);

  // Where each package file goes: SMAPI's own mods replace the player's copy
  // wherever they keep it, everything else sits at the game folder's root.
  const writes: { to: string; bytes: Buffer }[] = [];
  const replaced = new Set<string>(OLD_SMAPI_PATHS.map(at));
  for (const f of files) {
    const seg = f.rel.split('/');
    if (seg[0] === 'mcs') continue;
    if (seg[0] !== 'Mods') {
      replaced.add(at(seg[0]));
      writes.push({ to: at(f.rel), bytes: f.bytes });
      continue;
    }
    if (seg.length < 3) continue;
    const manifest = files.find((m) => m.rel === `Mods/${seg[1]}/manifest.json`);
    const id = manifest ? manifestUniqueId(manifest.bytes.toString('utf8')) : null;
    if (!id) continue;
    const dir = byId.get(id) ?? path.join(modsDir, seg[1]);
    replaced.add(dir);
    writes.push({ to: path.join(dir, ...seg.slice(2)), bytes: f.bytes });
  }
  writes.push({ to: at('StardewModdingAPI.deps.json'), bytes: gameDeps });
  if (userConfig) writes.push({ to: at(USER_CONFIG), bytes: userConfig });
  const launcher = at(LAUNCHER);
  writes.sort((a, b) => Number(a.to === launcher) - Number(b.to === launcher));

  const moved: string[] = [];
  const undo = async (): Promise<void> => {
    for (const p of replaced) if (!moved.includes(p)) await removeQuietly(p);
    for (const p of moved) await putBack(p);
    if (!hadMods) await fs.rmdir(modsDir).catch(() => {});
  };
  let phase: 'clear' | 'write' = 'clear';
  let current = '';
  try {
    for (const p of replaced) {
      if (!(await lexists(p))) continue;
      current = p;
      await removeQuietly(oldNameOf(p));
      await held(() => fs.rename(p, oldNameOf(p)));
      moved.push(p);
    }
    phase = 'write';
    for (const w of writes) {
      current = w.to;
      await held(async () => {
        await fs.mkdir(path.dirname(w.to), { recursive: true });
        await fs.writeFile(w.to, w.bytes);
      });
    }
  } catch (err) {
    // Nothing new is there yet while clearing: what was not moved is the player's own.
    if (phase === 'write') await undo();
    else for (const p of moved) await putBack(p);
    const failure = classify(err, phase, current);
    if (failure.reason === 'locked' || failure.reason === 'permission') {
      const running = await opts.isGameRunning?.().catch(() => null);
      if (running === true) throw new SmapiPlaceError('SMAPI_GAME_RUNNING', 'game_running', failure.message);
    }
    throw failure;
  }
  try {
    await opts.verify?.();
  } catch (err) {
    if (moved.includes(launcher)) await undo();
    throw err;
  }
  for (const p of moved) await removeQuietly(oldNameOf(p));
}

function classify(err: unknown, phase: 'probe' | 'clear' | 'write', file = ''): SmapiPlaceError {
  const code = codeOf(err);
  const message = messageOf(err);
  const program = /\.(exe|dll)$/i.test(file);
  // The folder took a plain file a moment ago, so a new program file it
  // refuses was stopped by a security program. UNKNOWN is what Node makes of
  // Windows' "the file contains a virus" (error 225).
  if (phase === 'write' && program && (HELD.has(code) || code === 'UNKNOWN')) {
    return new SmapiPlaceError('SMAPI_ANTIVIRUS_SUSPECTED', 'antivirus', message);
  }
  // "Not allowed to change the folder. Close the game and Steam": right for a
  // held file too, once the game itself was checked.
  if (code === 'EBUSY') return new SmapiPlaceError('SMAPI_PERMISSION_DENIED', 'locked', message);
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return new SmapiPlaceError('SMAPI_PERMISSION_DENIED', 'permission', message);
  if (code === 'ENOSPC') return new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'disk_full', message);
  if (code === 'ENOENT') return new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'not_found', message);
  return new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'other', message);
}
