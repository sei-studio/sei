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

/** tModLoader's save folder for this OS (Main.SavePath). */
export function tmlSaveDir(env: TerrariaSaveEnv): string {
  if (env.platform === 'win32') {
    return path.win32.join(env.documents ?? path.win32.join(env.home, 'Documents'), 'My Games', 'Terraria', 'tModLoader');
  }
  if (env.platform === 'darwin') return path.posix.join(env.home, 'Library', 'Application Support', 'Terraria', 'tModLoader');
  return path.posix.join(env.xdgDataHome || path.posix.join(env.home, '.local', 'share'), 'Terraria', 'tModLoader');
}

export function linkPath(saveDir: string): string {
  return path.join(saveDir, TERRARIA_MOD_NAME, 'link.json');
}

/** link.json is there: the mod was set up on this computer. */
export async function linkExists(env: TerrariaSaveEnv): Promise<boolean> {
  return fs.access(linkPath(tmlSaveDir(env))).then(() => true, () => false);
}
