/**
 * 261231 (T877): a call on the player's own ElevenLabs key. When no voice of
 * that account can speak a line, main sends it as one on-device WAV chunk down
 * the same stream; MediaSource cannot play that. Through the real startCall
 * and the real audio queue, with a stubbed Audio / MediaSource.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Push = { streamId: string; chunk?: ArrayBuffer; done?: boolean };
const h = vi.hoisted(() => ({ push: null as null | ((p: Push) => void) }));

/** Any method, any depth: the dictation surface the store pokes. */
function anything(): unknown {
  return new Proxy((): unknown => anything(), {
    get: (_t, k) => (k === 'then' ? undefined : anything()),
    apply: () => anything(),
  });
}
vi.mock('../voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {} }));
vi.mock('../voice/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../voice/dictation')>()),
  createDictation: async (opts: { onMicReady?: () => void }) => {
    opts.onMicReady?.();
    return anything();
  },
}));

const LINE = 'oh hey, you actually called me, what is up?';
const wav = (): ArrayBuffer => new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]).buffer;
const mp3 = (): ArrayBuffer => new Uint8Array([0xff, 0xf3, 1, 2]).buffer;
/** What each element was given to play: a Blob's type, or 'mpeg stream'. */
let played: string[];
let config: Record<string, unknown>;
let keyPresent: boolean;
let bytes: () => ArrayBuffer;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  played = [];
  const urls = new Map<string, string>();
  class FakeMediaSource {
    static isTypeSupported = (): boolean => true;
    readyState = 'closed';
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  class FakeAudio {
    src: string;
    volume = 1;
    paused = true;
    constructor(url?: string) {
      this.src = url ?? '';
    }
    addEventListener(): void {}
    removeEventListener(): void {}
    removeAttribute(): void {}
    load(): void {}
    pause(): void {
      this.paused = true;
    }
    play(): Promise<void> {
      this.paused = false;
      if (urls.has(this.src)) played.push(urls.get(this.src)!);
      return Promise.resolve();
    }
  }
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('MediaSource', FakeMediaSource);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((o: unknown) => {
    const url = `blob:${urls.size}`;
    urls.set(url, o instanceof Blob ? o.type : 'mpeg stream');
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const sei: Record<string | symbol, unknown> = {
    platform: 'linux',
    getConfig: async () => config,
    voiceElevenKeyStatus: async () => ({ present: keyPresent }),
    speechPackStatus: async () => ({ packs: {} }),
    track: () => {},
    onVoiceTtsChunk: (cb: (p: Push) => void) => {
      h.push = cb;
      return () => {};
    },
    voiceTtsStream: async () => {
      setTimeout(() => h.push?.({ streamId: 's', chunk: bytes() }), 50);
      setTimeout(() => h.push?.({ streamId: 's', done: true }), 60);
      return { streamId: 's' };
    },
  };
  vi.stubGlobal('window', {
    sei: new Proxy(sei, {
      get: (t, k) => (k in t ? t[k] : typeof k === 'string' && k.startsWith('on') ? () => () => {} : async () => undefined),
    }),
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function call(): Promise<void> {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { notifyCompanionText } = await import('../voice/voiceBridge');
  const dial = useVoiceStore.getState().startCall('sui');
  await vi.advanceTimersByTimeAsync(900);
  notifyCompanionText('sui', LINE, {});
  await vi.advanceTimersByTimeAsync(5000);
  await dial;
  useVoiceStore.getState().endCall('user_hangup');
}

describe('a streamed line on the player’s own ElevenLabs key', { timeout: 30_000 }, () => {
  it.each([
    ['ElevenLabs engine', { ai_backend_kind: 'local', tts_engine: 'elevenlabs' }],
    ['no engine picked', { ai_backend_kind: 'local' }],
  ])('%s: the on-device WAV plays as a WAV clip', async (_n, cfg) => {
    config = cfg;
    keyPresent = true;
    bytes = wav;
    await call();
    expect(played).toEqual(['audio/wav']);
  });

  it('ElevenLabs’ mp3 still streams', async () => {
    config = { ai_backend_kind: 'local' };
    keyPresent = true;
    bytes = mp3;
    await call();
    expect(played).toEqual(['mpeg stream']);
  });
});
