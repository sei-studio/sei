/**
 * Velopack startup hook for Windows (261030).
 *
 * Side-effect module. MUST be the second import of src/main/boot.ts, right
 * after remoteDebugGuard: Velopack runs install/update/uninstall hooks by
 * launching Sei.exe with `--veloapp-*` arguments and expects the process to
 * handle them and exit within 15-30 s. ES module bodies evaluate in import
 * order, so `VelopackApp.run()` here exits a hook launch before the rest of
 * the main graph evaluates.
 *
 * Only active in a packaged win32 build. When the app was NOT installed by
 * Velopack (an NSIS install, or dev), `run()` logs "Error loading
 * manager/locator" and returns, and `velopackInstalled()` stays false, so the
 * same build keeps working under electron-updater. The NSIS -> Velopack
 * migration relies on that.
 *
 * Velopack's own apply-on-startup is OFF (it shows a stock progress dialog);
 * velopackUpdater.ts applies a pending update itself with Sei's update screen.
 *
 * An ordinary launch does not load Velopack here at all (T870): when the files
 * prove there is nothing for it to do (velopackLoadPlan.ts), `installed` and
 * the paths come from them and the addon loads with the deferred updater
 * backend (ensureVelopackLoaded). Any other launch loads and runs it here.
 *
 * Launch during an apply: when Update.exe is applying (packages\SeiStaged\
 * applying.pid names a live process) and this launch was not started by it,
 * Sei leaves a relaunch request and exits at once, so it neither blocks the
 * folder swap nor gets killed by it. The apply starts Sei when it is done.
 */
import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { bundleRequire } from './bundleRequire';
import { markStartup, noteVelopackLoad } from './startupMarks';
import { isSeilinkHostLaunch } from './seilink/host/hostArgs';
import { removeLoginValueForUninstall } from './seilink/loginItemUninstall';
import {
  applyInProgress,
  isUpdaterImage,
  quietRunLocator,
  RELAUNCH_LEFTOVER_AGE_MS,
  tasklistImage,
  velopackPathsFor,
  type VelopackLocatorConfig,
  type VelopackPaths,
} from './velopackFastApply';
import { LATE_LOAD_MARKER, SEI_AUMID, velopackLoadPlan, type VelopackLoadPlan } from './velopackLoadPlan';

/** Wall-clock time this module evaluated: the earliest JS point of a launch. */
export const velopackBootAt = Date.now();

/** Minimal structural types for the parts of the `velopack` package we use. */
export interface VelopackAsset {
  PackageId: string;
  Version: string;
  Type: string;
  FileName: string;
  Size: number;
  NotesMarkdown: string;
}
export interface VelopackUpdateInfo {
  TargetFullRelease: VelopackAsset;
  BaseRelease?: VelopackAsset;
  DeltasToTarget: VelopackAsset[];
  IsDowngrade: boolean;
}
export interface VelopackUpdateManager {
  getCurrentVersion(): string;
  getAppId(): string;
  isPortable(): boolean;
  getUpdatePendingRestart(): VelopackAsset | null;
  checkForUpdatesAsync(): Promise<VelopackUpdateInfo | null>;
  downloadUpdateAsync(update: VelopackUpdateInfo, progress?: (perc: number) => void): Promise<void>;
  waitExitThenApplyUpdate(
    update: VelopackUpdateInfo | VelopackAsset,
    silent?: boolean,
    restart?: boolean,
    restartArgs?: string[],
  ): void;
}
export interface VelopackModule {
  VelopackApp: {
    build(): {
      setLogger(cb: (level: string, msg: string) => void): unknown;
      onRestarted(cb: (v: string) => void): unknown;
      onFirstRun(cb: (v: string) => void): unknown;
      onBeforeUninstallFastCallback(cb: (v: string) => void): unknown;
      setAutoApplyOnStartup(autoApply: boolean): unknown;
      setLocator(locator: VelopackLocatorConfig): unknown;
      run(): void;
    };
  };
  UpdateManager: new (
    source: unknown,
    options?: { AllowVersionDowngrade?: boolean; ExplicitChannel?: string; MaximumDeltasBeforeFallback?: number },
  ) => VelopackUpdateManager;
  HttpSource: new (url: string) => unknown;
  FileSource: new (path: string) => unknown;
  GithubSource: new (repoUrl: string, accessToken?: string, prerelease?: boolean) => unknown;
}

