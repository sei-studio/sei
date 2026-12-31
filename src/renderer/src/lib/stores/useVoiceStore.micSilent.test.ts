/**
 * A call whose mic gives nothing (261228, T853), through the REAL
 * useVoiceStore: the idle nudge that tells her once, what stops it, and the
 * report every companion on the call carries. The audio pieces are stubbed
 * the way useVoiceStore.quickAnswer.test.ts does it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicFrame } from '../voice/micHealth';

type Opts = {
  onMicReady?: () => void;
  onFrame?: (f: MicFrame) => void;
  onSpeechActive?: (on: boolean) => void;
  onUtterance: (t: string) => void;
};
const h = vi.hoisted(() => ({ opts: null as unknown, switched: [] as Array<string | undefined> }));

vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: () => ({
    enqueue: () => {},
    enqueueStream: () => ({ push: () => {}, end: () => {}, fail: () => {} }),
    speaking: () => false,
    clear: () => {},
    hasLines: () => false,
    dropSpeaker: () => {},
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
  createDictation: async (opts: Opts) => {
    h.opts = opts;
    opts.onMicReady?.();
    return {
      setMuted: () => {},
      setHold: () => {},
      armBargeGrace: () => {},
      speechActive: () => false,
      setGateScale: () => {},
      switchMic: async (id?: string) => (h.switched.push(id), { fellBack: false }),
      micTrack: () => ({ deviceId: 'dev-a', ended: false }),
      micLevel: () => ({ rms: 0, openLevel: 0.012 }),
      stop: () => {},
    };
  },
}));

let setActive: ReturnType<typeof vi.fn>;
let nudge: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  h.switched = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  // The idle nudges come at random, growing intervals: always the shortest.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  setActive = vi.fn(async () => undefined);
  nudge = vi.fn(async () => ({ messages: [] }));
  const sei = new Proxy(
    {
      platform: 'linux',
      chatSend: vi.fn(async () => ({ replies: [], messages: [] })),
      getConfig: vi.fn(async () => ({ ai_backend_kind: 'cloud-proxy' })),
      voiceElevenKeyStatus: vi.fn(async () => ({ present: false })),
      speechPackStatus: vi.fn(async () => ({ packs: {} })),
      voiceCallSetActive: setActive,
      voiceIdleNudge: nudge,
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
  };
  const track = { stop: () => {}, readyState: 'live' };
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    get currentTime(): number { return Date.now() / 1000; }
    createAnalyser() { return { getFloatTimeDomainData: (b: Float32Array) => b.fill(0) }; }
    createMediaStreamSource() { return { connect: () => {} }; }
    async close() {}
  });
  vi.stubGlobal('navigator', {
    language: 'en-US',
    mediaDevices: {
      getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }),
      enumerateDevices: async () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function liveCall() {
  const { useVoiceStore } = await import('./useVoiceStore');
  const { useUiStore } = await import('./useUiStore');
  const mic = await import('../voice/callMic');
  const { notifyPlayerText } = await import('../voice/voiceBridge');
  const dial = useVoiceStore.getState().startCall('x');
  await vi.advanceTimersByTimeAsync(8000);
  await dial;
  expect(useVoiceStore.getState().status).toBe('live');
  const opts = h.opts as Opts;
  return {
    voice: useVoiceStore,
    ui: useUiStore,
    mic,
    opts,
    typed: (text: string) => notifyPlayerText('x', text),
    /** `ms` of digital silence from the mic, in one-second frames (a real
     *  frame is 128 ms; ten minutes of those take a minute to step). */
    silent: async (ms: number) => {
      for (let left = ms; left > 0; left -= 1000) {
        await vi.advanceTimersByTimeAsync(1000);
        opts.onFrame?.({ rms: 0, ms: 1000, hold: false, openLevel: 0.012, noiseFloor: 0.001, voicedMs: () => 0 });
      }
    },
    shown: () => mic.useCallMicStore.getState().noSignal,
  };
}
const ends = (): Array<{ characterId: string; mic?: Record<string, unknown> }> =>
  setActive.mock.calls.map((c) => c[0]).filter((a) => !a.active);
