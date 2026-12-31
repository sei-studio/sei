/**
 * 261207: update_check, the first check of each process, whatever it saw.
 * Drives updater.ts with a fake Velopack backend (process.platform is win32
 * and velopackInstalled() is true), like updater.deferBackend.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Outcome =
  | { kind: 'none' }
  | { kind: 'held'; heldBy: string; version: string }
  | { kind: 'found'; version: string }
  | { kind: 'error'; message: string };

const h = vi.hoisted(() => ({
  outcomes: [] as Outcome[],
  capture: vi.fn(),
  config: { advanced_updates: false } as Record<string, unknown>,
  loads: true,
  ensureLoaded: vi.fn(),
  loadFailed: vi.fn(),
  created: 0,
  electronUpdater: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '0.7.2-beta.1', on: vi.fn() },
  net: {
    fetch: async () => new Response('', { status: 404 }),
    // version.json is unreachable here: the policy falls back to its defaults.
    request: () => {
      const req = {
        on(event: string, fn: (e?: Error) => void) {
          if (event === 'error') setImmediate(() => fn(new Error('offline')));
          return req;
        },
        setHeader: () => {},
        end: () => {},
        abort: () => {},
      };
      return req;
    },
  },
  powerMonitor: { on: vi.fn() },
  autoUpdater: { on: vi.fn() },
}));
vi.mock('./updaterLog', () => ({ updaterLog: { info: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('./notices', () => ({ refreshNotices: async () => {} }));
vi.mock('./velopackBoot', () => ({
  ciMark: () => {},
  ensureVelopackLoaded: () => {
    h.ensureLoaded();
    return h.loads;
  },
  velopackInstalled: () => h.loads,
  velopackLoadError: () => (h.loads ? null : 'module: C:\\Users\\someone\\velopack.node is blocked'),
}));
vi.mock('./bootContext', () => ({ noteNeutralExit: () => {} }));
vi.mock('./velopackRepair', () => ({ noteVelopackLoadFailed: h.loadFailed, velopackLayoutBroken: () => false }));
vi.mock('./lazyAnalytics', () => ({ loadAnalytics: async () => ({ capture: h.capture }) }));
vi.mock('./configStore', () => ({ loadConfig: async () => h.config }));
vi.mock('./updateStateStore', () => ({
  INSTALL_HISTORY_MAX: 5,
  measuredInstallSeconds: () => null,
  loadUpdateState: async () => ({ version: 1, lastSeenVersion: null, pending: null }),
  saveUpdateState: async () => {},
}));
vi.mock('./velopackUpdater', () => ({
  createVelopackAutoUpdater: () => {
    h.created += 1;
    const listeners: Record<string, Array<(...a: unknown[]) => void>> = {};
    const emit = (event: string, ...a: unknown[]) => {
      for (const fn of listeners[event] ?? []) fn(...a);
    };
    return {
      autoDownload: false,
      autoInstallOnAppQuit: true,
      autoRunAppAfterInstall: true,
      allowPrerelease: false,
      logger: null,
      on(event: string, fn: (...a: unknown[]) => void) {
        (listeners[event] ??= []).push(fn);
      },
      setFeedURL: () => {},
      checkForUpdates: async () => {
        emit('checking-for-update');
        const o = h.outcomes.shift() ?? { kind: 'none' };
        if (o.kind === 'none') emit('update-not-available');
        if (o.kind === 'held') emit('update-not-available', { heldBy: o.heldBy, version: o.version });
        if (o.kind === 'found') emit('update-available', { version: o.version });
        if (o.kind === 'error') {
          const err = new Error(o.message);
          emit('error', err);
          throw err;
        }
        return null;
      },
      downloadUpdate: async () => {},
      quitAndInstall: () => {},
    };
  },
}));

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
afterAll(() => {
  Object.defineProperty(process, 'platform', realPlatform);
});

type Updater = typeof import('./updater');
let updater: Updater;

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

function checks(): Record<string, unknown>[] {
  return h.capture.mock.calls.filter((c) => c[0] === 'update_check').map((c) => c[1] as Record<string, unknown>);
}

async function start(): Promise<void> {
  updater.initUpdater({ getMainWindow: () => null, holdPushes: true, startupNotices: false, deferBackend: true });
  updater.startUpdaterBackend();
  await settle();
}

beforeEach(async () => {
  vi.resetModules();
  h.outcomes = [];
  h.capture.mockReset();
  for (const f of [h.ensureLoaded, h.loadFailed, h.electronUpdater]) f.mockReset();
  h.loads = true;
  h.created = 0;
  h.config = { advanced_updates: false };
  updater = await import('./updater');
});

describe('update_check', () => {
  it('reports a startup check that finds nothing, once per process', async () => {
    h.config = { advanced_updates: true };
    await start();
    expect(checks()).toEqual([
      {
        updater: 'velopack',
        channel: 'beta',
        result: 'none',
        trigger: 'startup',
        version: '0.7.2-beta.1',
        check_s: expect.any(Number),
        check_ms: expect.any(Number),
      },
    ]);
    h.outcomes = [{ kind: 'found', version: '0.7.2-beta.4' }];
    await updater.checkForUpdatesManual();
    await settle();
    expect(checks()).toHaveLength(1);
  });

  it('reports a found update with its level', async () => {
    h.outcomes = [{ kind: 'found', version: '0.7.2-beta.4' }];
    await start();
    expect(checks()).toEqual([expect.objectContaining({ result: 'found', to: '0.7.2-beta.4', level: 'mandatory', channel: 'stable' })]);
  });

  it('reports an update the rollout holds back', async () => {
    h.outcomes = [{ kind: 'held', heldBy: 'rollout_unreadable', version: '0.7.2' }];
    await start();
    expect(checks()).toEqual([expect.objectContaining({ result: 'held', held_by: 'rollout_unreadable', to: '0.7.2' })]);
  });

  it('reports a failed check with its class, not its message', async () => {
    h.outcomes = [{ kind: 'error', message: 'getaddrinfo ENOTFOUND dl.sei.gg' }, { kind: 'none' }];
    await start();
    const [e] = checks();
    expect(checks()).toHaveLength(1); // the mirror retry that follows sends nothing
    expect(e).toMatchObject({ result: 'error', class: 'offline', trigger: 'startup' });
    expect(JSON.stringify(e)).not.toContain('dl.sei.gg');
  });

  it('a manual check first is reported as manual', async () => {
    updater.initUpdater({ getMainWindow: () => null, holdPushes: true, startupNotices: false, deferBackend: true });
    await settle();
    await updater.checkForUpdatesManual();
    await settle();
    expect(checks()).toEqual([expect.objectContaining({ trigger: 'manual', result: 'none' })]);
  });
});

describe('Velopack left for after the window (T870)', () => {
  it('is loaded by the updater backend, not by init, and update_check says how long it took', async () => {
    const { noteVelopackLoad } = await import('./startupMarks');
    noteVelopackLoad({ load: 'deferred' });
    h.ensureLoaded.mockImplementation(() => noteVelopackLoad({ lateMs: 321 }));
    updater.initUpdater({ getMainWindow: () => null, holdPushes: true, startupNotices: false, deferBackend: true });
    await settle();
    expect(h.ensureLoaded).not.toHaveBeenCalled();
    updater.startUpdaterBackend();
    await settle();
    expect(h.ensureLoaded).toHaveBeenCalled();
    expect(checks()).toEqual([expect.objectContaining({ velopack_load: 'deferred', velopack_late_load_ms: 321, result: 'none' })]);
  });

  it('when it does not load: tells the self-repair, sends the class only, and never uses electron-updater', async () => {
    const Module = (await import('node:module')).default as unknown as { _load: (...a: unknown[]) => unknown };
    const realLoad = Module._load;
    Module._load = (...a: unknown[]) => {
      if (a[0] === 'electron-updater') {
        h.electronUpdater();
        throw new Error('not in this test');
      }
      return realLoad(...a);
    };
    try {
      h.loads = false;
      await start();
      await updater.checkForUpdatesManual().catch(() => {});
      await settle();
    } finally {
      Module._load = realLoad;
    }
    expect(h.loadFailed).toHaveBeenCalled();
    expect(h.created).toBe(0);
    expect(h.electronUpdater).not.toHaveBeenCalled();
    const failed = h.capture.mock.calls.filter((c) => c[0] === 'update_failed').map((c) => c[1]);
    expect(failed).toEqual([expect.objectContaining({ updater: 'velopack', stage: 'load', class: expect.any(String) })]);
    expect(JSON.stringify(h.capture.mock.calls)).not.toContain('someone');
  });
});
