/**
 * A line the player TYPES in the chat while a call and a chess game are both
 * on (T887). The bubble showed at once, but main saved the row without
 * ChatMessage.typed, so it counted as a caption of speech and was gone from
 * the chat after the next read from disk (restart) and from the roster
 * preview.
 *
 * The real path end to end: the renderer's chat store, the real `chat:send` /
 * `chat:history` handlers of ipc.ts, the real chess service and the real
 * transcript on disk. Only Electron, the model, the engine and the character
 * are stand-ins.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chatRowHidden, IpcChannel, type ChatMessage } from '../../shared/ipc';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  create: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void h.handlers.set(channel, fn),
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd(), getLocale: () => 'en', on: () => {} },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {},
  dialog: {},
  session: {},
  screen: {},
  nativeImage: {},
  systemPreferences: {},
  powerMonitor: { on: () => {} },
}));
vi.mock('../chat/sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => ({ client: { messages: { create: h.create } }, model: 'test-model' })),
}));
vi.mock('../characterStore', async (orig) => ({
  ...(await orig<object>()),
  getCharacter: vi.fn(async (id: string) => ({ id, name: 'Marv', persona: { source: 'robot', expanded: 'PERSONA' }, metadata: {} })),
  patchCharacter: vi.fn(async () => ({})),
}));
vi.mock('../configStore', async (orig) => ({
  ...(await orig<object>()),
  loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })),
}));
vi.mock('../cloud/personaModeration', async (orig) => ({
  ...(await orig<object>()),
  personaCloudAllowed: vi.fn(async () => true),
}));
vi.mock('../voice/tts', async (orig) => ({ ...(await orig<object>()), prewarmTts: vi.fn(async () => {}) }));
vi.mock('./modelStore', () => ({ ensureModel: vi.fn(async () => '/fake/model.onnx'), modelReady: vi.fn(async () => true) }));
vi.mock('./chessProfile', () => ({
  getOrCreateChessProfile: vi.fn(async () => ({ elo: 900, styleNote: 'testy', source: 'auto' })),
}));
vi.mock('cce-1', () => ({
  CharacterChessEngine: { create: vi.fn(async () => ({ candidateSet: vi.fn(async () => ({ macro: { text: '' }, candidates: [] })), dispose: vi.fn() })) },
}));

import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';
import * as chatStore from '../chat/chatStore';
import { setCallActive } from '../voice/callState';
import { CHESS_TIMING, endChess, initChessService, shutdownChess, startChess } from './chessService';

const CHAR = '77777777-7777-4777-8777-777777777777';

interface Store {
  getState(): {
    messages: Record<string, ChatMessage[]>;
    load: (id: string) => Promise<void>;
    send: (id: string, text: string, replyTo?: undefined, peers?: string[], opts?: { typed?: boolean }) => Promise<unknown>;
    resetForScope: () => void;
  };
}
let dir: string;
let onCall = false;
let store: Store;
let spoken: string[] = [];
let push: (e: { characterId: string; message: ChatMessage }) => void = () => {};

const invoke = async (channel: string, ...args: unknown[]): Promise<unknown> =>
  structuredClone(await h.handlers.get(channel)!({}, ...args));

/** Call state on both sides, as when a call is picked up or ends. */
function call(on: boolean): void {
  onCall = on;
  setCallActive(CHAR, on);
}

/** A restart, as far as the chat goes: the store forgets everything and knows only what main saved. */
async function restart(): Promise<void> {
  store.getState().resetForScope();
  await store.getState().load(CHAR);
}

/** What the chat view shows, as "role: text". */
const shown = (): string[] =>
  (store.getState().messages[CHAR] ?? [])
    .filter((m) => !chatRowHidden(m) && m.role !== 'system')
    .map((m) => `${m.role}: ${m.text}`);

