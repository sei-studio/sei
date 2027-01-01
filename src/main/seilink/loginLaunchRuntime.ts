/**
 * Electron wiring for "Open Sei when I log in" (261107): binds openAtLogin.ts
 * to the real app, decides whether this run is a login launch, and keeps the
 * one LoginLaunch (loginLaunch.ts) index.ts feeds. The rules live in those
 * two pure modules; this file only connects them.
 */
import { app, BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { getActiveScope, paths, SCOPE_LOCAL } from '../paths';
import { configRecoveries, loadConfig } from '../configStore';
import { isScopeSwitchPending, whenScopeSettled } from '../profile/scopeBarrier';
import { emptyStartReason, isMoveOut } from './emptyStart';
import { loadAnalytics } from '../lazyAnalytics';
import { seilinkSupport } from './gate';
import {
  onSeilinkMove,
  restoreSeilinkHost,
  seilinkHostEvents,
  seilinkHostIdle,
  seilinkHostStatus,
  seilinkRestoreOutcome,
  seilinkRoomUp,
} from './host/seilinkHost';
import type { SeilinkHostStatus } from '../../shared/seilinkHost';
import {
  bindOpenAtLogin,
  OPEN_AT_LOGIN_FILE,
  openAtLoginMovedIn,
  openAtLoginMovedOut,
  openAtLoginSetBy,
  openAtLoginWanted,
  syncOpenAtLoginAtLaunch,
  type OpenAtLoginDeps,
} from './openAtLogin';
import { isLoginLaunch, isLoginLaunchArgv, keepRunningWithoutWindows, LoginLaunch } from './loginLaunch';
import { noteQuitReason } from '../quitReason';
import { islandKeepsSei, islandSettled } from '../islandDesktop/keeps';
import { takeQuietStart } from '../islandDesktop/quietStart';

type RevealVia = 'room' | 'dock' | 'second_launch' | 'other';

function log(line: string): void {
  console.log(`[seilink] open at login: ${line}`);
}

function capture(event: string, props: Record<string, unknown>): void {
  void loadAnalytics()
    .then((m) => m.capture(event, props))
    .catch(() => {});
}

function realDeps(): OpenAtLoginDeps {
  return {
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    seilinkSupported: () => seilinkSupport().supported,
    filePath: path.join(paths.userData(), OPEN_AT_LOGIN_FILE),
    getLoginItemSettings: (o) => app.getLoginItemSettings(o),
    setLoginItemSettings: (s) => app.setLoginItemSettings(s),
    exists: (p) => existsSync(p),
    capture,
    log,
  };
}

let launch = new LoginLaunch(false, { quit: () => {}, capture: () => {}, log: () => {} });
/** 270102 (T904): hidden like a login launch, but after an update that the closed window started (quietStart.ts). */
let quietStart = false;
let revealVia: RevealVia | null = null;
/** Windows: Sei stayed running after its last window closed, for her room. */
let stayedForRoom = false;
let roomWatched = false;

/**
 * At ready, right AFTER cleanupLegacyTraySettings (the order matters, see
 * legacyTrayCleanup.ts): bind, re-sync the OS item, classify the launch.
 * Never throws; any failure is a normal launch.
 */
export function startOpenAtLoginAtReady(): LoginLaunch {
  try {
    const deps = realDeps();
    bindOpenAtLogin(deps);
    onSeilinkMove(async (move) => {
      if (move === 'in') openAtLoginMovedIn();
      else await switchOffWhenNobodyIsLeft();
    });
    const outcome = syncOpenAtLoginAtLaunch(deps);
    if (outcome !== 'nothing' && outcome !== 'unsupported') log(`launch sync: ${outcome}`);
    const login = isLoginLaunch({
      platform: process.platform,
      argv: process.argv,
      wanted: openAtLoginWanted(deps),
      macWasOpenedAtLogin: () => app.getLoginItemSettings().wasOpenedAtLogin === true,
    });
    quietStart = takeQuietStart(paths.userData(), app.getVersion()) && !login;
    launch = new LoginLaunch(login || quietStart, {
      quit: () => app.quit(),
      capture: quietStart ? () => {} : capture,
      log,
      stay: islandKeepsSei,
    });
    if (login) log('login launch: her room only, the window stays hidden');
    if (quietStart) log('back after an update for the island, the window stays hidden');
  } catch (err) {
    log(`start failed, normal launch: ${(err as Error).message}`);
  }
  return launch;
}

export function loginLaunch(): LoginLaunch {
  return launch;
}

/** For app_opened: was this run started by the login item? */
export function launchedAtLogin(): boolean {
  return launch.login && !quietStart;
}

/** The next show of the main window came from here (analytics only). */
export function noteRevealVia(via: RevealVia): void {
  revealVia = via;
}

/** Call for every main window made: its first show ends the hidden state. */
export function watchMainWindowShow(win: BrowserWindow): void {
  win.on('show', () => {
    const via = revealVia ?? 'other';
    revealVia = null;
    launch.revealed(via);
  });
}

/** Launch-time work that is not WorldLink's: run now, or when a hidden login launch is first opened. */
export function afterLoginReveal(fn: () => void): void {
  launch.afterReveal(fn);
}

/**
 * boot.ts second-instance, decided first. A login launch while Sei runs does
 * nothing. With no window left (Windows stayed running for her room) a
 * window is made. Otherwise boot.ts shows and focuses the one there is.
 */
export function onSecondLaunch(argv: readonly string[], openWindow: () => void, hasWindow: () => boolean): boolean {
  if (isLoginLaunchArgv(argv)) return true;
  noteRevealVia('second_launch');
  if (hasWindow()) return false;
  // Still booting a hidden login launch: the window bootstrap is about to make must show.
  launch.revealed('second_launch');
  openWindow();
  return true;
}

/** window-all-closed on Windows: stay running (true) instead of quitting. */
export function keepRunningOnLastWindowClosed(): boolean {
  const keep = keepRunningWithoutWindows({
    platform: process.platform,
    roomUp: seilinkRoomUp(seilinkHostStatus()),
    wanted: openAtLoginWanted(),
    loginLaunch: launchedAtLogin(),
  });
  if (keep) {
    stayedForRoom = true;
    log('last window closed, staying for her desktop room');
  }
  return keep || islandKeepsSei();
}

/** 270102 (T904): the island left the desktop. With no window and no room there is nothing to keep running for. */
export function onIslandGone(): void {
  if (islandKeepsSei()) return;
  if (launch.isHidden()) {
    if (!roomUp()) launch.roomEnded();
    return;
  }
  if (process.platform === 'darwin' || BrowserWindow.getAllWindows().length > 0 || keepRunningOnLastWindowClosed()) return;
  log('the island left the desktop with no window open, quitting');
  noteQuitReason('desktop_island_closed');
  app.quit();
}

/** Longest a login launch waits before it is judged: an account profile coming in ends its sessions and has bounded network steps (profileScope.ts). */
export const SETTLE_TIMEOUT_MS = 90_000;
/** Pause before the one retry of a restore that threw. */
export const RESTORE_RETRY_MS = 2_000;
let retryDelayMs = RESTORE_RETRY_MS;

/** TEST-ONLY. */
export function _setRetryDelayForTests(ms: number): void {
  retryDelayMs = ms;
}

/**
 * Resolves false after `ms` of awake time. Counted in steps of at most a
 * second, so a computer that sleeps meanwhile spends one step, not the limit.
 */
function awakeLimit(ms: number): { passed: Promise<false>; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let left = ms;
  const passed = new Promise<false>((resolve) => {
    const step = (): void => {
      if (left <= 0) return resolve(false);
      const next = Math.min(1_000, left);
      left -= next;
      timer = setTimeout(step, next);
    };
    step();
  });
  return { passed, stop: () => clearTimeout(timer) };
}

/**
 * No account switch queued or running, and every room start / stop / restore
 * queued so far has run (a switch queues its restore before it ends). False
 * when `passed` comes first.
 */
async function roomSettled(passed: Promise<false>): Promise<boolean> {
  const yes = (): true => true;
  do {
    if (!(await Promise.race([passed, whenScopeSettled().then(yes)]))) return false;
    if (!(await Promise.race([passed, seilinkHostIdle().then(yes, yes)]))) return false;
  } while (isScopeSwitchPending());
  return true;
}

function roomUp(): boolean {
  return seilinkRoomUp(seilinkHostStatus());
}

let judgingEnd = false;

function onRoomStatus(s: SeilinkHostStatus): void {
  if (seilinkRoomUp(s) || judgingEnd) return;
  // 261230 (T868): an account switch takes the room down before it restores the
  // next profile's. Judge once that is done, not in between.
  if (isScopeSwitchPending()) {
    judgingEnd = true;
    const limit = awakeLimit(SETTLE_TIMEOUT_MS);
    void roomSettled(limit.passed).finally(() => {
      limit.stop();
      judgingEnd = false;
      if (!roomUp()) onRoomGone();
    });
    return;
  }
  onRoomGone();
}

function onRoomGone(): void {
  launch.roomEnded();
  // Windows: Sei stayed for her room and she is gone now, with no window to come back to.
  if (process.platform === 'win32' && stayedForRoom && !islandKeepsSei() && BrowserWindow.getAllWindows().length === 0) {
    log('her room ended with no window open, quitting');
    noteQuitReason('desktop_room_closed');
    app.quit();
  }
}

/** Another profile's config.json names someone on the desktop. Read raw: no schema, no recovery of a file that is not ours to touch. */
async function otherProfileHasRoom(): Promise<boolean> {
  const active = getActiveScope().toLowerCase();
  const names = await readdir(paths.profilesDir()).catch(() => [] as string[]);
  for (const name of names) {
    if (name.toLowerCase() === active) continue;
    try {
      const cfg = JSON.parse(await readFile(path.join(paths.profilesDir(), name, 'config.json'), 'utf8')) as {
        seilink_moved_in?: { character_id?: unknown } | null;
      };
      if (typeof cfg.seilink_moved_in?.character_id === 'string') return true;
    } catch {
      /* not a profile, or unreadable */
    }
  }
  return false;
}

/**
 * 261231 (T884): does anyone still live on this computer's desktop, in any
 * profile? A saved move-in whose companion is gone from that profile (she went
 * along to the account at sign-in) is nobody; a config that cannot be read may
 * be someone.
 */
async function anyoneLeft(): Promise<boolean> {
  const names = await readdir(paths.profilesDir()).catch(() => [] as string[]);
  for (const name of names) {
    const root = path.join(paths.profilesDir(), name);
    try {
      const cfg = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8')) as {
        seilink_moved_in?: { character_id?: unknown } | null;
      };
      const id = cfg.seilink_moved_in?.character_id;
      if (typeof id === 'string' && existsSync(path.join(root, 'characters', `${id}.json`))) return true;
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return true;
    }
  }
  return false;
}

