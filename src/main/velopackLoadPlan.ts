/**
 * When does this launch load Velopack's native addon (T870)? Pure, no electron
 * import, so it unit-tests on any host. velopackBoot.ts gathers and acts on it.
 *
 * Loading the addon (a ~3 MB .node file, synchronous, before the window) can
 * be slow on a cold disk or under a virus scanner, and an ordinary launch gets
 * nothing from it: Velopack only has something to do at launch for a hook
 * (`--veloapp-*`), right after an install or update (an environment variable
 * set by Setup.exe / Update.exe), or with an old or pending package on disk.
 * What Sei itself takes from it, "is this a Velopack install and where", is
 * readable from the install folder.
 *
 *   early         load it now, exactly as before T870. Every launch that is not
 *                 PROVEN to be one of the two below, with a closed reason.
 *   deferred      a healthy Velopack install with nothing to do: installed =
 *                 true and the paths come from the files; the addon loads with
 *                 the deferred updater backend (velopackBoot ensureVelopackLoaded).
 *   not_velopack  an NSIS install: Velopack's own locator cannot find an
 *                 install from this path, so the addon is never needed.
 *
 * The rules mirror Velopack 1.3.39 (commit 8d2844f, the version package.json
 * pins; re-check them when it moves):
 *   - lib-rust/src/app.rs run(): hooks need `--veloapp-<x> <version>` as the
 *     first arguments; first run and restarted are VELOPACK_FIRSTRUN and
 *     VELOPACK_RESTART being set at all (any value); else it only sets the
 *     process AppUserModelID, applies (off in Sei) and deletes full packages.
 *   - lib-rust/src/locator.rs auto_locate_app_manifest(FromCurrentExe): the
 *     root is the exe's folder when Update.exe is in it, else what precedes
 *     the last `\current\` (case sensitive) in the exe's path when Update.exe
 *     is there; else "not installed".
 *   - lib-rust/src/bundle.rs read_manifest_from_string(): id, version and
 *     mainExe are required.
 */
import path from 'node:path';
import {
  manifestTag,
  parseAppManifest,
  quietRunLocator,
  stageMayHoldUpdate,
  velopackPathsFor,
  type VelopackPaths,
} from './velopackFastApply';
import { velopackRootFor } from './velopackMigrationPolicy';
import { REPAIR_STATE_FILE } from './velopackRepairPolicy';

const w = path.win32;

/** `--aumid` in scripts/velopack-pack.mjs, and what index.ts sets on ready. */
export const SEI_AUMID = 'com.sei.app';

/** Set (to anything) by Velopack for the launches run() has work for, or to debug it. */
export const VELOPACK_ENV_MARKERS = ['VELOPACK_RESTART', 'VELOPACK_FIRSTRUN', 'VELOPACK_DEBUG'] as const;

/**
 * In userData while a deferred load runs (velopackBoot.ts ensureVelopackLoaded).
 * One left behind means Sei died in it: a native crash, a hang that was ended,
 * or just a quit or power cut in that moment. Nothing can tell which, so it
 * only makes the next launch load early; it is never counted as a failure.
 */
export const LATE_LOAD_MARKER = 'velopack-late-load.json';

/** Closed list: sent as `velopack_load_why` (startupMarks.ts). */
export type EarlyLoadReason =
  /** A `--veloapp-*` argument: Velopack must handle it and exit. */
  | 'hook_args'
  /** Update.exe or Setup.exe started this launch (or VELOPACK_DEBUG). */
  | 'env_marker'
  /** Not %LOCALAPPDATA%\Sei\current\Sei.exe as Setup.exe lays it out, nor plainly NSIS. */
  | 'layout'
  /** sq.version is unreadable or not what Sei's packages carry. */
  | 'manifest'
  /** sq.version names another version than the running one. */
  | 'version'
  /** An old, pending or unknown full package, or none at all. */
  | 'packages'
  /** The stage folder holds a newer version. */
  | 'staged'
  /** Update.exe is, or died, applying. */
  | 'applying'
  /** The self-repair counts failures, or an apply or a repair is unresolved. */
  | 'repair_state'
  /** An earlier launch ended inside its deferred load (LATE_LOAD_MARKER). */
  | 'late_load_unfinished'
  /** The addon file is missing or empty. */
  | 'addon_missing'
  /** Something that exists could not be read. */
  | 'unreadable'
  /** The CI harness asked for the early load. */
  | 'ci';

export type VelopackLoadPlan =
  | { load: 'early'; why: EarlyLoadReason }
  | { load: 'deferred'; paths: VelopackPaths }
  | { load: 'not_velopack' };

/** Reads. 'missing' only for a definite ENOENT; null for any other failure. */
export interface LoadPlanFs {
  list(dir: string): readonly string[] | 'missing' | null;
  text(file: string): string | 'missing' | null;
  size(file: string): number | null;
}

