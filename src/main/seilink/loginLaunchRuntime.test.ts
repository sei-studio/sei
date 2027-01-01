/**
 * T868: how a login launch is judged (loginLaunchRuntime.settleLoginLaunch),
 * with the real scope barrier and a stubbed desktop host. The starts that used
 * to end with nothing on the desktop although a room was saved, the ones that
 * must stay empty, and the reason each empty start reports.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeilinkHostStatus } from '../../shared/seilinkHost';

const h = vi.hoisted(() => ({
  status: { state: 'off', characterId: null, covered: false, paused: false, fps: 0 } as SeilinkHostStatus,
  /** What the last restore ended as. */
  outcome: 'no_move_in' as string,
  chain: Promise.resolve() as Promise<unknown>,
  restore: (async () => {}) as () => Promise<void>,
  restores: 0,
  quits: 0,
  beforeQuit: [] as Array<() => void>,
  events: [] as Array<[string, Record<string, unknown>]>,
  move: null as null | ((m: 'in' | 'out') => void | Promise<void>),
  /** The OS side of the login item. */
  win: null as null | import('./__fixtures__/fakeLoginItems').FakeWin,
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.0.1',
    getPath: () => '/tmp',
    getAppPath: () => '/tmp',
    quit: () => void h.quits++,
    once: (_e: string, fn: () => void) => void h.beforeQuit.push(fn),
    getLoginItemSettings: (o: Electron.LoginItemSettingsOptions) => h.win!.get(o),
    setLoginItemSettings: (x: Electron.Settings) => h.win!.set(x),
  },
  BrowserWindow: { getAllWindows: () => [{}] },
}));
vi.mock('../lazyAnalytics', () => ({
  loadAnalytics: async () => ({ capture: (e: string, p: Record<string, unknown>) => h.events.push([e, p]) }),
}));
vi.mock('./gate', () => ({ seilinkSupport: () => ({ supported: true }) }));
vi.mock('./host/seilinkHost', async () => {
  const { EventEmitter } = await import('node:events');
  const serial = (fn: () => Promise<void>): Promise<void> => {
    const run = h.chain.then(fn);
    h.chain = run.catch(() => undefined);
    return run;
  };
  return {
    seilinkHostEvents: new EventEmitter(),
    onSeilinkMove: (fn: typeof h.move) => void (h.move = fn),
    seilinkHostStatus: () => h.status,
    seilinkRoomUp: (s: SeilinkHostStatus) => ['starting', 'running', 'restarting'].includes(s.state),
    seilinkHostIdle: () => serial(async () => {}),
    seilinkRestoreOutcome: () => h.outcome,
    restoreSeilinkHost: () => {
      h.restores++;
      return serial(() => h.restore());
    },
  };
});

const HER = '0b9e7a62-3c1f-4d7e-9a55-2f4c8d1e6b10';
const up: SeilinkHostStatus = { state: 'starting', characterId: HER, covered: false, paused: false, fps: 0 };
const off: SeilinkHostStatus = { state: 'off', characterId: null, covered: false, paused: false, fps: 0 };

type Runtime = typeof import('./loginLaunchRuntime');
let rt: Runtime;
let barrier: typeof import('../profile/scopeBarrier');
let host: typeof import('./host/seilinkHost');
let paths: typeof import('../paths');
let config: typeof import('../configStore');
let login: typeof import('./openAtLogin');
let tmp: string;
const realPlatform = process.platform;
const realArgv = process.argv;
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const saved = { seilink_moved_in: { character_id: HER, moved_in_at: 1 } };

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
const launchEvent = (): Record<string, unknown> | undefined => h.events.find(([e]) => e === 'seilink_login_launch')?.[1];

