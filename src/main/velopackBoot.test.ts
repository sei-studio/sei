/**
 * T870: velopackBoot.ts itself, on an in-memory Windows install with a stand-in
 * for the velopack module: which launches load it before the window, what the
 * rest of Sei is told on the ones that do not, and a later load that fails.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADDON, EXE, healthyInstall, LOCAL, NSIS_EXE, RESOURCES, ROOT, USER_DATA, WinTree } from './__fixtures__/velopackInstall';

const V = '0.7.6-beta.2';

const h = vi.hoisted(() => ({
  tree: null as unknown as import('./__fixtures__/velopackInstall').WinTree,
  requires: 0,
  runs: [] as Array<{ locator: unknown; autoApply: boolean | undefined }>,
  requireError: null as Error | null,
  managerError: null as Error | null,
  aumid: vi.fn(),
  written: [] as string[],
  appended: [] as string[],
  tasklist: '',
  /** The pre-read: resolves, rejects or hangs as each test says. */
  readFile: vi.fn(),
  onRequire: null as (() => void) | null,
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '0.7.6-beta.2',
    getPath: (n: string) => (n === 'userData' ? 'C:\\Users\\a\\AppData\\Roaming\\Sei' : 'C:\\Temp'),
    setAppUserModelId: h.aumid,
    on: () => {},
  },
}));
vi.mock('node:child_process', () => ({ execFileSync: () => h.tasklist, execFile: () => {}, spawnSync: () => ({}) }));
vi.mock('node:fs/promises', () => ({ readFile: h.readFile, default: { readFile: h.readFile } }));
vi.mock('node:fs', () => {
  const m = {
    existsSync: (p: string) => h.tree.exists(p),
    readdirSync: (p: string) => h.tree.list(p),
    readFileSync: (p: string) => h.tree.read(p).text,
    statSync: (p: string) => {
      const f = h.tree.read(p);
      return { size: f.text.length, mtimeMs: f.mtimeMs };
    },
    rmSync: (p: string) => void h.tree.del(p),
    writeFileSync: (p: string, t: string) => {
      h.written.push(p.replace(/\//g, '\\'));
      h.tree.put(p, t);
    },
    appendFileSync: (p: string, t: string) => void (String(p).endsWith('.jsonl') && h.appended.push(t)),
    mkdirSync: () => {},
    renameSync: () => {},
  };
  return { ...m, default: m };
});
// Velopack's own behaviour at these points, per its app.rs and locator.rs.
vi.mock('./bundleRequire', () => ({
  bundleRequire: () => () => {
    h.requires++;
    h.onRequire?.();
    if (h.requireError) throw h.requireError;
    const velopackInstall = /\\current\\/.test(process.execPath) && h.tree.exists(`${process.execPath.split('\\current\\')[0]}\\Update.exe`);
    return {
      VelopackApp: {
        build: () => {
          const hooks: Record<string, (v: string) => void> = {};
          const run = { locator: null as unknown, autoApply: undefined as boolean | undefined };
          return {
            setLogger: () => {},
            onRestarted: (cb: (v: string) => void) => void (hooks.restarted = cb),
            onFirstRun: (cb: (v: string) => void) => void (hooks.firstRun = cb),
            onBeforeUninstallFastCallback: () => {},
            setAutoApplyOnStartup: (b: boolean) => void (run.autoApply = b),
            setLocator: (l: unknown) => void (run.locator = l),
            run: () => {
              h.runs.push(run);
              if (/^--veloapp-/.test(process.argv[1] ?? '')) process.exit(0);
              if (!velopackInstall) return;
              const first = process.env.VELOPACK_FIRSTRUN !== undefined;
              const restarted = process.env.VELOPACK_RESTART !== undefined;
              delete process.env.VELOPACK_FIRSTRUN;
              delete process.env.VELOPACK_RESTART;
              if (first) hooks.firstRun?.('0.7.6-beta.2');
              if (restarted) hooks.restarted?.('0.7.6-beta.2');
            },
          };
        },
      },
      FileSource: class {},
      UpdateManager: class {
        constructor() {
          if (h.managerError) throw h.managerError;
          if (!velopackInstall) throw new Error('NotInstalled');
        }
      },
    };
  },
}));

const saved = { platform: process.platform, arch: process.arch, execPath: process.execPath, argv: process.argv, env: { ...process.env } };
const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
class Exit extends Error {}

async function launch(o: { args?: string[]; exe?: string; env?: Record<string, string> } = {}) {
  vi.resetModules();
  h.requires = 0;
  h.runs = [];
  h.aumid.mockClear();
  h.written = [];
  h.appended = [];
  const exe = o.exe ?? EXE;
  const set = (k: string, value: unknown): void => void Object.defineProperty(process, k, { value, configurable: true, writable: true });
  set('platform', 'win32');
  set('arch', 'x64');
  set('execPath', exe);
  set('argv', [exe, ...(o.args ?? [])]);
  set('resourcesPath', RESOURCES);
  for (const k of Object.keys(process.env)) if (/^(VELOPACK|SEI_VELOPACK)_/.test(k)) delete process.env[k];
  process.env.LOCALAPPDATA = LOCAL;
  Object.assign(process.env, o.env);
  const boot = await import('./velopackBoot');
  const marks = await import('./startupMarks');
  return { boot, marks, props: marks.startupMarkProps() };
}

// The first import compiles the module graph, slow on a loaded machine; off Windows it does nothing.
beforeAll(async () => {
  await import('./velopackBoot');
}, 60_000);

beforeEach(() => {
  h.tree = healthyInstall(V);
  h.requireError = null;
  h.managerError = null;
  h.tasklist = '';
  h.onRequire = null;
  h.readFile.mockReset().mockResolvedValue(Buffer.from('x'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation((() => {
    throw new Exit('exit');
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, 'platform', { value: saved.platform, configurable: true });
  Object.defineProperty(process, 'arch', { value: saved.arch, configurable: true });
  process.execPath = saved.execPath;
  process.argv = saved.argv;
  if (resources) Object.defineProperty(process, 'resourcesPath', resources);
  else delete (process as { resourcesPath?: string }).resourcesPath;
  for (const k of ['LOCALAPPDATA', ...Object.keys(process.env).filter((n) => /^(VELOPACK|SEI_VELOPACK)_/.test(n))]) {
    if (saved.env[k] === undefined) delete process.env[k];
    else process.env[k] = saved.env[k];
  }
});

describe('an ordinary launch of a Velopack install', () => {
  it('knows the install without loading Velopack, then loads it once on the first real need', async () => {
    const { boot, marks, props } = await launch();
    expect(h.requires).toBe(0);
    expect(boot.velopackInstalled()).toBe(true);
    expect(boot.velopackPaths()?.root).toBe(ROOT);
    expect(boot.velopackRestartedVersion()).toBeNull();
    expect(boot.velopackLoadError()).toBeNull();
    expect(h.aumid).toHaveBeenCalledWith('com.sei.app');
    expect(props.velopack_load).toBe('deferred');
    expect(props).not.toHaveProperty('velopack_load_why');
    expect(props).not.toHaveProperty('velopack_loaded_ms');
    expect(props).toHaveProperty('velopack_boot_done_ms');

    expect(boot.velopackModule()).not.toBeNull();
    expect(boot.ensureVelopackLoaded()).toBe(true);
    expect(h.requires).toBe(1);
    // the same run() as at launch: no auto-apply, no package scan
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0].autoApply).toBe(false);
    expect(h.runs[0].locator).toMatchObject({ PackagesDir: ROOT });
    expect(boot.velopackInstalled()).toBe(true);
    expect(boot.velopackPaths()?.root).toBe(ROOT);
    const after = marks.startupMarkProps();
    expect(typeof after.velopack_late_load_ms).toBe('number');
    // the later load never looks like a launch phase
    expect(after).not.toHaveProperty('velopack_loaded_ms');
    expect(after).not.toHaveProperty('velopack_run_ms');
  });

  it('says what the early load says', async () => {
    const early = await launch({ env: { SEI_VELOPACK_CI: '1', SEI_VELOPACK_CI_EARLY_LOAD: '1' } });
    expect(h.requires).toBe(1);
    const want = [early.boot.velopackInstalled(), early.boot.velopackPaths(), early.boot.velopackRestartedVersion(), early.boot.velopackLoadError()];
    const late = await launch();
    expect(h.requires).toBe(0);
    expect([late.boot.velopackInstalled(), late.boot.velopackPaths(), late.boot.velopackRestartedVersion(), late.boot.velopackLoadError()]).toEqual(want);
  });

  it('the CI switch does nothing outside CI', async () => {
    await launch({ env: { SEI_VELOPACK_CI_EARLY_LOAD: '1' } });
    expect(h.requires).toBe(0);
  });

  it('clears a leftover relaunch request, like the early path', async () => {
    h.tree.put(`${ROOT}\\packages\\SeiStaged\\relaunch`, '1', Date.now() - 60_000);
    await launch();
    expect(h.requires).toBe(0);
    expect(h.tree.exists(`${ROOT}\\packages\\SeiStaged\\relaunch`)).toBe(false);
  });

  it('loads early when the AppUserModelID cannot be set', async () => {
    h.aumid.mockImplementationOnce(() => {
      throw new Error('no');
    });
    // launch() clears calls, not the queued implementation
    const { boot } = await launch();
    expect(h.requires).toBe(1);
    expect(boot.velopackInstalled()).toBe(true);
  });
});

describe('launches that load Velopack first, as before', () => {
  it.each(['--veloapp-install', '--veloapp-updated', '--veloapp-obsolete', '--veloapp-uninstall'])('%s runs the hook and exits', async (hook) => {
    // The real exit never returns; here velopackBoot.ts catches the stand-in for it.
    await launch({ args: [hook, V] });
    expect(h.requires).toBe(1);
    expect(h.runs).toHaveLength(1);
    expect(process.exit).toHaveBeenCalledWith(0);
  });

  it('a restart after an update reports it', async () => {
    const { boot, props } = await launch({ env: { VELOPACK_RESTART: 'true' } });
    expect(h.requires).toBe(1);
    expect(boot.velopackRestartedVersion()).toBe(V);
    expect(process.env.VELOPACK_RESTART).toBeUndefined();
    expect(props).toMatchObject({ velopack_load: 'early', velopack_load_why: 'env_marker' });
    expect(props).toHaveProperty('velopack_loaded_ms');
  });

  it('the first run after Setup', async () => {
    const { boot } = await launch({ env: { VELOPACK_FIRSTRUN: 'true' } });
    expect(h.requires).toBe(1);
    expect(process.env.VELOPACK_FIRSTRUN).toBeUndefined();
    expect(boot.velopackInstalled()).toBe(true);
  });

  it('a pending update, staged or not', async () => {
    h.tree.put(`${ROOT}\\packages\\Sei-0.7.6-beta.3-beta-full.nupkg`);
    const pending = await launch();
    expect(h.requires).toBe(1);
    expect(h.runs[0].locator).toBeNull(); // the full run(), with its scan
    expect(pending.props).toHaveProperty('velopack_run_scan_ms');
    h.tree = healthyInstall(V).put(`${ROOT}\\packages\\SeiStaged\\v0.7.6-beta.3.ok`);
    await launch();
    expect(h.requires).toBe(1);
  });

  it('an apply that is running makes this launch leave', async () => {
    h.tree.put(`${ROOT}\\packages\\SeiStaged\\applying.pid`, String(process.pid), Date.now());
    h.tasklist = `"Update.exe","${process.pid}","Console","1","1 K"`;
    await launch();
    expect(h.requires).toBe(1);
    expect(process.exit).toHaveBeenCalledWith(0);
    expect(h.written).toContain(`${ROOT}\\packages\\SeiStaged\\relaunch`);
  });

  it('an addon that does not load leaves a broken install, as before', async () => {
    h.tree.put(`${USER_DATA}\\velopack-repair.json`, JSON.stringify({ streak: 1 }));
    h.requireError = new Error('bad image');
    const { boot, props } = await launch();
    expect(props.velopack_load_why).toBe('repair_state');
    expect(boot.velopackInstalled()).toBe(false);
    expect(boot.velopackLoadError()).toBe('module: bad image');
    expect(boot.ensureVelopackLoaded()).toBe(true); // nothing was left for later
  });

  it('says so in the CI boot mark', async () => {
    h.requireError = new Error('bad image');
    h.tree.put(`${USER_DATA}\\velopack-repair.json`, JSON.stringify({ streak: 1 }));
    await launch({ env: { SEI_VELOPACK_CI: '1' } });
    const boots = h.appended.map((l) => JSON.parse(l)).filter((m) => m.ev === 'boot');
    expect(boots).toEqual([
      expect.objectContaining({ velopackInstalled: false, load: 'early', why: 'repair_state', error: 'module: bad image' }),
    ]);
  });
});

describe('launches that never load it', () => {
  it('NSIS', async () => {
    h.tree = new WinTree().put(NSIS_EXE);
    const { boot, props } = await launch({ exe: NSIS_EXE });
    expect(boot.velopackInstalled()).toBe(false);
    expect(boot.velopackPaths()).toBeNull();
    expect(boot.velopackModule()).toBeNull();
    expect(boot.ensureVelopackLoaded()).toBe(true);
    expect(h.requires).toBe(0);
    expect(h.aumid).not.toHaveBeenCalled();
    expect(props.velopack_load).toBe('not_velopack');
  });

  it('a WorldLink room host, which does not even look', async () => {
    const { boot, props } = await launch({ args: ['--seilink-host', '--seilink-ipc=x'] });
    expect(h.requires).toBe(0);
    expect(h.tree.reads).toHaveLength(0);
    expect(boot.velopackInstalled()).toBe(false);
    expect(boot.velopackModule()).toBeNull();
    expect(h.requires).toBe(0);
    expect(props).not.toHaveProperty('velopack_load');
  });
});

describe('a later load that fails', () => {
  it.each([
    ['the module', () => (h.requireError = new Error('blocked')), 'module: blocked'],
    ['the UpdateManager', () => (h.managerError = new Error('NotInstalled')), 'UpdateManager: NotInstalled'],
  ])('%s: this copy counts as not installed from then on, and is not retried', async (_n, breakIt, why) => {
    const { boot } = await launch();
    expect(boot.velopackInstalled()).toBe(true);
    breakIt();
    expect(boot.ensureVelopackLoaded()).toBe(false);
    expect(boot.velopackInstalled()).toBe(false);
    expect(boot.velopackPaths()).toBeNull();
    expect(boot.velopackLoadError()).toBe(why);
    h.requireError = h.managerError = null;
    expect(boot.ensureVelopackLoaded()).toBe(false);
    expect(h.requires).toBe(1);
  });
});

describe('the marker around the later load', () => {
  const MARKER = `${USER_DATA}\\velopack-late-load.json`;

  it('is there while the addon loads and gone once it did', async () => {
    const { boot } = await launch();
    expect(h.tree.exists(MARKER)).toBe(false);
    let during = false;
    h.onRequire = () => (during = h.tree.exists(MARKER));
    expect(boot.ensureVelopackLoaded()).toBe(true);
    expect(during).toBe(true);
    expect(h.tree.exists(MARKER)).toBe(false);
  });

  it('stays after a load that failed, until the self-repair counted it', async () => {
    const { boot } = await launch();
    h.requireError = new Error('blocked');
    boot.ensureVelopackLoaded();
    boot.settleLateLoadMarker(); // only for a launch whose early load worked
    expect(h.tree.exists(MARKER)).toBe(true);
    boot.clearLateLoadMarker();
    expect(h.tree.exists(MARKER)).toBe(false);
  });

  it('left behind, costs one early load and touches nothing the self-repair counts', async () => {
    const repairFile = `${USER_DATA}\\velopack-repair.json`;
    const before = h.tree.read(repairFile).text;
    h.tree.put(MARKER, '{}');
    const { boot, props } = await launch();
    expect(props).toMatchObject({ velopack_load: 'early', velopack_load_why: 'late_load_unfinished' });
    expect(h.requires).toBe(1);
    // A second Sei gets this far while the first still hangs: the marker is not its to remove.
    expect(h.tree.exists(MARKER)).toBe(true);
    boot.settleLateLoadMarker(); // holds the single-instance lock
    expect(h.tree.exists(MARKER)).toBe(false);
    expect(h.tree.read(repairFile).text).toBe(before);
    expect((await launch()).props.velopack_load).toBe('deferred');
  });

  it('goes after any early load that works, such as the restart after an update', async () => {
    h.tree.put(MARKER, '{}');
    const { boot, props } = await launch({ env: { VELOPACK_RESTART: 'true' } });
    expect(props.velopack_load_why).toBe('env_marker');
    boot.settleLateLoadMarker();
    expect(h.tree.exists(MARKER)).toBe(false);
  });

  it('stays when the early load fails too, so launches keep loading early', async () => {
    h.tree.put(MARKER, '{}');
    h.requireError = new Error('blocked');
    const { boot } = await launch();
    boot.settleLateLoadMarker();
    expect(h.tree.exists(MARKER)).toBe(true);
  });

  it('a marker that cannot be written does not stop the load', async () => {
    const { boot } = await launch();
    vi.spyOn(h.tree, 'put').mockImplementation(() => {
      throw new Error('EPERM');
    });
    expect(boot.ensureVelopackLoaded()).toBe(true);
  });
});

describe('the pre-read of the addon', () => {
  const never = () => new Promise<never>(() => {});
  const quit = () => new AbortController();
  const prereadMs = (m: { startupMarkProps(): Record<string, unknown> }) => m.startupMarkProps().velopack_preread_ms;

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the file that is about to load, without loading it', async () => {
    const { boot, marks } = await launch();
    await boot.prereadVelopackAddon(quit().signal);
    expect(h.readFile).toHaveBeenCalledTimes(1);
    expect(String(h.readFile.mock.calls[0][0]).replace(/\//g, '\\')).toBe(ADDON);
    expect(h.requires).toBe(0);
    expect(typeof prereadMs(marks)).toBe('number');
  });

  it('only on a deferred launch that has not loaded yet', async () => {
    const early = await launch({ env: { VELOPACK_RESTART: 'true' } });
    expect(early.boot.prereadVelopackAddon(quit().signal)).toBeNull();
    const late = await launch();
    late.boot.ensureVelopackLoaded();
    expect(late.boot.prereadVelopackAddon(quit().signal)).toBeNull();
    h.tree = new WinTree().put(NSIS_EXE);
    expect((await launch({ exe: NSIS_EXE })).boot.prereadVelopackAddon(quit().signal)).toBeNull();
    expect(h.readFile).not.toHaveBeenCalled();
  });

  it('a failed read is ignored and sends no time', async () => {
    h.readFile.mockRejectedValue(new Error('EBUSY'));
    const { boot, marks } = await launch();
    await boot.prereadVelopackAddon(quit().signal);
    expect(prereadMs(marks)).toBeUndefined();
    expect(boot.ensureVelopackLoaded()).toBe(true);
  });

  it('gives up at the limit', async () => {
    h.readFile.mockImplementation(never);
    const { boot, marks } = await launch();
    vi.useFakeTimers();
    const done = vi.fn();
    void boot.prereadVelopackAddon(quit().signal)!.then(done);
    await vi.advanceTimersByTimeAsync(boot.PREREAD_MAX_MS - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect((h.readFile.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    expect(typeof prereadMs(marks)).toBe('number'); // its clock (perf_hooks) is not faked here
  });

  it('a quit ends it at once, with no timer left', async () => {
    h.readFile.mockImplementation(never);
    const { boot, marks } = await launch();
    vi.useFakeTimers();
    const q = quit();
    const p = boot.prereadVelopackAddon(q.signal)!;
    q.abort();
    await p;
    expect(vi.getTimerCount()).toBe(0);
    expect((h.readFile.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    expect(prereadMs(marks)).toBeUndefined();
  });

  it('a manual check that loads during the read wins: one load, no read time', async () => {
    let finish!: (b: Buffer) => void;
    h.readFile.mockImplementation(() => new Promise((r) => (finish = r)));
    const { boot, marks } = await launch();
    const p = boot.prereadVelopackAddon(quit().signal);
    expect(boot.velopackModule()).not.toBeNull();
    finish(Buffer.from('x'));
    await p;
    expect(boot.ensureVelopackLoaded()).toBe(true);
    expect(h.requires).toBe(1);
    expect(prereadMs(marks)).toBeUndefined();
  });
});
