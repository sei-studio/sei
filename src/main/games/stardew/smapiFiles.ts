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
 *
 * One rule keeps this safe when Sei or the PC stops at any moment:
 * StardewModdingAPI.exe goes away first and comes (back) last, always by a
 * rename. So while it is missing, every `.sei-old-` copy is the player's and
 * goes back; once it is there, everything else is in place and the copies
 * are rubbish. recoverSmapi() acts on that at the start of every setup.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadJSZip } from '../../lazyJszip';
import type { FailReason } from '../../../shared/setupTelemetry';
import type { StardewInstallErrorClass } from '../../../shared/stardewIpc';

const OLD_PREFIX = '.sei-old-';
/** Written in full under this name, then renamed. */
const NEW_PREFIX = '.sei-new-';
const LAUNCHER = 'StardewModdingAPI.exe';
const INTERNAL = 'smapi-internal';
const USER_CONFIG_NAME = 'config.user.json';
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

export interface RecoverSmapiOpts {
  gamePath: string;
  /** Is a complete SMAPI in the folder? (install.ts smapiInstalledIn, injected to avoid a cycle.) */
  isComplete: () => Promise<boolean>;
  /** Waits between tries on a held file. */
  retryWaitsMs?: readonly number[];
}

export interface PlaceSmapiOpts extends RecoverSmapiOpts {
  /** Asked again when a file is held: the game may have been started meanwhile. */
  isGameRunning?: () => Promise<boolean | null>;
  /**
   * Checks the folder once everything is written (throws when it is not
   * right). Runs before the old files go, so an update that an antivirus
   * spoils gives the player their old SMAPI back.
   */
  verify?: () => Promise<void>;
}

interface PackageFile {
  /** Relative path with forward slashes. */
  rel: string;
  bytes: Buffer;
}

const codeOf = (err: unknown): string => String((err as { code?: unknown })?.code ?? '');
const messageOf = (err: unknown): string => String((err as Error)?.message ?? err);
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const MISSING = new Set(['ENOENT', 'ENOTDIR']);

async function lexists(p: string): Promise<boolean> {
  return fs.lstat(p).then(
    () => true,
    () => false,
  );
}

/**
 * The path a zip entry asks for, or null when it must not be written: `..`,
 * an absolute path, a drive letter, or a link. Read from the name in the zip,
 * not from JSZip's: JSZip quietly rewrites `../x` to `x`.
 */
export function safeZipPath(entry: { name: string; unsafeOriginalName?: string; unixPermissions?: number | string | null }): string | null {
  const rel = (entry.unsafeOriginalName ?? entry.name).replace(/\\/g, '/').replace(/\/$/, '');
  if (rel.includes(':') || rel.split('/').some((s) => s === '' || s === '.' || s === '..')) return null;
  return (Number(entry.unixPermissions ?? 0) & 0o170000) === 0o120000 ? null : rel;
}

/**
 * How long a program file (.exe / .dll) says it is, from its PE header. 0 =
 * cannot tell, Infinity = plainly not the whole header. `head` is the start
 * of the file (all of it when it is shorter than HEAD_BYTES).
 */
const HEAD_BYTES = 65_536;
function declaredLength(head: Buffer): number {
  // A PC that lost power can leave a file of zeros.
  if (head.every((b) => b === 0)) return Infinity;
  if (head[0] !== 0x4d || head[1] !== 0x5a) return 0;
  if (head.length < 0x40) return Infinity;
  const pe = head.readUInt32LE(0x3c);
  if (pe > HEAD_BYTES - 24) return 0;
  if (pe + 24 > head.length) return Infinity;
  if (head.readUInt32LE(pe) !== 0x4550) return 0;
  const opt = pe + 24;
  const optSize = head.readUInt16LE(pe + 20);
  const table = opt + optSize;
  let end = table + head.readUInt16LE(pe + 6) * 40;
  if (end > head.length) return head.length < HEAD_BYTES ? Infinity : 0;
  for (let at = table; at < table + head.readUInt16LE(pe + 6) * 40; at += 40) {
    const raw = head.readUInt32LE(at + 16);
    if (raw) end = Math.max(end, head.readUInt32LE(at + 20) + Math.min(raw, head.readUInt32LE(at + 8) || raw));
  }
  // The signature sits behind the sections (data directory 4, a file offset).
  const dirs = opt + (head.readUInt16LE(opt) === 0x20b ? 112 : 96);
  if (optSize >= dirs - opt + 40) {
    const size = head.readUInt32LE(dirs + 36);
    if (size) end = Math.max(end, head.readUInt32LE(dirs + 32) + size);
  }
  return end;
}