beforeEach(async () => {
  vi.resetModules();
  h.status = off;
  h.outcome = 'no_move_in';
  h.chain = Promise.resolve();
  h.restore = async () => {};
  h.restores = 0;
  h.quits = 0;
  h.beforeQuit = [];
  h.events = [];
  h.move = null;
  h.win = new (await import('./__fixtures__/fakeLoginItems')).FakeWin();
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  process.argv = ['Sei.exe', '--seilink-login'];
  rt = await import('./loginLaunchRuntime');
  barrier = await import('../profile/scopeBarrier');
  host = await import('./host/seilinkHost');
  host.seilinkHostEvents.removeAllListeners(); // the stub outlives resetModules
  paths = await import('../paths');
  config = await import('../configStore');
  login = await import('./openAtLogin');
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-login-launch-'));
  paths._setUserDataOverride(tmp);
  paths.setActiveScope(ACCOUNT);
  rt._setRetryDelayForTests(5);
  expect(rt.startOpenAtLoginAtReady().login).toBe(true);
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(tmp, { recursive: true, force: true });
});
afterAll(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
  process.argv = realArgv;
});

describe('settleLoginLaunch', () => {
  it('T868: an account profile still coming in is waited for, and its room is restored', async () => {
    const release = barrier.beginScopeSwitch();
    const settled = rt.settleLoginLaunch();
    await tick();
    expect(h.quits).toBe(0);
    // The switch ends as profileScope does it: the new profile's restore queued, then the release.
    h.restore = async () => {
      await tick(5);
      h.status = up;
    };
    void host.restoreSeilinkHost();
    release();
    await settled;
    await tick();
    expect(h.quits).toBe(0);
    expect(launchEvent()).toMatchObject({ outcome: 'room' });
  });

  it('T868: a restore that threw once is run again', async () => {
    h.outcome = 'error';
    h.restore = async () => {
      h.outcome = 'started';
      h.status = up;
    };
    await rt.settleLoginLaunch();
    await tick();
    expect(h.restores).toBe(1);
    expect(h.quits).toBe(0);
    expect(launchEvent()).toEqual({ outcome: 'room', opened: false, retried: true });
  });

  it('a restore that keeps failing is tried once more only, then Sei quits and says so', async () => {
    h.outcome = 'error';
    await rt.settleLoginLaunch();
    await tick();
    expect(h.restores).toBe(1);
    expect(h.quits).toBe(1);
    expect(launchEvent()).toEqual({ outcome: 'nothing_to_show', opened: false, reason: 'restore_error', retried: true });
  });

  it('no retry, and no verdict, once Sei is quitting', async () => {
    h.outcome = 'error';
    const settled = rt.settleLoginLaunch();
    await tick(0);
    for (const fn of h.beforeQuit) fn();
    await settled;
    await tick();
    expect(h.restores).toBe(0);
    expect(h.quits).toBe(0);
    expect(launchEvent()).toBeUndefined();
  });

  it('time asleep does not use up the wait', async () => {
    vi.useFakeTimers();
    const release = barrier.beginScopeSwitch();
    const settled = rt.settleLoginLaunch();
    await vi.advanceTimersByTimeAsync(5_000);
    vi.setSystemTime(Date.now() + 8 * 3600_000); // the clock jumps, timers do not
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.quits).toBe(0);
    h.restore = async () => void (h.status = up);
    void host.restoreSeilinkHost();
    release();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    expect(h.quits).toBe(0);
  });

  it('a switch that never ends does not keep a hidden Sei running', async () => {
    vi.useFakeTimers();
    barrier.beginScopeSwitch();
    const settled = rt.settleLoginLaunch();
    await vi.advanceTimersByTimeAsync(rt.SETTLE_TIMEOUT_MS - 1);
    expect(h.quits).toBe(0);
    await vi.advanceTimersByTimeAsync(2);
    await settled;
    expect(h.quits).toBe(1);
    vi.useRealTimers();
    await tick();
    expect(launchEvent()).toMatchObject({ reason: 'timed_out' });
  });

  it('T904: an island that never settles does not keep a hidden Sei running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    (await import('../islandDesktop/keeps')).setIslandSettled(new Promise(() => {}));
    const settled = rt.settleLoginLaunch();
    // Reading the profiles is real file work: let it finish under the pretended clock.
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    await vi.advanceTimersByTimeAsync(rt.SETTLE_TIMEOUT_MS - 1_000);
    expect(h.quits).toBe(0);
    await vi.advanceTimersByTimeAsync(1_001);
    await settled;
    expect(h.quits).toBe(1);
  });

  it('T904: the island is a reason to stay', async () => {
    const keeps = await import('../islandDesktop/keeps');
    keeps.setIslandSettled(tick(5).then(() => keeps.setIslandKeepsSei(true)));
    await rt.settleLoginLaunch();
    await tick();
    expect(h.quits).toBe(0);
  });

  it('T904: a restart into an update for the island starts hidden, and is no start with the computer', async () => {
    process.argv = ['Sei'];
    (await import('../islandDesktop/quietStart')).askQuietStart(paths.paths.userData(), '1.0.0');
    const l = rt.startOpenAtLoginAtReady();
    expect([l.isHidden(), rt.launchedAtLogin()]).toEqual([true, false]);
    (await import('../islandDesktop/keeps')).setIslandKeepsSei(true);
    await rt.settleLoginLaunch();
    await tick();
    expect(h.quits).toBe(0);
    expect(launchEvent()).toBeUndefined();
    expect(rt.startOpenAtLoginAtReady().isHidden()).toBe(false);
  });

  it('T868: the room coming down in an account switch is judged after the next profile restored its own', async () => {
    h.status = up;
    await rt.settleLoginLaunch();
    const release = barrier.beginScopeSwitch();
    h.status = off;
    host.seilinkHostEvents.emit('status', off);
    await tick();
    expect(h.quits).toBe(0);
    h.restore = async () => void (h.status = up);
    void host.restoreSeilinkHost();
    release();
    await tick();
    expect(h.quits).toBe(0);
    // The same with a next profile that has nobody: still a quiet quit.
    const again = barrier.beginScopeSwitch();
    h.status = off;
    host.seilinkHostEvents.emit('status', off);
    h.restore = async () => {};
    void host.restoreSeilinkHost();
    again();
    await tick();
    expect(h.quits).toBe(1);
  });

  it('a normal launch is not judged', async () => {
    process.argv = ['Sei.exe'];
    expect(rt.startOpenAtLoginAtReady().login).toBe(false);
    h.outcome = 'error';
    await rt.settleLoginLaunch();
    await tick();
    expect(h.restores).toBe(0);
    expect(h.quits).toBe(0);
    expect(h.events).toEqual([]);
  });
});

