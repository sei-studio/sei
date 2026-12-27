/**
 * Speakers that play a second or two late (261227, T847), such as AirPlay. Her
 * last words reach the mic long after her clip has ended for the app, and with
 * the 500 ms of T837 she answered them as if the player had said them. The
 * call now measures the delay and waits for that long.
 *
 * Drives the REAL useVoiceStore.startCall, speakerDelay.ts and
 * playbackReference.ts; the audio pieces are stubbed the way
 * useVoiceStore.quickAnswer.test.ts does it, with the room as loudness only.
 * scripts/echo-bench runs the same thing on audio.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicEchoInfo } from '../voice/echoGate';
import type { PlaybackReference } from '../voice/playbackReference';
import { createRoom, gameSound, speech, steadyNoise, STEP, talking } from '../voice/__fixtures__/callLevels';

type DictationOpts = {
  onMicReady?: () => void;
  onUtterance: (t: string, span?: { t0: number; t1: number }) => void;
  echoCheck?: (info: MicEchoInfo) => boolean | Promise<boolean>;
  onMicLevel?: (t: number, db: number) => void;
  onBargeSuspect: () => void;
  onBargeAbort: (reason: string) => void;
};
type Queue = {
  playhead: (speaking: boolean, characterId: string | null, text?: string) => void;
  audible: (characterId: string, text?: string) => void;
  reference?: PlaybackReference;
};
const h = vi.hoisted(() => ({ dictation: null as unknown, queue: null as unknown }));

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: (playhead: Queue['playhead'], audible: Queue['audible'], _bus: unknown, reference?: PlaybackReference) => {
    h.queue = { playhead, audible, reference };
    return {
      enqueue: () => {},
      enqueueStream: () => ({ push: () => {}, end: () => {}, fail: () => {} }),
      speaking: () => false,
      clear: () => playhead(false, null),
      duck: () => {},
      setOutputMuted: () => {},
      stop: () => {},
    };
  },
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

/** A clip's bytes are its place here; the stub decoder looks its levels up. */
let clips: number[][] = [];
class FakeDecoder {
  async decodeAudioData(b: ArrayBuffer): Promise<{ getChannelData: () => Float32Array }> {
    const pcm = Float32Array.from(clips[new Uint32Array(b)[0]].flatMap((db) => Array<number>(512).fill(10 ** (db / 20))));
    return { getChannelData: () => pcm };
  }
}

let track: ReturnType<typeof vi.fn>;
let setActive: ReturnType<typeof vi.fn>;
let output: string;
let deviceListeners: Set<() => void>;