const told = (): number => nudge.mock.calls.filter((c) => c[0].micSilent === true).length;

describe('a call whose mic gives nothing', { timeout: 120_000 }, () => {
  it('shows the line, tells her on the next idle nudge, once', async () => {
    const c = await liveCall();
    await c.silent(25_000);
    expect(c.shown()).toBe(true);
    await c.silent(110_000);
    expect(told()).toBe(0); // the line has not stood long enough
    nudge.mockImplementation(async () => ({ messages: [{ role: 'companion', text: 'your mic is quiet', ts: 1 }] }));
    await c.silent(600_000);
    expect(nudge.mock.calls.length).toBeGreaterThan(1);
    expect(told()).toBe(1);
    c.voice.getState().endCall();
    expect(ends()[0].mic).toMatchObject({ hint: 'no_signal', probe: 'silent', told: true, lines_sent: 0 });
    expect(c.shown()).toBe(false);
  });

  it.each([
    ['main skipped it', async () => ({ messages: [] })],
    ['it failed', async () => Promise.reject(new Error('timeout'))],
  ])('a nudge she said nothing in has not told the player: %s', async (_n, answer) => {
    nudge.mockImplementation(answer);
    const c = await liveCall();
    await c.silent(900_000);
    expect(told()).toBeGreaterThan(1);
    c.voice.getState().endCall();
    expect(ends()[0].mic).toMatchObject({ hint: 'no_signal', told: false });
  });

  it('nor has one that the hang-up overtook', async () => {
    nudge.mockImplementation((a: { micSilent?: boolean }) =>
      a.micSilent ? new Promise(() => {}) : Promise.resolve({ messages: [] }));
    const c = await liveCall();
    await c.silent(600_000);
    expect(told()).toBe(1);
    c.voice.getState().endCall();
    expect(ends()[0].mic).toMatchObject({ told: false });
  });

  it('not when the player typed on the call, or pressed Just listening', async () => {
    const typed = await liveCall();
    typed.typed('just listening tonight');
    await typed.silent(600_000);
    expect(typed.shown()).toBe(true);
    expect(nudge.mock.calls.length).toBeGreaterThan(1);
    expect(told()).toBe(0);
    typed.voice.getState().endCall();

    const pressed = await liveCall();
    await pressed.silent(24_000);
    pressed.mic.justListening();
    nudge.mockClear();
    await pressed.silent(600_000);
    expect(nudge).toHaveBeenCalled();
    expect(told()).toBe(0);
    pressed.voice.getState().endCall();
  });

  it('a muted call is not asked, and says how often and how long it was muted', async () => {
    const c = await liveCall();
    c.ui.getState().setCallMuted(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.shown()).toBe(false);
    c.voice.getState().endCall();
    const mic = ends()[0].mic!;
    expect(mic).toMatchObject({ hint: 'none', probe: 'none', in_app_mute: 1, frames: 'none' });
    expect(mic.muted_pct as number).toBeGreaterThan(90);
  });

  it('a player heard late is counted, and their mic is left alone', async () => {
    const c = await liveCall();
    c.opts.onSpeechActive?.(true);
    c.opts.onUtterance('can you hear me now');
    await vi.advanceTimersByTimeAsync(100);
    await c.mic.applyMicDeviceToCall('dev-b');
    expect(h.switched).toEqual([]);
    c.voice.getState().endCall();
    expect(ends()[0].mic).toMatchObject({ segments: 1, transcripts: 1, lines_sent: 1 });
  });

  it('on a group call the one who joins and leaves carries its own part', async () => {
    const c = await liveCall();
    c.opts.onSpeechActive?.(true);
    c.voice.getState().addParticipant('y');
    await c.silent(25_000);
    c.voice.getState().removeParticipant('y');
    c.voice.getState().endCall();
    const [y, x] = ends();
    expect(y).toMatchObject({ characterId: 'y', mic: { segments: 0, frames: 'some', peak: 'zero' } });
    expect(x).toMatchObject({ characterId: 'x', mic: { segments: 1 } });
  });
});
