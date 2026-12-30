/** A Windows install as an in-memory file tree (velopackLoadPlan.test.ts, velopackBoot.test.ts). */
export const LOCAL = 'C:\\Users\\a\\AppData\\Local';
export const ROOT = `${LOCAL}\\Sei`;
export const EXE = `${ROOT}\\current\\Sei.exe`;
export const USER_DATA = 'C:\\Users\\a\\AppData\\Roaming\\Sei';
export const RESOURCES = `${ROOT}\\current\\resources`;
export const ADDON = `${RESOURCES}\\app.asar.unpacked\\node_modules\\velopack\\lib\\native\\velopack_nodeffi_win_x64_msvc.node`;
export const NSIS_EXE = `${LOCAL}\\Programs\\sei\\Sei.exe`;

/** current\sq.version exactly as vpk wrote it for a published beta. */
export function manifest(version: string, channel = 'beta'): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2010/07/nuspec.xsd">
<metadata>
<id>Sei</id>
<title>Sei</title>
<description>Sei</description>
<authors>Sei</authors>
<version>${version}</version>
<channel>${channel}</channel>
<mainExe>Sei.exe</mainExe>
<os>win</os>
<rid>win-x64</rid>
<shortcutLocations>Desktop,StartMenuRoot</shortcutLocations>
<shortcutAumid>com.sei.app</shortcutAumid>
<machineArchitecture>x64</machineArchitecture>
</metadata>
</package>
`;
}

const norm = (p: string): string => p.replace(/\//g, '\\').toLowerCase();
const fail = (code: string): Error => Object.assign(new Error(code), { code });

/** Case-insensitive files by Windows path; folders exist through what is in them. */
export class WinTree {
  files = new Map<string, { name: string; text: string; mtimeMs: number }>();
  /** Paths (file or folder) whose reads fail with this code. */
  errors = new Map<string, string>();
  reads: string[] = [];

  put(file: string, text = 'x', mtimeMs = 0): this {
    this.files.set(norm(file), { name: file.replace(/\//g, '\\'), text, mtimeMs });
    return this;
  }
  del(file: string): this {
    this.files.delete(norm(file));
    return this;
  }
  breakPath(file: string, code = 'EPERM'): this {
    this.errors.set(norm(file), code);
    return this;
  }
  private guard(p: string): void {
    this.reads.push(norm(p));
    const code = this.errors.get(norm(p));
    if (code) throw fail(code);
  }
  read(file: string): { text: string; mtimeMs: number } {
    this.guard(file);
    const f = this.files.get(norm(file));
    if (!f) throw fail('ENOENT');
    return f;
  }
  list(dir: string): string[] {
    this.guard(dir);
    const prefix = norm(dir) + '\\';
    const names = new Set<string>();
    for (const [k, f] of this.files) if (k.startsWith(prefix)) names.add(f.name.slice(prefix.length).split('\\')[0]);
    if (names.size === 0) throw fail(this.files.has(norm(dir)) ? 'ENOTDIR' : 'ENOENT');
    return [...names];
  }
  exists(p: string): boolean {
    const n = norm(p);
    return this.files.has(n) || [...this.files.keys()].some((k) => k.startsWith(n + '\\'));
  }
}

/** A healthy Velopack install running `version`, with nothing to do. */
export function healthyInstall(version: string): WinTree {
  return new WinTree()
    .put(EXE)
    .put(`${ROOT}\\current\\sq.version`, manifest(version))
    .put(ADDON)
    .put(`${ROOT}\\Update.exe`)
    .put(`${ROOT}\\Sei.exe`)
    .put(`${ROOT}\\packages\\Sei-${version}-beta-full.nupkg`)
    .put(`${ROOT}\\packages\\.betaId`, 'id')
    .put(`${ROOT}\\packages\\SeiStaged\\last-result.txt`, 'ok')
    .put(`${USER_DATA}\\velopack-repair.json`, JSON.stringify({ streak: 0, attempts: 0, epoch: 0, lastVersion: version, reports: [], setups: [] }));
}
