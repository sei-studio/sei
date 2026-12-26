/**
 * The companion's goodbye through the REAL useVoiceStore (261226, T812): the
 * call stays open until the goodbye has played and 3 s of quiet have followed,
 * and a player who goes on talking or typing keeps it. Mic, recognition, audio
 * queue and call sounds are stubbed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  playing: false,
  ended: null as null | ((p: { characterId: string }) => void),
  dictation: null as null | { onSpeechActive?: (active: boolean) => void; onUtterance?: (text: string) => void },
}));

/** Any method, any depth: the audio queue / dictation surface the store pokes. */
function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, {
    get: (_t, k) => (k === 'then' ? undefined : anything()),
    apply: () => anything(),
  });
}

vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: () => new Proxy({}, { get: (_t, k) => (k === 'speaking' ? () => h.playing : anything()) }),
}));
vi.mock('../voice/sentenceTts', () => ({ createSentenceTts: () => anything() }));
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
  createDictation: async (opts: NonNullable<typeof h.dictation> & { onMicReady?: () => void }) => {
    h.dictation = opts;
    opts.onMicReady?.();
    return anything();
  },
}));

const DIAL_WALL = 1_800_000_000_000;

let callState: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: DIAL_WALL, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  h.playing = false;
  callState = vi.fn(async () => {});
  const sei = new Proxy(
    {
      platform: 'linux',
      voiceCallSetActive: callState,
      voiceGreet: vi.fn(async () => {}),
      getConfig: vi.fn(async () => ({ ai_backend_kind: 'cloud-proxy' })),
      voiceElevenKeyStatus: vi.fn(async () => ({ present: false })),
      speechPackStatus: vi.fn(async () => ({ packs: {} })),
      track: vi.fn(),
      onChatMessage: () => () => {},
      onVoiceCallEnded: (cb: typeof h.ended) => {
        h.ended = cb;
        return () => {};
      },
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

afterEach(() => {
  vi.useRealTimers();
});

const ended = (id = 'sui'): Record<string, unknown> | undefined =>
  callState.mock.calls.map((c) => c[0] as Record<string, unknown>).find((a) => a.characterId === id && a.active === false);

async function liveCall() {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { notifyCompanionText } = await import('../voice/voiceBridge');
  const dial = useVoiceStore.getState().startCall('sui');
  await vi.advanceTimersByTimeAsync(500);
  notifyCompanionText('sui', 'hey.', {});
  await vi.advanceTimersByTimeAsync(3000);
  await dial;
  expect(useVoiceStore.getState().status).toBe('live');
  return useVoiceStore;
}

describe('a companion goodbye (T812)', () => {
  it('waits for the goodbye to finish and a quiet moment, then ends the call', async () => {
    await liveCall();
    h.playing = true;
    h.ended?.({ characterId: 'sui' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ended()).toBeUndefined(); // still speaking
    h.playing = false;
    await vi.advanceTimersByTimeAsync(2700);
    expect(ended()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended()).toMatchObject({ reason: 'companion_hangup' });
  });

  it('stays open while the player makes a sound, and for good once they say something', async () => {
    const store = await liveCall();
    h.ended?.({ characterId: 'sui' });
    await vi.advanceTimersByTimeAsync(2500);
    h.dictation?.onSpeechActive?.(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(ended()).toBeUndefined();
    h.dictation?.onSpeechActive?.(false);
    await vi.advanceTimersByTimeAsync(1500);
    h.dictation?.onUtterance?.('oh wait, one more thing');
    await vi.advanceTimersByTimeAsync(8000);
    expect(ended()).toBeUndefined();
    expect(store.getState().status).toBe('live');
  });

  it('a noise that was no words only restarts the quiet', async () => {
    await liveCall();
    h.ended?.({ characterId: 'sui' });
    await vi.advanceTimersByTimeAsync(2000);
    h.dictation?.onSpeechActive?.(true);
    await vi.advanceTimersByTimeAsync(500);
    h.dictation?.onSpeechActive?.(false);
    await vi.advanceTimersByTimeAsync(2500);
    expect(ended()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1200);
    expect(ended()).toMatchObject({ reason: 'companion_hangup' });
  });

  it('a typed line keeps the call too', async () => {
    await liveCall();
    const { notifyPlayerText } = await import('../voice/voiceBridge');
    h.ended?.({ characterId: 'sui' });
    await vi.advanceTimersByTimeAsync(1000);
    notifyPlayerText('sui', 'actually, stay');
    await vi.advanceTimersByTimeAsync(8000);
    expect(ended()).toBeUndefined();
  });

  it('clicking hang up during the goodbye is still the player hanging up', async () => {
    const store = await liveCall();
    h.ended?.({ characterId: 'sui' });
    await vi.advanceTimersByTimeAsync(500);
    store.getState().endCall('user_hangup');
    await vi.advanceTimersByTimeAsync(8000);
    expect(ended()).toMatchObject({ reason: 'user_hangup' });
  });

  it('in a group only the companion that said goodbye leaves', async () => {
    const store = await liveCall();
    store.setState({ participants: ['sui', 'marv'] });
    h.ended?.({ characterId: 'marv' });
    await vi.advanceTimersByTimeAsync(4000);
    expect(ended('marv')).toMatchObject({ reason: 'companion_hangup' });
    expect(ended('sui')).toBeUndefined();
    expect(store.getState().participants).toEqual(['sui']);
  });
});
