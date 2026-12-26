/**
 * 261213 (O5 chat latency): the typed-chat LAN pass no longer waits out the
 * ping timeout of a listener known to never answer. Real loopback sockets
 * and the real mcPing (default 700 ms timeout); only the socket table
 * (listPorts) is faked, so the ports and owner names are chosen by the test.
 *
 * Field shape this reproduces (reply_latency surface=chat, packaged 0.7.3,
 * Windows): lan_check_ms p50 740 ms, nearly constant = netstat + one silent
 * listener's 700 ms ping timeout on every typed turn with no world open.
 */
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./hostClient', () => ({
  cmdlineForPid: vi.fn(async () => ''),
  classifyCmdline: vi.fn(() => 'unknown'),
  hasForgeLaunchTarget: vi.fn(() => false),
}));
vi.mock('./hostSetup', () => ({ inspectHostMods: vi.fn(async () => ({ seiSkinMod: false, otherModCount: null })) }));

import type { LanState } from '../shared/ipc';
import type { ListeningPort } from './listeningPorts';
import { watchLan } from './lanWatcher';
import { mcPing } from './mcPing';

const servers: net.Server[] = [];
const sockets: net.Socket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function listen(onConn: (s: net.Socket) => void): Promise<number> {
  const srv = net.createServer((s) => {
    sockets.push(s);
    onConn(s);
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return (srv.address() as net.AddressInfo).port;
}

function varInt(n: number): Buffer {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Buffer.from(out);
}

/** Accepts, reads, never answers, never closes (the Windows service shape). */
const silentListener = () => listen((s) => s.on('data', () => undefined));
/** Answers the handshake with a short error and hangs up (HTTP, TLS, SMB). */
const closingListener = () => listen((s) => s.once('data', () => s.end('HTTP/1.1 400 Bad Request\r\n\r\n')));
/** A Minecraft world answering the status ping. */
const mcWorld = (motd: string) =>
  listen((s) =>
    s.once('data', () => {
      const json = JSON.stringify({ version: { name: '1.21.1', protocol: 767 }, description: { text: motd } });
      const body = Buffer.concat([varInt(0x00), varInt(Buffer.byteLength(json)), Buffer.from(json)]);
      s.write(Buffer.concat([varInt(body.length), body]));
    }),
  );

/**
 * Ping timeout for the behaviour cases. The before/after timing case uses the
 * real default (lanWatcher's 700 ms); the rest use a shorter one to keep the
 * suite quick. WAITED = the pass sat out a timeout; QUICK = it did not.
 */
const SHORT_PING_MS = 500;
const WAITED = SHORT_PING_MS - 50;
const QUICK = 200;
/** Typed chat's shorter wait for a port owned by a non-Java process (261226). */
const GRACE = 90;
const NO_WAIT = 80;

function watcher(rows: () => ListeningPort[], now?: () => number, pingMs: number | null = SHORT_PING_MS) {
  const states: LanState[] = [];
  const w = watchLan({
    ...(pingMs != null ? { ping: (port: number) => mcPing(port, '127.0.0.1', pingMs) } : {}),
    onUpdate: (s) => states.push(s),
    onFound: () => undefined,
    listPorts: async () => rows(),
    fallback: null,
    platform: 'linux',
    ...(now ? { now } : {}),
  });
  shown.set(w, states);
  return { w, states };
}

/** One typed message's check, and the state its prompt then reads. */
const shown = new WeakMap<ReturnType<typeof watchLan>, LanState[]>();
async function chat(w: ReturnType<typeof watchLan>): Promise<LanState> {
  await w.checkForChat();
  return shown.get(w)!.at(-1)!;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ v: T; ms: number }> {
  const t0 = performance.now();
  const v = await fn();
  return { v, ms: Math.round(performance.now() - t0) };
}

/** Two full passes: the silent listener times out twice in a row. */
async function prime(w: ReturnType<typeof watchLan>): Promise<void> {
  await w.checkNow();
  await w.checkNow();
}

describe('typed-chat LAN pass and silent listeners (261213)', () => {
  it('world closed: the chat pass stops waiting on a known silent listener (before/after timing)', async () => {
    const silent = await silentListener();
    const closing = await closingListener();
    const rows = () => [
      { port: silent, pid: 1196, command: 'svchost.exe' },
      { port: closing, pid: 4, command: 'System' },
    ];
    const { w } = watcher(rows, undefined, null); // the real 700 ms default
    try {
      const before = await timed(() => w.checkNow()); // first sight: waited out, as before
      const plain = await timed(() => w.checkNow()); // the summon click's pass: unchanged
      const fast = await timed(() => chat(w));
      console.log(`[lan pass] silent listener, no world: full ${before.ms}ms / ${plain.ms}ms, chat pass ${fast.ms}ms`);
      expect(before.v.kind).toBe('closed');
      expect(plain.v.kind).toBe('closed');
      expect(fast.v.kind).toBe('closed');
      expect(before.ms).toBeGreaterThanOrEqual(650);
      expect(plain.ms).toBeGreaterThanOrEqual(650);
      expect(fast.ms).toBeLessThan(200);
    } finally {
      w.stop();
    }
  });

  it('a world opened to LAN just before the message is still detected by the fast pass', async () => {
    const silent = await silentListener();
    const rows: ListeningPort[] = [{ port: silent, pid: 1196, command: 'svchost.exe' }];
    const { w, states } = watcher(() => rows);
    try {
      await prime(w);
      expect(states.at(-1)?.kind).toBe('closed');
      // "Open to LAN" clicked: a new Java-owned port appears in the socket table.
      const world = await mcWorld('New World');
      rows.push({ port: world, pid: 17240, command: 'javaw.exe' });
      const fast = await timed(() => chat(w));
      expect(fast.v).toMatchObject({ kind: 'open', port: world, motd: 'New World' });
      expect(states.at(-1)).toMatchObject({ kind: 'open', port: world });
      expect(fast.ms).toBeLessThan(QUICK);
    } finally {
      w.stop();
    }
  });

  it('a world in the non-Java tier still wins over a known silent listener', async () => {
    const silent = await silentListener();
    const rows: ListeningPort[] = [{ port: silent, pid: 1196, command: 'svchost.exe' }];
    const { w } = watcher(() => rows);
    try {
      await prime(w);
      const world = await mcWorld('Custom Server');
      rows.push({ port: world, pid: 3000, command: 'server.exe' });
      expect(await chat(w)).toMatchObject({ kind: 'open', port: world });
    } finally {
      w.stop();
    }
  });

  it.each([
    ['a Java port (it could be a lagging world)', 'javaw.exe'],
    ['an unnamed owner (tasklist broken)', ''],
  ])('%s is waited for until it has been silent for 8 s', async (_n, command) => {
    const silent = await silentListener();
    let clock = 1_000_000;
    const { w } = watcher(() => [{ port: silent, pid: 17240, command }], () => clock);
    try {
      await prime(w);
      clock += 7_000;
      expect((await timed(() => chat(w))).ms).toBeGreaterThanOrEqual(WAITED);
      clock += 1_500;
      expect((await timed(() => chat(w))).ms).toBeLessThan(QUICK);
    } finally {
      w.stop();
    }
  });

  it('a pid-less row is always waited for', async () => {
    const b = await silentListener();
    let clock = 1_000_000;
    const { w } = watcher(() => [{ port: b, pid: null, command: 'svchost.exe' }], () => clock);
    try {
      await prime(w);
      clock += 9_000;
      const fast = await timed(() => chat(w));
      expect(fast.ms).toBeGreaterThanOrEqual(WAITED);
    } finally {
      w.stop();
    }
  });

  it('one timeout is not enough, and the memory expires: a short wait then, not the full timeout', async () => {
    const silent = await silentListener();
    let clock = 1_000_000;
    let listed = false; // hide the port from the watcher's own first poll
    const { w } = watcher(() => (listed ? [{ port: silent, pid: 1196, command: 'svchost.exe' }] : []), () => clock);
    listed = true;
    try {
      await w.checkNow(); // one timeout
      const once = await timed(() => chat(w));
      expect(once.ms).toBeGreaterThanOrEqual(GRACE);
      expect(once.ms).toBeLessThan(WAITED);
      await w.checkNow(); // two in a row: known silent
      const fast = await timed(() => chat(w));
      expect(fast.v.kind).toBe('closed');
      expect(fast.ms).toBeLessThan(NO_WAIT);
      clock += 10_001; // nothing re-confirmed it within the TTL
      expect((await timed(() => chat(w))).ms).toBeGreaterThanOrEqual(GRACE);
    } finally {
      w.stop();
    }
  });

  it('a listener that once answered as Minecraft is never skipped', async () => {
    let answer = true;
    const port = await listen((s) =>
      s.once('data', () => {
        if (!answer) return; // goes silent (a stalled server)
        const json = JSON.stringify({ version: { name: '1.21.1', protocol: 767 }, description: 'w' });
        const body = Buffer.concat([varInt(0x00), varInt(Buffer.byteLength(json)), Buffer.from(json)]);
        s.write(Buffer.concat([varInt(body.length), body]));
      }),
    );
    const { w } = watcher(() => [{ port, pid: 3000, command: 'server.exe' }]);
    try {
      expect((await w.checkNow()).kind).toBe('open');
      answer = false;
      await prime(w);
      const fast = await timed(() => chat(w));
      expect(fast.ms).toBeGreaterThanOrEqual(WAITED);
    } finally {
      w.stop();
    }
  });

  it('no listener at all: closed at once', async () => {
    const { w } = watcher(() => []);
    try {
      const fast = await timed(() => chat(w));
      expect(fast.v.kind).toBe('closed');
      expect(fast.ms).toBeLessThan(100);
    } finally {
      w.stop();
    }
  });
});