beforeAll(async () => {
  const { registerIpcHandlers } = await import('../ipc');
  registerIpcHandlers({ supervisor: {} } as unknown as Parameters<typeof registerIpcHandlers>[0]);
  (globalThis as unknown as { window: unknown }).window = {
    setTimeout,
    sei: {
      track: vi.fn(),
      getCharacter: async () => null,
      onChatMessage: (fn: typeof push) => {
        push = fn;
        return () => {};
      },
      chatHistory: (id: string) => invoke(IpcChannel.chat.history, id),
      chatOpened: async () => [],
      chatSend: (a: unknown) => invoke(IpcChannel.chat.send, a),
    },
  };
  // Specifiers in variables: the main tsconfig has no renderer aliases.
  const at = '../../renderer/src/lib/';
  const { registerVoiceHooks } = (await import(/* @vite-ignore */ `${at}voice/voiceBridge.ts`)) as { registerVoiceHooks: (hooks: object) => void };
  registerVoiceHooks({
    isCallActive: (id: string) => onCall && id === CHAR,
    onCompanionText: (_id: string, text: string) => void spoken.push(text),
    onTurnFailed: () => false,
    onPlayerText: () => {},
    voicePeersFor: () => [],
  });
  const { useUiStore } = (await import(/* @vite-ignore */ `${at}stores/useUiStore.ts`)) as { useUiStore: { setState: (s: object) => void } };
  useUiStore.setState({ realisticTyping: false });
  store = ((await import(/* @vite-ignore */ `${at}stores/useChatStore.ts`)) as { useChatStore: Store }).useChatStore;
}, 120_000);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chess-typed-'));
  _setUserDataOverride(dir);
  spoken = [];
  h.create.mockReset();
  h.create.mockResolvedValue({ content: [{ type: 'text', text: 'your bishop is lonely' }], usage: {} });
  CHESS_TIMING.idleMinMs = 120_000;
  CHESS_TIMING.idleMaxMs = 120_000;
  initChessService({
    pushState: () => {},
    pushDownload: () => {},
    pushChatMessage: (characterId, message) => push(structuredClone({ characterId, message })),
    isSummoned: () => false,
  });
  await restart();
  // The player has white and has not moved, so she only speaks when spoken to.
  await startChess(CHAR, { playerColor: 'w' });
}, 60_000);

afterEach(async () => {
  call(false);
  await endChess(CHAR);
  await shutdownChess();
  await drainScopedWrites();
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
});

describe('a line typed during a chess game (T887)', () => {
  it('on a call it stays in the chat, once: at once, after the call, after reopening and after a restart', async () => {
    call(true);
    await store.getState().send(CHAR, 'what do you think of my opening', undefined, undefined, { typed: true });
    const only = ['user: what do you think of my opening'];
    expect(shown()).toEqual(only);
    call(false);
    expect(shown()).toEqual(only);
    await store.getState().load(CHAR); // opened again in the same session
    expect(shown()).toEqual(only);
    await restart();
    expect(shown()).toEqual(only);
    expect(await chatStore.readLast(CHAR)).toMatchObject({ role: 'user', text: 'what do you think of my opening' });
  });

  it('on a call her answer is spoken once and kept out of the chat, as in chat', async () => {
    call(true);
    await store.getState().send(CHAR, 'well?', undefined, undefined, { typed: true });
    await vi.waitFor(() => expect(spoken).toEqual(['your bishop is lonely']));
    expect(shown()).toEqual(['user: well?']);
    const rows = (await chatStore.readAll(CHAR)).filter((m) => m.role === 'companion');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ voice: true });
    expect(rows[0].typed).toBeUndefined();
  });

  it('a line spoken on a call stays out of the chat', async () => {
    call(true);
    await store.getState().send(CHAR, 'i am saying this', undefined, []);
    expect(shown()).toEqual([]);
    await restart();
    expect(shown()).toEqual([]);
  });

  it('without a call nothing changes: both lines in the chat, no call marks, nothing spoken', async () => {
    await store.getState().send(CHAR, 'well?', undefined, undefined, { typed: true });
    const both = ['user: well?', 'companion: your bishop is lonely'];
    await vi.waitFor(() => expect(shown()).toEqual(both));
    const row = (await chatStore.readAll(CHAR)).find((m) => m.role === 'user')!;
    expect(row.voice).toBeUndefined();
    expect(row.typed).toBeUndefined();
    await restart();
    expect(shown()).toEqual(both);
    expect(spoken).toEqual([]);
  });
});