/**
 * Is this .exe / .dll there, and not empty or plainly cut short? Says yes to
 * anything it cannot judge, so no SMAPI build is turned away for its version.
 */
export async function programIsWhole(file: string): Promise<boolean> {
  let fh: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    fh = await fs.open(file, 'r');
    const { size } = await fh.stat();
    if (!size) return false;
    const head = Buffer.alloc(Math.min(size, HEAD_BYTES));
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    return bytesRead < head.length || size >= declaredLength(head);
  } catch (err) {
    // Held or closed to us: it is there.
    return !MISSING.has(codeOf(err));
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** The files of the Windows package inside the installer zip, checked and unpacked in memory. */
export async function readSmapiPackage(installerZip: Buffer): Promise<PackageFile[]> {
  const JSZip = await loadJSZip();
  const broken = (what: string): SmapiPlaceError => new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'not_found', `SMAPI's installer package ${what}`);
  const outer = await JSZip.loadAsync(installerZip);
  const dat = Object.values(outer.files).find((f) => !f.dir && /^(?:[^/]+\/)?internal\/windows\/install\.dat$/.test(safeZipPath(f) ?? ''));
  if (!dat) throw broken('has no internal/windows/install.dat');
  const inner = await JSZip.loadAsync(await dat.async('nodebuffer'));
  const files: PackageFile[] = [];
  for (const entry of Object.values(inner.files)) {
    const rel = safeZipPath(entry);
    if (rel == null) throw broken('has an unsafe file name');
    if (entry.dir) continue;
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

type Held = <T>(op: () => Promise<T>) => Promise<T>;

/** One file operation, tried again while something holds the file. */
function heldWith(waits: readonly number[]): Held {
  return async (op) => {
    for (let i = 0; ; i++) {
      try {
        return await op();
      } catch (err) {
        if (i >= waits.length || !HELD.has(codeOf(err))) throw err;
        await new Promise((r) => setTimeout(r, waits[i]));
      }
    }
  };
}

const remove = (p: string): Promise<void> => fs.rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });

async function removeQuietly(p: string): Promise<void> {
  await remove(p).catch(() => {});
}

const oldNameOf = (p: string): string => path.join(path.dirname(p), OLD_PREFIX + path.basename(p));
const newNameOf = (p: string): string => path.join(path.dirname(p), NEW_PREFIX + path.basename(p));
const originalOf = (old: string): string => path.join(path.dirname(old), path.basename(old).slice(OLD_PREFIX.length));

/**
 * The old copies have done their job. The launcher's goes first, and without
 * that nothing: recoverSmapi puts old copies back only while the launcher's
 * is among them, so half a clean-up can never pass for the player's SMAPI.
 */
async function dropOld(olds: readonly string[]): Promise<void> {
  const isLauncher = (p: string): boolean => path.basename(p) === OLD_PREFIX + LAUNCHER;
  for (const p of olds.filter(isLauncher)) {
    try {
      await remove(p);
    } catch {
      return;
    }
  }
  for (const p of olds) if (!isLauncher(p)) await removeQuietly(p);
}

/** null = not there. A file that is there but cannot be read throws: it must not pass for "no settings". */
async function readIfThere(p: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(p);
  } catch (err) {
    if (MISSING.has(codeOf(err))) return null;
    throw err;
  }
}

/** Never leaves half a file under `to`: written and flushed next to it, then renamed. */
async function writeWhole(to: string, bytes: Buffer): Promise<void> {
  await fs.writeFile(newNameOf(to), bytes, { flush: true });
  await fs.rename(newNameOf(to), to);
}

/** Take the player's SMAPI settings from one smapi-internal folder to another. */
async function carrySettings(fromDir: string, toDir: string, onlyIfMissing: boolean): Promise<void> {
  const mine = await readIfThere(path.join(fromDir, USER_CONFIG_NAME));
  if (!mine?.length) return;
  const to = path.join(toDir, USER_CONFIG_NAME);
  const there = await readIfThere(to);
  if (there && (onlyIfMissing || there.equals(mine))) return;
  await writeWhole(to, mine);
}

/**
 * Put renamed entries back, replacing whatever took their place. The
 * launcher is away for all of it and returns only when everything else is
 * back. An entry that will not go keeps its old copy, and throws at the end:
 * the next setup tries again. (With the new launcher itself held, nothing is
 * touched: everything it needs is still there.)
 */
