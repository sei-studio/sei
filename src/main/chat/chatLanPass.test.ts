/**
 * Typed chat + the fresh LAN pass end to end (261213, O5 chat latency): the
 * real watchLan drives ChatDeps exactly as ipc.ts chat:send and index.ts wire
 * it (lanReady = checkForChat(), getLanState = the
 * watcher's last pushed state), so the world line the model reads and the
 * lan_check_ms stamp are checked on the real path. Only the socket table and
 * the status ping are faked (a silent listener = a ping that times out).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { createSpy, getCharacterSpy, patchCharacterSpy } = vi.hoisted(() => ({
  createSpy: vi.fn(),
  getCharacterSpy: vi.fn(),
  patchCharacterSpy: vi.fn(),
}));
vi.mock('../analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../analytics')>()),
  capture: vi.fn(),
}));
vi.mock('./sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => ({ client: { messages: { create: createSpy, stream: (await import('../llm/__fixtures__/answerStream')).streamFrom(createSpy) } }, model: 'test-model' })),
}));
vi.mock('../characterStore', () => ({ getCharacter: getCharacterSpy, patchCharacter: patchCharacterSpy }));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../hostClient', () => ({
  cmdlineForPid: vi.fn(async () => ''),
  classifyCmdline: vi.fn(() => 'unknown'),
  hasForgeLaunchTarget: vi.fn(() => false),
}));
vi.mock('../hostSetup', () => ({ inspectHostMods: vi.fn(async () => ({ seiSkinMod: false, otherModCount: null })) }));

import type { LanState } from '../../shared/ipc';
import type { ListeningPort } from '../listeningPorts';
import { LAN_PING_TIMEOUT, type McStatus } from '../mcPing';
import { watchLan } from '../lanWatcher';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';
import { sendChatMessage, type ChatDeps } from './chatService';

const CHAR = '66666666-6666-4666-8666-666666666666';
const SILENT = 49664; // an RPC-style Windows listener that never answers
const WORLD = 61871;
const PING_MS = 300; // stand-in for the 700 ms ping timeout
const OPEN_LINE = 'an open Minecraft world is detected';
const CLOSED_LINE = 'no open Minecraft world is detected';

let dir: string;
let rows: ListeningPort[];
let worldUp: boolean;

const ping = (port: number): Promise<McStatus> =>
  new Promise((resolve, reject) => {
    if (port === WORLD && worldUp) {
      setTimeout(() => resolve({ port, motd: 'New World', versionName: '1.21.1', protocol: 767, forgeModCount: null }), 3);
    } else if (port === SILENT) {
      setTimeout(() => reject(new Error(LAN_PING_TIMEOUT)), PING_MS);
    } else {
      setTimeout(() => reject(new Error('ECONNREFUSED')), 1);
    }
  });

function startWatcher() {
  let latest: LanState = { kind: 'closed' };
  const w = watchLan({
    onUpdate: (s) => {
      latest = s;
    },
    onFound: () => undefined,
    listPorts: async () => rows,
    ping,
    fallback: null,
    platform: 'win32',
  });
  return { w, getLanState: () => latest };
}

/** One typed turn wired like chat:send; returns the system prompt text and the phase stamps. */
async function typedTurn(watcher: ReturnType<typeof startWatcher>): Promise<{ system: string; marks: Map<string, number>; ms: number }> {
  createSpy.mockResolvedValueOnce({ content: [{ type: 'text', text: 'ok' }] });
  const marks = new Map<string, number>();
  const t0 = performance.now();
  const deps: ChatDeps = {
    getLanState: watcher.getLanState,
    summon: vi.fn(async () => undefined),
    leaveGame: vi.fn(),
    lanReady: watcher.w.checkForChat(),
    markPhase: (k) => marks.set(k, Math.round(performance.now() - t0)),
  };
  await sendChatMessage({ characterId: CHAR, text: 'is my world open?' }, deps);
  const req = createSpy.mock.calls.at(-1)?.[0] as { system: unknown };
  return { system: JSON.stringify(req.system), marks, ms: Math.round(performance.now() - t0) };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-lan-'));
  _setUserDataOverride(dir);
  const character = { id: CHAR, name: 'Marv', persona: { source: 'grumpy robot', expanded: 'PERSONA' }, metadata: {} };
  getCharacterSpy.mockImplementation(async () => structuredClone(character));
  patchCharacterSpy.mockImplementation(async (_id: string, fn: (c: typeof character) => typeof character) => fn(structuredClone(character)));
  createSpy.mockReset();
  rows = [
    { port: SILENT, pid: 1196, command: 'svchost.exe' },
    { port: 445, pid: 4, command: 'System' },
  ];
  worldUp = false;
});
afterEach(async () => {
  await drainScopedWrites();
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

describe('typed chat world truth with the fast LAN pass (261213)', () => {
  it('world closed: the prompt says closed, lan_check_ms is stamped, and the silent listener no longer holds the turn', async () => {
    const watcher = startWatcher();
    try {
      // First turn of the session: the listener is not known yet, so it gets the short grace.
      const first = await typedTurn(watcher);
      expect(first.system).toContain(CLOSED_LINE);
      expect(first.marks.get('lan_check_ms')).toBeGreaterThanOrEqual(90);
      expect(first.marks.get('lan_check_ms')).toBeLessThan(PING_MS - 20);
      await new Promise((r) => setTimeout(r, PING_MS));
      // The watcher's own first poll and that pass both timed out on it: known silent.
      const next = await typedTurn(watcher);
      expect(next.system).toContain(CLOSED_LINE);
      expect(next.system).not.toContain(OPEN_LINE);
      expect(next.marks.has('lan_check_ms')).toBe(true);
      expect(next.marks.get('lan_check_ms')).toBeLessThan(100);
      expect(next.marks.get('lan_check_ms')!).toBeLessThanOrEqual(next.marks.get('prompt_built_ms')!);
      console.log(`[chat lan pass] lan_check_ms first turn ${first.marks.get('lan_check_ms')}ms, next ${next.marks.get('lan_check_ms')}ms`);
    } finally {
      watcher.w.stop();
    }
  });

  it('a world opened to LAN just before the message is in the prompt', async () => {
    const watcher = startWatcher();
    try {
      await typedTurn(watcher); // the silent listener becomes known
      expect(watcher.getLanState().kind).toBe('closed');
      // "Open to LAN" clicked; the 2 s background poll has not seen it yet.
      rows = [...rows, { port: WORLD, pid: 17240, command: 'javaw.exe' }];
      worldUp = true;
      expect(watcher.getLanState().kind).toBe('closed');
      const turn = await typedTurn(watcher);
      expect(turn.system).toContain(OPEN_LINE);
      expect(turn.marks.get('lan_check_ms')).toBeLessThan(100);
    } finally {
      watcher.w.stop();
    }
  });

  it('a world closed just before the message is out of the prompt (fresh closed is not damped)', async () => {
    rows = [...rows, { port: WORLD, pid: 17240, command: 'javaw.exe' }];
    worldUp = true;
    const watcher = startWatcher();
    try {
      expect((await typedTurn(watcher)).system).toContain(OPEN_LINE);
      // While the world answered, the passes never reached the silent row's
      // tier, so it is not known silent: the closing turn waits once, as before.
      worldUp = false;
      rows = rows.filter((r) => r.port !== WORLD);
      const turn = await typedTurn(watcher);
      expect(turn.system).toContain(CLOSED_LINE);
    } finally {
      watcher.w.stop();
    }
  });

  it('no listener at all: closed, stamped, quick', async () => {
    rows = [];
    const watcher = startWatcher();
    try {
      const turn = await typedTurn(watcher);
      expect(turn.system).toContain(CLOSED_LINE);
      expect(turn.marks.get('lan_check_ms')).toBeLessThan(100);
    } finally {
      watcher.w.stop();
    }
  });
});