let mod: VelopackModule | null = null;
let installed = false;
let loadError: string | null = null;
let restartedVersion: string | null = null;
let firstRunVersion: string | null = null;
let paths: VelopackPaths | null = null;
/** This launch loaded the addon before the window. */
let loadedEarly = false;
/** T870: the addon's load after the window, on a launch that left it out here. */
let lateLoad: 'none' | 'waiting' | 'loaded' | 'failed' = 'none';

/** Append one line to <userData>/logs/velopack.log. Never throws. */
const VELOPACK_LOG_MAX_BYTES = 1024 * 1024;

export function velopackLog(line: string): void {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'velopack.log');
    try {
      // One update check is ~10 lines; keep the last ~1 MB plus one older file.
      if (statSync(file).size > VELOPACK_LOG_MAX_BYTES) renameSync(file, path.join(dir, 'velopack.old.log'));
    } catch {
      /* no file yet */
    }
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* best effort */
  }
}

/**
 * Timing marks for the Windows update CI harness (velopack-update.yml), one
 * JSON object per line in <userData>/velopack-ci.jsonl. Only written when
 * SEI_VELOPACK_CI=1, which nothing sets outside CI.
 */
export function ciMark(ev: string, extra: Record<string, unknown> = {}): void {
  if (process.env.SEI_VELOPACK_CI !== '1') return;
  const line = JSON.stringify({ ev, t: Date.now(), pid: process.pid, version: app.getVersion(), ...extra }) + '\n';
  // The harness polls this file; an append that lands while it has the file
  // open can be refused, so retry briefly (CI only) instead of losing the mark.
  for (let i = 0; i < 20; i++) {
    try {
      const file = path.join(app.getPath('userData'), 'velopack-ci.jsonl');
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, line);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

if (process.env.SEI_VELOPACK_CI === '1') {
  // CI harness: time each window to its first paint-ready moment. Registered
  // at import time, before index.ts creates the main window.
  let n = 0;
  app.on('browser-window-created', (_e, win) => {
    const idx = n++;
    ciMark('window-created', { idx });
    win.once('ready-to-show', () => ciMark('window-ready-to-show', { idx }));
    win.once('show', () => ciMark('window-shown', { idx, w: win.getBounds().width }));
    win.webContents.once('did-finish-load', () =>
      ciMark('window-loaded', { idx, url: win.webContents.getURL().slice(0, 80) }),
    );
  });
}

/**
 * A random id for this install, kept in <userData>/update-install-id. userData
 * is shared by the NSIS and the Velopack copy, so both read the same id: the
 * migration and rollout buckets do not re-roll when the copy changes.
 */
export function userDataInstallId(): string {
  const file = path.join(app.getPath('userData'), 'update-install-id');
  try {
    const id = readFileSync(file, 'utf8').trim();
    if (id) return id;
  } catch {
    /* fall through */
  }
  const id = randomUUID();
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, id);
  } catch {
    /* a fresh id per launch only makes the gates re-roll */
  }
  return id;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else (an elevated Update.exe)
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The image name of a running pid, or null when it cannot tell (tasklist
 * failed). Only asked when applying.pid names a live process, so a pid that
 * Windows has since handed to another program does not keep Sei from starting
 * for the marker's whole 10 minute life.
 */
function processImage(pid: number): string | null {
  try {
    const out = execFileSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return tasklistImage(out) ?? '';
  } catch {
    return null;
  }
}

/**
 * Live AND running `image` (e.g. powershell.exe). False when Windows cannot
 * say: after a reboot a recorded pid can belong to anything.
 */
export function pidRunsImage(pid: number, image: string): boolean {
  if (!pidAlive(pid)) return false;
  const name = processImage(pid);
  return !!name && name.toLowerCase() === image.toLowerCase();
}

/** Live, and (when Windows can say) Update.exe. */
function updaterAlive(pid: number): boolean {
  if (!pidAlive(pid)) return false;
  const image = processImage(pid);
  if (image === null) return true; // cannot tell: assume the apply is real
  if (isUpdaterImage(image)) return true;
  velopackLog(`applying.pid names pid ${pid}, now ${image || 'not listed'}; treating the marker as stale`);
  return false;
}

/** Exits this launch when Update.exe is applying right now (see the header). */
function leaveIfApplying(p: VelopackPaths): void {
  const marker = path.join(p.stageDir, 'applying.pid');
  const relaunch = path.join(p.stageDir, 'relaunch');
  let text: string | null = null;
  let mtime = 0;
  try {
    mtime = statSync(marker).mtimeMs;
    text = readFileSync(marker, 'utf8');
  } catch {
    /* no apply running */
  }
  if (text === null || !applyInProgress(text, mtime, Date.now(), updaterAlive)) {
    clearLeftoverRelaunch(relaunch);
    if (text !== null) {
      // Update.exe died mid-apply (killed, power loss); its marker would
      // otherwise be read again by every launch for 10 minutes.
      try {
        rmSync(marker, { force: true });
      } catch {
        /* next launch */
      }
    }
    return;
  }
  try {
    writeFileSync(relaunch, String(process.pid));
  } catch {
    /* the apply restarts Sei anyway when it was an in-app restart */
  }
  velopackLog(`launched during an update (Update.exe pid ${text.trim()}), leaving a relaunch request and exiting`);
  ciMark('left-during-apply', { updatePid: text.trim() });
  process.exit(0);
}

/**
 * A relaunch request whose apply never got to honour it (Update.exe killed)
 * would make the NEXT update on quit start Sei. This launch is running, so it
 * has done its job.
 */
function clearLeftoverRelaunch(file: string): void {
  try {
    if (Date.now() - statSync(file).mtimeMs < RELAUNCH_LEFTOVER_AGE_MS) return;
    rmSync(file, { force: true });
    velopackLog('removed a leftover relaunch request');
    ciMark('relaunch-cleared');
  } catch {
    /* none */
  }
}

/** The run() locator that skips its no-op package scan (velopackFastApply.ts quietRunLocator), or null. Never throws. */
function runLocator(): VelopackLocatorConfig | null {
  const p = velopackPathsFor(process.execPath);
  if (!p) return null;
  const list = (dir: string): string[] | null => {
    try {
      return readdirSync(dir);
    } catch {
      return null;
    }
  };
  try {
    let manifestXml: string | null = null;
    try {
      manifestXml = readFileSync(path.join(p.root, 'current', 'sq.version'), 'utf8');
    } catch {
      /* null: the full run() */
    }
    return quietRunLocator({
      execPath: process.execPath,
      argv: process.argv,
      manifestXml,
      rootEntries: list(p.root),
      packagesEntries: list(p.packagesDir),
      currentHasUpdateExe: existsSync(path.join(p.root, 'current', 'Update.exe')),
    });
  } catch {
    return null;
  }
}

/** The .node file @neon-rs/load opens in a packaged build. */
function addonFile(): string {
  const arch = process.arch === 'ia32' ? 'x86' : process.arch;
  return path.join(
    process.resourcesPath,
    'app.asar.unpacked/node_modules/velopack/lib/native',
    `velopack_nodeffi_win_${arch}_msvc.node`,
  );
}

/** Does this launch need Velopack before the window (velopackLoadPlan.ts)? Any doubt: early. Never throws. */
function loadPlan(): VelopackLoadPlan {
  const env = process.env;
  // CI only: the pre-T870 launch, for launch-timing (the other two switches need the early load).
  if (
    env.SEI_VELOPACK_CI === '1' &&
    [env.SEI_VELOPACK_CI_EARLY_LOAD, env.SEI_VELOPACK_CI_FULL_RUN, env.SEI_VELOPACK_CI_SCAN_PROBE].includes('1')
  ) {
    return { load: 'early', why: 'ci' };
  }
  const read = <T>(fn: () => T): T | 'missing' | null => {
    try {
      return fn();
    } catch (err) {
      return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : null;
    }
  };
  try {
    return velopackLoadPlan(
      {
        execPath: process.execPath,
        argv: process.argv,
        env,
        appVersion: app.getVersion(),
        userData: app.getPath('userData'),
        addonFile: addonFile(),
      },
      {
        list: (dir) => read(() => readdirSync(dir)),
        text: (file) => read(() => readFileSync(file, 'utf8')),
        size: (file) => {
          const n = read(() => statSync(file).size);
          return typeof n === 'number' ? n : null;
        },
      },
    );
  } catch {
    return { load: 'early', why: 'unreadable' };
  }
}

/**
 * Loads the addon, runs VelopackApp.run() and learns `installed` and `paths`.
 * Throws when the module does not load. `late` (T870): the same steps after
 * the window, on a launch where run() is known to have nothing to do; it still
 * runs, because it is what starts Velopack's log file and logger callback.
 */
function loadVelopack(late: boolean): void {
  // A late step must not look like a launch phase.
  const mark: typeof markStartup = late ? () => {} : markStartup;
  mod = bundleRequire()('velopack') as VelopackModule;
  mark('velopack_loaded');
  const builder = mod.VelopackApp.build();
  // trace and debug carry hex dumps of every HTTP exchange.
  builder.setLogger((level, msg) => {
    if (level !== 'trace' && level !== 'debug') velopackLog(`[${level}] ${msg}`);
  });
  builder.onRestarted((v) => {
    restartedVersion = v;
  });
  builder.onFirstRun((v) => {
    firstRunVersion = v;
  });
  // 261107: an uninstall takes the "Open on login" Run value with it
  // (seilink/loginItemUninstall.ts). The hook exits right after this returns.
  builder.onBeforeUninstallFastCallback(() => {
    const root = velopackPathsFor(process.execPath)?.root;
    if (root) removeLoginValueForUninstall(root, velopackLog);
  });
  builder.setAutoApplyOnStartup(false);
  // 261206 (T639): skip run()'s package scan when it could not apply or
  // delete anything (velopackFastApply.ts quietRunLocator).
  const t0 = performance.now();
  // CI only: SEI_VELOPACK_CI_FULL_RUN=1 keeps the full run() so the harness can time both paths on one runner.
  const ciFullRun = process.env.SEI_VELOPACK_CI === '1' && process.env.SEI_VELOPACK_CI_FULL_RUN === '1';
  const locator = ciFullRun ? null : runLocator();
  if (locator) builder.setLocator(locator);
  else mark('velopack_run_scan');
  const t1 = performance.now();
  builder.run();
  mark('velopack_run');
  ciMark('velopack-run', {
    precheck_ms: Math.round(t1 - t0),
    run_ms: Math.round(performance.now() - t1),
    scan: !locator,
    late,
  });
  // run() returned, so this is a normal launch (hooks exit inside run()).
  // An UpdateManager only constructs when a Velopack locator exists, i.e.
  // this copy was installed by Velopack's Setup.exe.
  try {
    const um = new mod.UpdateManager(new mod.FileSource(app.getPath('temp')));
    installed = true;
    if (process.env.SEI_VELOPACK_CI === '1' && process.env.SEI_VELOPACK_CI_SCAN_PROBE === '1') {
      // CI only (launch-timing): what the package scan costs on this launch.
      const s0 = performance.now();
      try {
        const pending = um.getUpdatePendingRestart();
        ciMark('scan-probe', { ms: Math.round(performance.now() - s0), pending: pending?.Version ?? null });
      } catch (err) {
        ciMark('scan-probe', { ms: Math.round(performance.now() - s0), error: String(err) });
      }
    }
  } catch (err) {
    installed = false;
    loadError = `UpdateManager: ${(err as Error)?.message ?? err}`;
  }
  paths = installed ? velopackPathsFor(process.execPath) : null;
}

/** The module did not load: Velopack does not see this install. */
function loadThrew(err: unknown): void {
  velopackLog(`velopack boot failed: ${(err as Error)?.message ?? err}`);
  loadError = `module: ${(err as Error)?.message ?? err}`;
  mod = null;
}

function writeLateLoadMarker(): void {
  try {
    writeFileSync(path.join(app.getPath('userData'), LATE_LOAD_MARKER), JSON.stringify({ version: app.getVersion(), at: Date.now() }));
  } catch {
    /* a crash in this load then goes unnoticed */
  }
}

/** The deferred load is accounted for: it worked, or the self-repair counted its failure. Never throws. */
export function clearLateLoadMarker(): void {
  try {
    rmSync(path.join(app.getPath('userData'), LATE_LOAD_MARKER), { force: true });
  } catch {
    /* costs the next launch one early load */
  }
}

/**
 * boot.ts, once this process holds the single-instance lock. A leftover marker
 * made this launch load early (or an update's restart did); it goes only when
 * that load worked. Not at the load itself: a second Sei started while the first one hangs in its deferred
 * load gets that far too, and must leave the first one's marker alone.
 */
export function settleLateLoadMarker(): void {
  if (!loadedEarly || !existsSync(path.join(app.getPath('userData'), LATE_LOAD_MARKER))) return;
  velopackLog('an earlier launch ended while loading Velopack after its window; it loads fine now');
  clearLateLoadMarker();
}

/** The pre-read below gives up after this long, and the load goes ahead anyway. */
export const PREREAD_MAX_MS = 10_000;

/**
 * T870: reads the addon's file off the main thread just before the deferred
 * load, so a cold disk (and probably a virus scan on open) is paid for there
 * and not in the load that follows. The bytes are dropped. Null when nothing is
 * waiting to load. Always resolves: after the read, on any error, at the limit,
 * or as soon as `quit` aborts.
 */
export function prereadVelopackAddon(quit: AbortSignal): Promise<void> | null {
  if (lateLoad !== 'waiting') return null;
  return new Promise((resolve) => {
    const t0 = performance.now();
    const stop = new AbortController();
    let ended = false;
    const end = (how: 'read' | 'failed' | 'timeout' | 'quit'): void => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      quit.removeEventListener('abort', onQuit);
      stop.abort(); // an unfinished read stops at its next chunk
      const ms = Math.round(performance.now() - t0);
      if ((how === 'read' || how === 'timeout') && lateLoad === 'waiting') noteVelopackLoad({ prereadMs: ms });
      ciMark('velopack-preread', { ms, how });
      resolve();
    };
    const onQuit = (): void => end('quit');
    const timer = setTimeout(() => end('timeout'), PREREAD_MAX_MS);
    quit.addEventListener('abort', onQuit);
    readFile(addonFile(), { signal: stop.signal }).then(
      () => end('read'),
      () => end('failed'),
    );
  });
}

