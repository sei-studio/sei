/**
 * Who gets a turn on a group call when the player speaks (T871). A companion
 * who was not the one called by name used to be asked at the same moment, and
 * said out loud that the line was not for her.
 *
 * Drives the REAL useVoiceStore with the audio pieces stubbed, the way
 * useVoiceStore.quickAnswer.test.ts does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, SpokenLineContext } from '@shared/ipc';

const h = vi.hoisted(() => ({ dictation: null as unknown }));

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: () => ({
    enqueue: () => {},
    enqueueStream: () => ({ push: () => {}, end: () => {}, fail: () => {} }),
    speaking: () => false,
    clear: () => {},
    duck: () => {},
    setOutputMuted: () => {},
    stop: () => {},
  }),
}));
vi.mock('../voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../voice/pitchBus', () => ({ warm: () => {} }));
vi.mock('../voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {} }));
vi.mock('../voice/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../voice/dictation')>()),
  createDictation: async (opts: { onMicReady?: () => void }) => {
    h.dictation = opts;
    opts.onMicReady?.();
    return anything();
  },
}));

let push: (p: { characterId: string; message: ChatMessage; speech: SpokenLineContext }) => void;
let chatSend: ReturnType<typeof vi.fn>;
let observe: ReturnType<typeof vi.fn>;
let react: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  // She answers with one line, over the push, as main streams it.
  chatSend = vi.fn(async (a: { characterId: string }) => {
    push({ characterId: a.characterId, message: { id: a.characterId, role: 'companion', text: `line of ${a.characterId}`, ts: 1, voice: true }, speech: {} });
    return { replies: [], streamed: true };
  });
  observe = vi.fn(async () => undefined);
  react = vi.fn(async () => []);
  const sei = new Proxy(
    {
      platform: 'linux',
      chatSend,
      voiceObserve: observe,
      // A turn refetches its companion; without this she loses her name.
      getCharacter: async (id: string) => ({ id, name: id[0].toUpperCase() + id.slice(1) }),
      voiceCompanionTurn: react,
      getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
      voiceElevenKeyStatus: async () => ({ present: false }),
      speechPackStatus: async () => ({ packs: {} }),
      onChatMessage: (cb: typeof push) => ((push = cb), () => {}),
      onVoiceTtsChunk: () => () => {},
      onPersonaBlocked: () => () => {},
    } as Record<string | symbol, unknown>,
    { get: (t, k) => (k in t ? t[k] : async () => undefined) },
  );
  (globalThis as unknown as { window: unknown }).window = {
    sei,
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  };
  vi.stubGlobal('navigator', { language: 'en-US', mediaDevices: { enumerateDevices: async () => [] } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A live call with these companions; `inGame` ones have a running game session. */
async function call(names: string[], inGame: string[] = []): Promise<(line: string) => Promise<void>> {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { useDataStore } = await import('./useDataStore');
  useDataStore.setState({
    characters: names.map((n) => ({ id: n.toLowerCase(), name: n })) as never,
    summons: Object.fromEntries(inGame.map((n) => [n.toLowerCase(), { kind: 'online' }])) as never,
  });
  const dial = useVoiceStore.getState().startCall(names[0].toLowerCase());
  await vi.advanceTimersByTimeAsync(8_000);
  await dial;
  for (const n of names.slice(1)) useVoiceStore.getState().addParticipant(n.toLowerCase());
  await vi.advanceTimersByTimeAsync(3_000);
  expect(useVoiceStore.getState().status).toBe('live');
  chatSend.mockClear();
  observe.mockClear();
  return async (line) => {
    (h.dictation as { onUtterance: (t: string) => void }).onUtterance(line);
    await vi.advanceTimersByTimeAsync(100);
  };
}
const asked = (): string[] => chatSend.mock.calls.map((c) => c[0].characterId as string);
const heardFromPlayer = (): string[] => observe.mock.calls.filter((c) => c[0].from === 'player').map((c) => c[0].characterId as string);

describe('a player line on a group call', { timeout: 120_000 }, () => {
  it('that calls one companion by name is hers; the other hears it, then may react to the answer', async () => {
    const say = await call(['Sui', 'Marv']);
    await say('Marv, go to the bridge');
    expect(asked()).toEqual(['marv']);
    expect(chatSend.mock.calls[0][0]).toMatchObject({ called: true, voicePeers: ['Sui'] });
    expect(heardFromPlayer()).toEqual(['sui']);
    expect(react).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(react).toHaveBeenCalledTimes(1);
    expect(react.mock.calls[0][0]).toMatchObject({ characterId: 'sui', speakerName: 'Marv', text: 'line of marv' });
  });

  it('that calls nobody goes to everyone', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    for (const line of ['What do you all want to do?', 'Did you ask Marv about it?', 'My bar, go to the bridge']) {
      chatSend.mockClear();
      observe.mockClear();
      await say(line);
      expect(asked().sort(), line).toEqual(['lyra', 'marv', 'sui']);
      expect(chatSend.mock.calls.some((c) => 'called' in c[0]), line).toBe(false);
      expect(heardFromPlayer(), line).toEqual([]);
    }
  });

  it('that calls two of three asks those two', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra']);
    await say('Marv, Sui, come here');
    expect(asked().sort()).toEqual(['marv', 'sui']);
    expect(heardFromPlayer()).toEqual(['lyra']);
  });

  it('still reaches a companion in a game, whoever it calls', async () => {
    const say = await call(['Sui', 'Marv', 'Lyra'], ['Sui']);
    await say('Marv, how was your day?');
    expect(asked().sort()).toEqual(['marv', 'sui']);
    expect(chatSend.mock.calls.filter((c) => 'called' in c[0]).map((c) => c[0].characterId)).toEqual(['marv']);
    expect(heardFromPlayer()).toEqual(['lyra']);
  });
});