export interface LoadPlanInput {
  /** process.execPath. */
  execPath: string;
  /** process.argv. */
  argv: readonly string[];
  /** process.env (LOCALAPPDATA and the markers are read). */
  env: Readonly<Record<string, string | undefined>>;
  appVersion: string;
  userData: string;
  /** The .node file @neon-rs/load would open. */
  addonFile: string;
}

/** True when velopack-repair.json records nothing the next launch must judge with Velopack loaded. */
export function repairStateQuiet(text: string): boolean {
  try {
    const s = JSON.parse(text) as Record<string, unknown> | null;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    return !s.streak && !s.lastFailure && !s.handoff && !s.ready && !s.apply;
  } catch {
    return false;
  }
}

export function velopackLoadPlan(i: LoadPlanInput, fs: LoadPlanFs): VelopackLoadPlan {
  const early = (why: EarlyLoadReason): VelopackLoadPlan => ({ load: 'early', why });
  if (i.argv.slice(1).some((a) => a.toLowerCase().startsWith('--veloapp-'))) return early('hook_args');
  if (VELOPACK_ENV_MARKERS.some((n) => i.env[n] !== undefined)) return early('env_marker');

  const binDir = w.dirname(i.execPath);
  const exe = w.basename(i.execPath).toLowerCase();
  const bin = fs.list(binDir);
  // The listing must show this very exe, or it proves nothing about the rest.
  if (!Array.isArray(bin)) return early('unreadable');
  const binNames = bin.map((n) => n.toLowerCase());
  if (!binNames.includes(exe)) return early('unreadable');
  if (binNames.includes('update.exe')) return early('layout');

  if (!/[\\/]current[\\/]/i.test(i.execPath)) {
    // No Update.exe beside the exe and no \current\ in its path: Velopack's
    // locator has no third way to find an install.
    return binNames.includes('sq.version') ? early('layout') : { load: 'not_velopack' };
  }

  const paths = velopackPathsFor(i.execPath);
  if (!paths || w.basename(binDir) !== 'current') return early('layout');
  // Setup's own folder only: it is the user's, so Velopack does not fall back
  // to a second packages folder as it does under a read-only root.
  const local = i.env.LOCALAPPDATA;
  if (!local || paths.root.toLowerCase() !== velopackRootFor(local).toLowerCase()) return early('layout');

  const xml = fs.text(w.join(binDir, 'sq.version'));
  if (xml === null || xml === 'missing') return early('manifest');
  const m = parseAppManifest(xml);
  if (
    !m ||
    m.id.toLowerCase() !== w.basename(paths.root).toLowerCase() ||
    !xml.trimEnd().endsWith('</package>') ||
    manifestTag(xml, 'mainExe')?.toLowerCase() !== exe ||
    // run() would set this AppUserModelID; velopackBoot.ts does instead.
    manifestTag(xml, 'shortcutAumid') !== SEI_AUMID ||
    /shortcutAmuid/i.test(xml)
  ) {
    return early('manifest');
  }
  if (m.version !== i.appVersion) return early('version');

  const root = fs.list(paths.root);
  const packages = fs.list(paths.packagesDir);
  if (!Array.isArray(root) || !Array.isArray(packages)) return early('unreadable');
  const rootNames = root.map((n) => n.toLowerCase());
  if (!rootNames.includes('update.exe') || rootNames.includes('.portable') || rootNames.includes('.msi-installed')) {
    return early('layout');
  }
  const quiet = quietRunLocator({
    execPath: i.execPath,
    argv: i.argv,
    manifestXml: xml,
    rootEntries: root,
    packagesEntries: packages,
    currentHasUpdateExe: false,
  });
  // quietRunLocator allows no package at all; Setup and every update leave one.
  if (!quiet || !packages.some((n) => n.toLowerCase().endsWith('-full.nupkg'))) return early('packages');

  const staged = fs.list(paths.stageDir);
  if (staged === null) return early('unreadable');
  const stageNames = staged === 'missing' ? [] : staged;
  if (stageNames.some((n) => n.toLowerCase() === 'applying.pid')) return early('applying');
  if (stageMayHoldUpdate(stageNames, i.appVersion)) return early('staged');

  if (fs.text(w.join(i.userData, LATE_LOAD_MARKER)) !== 'missing') return early('late_load_unfinished');

  const repair = fs.text(w.join(i.userData, REPAIR_STATE_FILE));
  if (repair === null) return early('unreadable');
  if (repair !== 'missing' && !repairStateQuiet(repair)) return early('repair_state');

  if (!fs.size(i.addonFile)) return early('addon_missing');
  return { load: 'deferred', paths };
}