/**
 * Loads Velopack now if this launch left it for later (T870); else does
 * nothing. False only when that later load failed: this copy cannot update
 * itself, exactly as if the load had failed at launch, and velopackInstalled()
 * says so from then on. Final for the session, like the launch's own load.
 */
export function ensureVelopackLoaded(): boolean {
  if (lateLoad === 'waiting') {
    lateLoad = 'loaded';
    // From here on only what Velopack itself says counts.
    installed = false;
    paths = null;
    // Left behind when this load takes the process down (or never returns).
    writeLateLoadMarker();
    const t0 = performance.now();
    try {
      loadVelopack(true);
    } catch (err) {
      loadThrew(err);
    }
    const ms = Math.round(performance.now() - t0);
    // After a failure it stays until the self-repair has counted it (velopackRepair.ts).
    if (installed) clearLateLoadMarker();
    else lateLoad = 'failed';
    noteVelopackLoad({ lateMs: ms });
    console.log(`[sei] velopack loaded after the window (${ms}ms, ${lateLoad})`);
    ciMark('velopack-late-load', { ms, ok: installed, error: loadError ?? undefined });
  }
  return lateLoad !== 'failed';
}

// A SeiLink room host launch (the same exe, --seilink-host) is not an app start: it must never
// run Velopack's hooks or startup apply (seilink/host/hostArgs.ts).
if (process.platform === 'win32' && app.isPackaged && !isSeilinkHostLaunch(process.argv)) {
  let plan = loadPlan();
  if (plan.load === 'deferred') {
    try {
      // run() sets this; the safe-mode window and Electron's default login
      // item name depend on it before index.ts sets the same one.
      app.setAppUserModelId(SEI_AUMID);
    } catch {
      plan = { load: 'early', why: 'unreadable' };
    }
  }
  const why = plan.load === 'early' ? plan.why : undefined;
  noteVelopackLoad({ load: plan.load, why });
  const bootMark = (): void =>
    ciMark('boot', {
      velopackInstalled: installed,
      restartedVersion,
      firstRunVersion,
      argv: process.argv.slice(1),
      load: plan.load,
      why,
      error: loadError ?? undefined,
    });
  try {
    if (plan.load === 'early') {
      loadVelopack(false);
      loadedEarly = installed;
    } else if (plan.load === 'deferred') {
      installed = true;
      paths = plan.paths;
      lateLoad = 'waiting';
    } else {
      loadError = 'not a Velopack install';
    }
    bootMark();
    if (paths && restartedVersion === null) leaveIfApplying(paths);
    markStartup('velopack_boot_done');
  } catch (err) {
    loadThrew(err);
    bootMark();
  }
}

/** Why Velopack did not see this install (module load or UpdateManager), for the repair log. */
export function velopackLoadError(): string | null {
  return loadError;
}

/** The install layout (root, packages, Update.exe), when this is a Velopack install. */
export function velopackPaths(): VelopackPaths | null {
  return paths;
}

/** Loads it first when this launch left it for later (T870). */
export function velopackModule(): VelopackModule | null {
  ensureVelopackLoaded();
  return mod;
}

/**
 * True when this process runs from a Velopack install (not NSIS, not dev).
 * Before the later load (T870) this is what the files say; before anything
 * that cannot be undone, ask ensureVelopackLoaded() first.
 */
export function velopackInstalled(): boolean {
  return installed;
}

export function velopackRestartedVersion(): string | null {
  return restartedVersion;
}