describe('why nothing was shown', () => {
  const judge = async (): Promise<Record<string, unknown>> => {
    await rt.settleLoginLaunch();
    await tick();
    expect(h.quits).toBe(1);
    expect(h.restores).toBe(0);
    const { outcome, opened, set_by: _, ...rest } = launchEvent()!;
    expect([outcome, opened]).toEqual(['nothing_to_show', false]);
    return rest;
  };
  const save = (patch: object): Promise<unknown> => config.updateConfig((c) => ({ ...c, ...patch }));

  it.each([
    ['user_stop', 'closed_by_player'],
    ['character_removed', 'character_removed'],
    ['character_missing', 'character_missing'],
    ['link_failed', 'link_failed'],
    ['settings_reset', 'settings_reset'],
  ] as const)('%s reads as %s', async (why, reason) => {
    await save({ seilink_moved_in: null, seilink_move_out_reason: why });
    expect(await judge()).toEqual({ reason });
  });

  it('cleared before the reason was kept', async () => {
    await save({ seilink_moved_in: null });
    expect(await judge()).toEqual({ reason: 'cleared_earlier' });
  });

  it('nobody ever moved in on this computer', async () => {
    expect(await judge()).toEqual({ reason: 'no_saved_room' });
  });

  it('signed out, and an account on this computer has a room', async () => {
    await save(saved);
    paths.setActiveScope('local');
    expect(await judge()).toEqual({ reason: 'not_signed_in' });
  });

  it('signed in, and the room is in another profile', async () => {
    paths.setActiveScope('local');
    await save(saved);
    paths.setActiveScope(ACCOUNT);
    expect(await judge()).toEqual({ reason: 'other_profile' });
  });

  it('config.json was damaged and what came back has no room', async () => {
    await mkdir(paths.paths.profileRoot(), { recursive: true });
    await writeFile(paths.paths.configPath(), '{"preferred_name": "A", "seilink_mo');
    await config.loadConfig();
    expect(await judge()).toEqual({ reason: 'settings_recovered' });
  });

  it('her room gave up before the launch was judged', async () => {
    h.outcome = 'started';
    h.status = { ...off, state: 'failed', characterId: HER, failure: 'no_shell' };
    expect(await judge()).toEqual({ reason: 'failed_to_start', failure_class: 'no_shell' });
  });

  it('WorldLink cannot run on this install', async () => {
    await save(saved);
    h.outcome = 'unavailable';
    h.status = { ...off, state: 'unsupported', failure: 'addon_missing' };
    expect(await judge()).toEqual({ reason: 'unavailable', failure_class: 'addon_missing' });
  });
});

