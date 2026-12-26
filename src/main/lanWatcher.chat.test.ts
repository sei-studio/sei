/**
 * 261226 (T810): how long a typed message waits for its world check
 * (checkForChat), and that the shorter wait never turns an open world into a
 * closed one. Listing and pings are faked, so every delay is the test's own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const { cmdline } = vi.hoisted(() => ({ cmdline: vi.fn(async () => '') }));
vi.mock('./hostClient', () => ({
  cmdlineForPid: cmdline,
  classifyCmdline: vi.fn(() => 'unknown'),
  hasForgeLaunchTarget: vi.fn(() => false),
}));
vi.mock('./hostSetup', () => ({ inspectHostMods: vi.fn(async () => ({ seiSkinMod: false, otherModCount: null })) }));

import type { LanState } from '../shared/ipc';
import type { ListeningPort } from './listeningPorts';
import { watchLan, type LanWait } from './lanWatcher';
import { LAN_PING_TIMEOUT, type McStatus } from './mcPing';
import type { WinLanFallback } from './winLanFallback';

const WORLD: ListeningPort = { port: 61871, pid: 17240, command: 'javaw.exe' };
const SILENT: ListeningPort = { port: 49664, pid: 1196, command: 'svchost.exe' };
const PING_MS = 700;
const sleep = (ms: number): Promise<void> => vi.advanceTimersByTimeAsync(ms).then(() => undefined);

let watcher: ReturnType<typeof watchLan> | null = null;
afterEach(() => {
  watcher?.stop();
  watcher = null;
  cmdline.mockReset().mockResolvedValue('');
  vi.useRealTimers();
});

/** A machine whose fields can change; a port in `answers` speaks Minecraft. */
function machine(init: { rows?: ListeningPort[]; listMs?: number; javaRuns?: boolean } = {}) {
  vi.useFakeTimers();
  const m = {
    rows: init.rows ?? [],
    listMs: init.listMs ?? 50,
    /** What Windows' process list says; the watcher asks through noJava(). */
    javaRuns: init.javaRuns ?? true,
    answers: new Set<number>([WORLD.port]),
    listFails: false,
    state: null as LanState | null,
    /** One typed message: how long it waited, why, and what the prompt would read. */
    async send() {
      const t0 = Date.now();
      let done: { ms: number; why: LanWait; kind: string | undefined } | null = null;
      void watcher!.checkForChat().then((why) => {
        done = { ms: Date.now() - t0, why, kind: m.state?.kind };
      });
      while (!done) await sleep(1);
      return done as { ms: number; why: LanWait; kind: string | undefined };
    },
  };
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const fallback: WinLanFallback = {
    candidates: () => ({
      lists: [],
      java: m.javaRuns ? 'running' : 'none',
      pending: false,
      statelessFailed: false,
      brokenStateSeen: false,
      beaconActive: false,
    }),
    noJava: () => !m.javaRuns,
    noteFound: () => undefined,
    idle: async () => undefined,
    stop: () => undefined,
  };
  watcher = watchLan({
    onUpdate: (s) => {
      m.state = s;
    },
    onFound: () => undefined,
    listPorts: async () => {
      const snapshot = [...m.rows]; // the table as it was when the listing started
      const fails = m.listFails;
      await wait(m.listMs);
      if (fails) throw new Error('netstat');
      return snapshot;
    },
    ping: async (port): Promise<McStatus> => {
      if (m.answers.has(port)) {
        await wait(3);
        return { port, motd: 'w', versionName: '1.21.1', protocol: 767, forgeModCount: null };
      }
      await wait(PING_MS);
      throw new Error(LAN_PING_TIMEOUT);
    },
    fallback,
    platform: 'win32',
  });
  return m;
}

describe('typed chat world check: no world open', () => {
  it('a silent non-Java port seen for the first time costs a short wait, not the ping timeout', async () => {
    const m = machine();
    await sleep(3000);
    m.rows = [SILENT];
    expect(await m.send()).toEqual({ ms: 150, why: 'quick', kind: 'closed' });
  });

  it('no Java process: a slow port listing does not hold the message', async () => {
    const m = machine({ listMs: 430, javaRuns: false });
    await sleep(3000);
    expect(await m.send()).toEqual({ ms: 150, why: 'no_java', kind: 'closed' });
  });

  it('a silent Java port stops holding messages after 8 s, and is still reported once it answers', async () => {
    const m = machine({ rows: [WORLD] });
    m.answers.clear();
    await sleep(3000);
    expect(await m.send()).toEqual({ ms: 750, why: 'port_silent', kind: 'closed' });
    await sleep(9000);
    expect(await m.send()).toEqual({ ms: 50, why: 'quick', kind: 'closed' });
    m.answers.add(WORLD.port);
    await sleep(2100);
    expect(m.state?.kind).toBe('open');
    expect((await m.send()).kind).toBe('open');
  });

  it('the summon check still waits for every port', async () => {
    const m = machine({ rows: [SILENT], javaRuns: false });
    await sleep(12_000);
    const t0 = Date.now();
    let took = 0;
    void watcher!.checkNow().then(() => (took = Date.now() - t0));
    await sleep(1000);
    expect(took).toBe(750);
    expect(m.state?.kind).toBe('closed');
  });
});

describe('typed chat world check: an open world is not missed', () => {
  it('opened just before the message on a slow machine: the listing is waited for', async () => {
    const m = machine({ listMs: 430 });
    await sleep(3000);
    m.rows = [WORLD];
    expect(await m.send()).toEqual({ ms: 433, why: 'slow_listing', kind: 'open' });
  });

  it('opened just before the message and slow to answer: its full ping timeout is waited for', async () => {
    const m = machine({ rows: [WORLD, SILENT] });
    m.answers.clear(); // a world that is still loading
    await sleep(3000);
    expect(m.state?.kind).toBe('closed');
    expect(await m.send()).toMatchObject({ ms: 750, why: 'port_silent' });
    m.answers.add(WORLD.port);
    expect(await m.send()).toMatchObject({ kind: 'open', why: 'quick' });
  });

  it('a slow host lookup (PowerShell) does not make a found world closed', async () => {
    const m = machine({ javaRuns: false }); // the process list is a few seconds old
    await sleep(2500);
    cmdline.mockImplementation(() => new Promise((r) => setTimeout(() => r(''), 900)));
    m.rows = [WORLD];
    expect(await m.send()).toEqual({ ms: 953, why: 'world_host', kind: 'open' });
  });

  it('a world hosted by a non-Java process keeps its full ping timeout once it has answered', async () => {
    const host: ListeningPort = { port: 25565, pid: 3000, command: 'server.exe' };
    const m = machine({ rows: [host] });
    m.answers.add(host.port);
    await sleep(1000);
    expect(m.state?.kind).toBe('open');
    m.answers.delete(host.port);
    expect(await m.send()).toMatchObject({ ms: 750, why: 'port_silent' });
  });

  it('a failed listing is waited for and named', async () => {
    const m = machine({ listMs: 4000 });
    m.listFails = true;
    await sleep(5000);
    expect(await m.send()).toMatchObject({ why: 'list_failed', kind: 'unavailable' });
  });
});

describe('typed chat world check: a world that closed is not reported open', () => {
  it.each([true, false])('on a slow machine, Java process running: %s', async (javaRuns) => {
    const m = machine({ rows: [WORLD], listMs: 430 });
    await sleep(3000);
    expect(m.state?.kind).toBe('open');
    m.rows = [];
    m.javaRuns = javaRuns; // the game crashed, or only left the world
    expect(await m.send()).toMatchObject({ why: 'slow_listing', kind: 'closed' });
  });
});
