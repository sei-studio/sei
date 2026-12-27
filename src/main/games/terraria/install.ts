/**
 * Terraria / tModLoader detection, and the companion mod's install and
 * removal (261113).
 *
 * The mod is SIDELOADED: SeiCompanion.tmod is copied from the game pack into
 * `<tModLoader save folder>/Mods/`, listed in `Mods/enabled.json`, and
 * `<save folder>/SeiCompanion/link.json` gets the port and a per-install
 * token. It is never published to the Steam Workshop.
 *
 * The folder itself: savePath.ts. enabled.json also holds the player's OTHER
 * mods (261227): it is never written when it cannot be read, a copy of it is
 * kept beside it, and a mod the player switched off in tModLoader stays off
 * until they ask for it back.
 *
 * The game itself is found through Steam's libraryfolders.vdf (Terraria
 * 105600 and tModLoader 1281930); only Steam ships tModLoader to players.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { parseVdf } from '../stardew/install';
import { hostSaveEnv, linkPath, tmlSaveDir, type TerrariaSaveEnv } from './savePath';
import {
  TERRARIA_DEFAULT_PORT,
  TERRARIA_MOD_NAME,
  TERRARIA_STEAM_APP_ID,
  TML_STEAM_APP_ID,
  type TerrariaSetupState,
} from '../../../shared/terrariaIpc';

export { tmlSaveDir };

/** Where the built mod sits inside the game pack (and the repo, in dev). */
export const TERRARIA_MOD_PACK_PATH = ['assets', 'terraria-mod', `${TERRARIA_MOD_NAME}.tmod`] as const;

export interface TerrariaInstallEnv extends TerrariaSaveEnv {
  /** Windows registry read (Steam's install path). */
  readRegistry?: (hive: 'HKLM' | 'HKCU', key: string, name: string) => Promise<string | null>;
  /** Root of the downloaded game pack (or the repo root in dev). */
  getPackRoot: () => Promise<string>;
}

export async function defaultEnv(): Promise<TerrariaInstallEnv> {
  return {
    ...(await hostSaveEnv()),
    readRegistry: async (hive, key, name) => {
      if (process.platform !== 'win32') return null;
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const { parseRegQuery } = await import('../stardew/install');
      try {
        const { stdout } = await promisify(execFile)('reg', ['query', `${hive}\\${key}`, '/v', name], { windowsHide: true, timeout: 5000 });
        return parseRegQuery(String(stdout), name);
      } catch {
        return null;
      }
    },
    getPackRoot: async () => {
      const { ensurePack } = await import('../packs');
      return ensurePack('terraria');
    },
  };
}

/* ── Pure helpers ────────────────────────────────────────────────────── */

/** Steam's own folder candidates (libraryfolders.vdf lives in <root>/steamapps). */
export function steamRoots(platform: TerrariaInstallEnv['platform'], home: string, registryPath: string | null = null): string[] {
  if (platform === 'win32') {
    const out = registryPath ? [registryPath.replace(/\//g, '\\')] : [];
    out.push('C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam');
    return out;
  }
  if (platform === 'darwin') return [path.posix.join(home, 'Library', 'Application Support', 'Steam')];
  return [
    path.posix.join(home, '.steam', 'steam'),
    path.posix.join(home, '.local', 'share', 'Steam'),
    path.posix.join(home, '.var', 'app', 'com.valvesoftware.Steam', 'data', 'Steam'),
  ];
}

/** Which of the given Steam app ids libraryfolders.vdf lists as installed. */
export function steamAppsInLibraries(vdfText: string, appIds: number[]): Set<number> {
  const found = new Set<number>();
  let root: Record<string, unknown>;
  try {
    root = parseVdf(vdfText);
  } catch {
    return found;
  }
  const libraries = (root.libraryfolders ?? root.LibraryFolders) as Record<string, unknown> | undefined;
  if (!libraries || typeof libraries !== 'object') return found;
  for (const entry of Object.values(libraries)) {
    const apps = (entry as Record<string, unknown> | null)?.apps as Record<string, unknown> | undefined;
    if (!apps || typeof apps !== 'object') continue;
    for (const id of appIds) if (String(id) in apps) found.add(id);
  }
  return found;
}

/** Read a 7-bit-length-prefixed .NET string. */
function readNetString(buf: Buffer, off: number): { s: string; next: number } | null {
  let n = 0;
  let shift = 0;
  let o = off;
  for (;;) {
    if (o >= buf.length || shift > 28) return null;
    const b = buf[o++];
    n |= (b & 0x7f) << shift;
    shift += 7;
    if (b < 0x80) break;
  }
  if (o + n > buf.length) return null;
  return { s: buf.toString('utf8', o, o + n), next: o + n };
}

/**
 * Name and version from a .tmod header: "TMOD", tML version, 20-byte hash,
 * 256-byte signature, uint32 length, then the mod name and version.
 */
export function readTmodHeader(buf: Buffer): { tml: string; name: string; version: string } | null {
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'TMOD') return null;
  const tml = readNetString(buf, 4);
  if (!tml) return null;
  const name = readNetString(buf, tml.next + 20 + 256 + 4);
  if (!name) return null;
  const version = readNetString(buf, name.next);
  if (!version) return null;
  return { tml: tml.s, name: name.s, version: version.s };
}

/** "0.1.10" > "0.1.9". Non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * The mods enabled.json switches on, or null when the text is not a list of
 * names. No file and an empty one are "none", as tModLoader reads them.
 */
export function parseEnabledMods(raw: string | null): string[] | null {
  const text = (raw ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  try {
    const list: unknown = JSON.parse(text);
    if (list === null) return [];
    return Array.isArray(list) && list.every((x) => typeof x === 'string') ? (list as string[]) : null;
  } catch {
    return null;
  }
}

export interface TerrariaLink {
  port: number;
  token: string;
}

export function parseLink(raw: string | null): TerrariaLink | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as { port?: unknown; token?: unknown };
    const port = typeof j.port === 'number' && Number.isInteger(j.port) ? j.port : null;
    const token = typeof j.token === 'string' ? j.token : '';
    if (port == null || token.length < 16) return null;
    return { port, token };
  } catch {
    return null;
  }
}

