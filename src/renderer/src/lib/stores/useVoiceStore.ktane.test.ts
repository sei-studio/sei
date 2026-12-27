/**
 * Calls while a bomb session is on (261227): "YOU" is a real answer in Who's
 * on First, so the junk filter lets it through to her then, and only then.
 *
 * Drives the REAL useVoiceStore.startCall with the audio pieces stubbed, the
 * same way useVoiceStore.personaFlagged.test.ts does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { emptySheet } from '@shared/ktaneSheet';
import type { KtaneState } from '@shared/ktaneIpc';

type DictationOpts = { onMicReady?: () => void; onUtterance: (t: string) => void; shortAnswers?: () => boolean };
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
  createDictation: async (opts: DictationOpts) => {
    h.dictation = opts;
    opts.onMicReady?.();
    return anything();
  },
}));

let chatSend: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  chatSend = vi.fn(async () => ({ replies: [], messages: [] }));
  const sei = new Proxy(
    {
      platform: 'linux',
      chatSend,
      voiceCallSetActive: vi.fn(async () => {}),
      voiceGreet: vi.fn(async () => {}),
      getConfig: vi.fn(async () => ({ ai_backend_kind: 'cloud-proxy' })),
      voiceElevenKeyStatus: vi.fn(async () => ({ present: false })),
      speechPackStatus: vi.fn(async () => ({ packs: {} })),
      track: vi.fn(),
      onChatMessage: () => () => {},
      onVoiceTtsChunk: () => () => {},
      onPersonaBlocked: () => () => {},
    } as Record<string | symbol, unknown>,
    { get: (t, k) => (k in t ? t[k] : vi.fn(async () => undefined)) },
  );
  (globalThis as unknown as { window: unknown }).window = {
    sei,
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  };
});
afterEach(() => vi.useRealTimers());

const session = (characterId: string): KtaneState => ({
  characterId,
  active: true,
  startedAt: 1,
  sheet: emptySheet(),
  modelThinks: true,
  totals: { bombs: 1, defused: 0, exploded: 0, modulesSolved: 0, strikes: 0 },
});

async function liveCall(id = 'x') {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { useKtaneStore } = await import('./useKtaneStore');
  const dial = useVoiceStore.getState().startCall(id);
  await vi.advanceTimersByTimeAsync(8000);
  await dial;
  expect(useVoiceStore.getState().status).toBe('live');
  return { useVoiceStore, useKtaneStore, dictation: h.dictation as DictationOpts };
}

describe('a call while a bomb session is on', () => {
  it('"YOU" becomes a turn during a bomb and stays dropped without one', async () => {
    const { useVoiceStore, useKtaneStore, dictation } = await liveCall();
    dictation.onUtterance('YOU');
    await vi.advanceTimersByTimeAsync(50);
    expect(chatSend).not.toHaveBeenCalled();
    expect(dictation.shortAnswers?.()).toBe(false);

    useKtaneStore.setState({ sessions: { x: session('x') } });
    expect(dictation.shortAnswers?.()).toBe(true);
    dictation.onUtterance('Thank you.');
    await vi.advanceTimersByTimeAsync(50);
    expect(chatSend).not.toHaveBeenCalled();
    dictation.onUtterance('YOU');
    await vi.advanceTimersByTimeAsync(50);
    expect(useVoiceStore.getState().lastHeard).toBe('YOU');
    expect(chatSend).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("a bomb session of someone who is not on this call changes nothing", async () => {
    const { useKtaneStore, dictation } = await liveCall();
    useKtaneStore.setState({ sessions: { other: session('other') } });
    expect(dictation.shortAnswers?.()).toBe(false);
    dictation.onUtterance('you');
    await vi.advanceTimersByTimeAsync(50);
    expect(chatSend).not.toHaveBeenCalled();
  }, 60_000);
});

describe('a group call while a bomb session is on', () => {
  it('nobody reacts over an instruction, unless the line names them', async () => {
    const react = vi.fn(async () => []);
    (window.sei as unknown as Record<string, unknown>).voiceCompanionTurn = react;
    const { useVoiceStore, useKtaneStore } = await liveCall('x');
    const { useDataStore } = await import('./useDataStore');
    const { notifyCompanionText } = await import('../voice/voiceBridge');
    useDataStore.setState({ characters: [{ id: 'x', name: 'Sui' }, { id: 'y', name: 'Marv' }] as never });
    useVoiceStore.getState().addParticipant('y');
    await vi.advanceTimersByTimeAsync(8000);
    expect(useVoiceStore.getState().participants).toEqual(['x', 'y']);
    react.mockClear();

    notifyCompanionText('x', 'Cut the third wire.');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(react).toHaveBeenCalledTimes(1); // no bomb: Marv takes the floor

    react.mockClear();
    useKtaneStore.setState({ sessions: { x: session('x') } });
    notifyCompanionText('x', 'Cut the third wire now.');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(react).not.toHaveBeenCalled();
    notifyCompanionText('x', 'Marv, stop laughing.');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(react).toHaveBeenCalledTimes(1);
  }, 60_000);
});
