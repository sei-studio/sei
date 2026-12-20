/**
 * 261220 (T730): a backseat failure line is the call's status line until she
 * speaks again; the T727 quota line (no untilSpoken) stays put. Same stubbed
 * audio harness as useVoiceStore.personaFlagged.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  dictations: [] as Array<{ stop: ReturnType<typeof vi.fn> }>,
}));

/** Any method, any depth: the dictation surface the store pokes. */
function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, {
    get: (_t, k) => (k === 'then' ? undefined : anything()),
    apply: () => anything(),
  });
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
  // The mic opens ~300ms into the boot; the returned session owns it.
  createDictation: async (opts: { onMicReady?: () => void }) => {
    await new Promise((r) => setTimeout(r, 300));
    opts.onMicReady?.();
    await new Promise((r) => setTimeout(r, 50));
    const stop = vi.fn();
    h.dictations.push({ stop });
    const rest = anything() as Record<string | symbol, unknown>;
    return new Proxy({ stop }, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : rest[k as string]) });
  },
}));

let callState: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  h.dictations = [];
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
      onVoiceTtsChunk: () => () => {},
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

async function liveCall() {
  const { useVoiceStore } = await import('./useVoiceStore');
  const bridge = await import('../voice/voiceBridge');
  useVoiceStore.setState({ status: 'live', participants: ['x'], introHold: false, callNotice: '' } as never);
  return { useVoiceStore, bridge };
}

const ctx = {} as never;

describe('call notice cleared by her next line (T730)', { timeout: 30_000 }, () => {
  it('an untilSpoken notice goes away when she speaks', async () => {
    const { useVoiceStore, bridge } = await liveCall();
    bridge.notifyCallNotice('x', 'model is slow', { untilSpoken: true });
    expect(useVoiceStore.getState().callNotice).toBe('model is slow');
    bridge.notifyCompanionText('x', 'oh, a creeper', ctx);
    expect(useVoiceStore.getState().callNotice).toBe('');
  });

  it('a plain notice (own key out of quota) stays when she speaks', async () => {
    const { useVoiceStore, bridge } = await liveCall();
    bridge.notifyCallNotice('x', 'quota', undefined);
    bridge.notifyCompanionText('x', 'hello', ctx);
    expect(useVoiceStore.getState().callNotice).toBe('quota');
  });

  it('a newer plain notice is not cleared by an older untilSpoken one', async () => {
    const { useVoiceStore, bridge } = await liveCall();
    bridge.notifyCallNotice('x', 'model is slow', { untilSpoken: true });
    bridge.notifyCallNotice('x', 'quota');
    bridge.notifyCompanionText('x', 'hello', ctx);
    expect(useVoiceStore.getState().callNotice).toBe('quota');
  });
});
