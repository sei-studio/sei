/** The pipe to the island's process (T904): who is listened to, what it is told, and how the time in sight is counted. */
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IslandDesktopTown } from '../../shared/islandDesktop';

const spawned = vi.hoisted(() => [] as { ipc: string; token: string; page?: string; display: number | null; exit: (code: number) => void }[]);
const killed = vi.hoisted(() => [] as number[]);
const dir = vi.hoisted(() => ({ is: '' }));
vi.mock('electron', () => ({ app: { getPath: () => dir.is, isPackaged: false } }));
vi.mock('../seilink/host/hostProcess', () => ({
  killHostProcess: (pid: number) => void killed.push(pid),
  spawnHostProcess: (o: { ipc: string; token: string; page?: string; display: number | null; children: Map<number, unknown>; gone(pid: number): void }) => {
    const pid = 1000 + spawned.length,
      child = Object.assign(new EventEmitter(), { exitCode: null as number | null });
    o.children.set(pid, child);
    let told: (code: number | null, signal: string | null) => void = () => {};
    spawned.push({
      ...o,
      exit: (code) => {
        child.exitCode = code;
        o.children.delete(pid);
        o.gone(pid);
        child.emit('exit', code);
        told(code, null);
      },
    });
    return { pid, onExit: (cb: typeof told) => void (told = cb) };
  },
}));
import { DesktopSession, type SessionEvents } from './session';

const ev = { attached: vi.fn(), failed: vi.fn(), over: vi.fn() } satisfies SessionEvents;
const open: net.Socket[] = [];
let s: DesktopSession;

/** The other end, as hostEntry.ts behaves. */
async function connect(n: number, token = spawned[n].token): Promise<{ got: Record<string, unknown>[]; say(m: object): void; sock: net.Socket }> {
  const sock = net.connect(spawned[n].ipc),
    got: Record<string, unknown>[] = [];
  open.push(sock);
  sock.on('error', () => {});
  let rest = '';
  sock.setEncoding('utf8').on('data', (d: string) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop()!;
    got.push(...lines.filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>));
  });
  await new Promise((r) => sock.once('connect', r));
  const say = (m: object): void => void sock.write(`${JSON.stringify(m)}\n`);
  say({ type: 'hello', token, pid: 1000 + n });
  return { got, say, sock };
}
const town = (name: string): IslandDesktopTown => ({ party: [{ id: 'a', name }], look: null, looks: {}, doing: {}, snapshot: null, playerAt: null, growth: null, season: null });

beforeEach(async () => {
  dir.is = mkdtempSync(path.join(os.tmpdir(), 'sei-desk-'));
  spawned.length = killed.length = 0;
  for (const f of Object.values(ev)) f.mockReset();
  s = new DesktopSession(7, ev);
});
afterEach(async () => {
  for (const c of open.splice(0)) c.destroy();
  for (const p of spawned) p.exit(0);
  await s.close(false);
  rmSync(dir.is, { recursive: true, force: true });
});

describe('the pipe', () => {
  it('starts the island page on the chosen screen and tells it what is known, also after a restart', async () => {
    s.setTown(town('Ann'));
    s.setFps(10);
    s.setHeld(true);
    await s.open();
    expect(spawned[0]).toMatchObject({ page: 'island', display: 7 });
    for (const n of [0, 1]) {
      const h = await connect(n);
      await vi.waitFor(() => expect(h.got.map((m) => m.type)).toEqual(expect.arrayContaining(['set-fps', 'set-paused', 'town'])));
      expect(h.got.find((m) => m.type === 'town')).toMatchObject({ town: { party: [{ name: 'Ann' }] } });
      expect(h.got.find((m) => m.type === 'set-fps')).toMatchObject({ fps: 10 });
      if (n === 0) {
        spawned[0].exit(1);
        await vi.waitFor(() => expect(spawned).toHaveLength(2), 8000);
      }
    }
    expect(s.restarts).toBe(1);
  }, 15_000);
  it('says the same town only once', async () => {
    await s.open();
    const h = await connect(0);
    await vi.waitFor(() => expect(h.got.length).toBeGreaterThan(0));
    for (const n of ['Ann', 'Ann', 'Ben', 'Ben']) s.setTown(town(n));
    await vi.waitFor(() => expect(h.got.filter((m) => m.type === 'town')).toHaveLength(2));
  });
  it('does not listen to somebody else', async () => {
    await s.open();
    const h = await connect(0, 'wrong');
    await new Promise((r) => h.sock.once('close', r));
    h.say({ type: 'attached' });
    expect(ev.attached).not.toHaveBeenCalled();
  });
});

describe('what it says', () => {
  it('counts only the time in sight, and only once there is a picture', async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    await s.open();
    const h = await connect(0);
    h.say({ type: 'attached', layout: 'raised', attachMs: 210 });
    await vi.waitFor(() => expect(ev.attached).toHaveBeenCalledWith('progman', 210));
    const beat = async (o: object = {}): Promise<void> => {
      now += 1000;
      const n = h.got.length;
      h.say({ type: 'heartbeat', fps: 30, effectiveFps: 30, attached: true, covered: false, paused: false, cpu: 1, ramMB: 100, ...o });
      await new Promise((r) => setTimeout(r, 15));
      void n;
    };
    await beat(); await beat();
    expect(s.shownMs).toBe(0);
    h.say({ type: 'first-frame', verified: true });
    await beat(); await beat();
    expect(s.shownMs).toBe(2000);
    await beat({ covered: true }); // the second before it was still in sight
    await beat({ covered: true }); await beat({ paused: true }); await beat();
    expect(s.shownMs).toBe(3000);
    clock.mockRestore();
  });
  it('gives up when it is in sight for two minutes without a picture', async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    await s.open();
    const h = await connect(0);
    for (let i = 0; i < 36; i++) {
      now += 4000;
      h.say({ type: 'heartbeat', fps: 30, effectiveFps: 0, attached: true, covered: false, paused: false, cpu: 1, ramMB: 100 });
      await new Promise((r) => setTimeout(r, 8));
    }
    await vi.waitFor(() => expect(ev.over).toHaveBeenCalledWith('renderer_failed'));
    expect(ev.failed).toHaveBeenCalledTimes(1);
    clock.mockRestore();
  });
  it('tells once why it cannot attach, and tries again', async () => {
    await s.open();
    const h = await connect(0);
    h.say({ type: 'attach-failed', failure: 'no_workerw' });
    h.say({ type: 'attach-failed', failure: 'no_workerw' });
    await vi.waitFor(() => expect(killed).toContain(1000));
    expect(ev.failed).toHaveBeenCalledTimes(1);
    expect(ev.failed).toHaveBeenCalledWith('no_workerw', true);
  });
});