async function restoreOld(gamePath: string, originals: readonly string[], held: Held): Promise<void> {
  const launcher = path.join(gamePath, LAUNCHER);
  const internal = path.join(gamePath, INTERNAL);
  await held(() => remove(launcher));
  let failed: unknown = null;
  for (const p of originals) {
    if (p === launcher) continue;
    try {
      // The player may have changed them since: whatever is there now is newer.
      if (p === internal) await held(() => carrySettings(internal, oldNameOf(internal), false));
      await held(() => remove(p));
      await held(() => fs.rename(oldNameOf(p), p));
    } catch (err) {
      failed ??= err;
    }
  }
  if (failed) throw failed;
  if (originals.includes(launcher)) await held(() => fs.rename(oldNameOf(launcher), launcher));
}

/** Every part SMAPI needs is there and none is cut short: only then are old copies rubbish. */
async function isWhole(gamePath: string, isComplete: () => Promise<boolean>): Promise<boolean> {
  if (!(await isComplete())) return false;
  for (const f of ['StardewModdingAPI.deps.json', 'StardewModdingAPI.runtimeconfig.json']) {
    if (!(await fs.stat(path.join(gamePath, f)).then((s) => s.size > 0, () => false))) return false;
  }
  const dlls = (await fs.readdir(path.join(gamePath, INTERNAL)).catch(() => [] as string[])).filter((n) => /\.dll$/i.test(n));
  for (const n of dlls) if (!(await programIsWhole(path.join(gamePath, INTERNAL, n)))) return false;
  return dlls.length > 0;
}

/**
 * Tidy up after a setup that was cut off (power loss, Sei closed) or whose
 * undo could not finish. With a whole SMAPI in place the old copies go;
 * without one they are the player's SMAPI and go back. Old copies without a
 * launcher among them are no SMAPI: what a clean-up left, or what the player
 * had after losing the launcher. Only the settings in them count. Run at the start of
 * every setup. Returns whether there was anything. Throws SmapiPlaceError
 * when something would not go back; its old copy stays for the next try.
 */
export async function recoverSmapi(opts: RecoverSmapiOpts): Promise<boolean> {
  const { gamePath } = opts;
  const held = heldWith(opts.retryWaitsMs ?? RETRY_WAITS_MS);
  const names = await fs.readdir(gamePath).catch(() => [] as string[]);
  const unfinished = names.filter((n) => n.startsWith(NEW_PREFIX)).map((n) => path.join(gamePath, n));
  const old = [
    ...names.filter((n) => n.startsWith(OLD_PREFIX)).map((n) => path.join(gamePath, n)),
    ...(await scanMods(path.join(gamePath, 'Mods'))).leftovers,
  ];
  if (!old.length && !unfinished.length) return false;
  if (old.length) {
    if (await isWhole(gamePath, opts.isComplete)) {
      const internal = path.join(gamePath, INTERNAL);
      // Rubbish that will not go is only untidy, except the settings in it.
      const kept = await carrySettings(oldNameOf(internal), internal, true).then(() => true, () => false);
      await dropOld(old.filter((p) => kept || p !== oldNameOf(internal)));
    } else {
      try {
        if (!(await lexists(oldNameOf(path.join(gamePath, LAUNCHER))))) {
          const internal = path.join(gamePath, INTERNAL);
          if (await held(() => readIfThere(path.join(oldNameOf(internal), USER_CONFIG_NAME)))) {
            await held(() => fs.mkdir(internal, { recursive: true }));
            await held(() => carrySettings(oldNameOf(internal), internal, true));
          }
          // SMAPI's own mods are updated where the player keeps them, so the setup has to find them there.
          const isMod = (dir: string): Promise<boolean> =>
            fs.readFile(path.join(dir, 'manifest.json'), 'utf8').then((t) => manifestUniqueId(t) !== null, () => false);
          for (const p of old.filter((o) => path.dirname(o) !== gamePath)) {
            if ((await isMod(originalOf(p))) || !(await isMod(p))) continue;
            await held(() => remove(originalOf(p)));
            await held(() => fs.rename(p, originalOf(p)));
          }
          await dropOld(old);
          for (const p of unfinished) await removeQuietly(p);
          return true;
        }
        await restoreOld(gamePath, old.map(originalOf), held);
      } catch (err) {
        throw classify(err, 'clear');
      }
    }
  }
  for (const p of unfinished) await removeQuietly(p);
  return true;
}

