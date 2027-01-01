/**
 * One run of the island's desktop host (T904): the process, its supervisor and
 * the pipe to it. The host is WorldLink's (../seilink/host/hostEntry.ts) with
 * another page. Messages go one way: the town to the host, and only how it is
 * doing comes back.
 */
import { app } from 'electron';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { IslandDesktopTown } from '../../shared/islandDesktop';
import { isSeilinkHostFailure, type SeilinkHostFailure } from '../../shared/seilinkHost';
import { killHostProcess, spawnHostProcess } from '../seilink/host/hostProcess';
import { HealthSampler, attachMode, gpuState, resolutionBucket, scaleBucket } from '../seilink/host/hostTelemetry';
import { createLineReader, encodeLine, hostPipePath, type FromHost, type ToHost } from '../seilink/host/protocol';
import { HostSupervisor } from '../seilink/host/supervisor';

/** What every host says, for the self-test. */
export const hostMessages = new EventEmitter();
export const HOST_FOLDER = 'IslandDesktopHost';
const HELLO_MS = 5000;
const QUIT_MS = 1500;
/** In sight for so long without one picture: this computer cannot draw the town. */
const NO_PICTURE_MS = 2 * 60_000;
/** WorldLink counts its pipes from 1. */
let seq = 900_000;

export interface SessionEvents {
  attached(layout: string, ms: number): void;
  /** Counted once for each kind. */
  failed(f: SeilinkHostFailure, fromHost: boolean): void;
  /** It was started again too often. */
  over(f: SeilinkHostFailure): void;
}

export class DesktopSession {
  readonly health = new HealthSampler(Date.now());
  readonly openedAt = Date.now();
  attached = false;
  restarts = 0;
  /** ms the island could be seen. */
  shownMs = 0;
  facts: Record<string, unknown> = {};
  get hostPid(): number | null {
    return this.pid;
  }
  private readonly token = randomBytes(16).toString('hex');
  private readonly pipe = hostPipePath(process.platform, process.pid, os.tmpdir(), path.join, ++seq);
  private readonly children = new Map<number, ChildProcess>();
  private readonly told = new Set<string>();
  private readonly supervisor: HostSupervisor;
  private server: net.Server | null = null;
  private conn: net.Socket | null = null;
  private pid: number | null = null;
  private drew = false;
  private blankMs = 0;
  private beat: { at: number; seen: boolean } | null = null;
  private last: { town: string; fps: number | null; held: boolean } = { town: '', fps: null, held: false };
  private ended = false;

  constructor(
    readonly display: number,
    private readonly ev: SessionEvents,
  ) {
    this.supervisor = new HostSupervisor({
      spawn: () =>
        spawnHostProcess({
          userData: path.join(app.getPath('userData'), HOST_FOLDER),
          ipc: this.pipe,
          token: this.token,
          test: false,
          display,
          page: 'island',
          children: this.children,
          gone: (pid) => {
            if (this.pid === pid) this.hangUp();
          },
        }),
      kill: killHostProcess,
      ping: (pid, n) => {
        if (this.pid === pid) this.write({ type: 'ping', seq: n });
      },
      log: (line) => console.log(`[island-desktop] ${line}`),
    });
    this.supervisor.on('message', (m: FromHost) => this.heard(m));
    this.supervisor.on('exit', () => {
      this.beat = null;
      this.drew = false;
      this.blankMs = 0;
      this.health.hostGone();
    });
    this.supervisor.on('restart', () => this.restarts++);
    this.supervisor.on('hung', () => this.fail('host_hung', false));
    this.supervisor.on('gave-up', () => {
      if (!this.ended) this.ev.over(([...this.told].pop() as SeilinkHostFailure | undefined) ?? 'crash_loop');
    });
  }

  async open(): Promise<void> {
    if (process.platform !== 'win32') rmSync(this.pipe, { force: true });
    const server = net.createServer((s) => this.connect(s));
    this.server = server;
    await new Promise<void>((ok, no) => {
      server.once('error', no);
      server.listen(this.pipe, () => {
        server.off('error', no);
        ok();
      });
    });
    // It was closed meanwhile.
    if (this.ended) server.close();
    else this.supervisor.start();
  }

  setTown(town: IslandDesktopTown): void {
    const key = JSON.stringify(town);
    if (key === this.last.town) return;
    this.last.town = key;
    this.write({ type: 'town', town });
  }
  setFps(fps: number): void {
    if (fps === this.last.fps) return;
    this.last.fps = fps;
    this.write({ type: 'set-fps', fps });
  }
  setHeld(held: boolean): void {
    if (held === this.last.held) return;
    this.last.held = held;
    this.write({ type: 'set-paused', paused: held });
  }