beforeEach(() => {
  vi.resetModules();
  clips = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  track = vi.fn();
  setActive = vi.fn(async () => undefined);
  output = 'Default - Living Room (AirPlay)';
  deviceListeners = new Set();
  const sei = new Proxy(
    {
      platform: 'linux',
      chatSend: vi.fn(async () => ({ replies: [], messages: [] })),
      getConfig: vi.fn(async () => ({ ai_backend_kind: 'cloud-proxy' })),
      voiceElevenKeyStatus: vi.fn(async () => ({ present: false })),
      speechPackStatus: vi.fn(async () => ({ packs: {} })),
      voiceCallSetActive: setActive,
      track,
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
  vi.stubGlobal('OfflineAudioContext', FakeDecoder);
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    outputLatency = 0.024;
  });
  vi.stubGlobal('navigator', {
    language: 'en-US',
    mediaDevices: {
      enumerateDevices: async () => [{ kind: 'audiooutput', deviceId: 'default', groupId: output, label: output }],
      addEventListener: (_t: string, f: () => void) => void deviceListeners.add(f),
      removeEventListener: (_t: string, f: () => void) => void deviceListeners.delete(f),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ASKS = 'Is it a filled star, a hollow star, or a question mark?';
const CHAT = ['Okay, I am looking at the board now.', 'There are five of them this time around.', 'Tell me what yours says at the top.'];

async function liveCall(delay: number, leak: number | null) {
  const { useVoiceStore } = await import('./useVoiceStore');
  const dial = useVoiceStore.getState().startCall('x');
  await vi.advanceTimersByTimeAsync(8000);
  await dial;
  await vi.advanceTimersByTimeAsync(3000);
  expect(useVoiceStore.getState().status).toBe('live');
  const dictation = h.dictation as DictationOpts;
  const queue = h.queue as Queue;
  const room = createRoom({ delay, leak });
  let el: { paused: boolean; muted: boolean; volume: number; currentTime: number } | null = null;
  let levels: number[] = [];
  let at = 0;
  /** The room for `ms`; levels reach the app four at a time, as frames do. */
  async function run(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= STEP) {
      await vi.advanceTimersByTimeAsync(STEP);
      const now = Date.now();
      if (el && !el.paused && at < levels.length) {
        room.out.set(Math.floor(now / STEP), levels[at]);
        at += 1;
        el.currentTime = (at * STEP) / 1000;
      }
      dictation.onMicLevel?.(now, room.mic(now));
    }
  }
  return {
    dictation,
    room,
    run,
    /** She says one line, start to finish. Returns when it ended. `during`
     *  runs half way through it. */
    async says(text: string, during?: () => Promise<void>): Promise<number> {
      levels = speech(3_008, clips.push([]) * 31 + 7);
      clips[clips.length - 1] = levels;
      at = 0;
      el = { paused: false, muted: false, volume: 1, currentTime: 0 };
      const ref = queue.reference?.(el as unknown as HTMLAudioElement);
      ref?.audio([new Uint32Array([clips.length - 1]).buffer]);
      queue.playhead(true, 'x', text);
      queue.audible('x', text);
      if (during) {
        await run(1_504);
        const playing = el;
        playing.paused = true;
        await during();
        playing.paused = false;
      }
      while (at < levels.length) await run(STEP);
      ref?.stop();
      el = null;
      queue.playhead(false, null);
      return Date.now();
    },
    /** The lines a call opens with, the player silent. */
    async opens(n = 3): Promise<void> {
      for (let i = 0; i < n; i += 1) {
        await this.says(CHAT[i % CHAT.length]);
        await run(2_500);
      }
    },
    /** What the gate says about speech from `from` to `to`: true = her echo. */
    async heard(text: string, from: number, to: number): Promise<boolean> {
      const t0 = from - 406;
      const t1 = to + 640;
      if (Date.now() < t1 + 500) await run(t1 + 500 - Date.now());
      const echo = await dictation.echoCheck!({ text, t0, t1, speechEnd: to, leakDb: 20, envelope: [], purpose: 'utterance' });
      if (!echo) dictation.onUtterance(text, { t0, t1 });
      return echo;
    },
    deviceChanges(name: string, now: { delay: number; leak: number | null }): void {
      output = name;
      room.set(now);
      for (const f of deviceListeners) f();
    },
    lines: () => track.mock.calls.filter((c) => c[0] === 'mic_echo_line').map((c) => c[1]),
    end: () => useVoiceStore.getState().endCall(),
  };
}

describe('speakers that play late', () => {
  it.each([600, 1_000, 1_500, 2_000])('do not make her answer her own last words, %i ms', async (delay) => {
    const c = await liveCall(delay, 14);
    await c.opens();
    const end = await c.says(ASKS);
    expect(await c.heard('or a question mark', end + delay - 900, end + delay + 60)).toBe(true);
    // The player answers after hearing her out, which is that much later too.
    await c.run(1_000);
    const again = await c.says(ASKS);
    expect(await c.heard('the hollow star', again + delay + 250, again + delay + 950)).toBe(false);
    c.end();
  }, 60_000);

  it('are measured across a pause a false barge-in made', async () => {
    const c = await liveCall(1_500, 14);
    for (const line of CHAT) {
      await c.says(line, async () => {
        c.dictation.onBargeSuspect();
        await c.run(704);
        c.dictation.onBargeAbort('no_word');
      });
      await c.run(2_500);
    }
    const end = await c.says(ASKS);
    expect(await c.heard('or a question mark', end + 600, end + 1_560)).toBe(true);
    c.end();
  }, 60_000);
});

describe('a quick answer in her own words is still the player', () => {
  const quick = async (c: Awaited<ReturnType<typeof liveCall>>): Promise<void> => {
    for (const gap of [0, 300, 800, 1_500]) {
      const end = await c.says(ASKS);
      expect(await c.heard('the hollow star', end + gap, end + gap + 700), `${gap} ms`).toBe(false);
      await c.run(1_000);
    }
    c.end();
  };
  it('on headphones', async () => {
    const c = await liveCall(20, null);
    await c.opens();
    await quick(c);
  }, 60_000);

  it('on ordinary speakers', async () => {
    const c = await liveCall(250, 14);
    await c.opens();
    await quick(c);
  }, 60_000);

  it('when the echo canceller leaves next to nothing', async () => {
    const c = await liveCall(150, 46);
    await c.opens();
    await quick(c);
  }, 60_000);

  it('when the player always answers at the same moment, or talks over her', async () => {
    const c = await liveCall(20, null);
    for (let i = 0; i < 6; i += 1) {
      c.room.sounds.push(talking(Date.now() + (i % 2 ? 3_008 + 900 : 1_200), 2_000, 60 + i));
      await c.says(CHAT[i % 3]);
      await c.run(3_500);
    }
    await quick(c);
  }, 60_000);

  it('with a second voice, game sound or noise in the room', async () => {
    for (const sound of [talking(Date.now(), 200_000, 5, -32), gameSound(4), steadyNoise(-40)]) {
      const c = await liveCall(20, null);
      c.room.sounds.push(sound);
      await c.opens();
      await quick(c);
    }
  }, 60_000);

  it('right after switching from AirPlay to headphones', async () => {
    const c = await liveCall(2_000, 14);
    await c.opens();
    c.deviceChanges('Default - AirPods Pro', { delay: 150, leak: null });
    await quick(c);
  }, 60_000);

  it('a few lines after a switch nothing announced', async () => {
    const c = await liveCall(2_000, 14);
    await c.opens();
    c.room.set({ delay: 20, leak: null });
    await c.opens(6);
    await quick(c);
  }, 60_000);
});

describe('what is reported', () => {
  it('the delay on the judged line and on the call, and no words', async () => {
    const c = await liveCall(1_500, 14);
    await c.opens();
    const end = await c.says(ASKS);
    await c.heard('or a question mark', end + 600, end + 1_560);
    c.end();
    expect(c.lines()).toHaveLength(1);
    const [line] = c.lines();
    expect(line).toMatchObject({ verdict: 'dropped', source: 'own', delay_applied: true, output_latency_ms: 24, end_ms: 1_560 });
    expect(Math.abs(line.delay_ms - 1_500)).toBeLessThanOrEqual(100);
    const report = setActive.mock.calls.map((a) => a[0]).find((a) => a.active === false);
    expect(report.speakers).toMatchObject({ delay_ms: line.delay_ms, delay_applied: true, delay_resets: 0, output_latency_ms: 24 });
    expect(report.speakers.delay_matches).toBeGreaterThanOrEqual(2);
    expect(report.speakers.delay_after_ms).toBeGreaterThan(4_000);
  }, 60_000);

  it('no delay on headphones, and what the last call measured is forgotten', async () => {
    const late = await liveCall(1_500, 14);
    await late.opens();
    late.end();
    expect(deviceListeners.size).toBe(0);
    setActive.mockClear();
    const c = await liveCall(20, null);
    await c.opens();
    c.end();
    const report = setActive.mock.calls.map((a) => a[0]).find((a) => a.active === false);
    expect(report.speakers).toMatchObject({ delay_applied: false, delay_matches: 0 });
    expect(report.speakers).not.toHaveProperty('delay_ms');
    expect(report.speakers.delay_checks).toBeGreaterThan(0);
  }, 60_000);
});