/** Is an update of ours half done in this folder? Then a missing launcher is not an antivirus. */
export async function smapiUnfinished(gamePath: string): Promise<boolean> {
  const launcher = path.join(gamePath, LAUNCHER);
  return (await lexists(oldNameOf(launcher))) || (await lexists(newNameOf(launcher)));
}

/**
 * Install or update SMAPI in `gamePath`. Resolves when every file is written
 * and `verify` is happy. Throws SmapiPlaceError with the folder as it was
 * (a failed `verify` of a first install leaves what is there: the setup
 * reads a missing launcher next to SMAPI's other files as an antivirus).
 */
export async function placeSmapi(files: readonly PackageFile[], opts: PlaceSmapiOpts): Promise<void> {
  const { gamePath } = opts;
  const modsDir = path.join(gamePath, 'Mods');
  const at = (rel: string): string => path.join(gamePath, ...rel.split('/'));
  const held = heldWith(opts.retryWaitsMs ?? RETRY_WAITS_MS);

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

  await recoverSmapi(opts);

  const { byId } = await scanMods(modsDir);
  const userConfig = await held(() => readIfThere(path.join(at(INTERNAL), USER_CONFIG_NAME))).catch((err) => {
    throw classify(err, 'clear');
  });
  const hadMods = await lexists(modsDir);
  const launcher = at(LAUNCHER);
  let launcherBytes: Buffer | null = null;

  // Where each package file goes: SMAPI's own mods replace the player's copy
  // wherever they keep it, everything else sits at the game folder's root.
  const writes: { to: string; bytes: Buffer }[] = [];
  const replaced = new Set<string>([launcher, ...OLD_SMAPI_PATHS.map(at)]);
  for (const f of files) {
    const seg = f.rel.split('/');
    if (seg[0] === 'mcs') continue;
    if (f.rel === LAUNCHER) {
      launcherBytes = f.bytes;
      continue;
    }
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

  const moved: string[] = [];
  /** Back to how it was. What will not go back stays as an old copy for the next setup (recoverSmapi). */
  const undo = async (): Promise<void> => {
    try {
      // First, and nothing else without it: a launcher that stays needs the rest to stay.
      await held(() => remove(launcher));
      // While clearing nothing new was written: what was not moved is the player's own.
      if (phase === 'write') for (const p of replaced) if (!moved.includes(p)) await removeQuietly(p);
      await removeQuietly(newNameOf(launcher));
      await restoreOld(gamePath, moved, held);
      if (!hadMods) await fs.rmdir(modsDir).catch(() => {});
    } catch (err) {
      console.warn(`[sei/stardew] putting the old SMAPI back did not finish, the next setup does: ${messageOf(err)}`);
    }
  };
  let phase: 'clear' | 'write' = 'clear';
  let current = '';
  try {
    for (const p of replaced) {
      if (!(await lexists(p))) continue;
      current = p;
      // Whatever recoverSmapi left here is rubbish.
      await held(() => remove(oldNameOf(p)));
      await held(() => fs.rename(p, oldNameOf(p)));
      moved.push(p);
    }
    phase = 'write';
    // The launcher's bytes first, its name last.
    current = launcher;
    await held(() => fs.writeFile(newNameOf(launcher), launcherBytes ?? Buffer.alloc(0), { flush: true }));
    for (const w of writes) {
      current = w.to;
      await held(async () => {
        await fs.mkdir(path.dirname(w.to), { recursive: true });
        await fs.writeFile(w.to, w.bytes, { flush: true });
      });
    }
    if (userConfig) {
      current = path.join(at(INTERNAL), USER_CONFIG_NAME);
      await held(() => writeWhole(current, userConfig));
    }
    current = launcher;
    await held(() => fs.rename(newNameOf(launcher), launcher));
  } catch (err) {
    if (phase === 'write' || moved.length) await undo();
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
    // No SMAPI to give back: only the leftovers of a broken one.
    else await dropOld(moved.map(oldNameOf));
    throw err;
  }
  await dropOld(moved.map(oldNameOf));
}

/** SMAPI's own two mods, which its installer replaces wherever they are. */
const BUNDLED_MODS = ['smapi.consolecommands', 'smapi.savebackup'];
/** Entries only the macOS / Linux installer deletes or replaces. */
const UNIX_SMAPI_PATHS = ['StardewModdingAPI', 'StardewValley', 'StardewValley-original'];

/**
 * macOS / Linux, where SMAPI's own installer updates it: it deletes the old
 * SMAPI file by file and gives up at the first one it cannot delete, which
 * leaves the player with none. So first try everything it will delete:
 * returns the first path that will not go, or null when all of it will.
 */
export async function smapiUpdateBlockedBy(gamePath: string): Promise<string | null> {
  /** Creating and deleting a file in a folder is what deleting its entries needs. */
  const probed = new Map<string, boolean>();
  const folderOpen = async (dir: string): Promise<boolean> => {
    let ok = probed.get(dir);
    if (ok === undefined) {
      const probe = path.join(dir, '.sei-write-test');
      ok = await fs.writeFile(probe, 'x').then(() => fs.unlink(probe)).then(() => true, () => false);
      probed.set(dir, ok);
    }
    return ok;
  };
  const blocked = async (p: string, depth: number): Promise<string | null> => {
    const st = await fs.stat(p).catch(() => null);
    if (!st) return (await lexists(p)) ? p : null;
    if (st.isDirectory()) {
      if (depth > 10 || !(await folderOpen(p))) return p;
      for (const name of await fs.readdir(p)) {
        const inner = await blocked(path.join(p, name), depth + 1);
        if (inner) return inner;
      }
      return null;
    }
    // Read-only is fine on a file of ours (the installer clears it). EPERM is
    // the "locked" flag (macOS uchg, Linux chattr +i), which nothing clears.
    const err = await fs.access(p, fs.constants.W_OK).then(() => null, (e: unknown) => e);
    return err && (codeOf(err) !== 'EACCES' || st.uid !== process.getuid?.()) ? p : null;
  };
  const modsDir = path.join(gamePath, 'Mods');
  if (!(await folderOpen(gamePath))) return gamePath;
  if ((await lexists(modsDir)) && !(await folderOpen(modsDir))) return modsDir;
  const { byId } = await scanMods(modsDir);
  const mods = BUNDLED_MODS.map((id) => byId.get(id)).filter((p): p is string => !!p);
  for (const p of [...[...OLD_SMAPI_PATHS, ...UNIX_SMAPI_PATHS].map((rel) => path.join(gamePath, ...rel.split('/'))), ...mods]) {
    if (!(await lexists(p))) continue;
    if (!(await folderOpen(path.dirname(p)))) return path.dirname(p);
    const found = await blocked(p, 0);
    if (found) return found;
  }
  return null;
}

/** The player's SMAPI settings, and a way to put them back should a failed installer have deleted them. */
export async function holdSmapiSettings(gamePath: string): Promise<() => Promise<void>> {
  const file = path.join(gamePath, INTERNAL, USER_CONFIG_NAME);
  const mine = await readIfThere(file).catch(() => null);
  return async () => {
    if (!mine || (await lexists(file))) return;
    await fs.mkdir(path.dirname(file), { recursive: true }).then(() => writeWhole(file, mine)).catch(() => {});
  };
}

function classify(err: unknown, phase: 'probe' | 'clear' | 'write', file = ''): SmapiPlaceError {
  const code = codeOf(err);
  const message = messageOf(err);
  const program = /\.(exe|dll)$/i.test(file);
  // The folder took a plain file a moment ago, so a new program file it
  // refuses was stopped by a security program. UNKNOWN is what Node makes of
  // Windows' "the file contains a virus" (error 225).
  // ENOENT: written a moment ago under its temporary name, and gone since.
  if (phase === 'write' && program && (HELD.has(code) || code === 'UNKNOWN' || (code === 'ENOENT' && path.basename(file) === LAUNCHER))) {
    return new SmapiPlaceError('SMAPI_ANTIVIRUS_SUSPECTED', 'antivirus', message);
  }
  // "Not allowed to change the folder. Close the game and Steam": right for a
  // held file too, once the game itself was checked.
  if (code === 'EBUSY') return new SmapiPlaceError('SMAPI_PERMISSION_DENIED', 'locked', message);
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return new SmapiPlaceError('SMAPI_PERMISSION_DENIED', 'permission', message);
  if (code === 'ENOSPC' || code === 'EDQUOT') return new SmapiPlaceError('STARDEW_DISK_FULL', 'disk_full', message);
  if (code === 'ENOENT') return new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'not_found', message);
  return new SmapiPlaceError('SMAPI_INSTALL_FAILED', 'other', message);
}