  suspend(): void {
    this.beat = null;
    this.supervisor.noteSuspend();
    this.health.suspend();
  }
  resume(why: string): void {
    this.supervisor.noteResume(why);
    this.health.resume();
  }

  /** Takes the island off the desktop. `wait` false: the app quits, nobody waits. */
  async close(wait = true): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    const live = this.supervisor.stop({ kill: false });
    this.write({ type: 'quit' });
    const child = live === null ? undefined : this.children.get(live);
    if (live !== null && child && child.exitCode === null) {
      if (!wait) setTimeout(() => killHostProcess(live), QUIT_MS).unref();
      else
        await new Promise<void>((done) => {
          const t = setTimeout(() => {
            killHostProcess(live);
            done();
          }, QUIT_MS);
          child.once('exit', () => {
            clearTimeout(t);
            done();
          });
        });
    }
    this.conn?.destroy();
    this.server?.close();
    if (process.platform !== 'win32') rmSync(this.pipe, { force: true });
  }

  // ── the pipe ──

  private write(m: ToHost): void {
    if (this.conn && !this.conn.destroyed) this.conn.write(encodeLine(m));
  }
  private hangUp(): void {
    this.conn?.destroy();
    this.conn = null;
    this.pid = null;
  }
  private connect(sock: net.Socket): void {
    sock.setEncoding('utf8');
    let pid: number | null = null;
    const late = setTimeout(() => {
      if (pid === null) sock.destroy();
    }, HELLO_MS);
    sock.on(
      'data',
      createLineReader((raw) => {
        const m = raw as FromHost;
        if (pid !== null) return this.supervisor.onHostMessage(pid, m);
        // Only the process that was started here is listened to.
        if (m.type !== 'hello' || m.token !== this.token || this.ended || !this.supervisor.acceptHello(Number(m.pid))) return void sock.destroy();
        clearTimeout(late);
        pid = Number(m.pid);
        this.conn?.destroy();
        this.conn = sock;
        this.pid = pid;
        if (this.last.fps !== null) this.write({ type: 'set-fps', fps: this.last.fps });
        this.write({ type: 'set-paused', paused: this.last.held });
        if (this.last.town) this.write({ type: 'town', town: JSON.parse(this.last.town) as unknown });
      }),
    );
    sock.on('close', () => {
      clearTimeout(late);
      if (this.conn === sock) {
        this.conn = null;
        this.pid = null;
      }
    });
    sock.on('error', () => {});
  }

  private heard(m: FromHost): void {
    if (this.ended) return;
    hostMessages.emit('message', m, this);
    if (m.type === 'attached') {
      const first = !this.attached;
      this.attached = true;
      if (first) this.ev.attached(attachMode(m.layout), Math.round(Number(m.attachMs) || 0));
    } else if (m.type === 'attach-failed') {
      this.fail(isSeilinkHostFailure(m.failure) ? m.failure : 'attach_failed', true);
      this.supervisor.recycle(m.failure);
    } else if (m.type === 'first-frame') this.drew = true;
    else if (m.type === 'heartbeat') {
      const now = Date.now();
      // The time since the last beat counts for what that one said; a longer silence counts for nothing.
      const ms = this.beat?.seen && now - this.beat.at < 5000 ? now - this.beat.at : 0;
      if (this.drew) this.shownMs += ms;
      else if ((this.blankMs += ms) > NO_PICTURE_MS) {
        this.fail('renderer_failed', false);
        return this.ev.over('renderer_failed');
      }
      this.beat = { at: now, seen: m.attached && !m.covered && !m.paused };
      this.health.heartbeat(now, m);
    } else if (m.type === 'facts') {
      this.facts = {
        displays: Math.max(0, Math.round(Number(m.displays) || 0)),
        on_primary: m.onPrimary !== false,
        scale: scaleBucket(m.scale),
        resolution: resolutionBucket(m.widthPx, m.heightPx),
        gpu: gpuState(m.gpu),
      };
    } else if (m.type === 'log') console.log(`[island-desktop] host: ${m.msg}`);
  }
  private fail(f: SeilinkHostFailure, fromHost: boolean): void {
    if (this.ended || this.told.has(f)) return;
    this.told.add(f);
    this.ev.failed(f, fromHost);
  }
}