describe('T884: starting with the computer after the last one moved out', () => {
  const run = (): boolean => h.win!.run.has('SeiWorldLink');
  const save = (patch: object): Promise<unknown> => config.updateConfig((c) => ({ ...c, ...patch }));
  const herFile = async (): Promise<void> => {
    await mkdir(path.dirname(paths.paths.characterPath(HER)), { recursive: true });
    await writeFile(paths.paths.characterPath(HER), '{}');
  };
  const surfaces = async (): Promise<unknown[]> => {
    await tick();
    return h.events.filter(([e]) => e === 'seilink_login_item_changed').map(([, p]) => p.surface);
  };

  it('off with the last one, on again with the next', async () => {
    login.setOpenAtLogin(true, 'setup');
    await save({ seilink_moved_in: null });
    await h.move!('out');
    expect(run()).toBe(false);
    await h.move!('in');
    expect(run()).toBe(true);
    expect(await surfaces()).toEqual(['setup', 'moved_out', 'moved_in']);
  });

  it('stays while another profile on this computer still has someone', async () => {
    login.setOpenAtLogin(true, 'setup');
    await save(saved);
    await herFile();
    paths.setActiveScope('local');
    await h.move!('out');
    expect(run()).toBe(true);
    // Signed in since, and she went along to the account: the old entry is nobody.
    await rm(path.join(tmp, 'profiles', ACCOUNT, 'characters'), { recursive: true });
    await h.move!('out');
    expect(run()).toBe(false);
  });

  it('stays when another profile cannot be read', async () => {
    login.setOpenAtLogin(true, 'setup');
    await mkdir(path.join(tmp, 'profiles', 'local'), { recursive: true });
    await writeFile(path.join(tmp, 'profiles', 'local', 'config.json'), '{"seilink_mo');
    await h.move!('out');
    expect(run()).toBe(true);
  });

  it('Sei was closed before it could switch it off: the next start with the computer does it, once', async () => {
    login.setOpenAtLogin(true, 'setup');
    await save({ seilink_moved_in: null, seilink_move_out_reason: 'user_stop' });
    await rt.settleLoginLaunch();
    await tick();
    expect(launchEvent()).toEqual({ outcome: 'nothing_to_show', opened: false, reason: 'closed_by_player', set_by: 'setup' });
    expect(run()).toBe(false);
    expect(h.quits).toBe(1);
  });

  it('switched on by an older build: left on, and the start says that nobody knows who did it', async () => {
    login.setOpenAtLogin(true, 'setup');
    await writeFile(path.join(tmp, 'open-at-login.json'), JSON.stringify({ open_at_login: true, registered: true, decided: true }));
    await save({ seilink_moved_in: null, seilink_move_out_reason: 'user_stop' });
    await h.move!('out');
    await rt.settleLoginLaunch();
    await tick();
    expect(launchEvent()).toMatchObject({ reason: 'closed_by_player', set_by: 'unknown' });
    expect(run()).toBe(true);
  });

  it.each([
    ['the player switched it on', 'settings', { seilink_moved_in: null, seilink_move_out_reason: 'user_stop' }],
    ['nobody moved out as far as Sei knows', 'setup', {}],
  ] as const)('a start with nothing to show leaves it on: %s', async (_why, by, patch) => {
    login.setOpenAtLogin(true, by);
    await save(patch);
    await rt.settleLoginLaunch();
    await tick();
    expect(launchEvent()).toMatchObject({ outcome: 'nothing_to_show', set_by: by });
    expect(run()).toBe(true);
  });
});
