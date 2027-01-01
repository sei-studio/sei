/**
 * Starts and kills one desktop host process (the same Sei binary with
 * --seilink-host). Used for a companion's room (seilinkHost.ts) and for the
 * island on the desktop (../../islandDesktop).
 */
import { app } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, statSync, truncateSync } from 'node:fs';
import path from 'node:path';
import { seilinkHostArgv } from './hostArgs';
import type { HostChild } from './supervisor';

const DEV_SWITCHES = ['no-sandbox', 'use-gl', 'use-angle', 'enable-unsafe-swiftshader', 'ignore-gpu-blocklist', 'force-prefers-no-reduced-motion'];

export function spawnHostProcess(o: {
  /** The host's own folder: Chromium profile, host.log, stdio.log. */
  userData: string;
  ipc: string;
  token: string;
  test: boolean;
  display: number | null;
  page?: 'room' | 'island';
  /** Every live child, by pid. */
  children: Map<number, ChildProcess>;
  /** Before the exit is told to the supervisor. */
  gone(pid: number): void;
}): HostChild {
  mkdirSync(o.userData, { recursive: true });
  const hostArgs = seilinkHostArgv(o);
  // Packaged: the exe IS the app. Dev: electron + the app dir.
  const argv = app.isPackaged ? hostArgs : [app.getAppPath(), ...hostArgs];
  // Dev on Linux runs with --no-sandbox (no setuid chrome-sandbox); the host needs it too. So do the
  // checks on machines without a graphics card with what they draw in software by.
  for (const s of app.isPackaged ? [] : DEV_SWITCHES)
    if (app.commandLine.hasSwitch(s)) argv.push([`--${s}`, app.commandLine.getSwitchValue(s)].filter(Boolean).join('='));
  const env: NodeJS.ProcessEnv = { ...process.env, SEI_SEILINK_TOKEN: o.token };
  delete env.ELECTRON_RUN_AS_NODE;
  const stdioFile = path.join(o.userData, 'stdio.log');
  try {
    if ((statSync(stdioFile, { throwIfNoEntry: false })?.size ?? 0) > 1024 * 1024) truncateSync(stdioFile, 0);
  } catch {
    /* ignore */
  }
  const fd = openSync(stdioFile, 'a');
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, argv, { stdio: ['ignore', fd, fd], env, windowsHide: true });
  } finally {
    closeSync(fd);
  }
  if (!child.pid) {
    child.on('error', () => {});
    throw new Error('no pid');
  }
  const pid = child.pid;
  o.children.set(pid, child);
  return {
    pid,
    onExit: (cb) => {
      let done = false;
      const fire = (code: number | null, signal: string | null): void => {
        if (done) return;
        done = true;
        o.children.delete(pid);
        o.gone(pid);
        cb(code, signal);
      };
      child.once('exit', (code, signal) => fire(code, signal));
      child.once('error', () => fire(null, 'error'));
    },
  };
}

export function killHostProcess(pid: number): void {
  if (process.platform === 'win32') {
    // /T: the host's GPU and renderer children too.
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
}
