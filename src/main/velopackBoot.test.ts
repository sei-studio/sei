/**
 * T870: velopackBoot.ts itself, on an in-memory Windows install with a stand-in
 * for the velopack module: which launches load it before the window, what the
 * rest of Sei is told on the ones that do not, and a later load that fails.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXE, healthyInstall, LOCAL, NSIS_EXE, RESOURCES, ROOT, USER_DATA, WinTree } from './__fixtures__/velopackInstall';

const V = '0.7.6-beta.2';

const h = vi.hoisted(() => ({
  tree: null as unknown as import('./__fixtures__/velopackInstall').WinTree,
  requires: 0,
  runs: [] as Array<{ locator: unknown; autoApply: boolean | undefined }>,
  requireError: null as Error | null,
  managerError: null as Error | null,
  aumid: vi.fn(),
  written: [] as string[],
  tasklist: '',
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
    appendFileSync: () => {},
    mkdirSync: () => {},
    renameSync: () => {},
  };
  return { ...m, default: m };
});
// Velopack's own behaviour at these points, per its app.rs and locator.rs.
vi.mock('./bundleRequire', () => ({
  bundleRequire: () => () => {
    h.requires++;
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
