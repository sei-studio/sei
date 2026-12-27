/**
 * Where tModLoader keeps its files (261227). Apart from install.ts so app
 * start can ask "was the mod ever set up here?" without loading the rest.
 *
 * tModLoader's own rule (Program.SavePath, v2026.09.3.1):
 *   Windows  <Documents>\My Games\Terraria\tModLoader
 *   macOS    ~/Library/Application Support/Terraria/tModLoader
 *   Linux    $XDG_DATA_HOME/Terraria/tModLoader (~/.local/share/...)
 * <Documents> is the Windows known folder: OneDrive backup and the folder's
 * Location tab move it away from ~\Documents, so Windows is asked for it.
 *
 * Beside it, `tModLoader-preview` is the preview build's (Program.TML.cs), and
 * Steam from Flatpak keeps the whole tree in its own home. Which one counts:
 * install.ts activeSaveDir.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { TERRARIA_MOD_NAME } from '../../../shared/terrariaIpc';

export interface TerrariaSaveEnv {
  platform: 'darwin' | 'win32' | 'linux';
  home: string;
  /** Windows Documents folder; ~\Documents only when Windows did not say. */
  documents?: string;
  /** XDG_DATA_HOME on Linux. */
  xdgDataHome?: string | null;
}

/** This computer. `documentsDir` is a test seam. */
export async function hostSaveEnv(
  platform: NodeJS.Platform = process.platform,
  documentsDir: () => Promise<string> = async () => (await import('electron')).app.getPath('documents'),
): Promise<TerrariaSaveEnv> {
  const os = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux';
  return {
    platform: os,
    home: homedir(),
    xdgDataHome: process.env.XDG_DATA_HOME || null,
    // Only Windows: on a Mac, asking for Documents is a privacy prompt for nothing.
    ...(os === 'win32' ? { documents: (await documentsDir().catch(() => '')) || undefined } : {}),
  };
}

/** tModLoader's usual save folder for this OS (Main.SavePath). */
export function tmlSaveDir(env: TerrariaSaveEnv): string {
  return tmlSaveDirs(env)[0];
}

/** Steam from Flatpak: its home folder. */
export const flatpakSteamHome = (home: string): string => path.posix.join(home, '.var', 'app', 'com.valvesoftware.Steam');

/** Every folder tModLoader may keep its files in, the usual one first. */
export function tmlSaveDirs(env: TerrariaSaveEnv): string[] {
  const p = env.platform === 'win32' ? path.win32 : path.posix;
  const roots =
    env.platform === 'win32'
      ? [p.join(env.documents ?? p.join(env.home, 'Documents'), 'My Games')]
      : env.platform === 'darwin'
        ? [p.join(env.home, 'Library', 'Application Support')]
        : [
            env.xdgDataHome || p.join(env.home, '.local', 'share'),
            p.join(flatpakSteamHome(env.home), 'data'),
            p.join(flatpakSteamHome(env.home), '.local', 'share'),
          ];
  return roots.flatMap((r) => ['tModLoader', 'tModLoader-preview'].map((d) => p.join(r, 'Terraria', d)));
}

export function linkPath(saveDir: string): string {
  return path.join(saveDir, TERRARIA_MOD_NAME, 'link.json');
}

/** link.json is there: the mod was set up on this computer. */
export async function linkExists(env: TerrariaSaveEnv): Promise<boolean> {
  const there = await Promise.all(tmlSaveDirs(env).map((d) => fs.access(linkPath(d)).then(() => true, () => false)));
  return there.includes(true);
}
