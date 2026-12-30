/**
 * Shared by the Windows check of the Stardew Valley setup (T873): bundles the
 * app's own install code for plain Node and builds stand-in game folders.
 */
import { build } from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** src/main/games/stardew/install.ts + launch.ts, the shipped code, loaded in plain Node. */
export async function loadInstallCode({ build: fresh = true } = {}) {
  // Inside the repo so the npm packages it keeps external still resolve.
  const outdir = path.join(REPO, 'out', 'stardew-ci');
  if (fresh) await build({
    entryPoints: [path.join(REPO, 'src/main/games/stardew/install.ts')],
    outdir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    outExtension: { '.js': '.mjs' },
    logLevel: 'error',
  });
  return import(pathToFileURL(path.join(outdir, 'install.mjs')).href);
}

/** A buffer with the version resource the app reads (VS_FIXEDFILEINFO). */
export function fakeAssembly(a, b, c, d) {
  const info = Buffer.alloc(52);
  info.writeUInt32LE(0xfeef04bd, 0);
  info.writeUInt32LE(0x00010000, 4);
  info.writeUInt32LE(((a << 16) | b) >>> 0, 8);
  info.writeUInt32LE(((c << 16) | d) >>> 0, 12);
  return Buffer.concat([Buffer.from('MZ'), Buffer.alloc(300, 7), info, Buffer.alloc(40)]);
}

/**
 * A folder SMAPI's installer accepts: it checks for `Stardew Valley.dll`
 * (GameScanner.GetGameFolderType) and copies `Stardew Valley.deps.json`.
 * No game files.
 */
export async function makeGame(dir) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'Stardew Valley.dll'), fakeAssembly(1, 6, 15, 24356));
  await fs.writeFile(path.join(dir, 'Stardew Valley.deps.json'), JSON.stringify({ targets: { 'net6.0': { 'Stardew Valley/1.6.15': {} } } }));
  return dir;
}

/** Relative path -> bytes for every file under `dir`. */
export async function tree(dir, rel = '') {
  const out = new Map();
  for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) for (const [k, v] of await tree(dir, p)) out.set(k, v);
    else out.set(p, await fs.readFile(path.join(dir, p)));
  }
  return out;
}