export function newToken(): string {
  return randomBytes(24).toString('hex');
}

/* ── IO ──────────────────────────────────────────────────────────────── */

async function readText(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return null;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export const paths = {
  mods: (saveDir: string) => path.join(saveDir, 'Mods'),
  tmod: (saveDir: string) => path.join(saveDir, 'Mods', `${TERRARIA_MOD_NAME}.tmod`),
  enabled: (saveDir: string) => path.join(saveDir, 'Mods', 'enabled.json'),
  /** The player's list as it was before Sei last changed it. */
  enabledBackup: (saveDir: string) => path.join(saveDir, 'Mods', 'enabled.json.sei-backup'),
  link: linkPath,
};

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** Write through a temp file and a rename, so a crash never leaves half a file in place. */
async function writeWhole(dest: string, data: Buffer | string): Promise<void> {
  const tmp = `${dest}.sei-tmp`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, dest);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** enabled.json: its text (null = no file) and its list (null = unreadable). */
async function readEnabled(saveDir: string): Promise<{ raw: string | null; mods: string[] | null }> {
  try {
    const raw = await fs.readFile(paths.enabled(saveDir), 'utf8');
    return { raw, mods: parseEnabledMods(raw) };
  } catch (err) {
    return { raw: null, mods: (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? [] : null };
  }
}

async function writeEnabled(saveDir: string, before: string | null, mods: string[]): Promise<void> {
  if (before != null) await writeWhole(paths.enabledBackup(saveDir), before);
  await writeWhole(paths.enabled(saveDir), JSON.stringify(mods, null, 2) + '\n');
}

export async function readLink(saveDir: string): Promise<TerrariaLink | null> {
  return parseLink(await readText(paths.link(saveDir)));
}

async function tmodVersionAt(p: string): Promise<string | null> {
  try {
    const fh = await fs.open(p, 'r');
    try {
      const buf = Buffer.alloc(1024);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return readTmodHeader(buf.subarray(0, bytesRead))?.version ?? null;
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

/** Steam apps installed (null when no Steam library file was readable). */
async function steamApps(env: TerrariaInstallEnv): Promise<Set<number> | null> {
  const reg = env.platform === 'win32' ? ((await env.readRegistry?.('HKCU', 'Software\\Valve\\Steam', 'SteamPath')) ?? null) : null;
  let any = false;
  const found = new Set<number>();
  for (const root of steamRoots(env.platform, env.home, reg)) {
    const text = await readText(path.join(root, 'steamapps', 'libraryfolders.vdf'));
    if (text == null) continue;
    any = true;
    for (const id of steamAppsInLibraries(text, [TERRARIA_STEAM_APP_ID, TML_STEAM_APP_ID])) found.add(id);
  }
  return any ? found : null;
}

export async function packTmodPath(env: TerrariaInstallEnv): Promise<string | null> {
  try {
    const p = path.join(await env.getPackRoot(), ...TERRARIA_MOD_PACK_PATH);
    return (await exists(p)) ? p : null;
  } catch {
    return null;
  }
}

/** Detection only, no writes. `packRoot` is only read when the pack is already on disk. */
export async function detectTerraria(env: TerrariaInstallEnv, opts: { packVersion?: string | null } = {}): Promise<TerrariaSetupState & { saveDir: string }> {
  const saveDir = tmlSaveDir(env);
  const apps = await steamApps(env);
  const tmod = paths.tmod(saveDir);
  const modVersion = await tmodVersionAt(tmod);
  const { mods } = await readEnabled(saveDir);
  return {
    saveDir,
    terrariaInstalled: apps ? apps.has(TERRARIA_STEAM_APP_ID) : null,
    tmlInstalled: apps ? apps.has(TML_STEAM_APP_ID) : null,
    saveDirFound: await exists(saveDir),
    modInstalled: modVersion != null,
    modVersion,
    packVersion: opts.packVersion ?? null,
    modEnabled: mods?.includes(TERRARIA_MOD_NAME) === true,
    linked: (await readLink(saveDir)) != null,
  };
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface TerrariaInstallResult {
  /** The .tmod was copied (new, older or different content). */
  upgraded: boolean;
  from: string | null;
  to: string;
  link: TerrariaLink;
  /** The mod is switched on in tModLoader's list. */
  enabled: boolean;
}

/**
 * Copy the pack's .tmod into Mods/ when the one there is missing, older or
 * holds other bytes under the same version (a newer one is left), and write
 * link.json (keeping an existing token). `enable` lists it in enabled.json:
 * the player pressed the button. Without it (an update on the way to a
 * launch) the list stays as the player has it. Creates the save folder when
 * tModLoader has not run yet.
 */
export async function installTerrariaMod(env: TerrariaInstallEnv, opts: { enable?: boolean } = {}): Promise<TerrariaInstallResult> {
  const src = path.join(await env.getPackRoot(), ...TERRARIA_MOD_PACK_PATH);
  const buf = await fs.readFile(src).catch(() => null);
  const header = buf ? readTmodHeader(buf) : null;
  if (!buf || !header || header.name !== TERRARIA_MOD_NAME) {
    throw new Error(`GAME_INSTALL_FAILED: the companion mod build is missing or unreadable at ${src}`);
  }
  const saveDir = tmlSaveDir(env);
  await fs.mkdir(paths.mods(saveDir), { recursive: true });
  // The list first: when it cannot be read, nothing at all is changed.
  const enable = opts.enable !== false;
  const list = await readEnabled(saveDir);
  if (enable && !list.mods) {
    throw new Error(
      "GAME_INSTALL_FAILED: tModLoader's list of switched-on mods (enabled.json) is damaged, so Sei left it as it is. Start tModLoader, switch your mods on in Manage Mods and close it, then try again.",
    );
  }
  const dest = paths.tmod(saveDir);
  const old = await fs.readFile(dest).catch(() => null);
  const from = old ? (readTmodHeader(old)?.version ?? null) : null;
  const upgraded = !old || from == null || (compareVersions(header.version, from) >= 0 && sha256(old) !== sha256(buf));
  if (upgraded) {
    try {
      await writeWhole(dest, buf);
    } catch (err) {
      if (LOCKED.has((err as NodeJS.ErrnoException)?.code ?? '')) {
        throw new Error('GAME_INSTALL_FAILED: tModLoader has the mod file open. Close tModLoader, then try again.');
      }
      throw err;
    }
  }
  let enabled = list.mods?.includes(TERRARIA_MOD_NAME) === true;
  if (enable && !enabled) {
    await writeEnabled(saveDir, list.raw, [...list.mods!, TERRARIA_MOD_NAME]);
    enabled = true;
  }

  const existing = await readLink(saveDir);
  const link: TerrariaLink = existing ?? { port: TERRARIA_DEFAULT_PORT, token: newToken() };
  if (!existing) {
    await fs.mkdir(path.dirname(paths.link(saveDir)), { recursive: true });
    await writeWhole(paths.link(saveDir), JSON.stringify(link, null, 2) + '\n');
  }
  return { upgraded, from, to: upgraded ? header.version : (from ?? header.version), link, enabled };
}

/**
 * Undo the install: the .tmod, its line in enabled.json and link.json. The
 * mod file goes first, being the one a running tModLoader holds, so a refusal
 * leaves everything as it was. The player's other mods are not touched, and a
 * list that cannot be read is left alone (a name without a file does nothing).
 */
export async function removeTerrariaMod(env: TerrariaInstallEnv): Promise<void> {
  const saveDir = tmlSaveDir(env);
  try {
    await fs.rm(paths.tmod(saveDir), { force: true });
  } catch (err) {
    if (LOCKED.has((err as NodeJS.ErrnoException)?.code ?? '')) {
      throw new Error('GAME_REMOVE_FAILED: tModLoader has the mod file open. Close tModLoader, then try again.');
    }
    throw err;
  }
  const { raw, mods } = await readEnabled(saveDir);
  if (mods?.includes(TERRARIA_MOD_NAME)) await writeEnabled(saveDir, raw, mods.filter((m) => m !== TERRARIA_MOD_NAME));
  await fs.rm(paths.link(saveDir), { force: true });
  await fs.rmdir(path.dirname(paths.link(saveDir))).catch(() => {}); // only when nothing else is in it
}

/** The pack's mod version, or null when the pack is not on disk. */
export async function packModVersion(env: TerrariaInstallEnv): Promise<string | null> {
  const p = await packTmodPath(env);
  return p ? tmodVersionAt(p) : null;
}