/** T884: the last one moved out, so there is nothing to start with the computer for. */
async function switchOffWhenNobodyIsLeft(): Promise<void> {
  if (openAtLoginSetBy() !== 'setup' || (await anyoneLeft())) return;
  if (openAtLoginMovedOut()) log('the last companion moved out: no longer starting with the computer');
}

/**
 * After bootstrap: judge a login launch once the startup restore has run
 * (quiet quit when there is no room), and follow the room from then on.
 *
 * 261230 (T868): "has run" includes an account switch still under way (its
 * profile's restore comes at its end), and a restore that threw is run once
 * more. Both used to end the launch with a saved room not shown. Bounded, so a
 * hung start never leaves a hidden Sei running.
 */
export async function settleLoginLaunch(): Promise<void> {
  if (!roomWatched) {
    roomWatched = true;
    seilinkHostEvents.on('status', onRoomStatus);
  }
  if (!launch.login) return;
  // Quitting takes the room down too: nothing to judge then, and no retry.
  let quitting = false;
  app.once('before-quit', () => {
    quitting = true;
  });
  const limit = awakeLimit(SETTLE_TIMEOUT_MS);
  let inTime = await roomSettled(limit.passed);
  let retried = false;
  if (!quitting && inTime && !roomUp() && seilinkRestoreOutcome() === 'error') {
    retried = true;
    await new Promise<void>((r) => setTimeout(r, retryDelayMs));
    if (!quitting) {
      void restoreSeilinkHost().catch(() => {});
      inTime = await roomSettled(limit.passed);
    }
  }
  const empty = roomUp()
    ? null
    : await emptyStartReason({
        timedOut: !inTime,
        status: seilinkHostStatus(),
        restore: seilinkRestoreOutcome(),
        config: loadConfig,
        configRecovered: () => configRecoveries().some((e) => e.kind !== 'salvaged' && e.file === paths.configPath()),
        signedOut: () => getActiveScope() === SCOPE_LOCAL,
        otherProfileHasRoom,
      });
  if (quitting) return limit.stop();
  const setBy = openAtLoginSetBy();
  // T884: she moved out and Sei was gone before it could switch this off (a
  // hidden login launch quits with her room), or the settings were reset.
  if (!roomUp() && empty && isMoveOut(empty.reason)) await switchOffWhenNobodyIsLeft().catch(() => {});
  // The island may be what this start is for. Under the same limit: one that never settles must not leave a hidden Sei running.
  if (!quitting) await Promise.race([limit.passed, islandSettled()]);
  limit.stop();
  if (quitting) return;
  // Her room can have come up while the reason was looked up.
  launch.startupSettled(roomUp() ? null : empty, retried, setBy);
}
