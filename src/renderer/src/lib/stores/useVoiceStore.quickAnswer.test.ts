/**
 * Quick answers in her own words (261227, T837). She asks "a filled star, a
 * hollow star, or a question mark?", the player says "the hollow star" right
 * away, and the echo gate used to throw it away as her voice off the speakers:
 * it compared the line with everything she had said up to 1.5 s before it.
 *
 * Drives the REAL useVoiceStore.startCall with the audio pieces stubbed, the
 * same way useVoiceStore.personaFlagged.test.ts does. The times are the ones
 * dictation.ts reports. scripts/echo-bench runs the same thing on audio.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MicEchoInfo } from '../voice/echoGate';

type DictationOpts = {
  onMicReady?: () => void;
  onUtterance: (t: string, span?: { t0: number; t1: number; speechEnd?: number }) => void;
  echoCheck?: (info: MicEchoInfo) => boolean | Promise<boolean>;
  onBargeSuspect: () => void;
  onBargeAbort: (reason: string) => void;
  onBargeIn: () => void;
  onSpeechPause?: (speechEnd: number, closed: boolean) => void;
};
type QueueCallbacks = {
  playhead: (speaking: boolean, characterId: string | null, text?: string) => void;
  audible: (characterId: string, text?: string) => void;
};
const h = vi.hoisted(() => ({
  dictation: null as unknown,
  queue: null as unknown,
  capture: null as unknown,
  config: {} as object,
  clips: [] as Array<{ text?: string; onHeard?: (w: { ms: number; behind?: string }) => void }>,
}));

function anything(): unknown {
  const fn = (): unknown => anything();
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
}
vi.mock('../voice/audioQueue', () => ({
  createAudioQueue: (playhead: QueueCallbacks['playhead'], audible: QueueCallbacks['audible']) => {
    h.queue = { playhead, audible };
    return {
      enqueue: () => {},
      enqueueStream: (_id: string, text?: string, _rate?: number, opts?: { onHeard?: (w: { ms: number }) => void }) => {
        h.clips.push({ text, onHeard: opts?.onHeard });
        return { push: () => {}, end: () => {}, fail: () => {} };
      },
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

vi.mock('./useBackseatStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  backseatCapture: () => h.capture,
}));

let track: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  h.capture = null;
  h.clips = [];
  h.config = { ai_backend_kind: 'cloud-proxy' };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  track = vi.fn();
  const sei = new Proxy(
    {
      platform: 'linux',
      chatSend: vi.fn(async () => ({ replies: [], messages: [] })),
      getConfig: vi.fn(async () => h.config),
      voiceElevenKeyStatus: vi.fn(async () => ({ present: false })),
      speechPackStatus: vi.fn(async () => ({ packs: {} })),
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
  vi.stubGlobal('navigator', {
    language: 'en-US',
    mediaDevices: {
      enumerateDevices: async () => [
        { kind: 'audioinput', deviceId: 'default', label: 'Default - Microphone' },
        { kind: 'audiooutput', deviceId: 'default', label: 'Default - Headphones (WH-1000XM4)' },
      ],
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function liveCall(ids = ['x']) {
  const { useVoiceStore } = await import('./useVoiceStore');
  const dial = useVoiceStore.getState().startCall(ids[0]);
  await vi.advanceTimersByTimeAsync(8000);
  await dial;
  for (const id of ids.slice(1)) useVoiceStore.getState().addParticipant(id);
  await vi.advanceTimersByTimeAsync(3000);
  expect(useVoiceStore.getState().status).toBe('live');
  const dictation = h.dictation as DictationOpts;
  const queue = h.queue as QueueCallbacks;
  return {
    dictation,
    /** She starts a line and is still in it. */
    async starts(text: string): Promise<void> {
      queue.playhead(true, 'x', text);
      queue.audible('x', text);
      await vi.advanceTimersByTimeAsync(3_000);
    },
    /** One reply: sentences played back to back. Returns when it ended. */
    async says(lines: Array<string | [who: string, text: string]>): Promise<number> {
      for (const l of lines) {
        const [who, text] = typeof l === 'string' ? ['x', l] : l;
        queue.playhead(true, who, text);
        queue.audible(who, text);
        await vi.advanceTimersByTimeAsync(3_000);
      }
      queue.playhead(false, null);
      return Date.now();
    },
    /** What the gate says about speech from `from` to `to`. */
    async heard(text: string, from: number, to: number, extra: Partial<MicEchoInfo> = {}): Promise<boolean> {
      // As dictation.ts reports it: t1 at the end of the silence run that
      // closes the turn, t0 a margin and two pre-roll frames before the voice.
      const t0 = from - 406;
      const t1 = to + 640;
      if (Date.now() < t1 + 500) await vi.advanceTimersByTimeAsync(t1 + 500 - Date.now());
      const echo = await dictation.echoCheck!({ text, t0, t1, speechEnd: to, envelope: [], purpose: 'utterance', ...extra });
      if (!echo) dictation.onUtterance(text, { t0, t1 });
      return echo;
    },
    events: () => track.mock.calls.filter((c) => c[0] === 'mic_echo_line').map((c) => c[1]),
    end: () => useVoiceStore.getState().endCall(),
  };
}

const ASKS = 'Is it a filled star, a hollow star, or a question mark?';

describe('an answer that repeats her words', () => {
  it('is the player, however soon after her voice it starts', async () => {
    const c = await liveCall();
    for (const gap of [0, 150, 300, 600, 1_000, 1_500]) {
      const end = await c.says([ASKS]);
      expect(await c.heard('the hollow star', end + gap, end + gap + 700), `${gap} ms`).toBe(false);
    }
    c.end();
  }, 60_000);

  it('is the player when it repeats an earlier sentence of the same reply', async () => {
    const c = await liveCall();
    const end = await c.says(['Do you want the red one or the blue one with the door?', 'Take your time.']);
    expect(await c.heard('the blue one with the door', end + 250, end + 1_350)).toBe(false);
    c.end();
  }, 60_000);

  it('is the player in Chinese, where three characters are already three tokens', async () => {
    const c = await liveCall();
    const end = await c.says(['你想要红色的还是蓝色的？']);
    expect(await c.heard('蓝色的', end + 200, end + 850)).toBe(false);
    c.end();
  }, 60_000);

  it('is the player on a group call, whoever of them asked', async () => {
    const c = await liveCall(['x', 'y']);
    const end = await c.says([['x', ASKS], ['y', 'I say it is the hollow one.']]);
    expect(await c.heard('the hollow star', end + 250, end + 950)).toBe(false);
    c.end();
  }, 60_000);

  it('is the player during a share whose sound has her voice in it', async () => {
    const c = await liveCall();
    h.capture = new Proxy(
      {
        echoRefHasOwnAudio: true,
        echoFlush: async () => {},
        echoProbe: () => ({ envelope: [], transcript: `the wind howls ${ASKS}` }),
      } as Record<string | symbol, unknown>,
      { get: (t, k) => (k in t ? t[k] : () => undefined) },
    );
    const end = await c.says([ASKS]);
    expect(await c.heard('the hollow star', end + 250, end + 950)).toBe(false);
    c.end();
  }, 60_000);
});

describe('speech that cuts her off', () => {
  // The first word was misread, so it was not her words and she was cut.
  async function cutMidLine() {
    const c = await liveCall();
    await c.starts(ASKS);
    const duck = Date.now();
    c.dictation.onBargeSuspect();
    await vi.advanceTimersByTimeAsync(1_100);
    c.dictation.onBargeIn();
    return { c, duck };
  }

  // Her own echo can make that cut. Paused mid-word she is still loud, and on
  // a slow speaker or in a noisy room the rest of her sentence ends well past
  // 500 ms after the pause (up to 768 on the bench).
  it('her echo that outlives the duck is not the player', async () => {
    const { c, duck } = await cutMidLine();
    expect(await c.heard('a hollow star', duck - 130, duck + 640)).toBe(true);
    c.end();
  }, 60_000);

  // This one was kept in the first version of the rule. Its times are the same
  // as her echo's above and so are the words, so nothing here can tell them
  // apart; answering her own voice is the worse mistake of the two.
  it('a player who cuts her with three of her words is taken for her too', async () => {
    const { c, duck } = await cutMidLine();
    expect(await c.heard('the hollow star', duck - 130, duck + 700)).toBe(true);
    c.end();
  }, 60_000);

  it('the player is heard when they say more than her words', async () => {
    const { c, duck } = await cutMidLine();
    expect(await c.heard('wait go back to the hollow star please', duck - 130, duck + 1_600)).toBe(false);
    c.end();
  }, 60_000);

  it('the next thing said after the cut is an answer again', async () => {
    const { c, duck } = await cutMidLine();
    expect(await c.heard('a hollow star', duck - 130, duck + 640)).toBe(true);
    expect(await c.heard('the hollow star', duck + 1_400, duck + 2_000)).toBe(false);
    c.end();
    expect(c.events()).toMatchObject([
      { verdict: 'dropped', cut: true, end_ms: 640 },
      { verdict: 'kept', cut: true, start_ms: 994, end_ms: 2_000 },
    ]);
  }, 60_000);

  it('a pause she came back from says nothing about when a later line ended', async () => {
    const c = await liveCall();
    await c.starts(ASKS);
    c.dictation.onBargeSuspect();
    await vi.advanceTimersByTimeAsync(600);
    c.dictation.onBargeAbort('echo');
    const end = await c.says([ASKS]);
    expect(await c.heard('or a question mark', end - 300, end + 240)).toBe(true);
    c.end();
  }, 60_000);
});

describe('her own voice off the speakers', () => {
  it('is still dropped while she talks and in the tail of a slow speaker', async () => {
    const c = await liveCall();
    const end = await c.says([ASKS]);
    expect(await c.heard('a filled star a hollow star', end - 2_600, end - 900)).toBe(true);
    expect(await c.heard('or a question mark', end - 700, end + 60)).toBe(true);
    // A Bluetooth speaker 300 ms late in a live room.
    expect(await c.heard('or a question mark', end - 300, end + 440)).toBe(true);
    c.end();
  }, 60_000);

  it('is still dropped when the line has no end-of-speech time, and as a barge', async () => {
    const c = await liveCall();
    const end = await c.says([ASKS]);
    expect(await c.heard('or a question mark', end + 250, end + 900, { speechEnd: undefined })).toBe(true);
    expect(await c.heard('or a question mark', end + 250, end + 900, { purpose: 'barge' })).toBe(true);
    c.end();
  }, 60_000);
});

describe('mic_echo_line', () => {
  it('counts what was dropped and what was kept, without a word of it', async () => {
    const c = await liveCall();
    let end = await c.says([ASKS]);
    // Her tail, then the player within 5 s.
    expect(await c.heard('or a question mark', end - 300, end + 240, { leakDb: 21.4 })).toBe(true);
    expect(await c.heard('what did you say about it', end + 2_000, end + 3_000)).toBe(false);
    end = await c.says([ASKS]);
    expect(await c.heard('the hollow star', end + 250, end + 950)).toBe(false);
    c.end();
    expect(c.events()).toEqual([
      {
        verdict: 'dropped', source: 'own', output: 'headset', words: 4, overlap_pct: 100, her_playing: false, cut: false,
        start_ms: -706, end_ms: 240, leak_db: 21, delay_applied: false, share: false, said_again: true,
      },
      {
        verdict: 'kept', source: 'own', output: 'headset', words: 3, overlap_pct: 67, her_playing: false, cut: false,
        start_ms: -156, end_ms: 950, delay_applied: false, share: false, said_again: false,
      },
    ]);
  }, 60_000);

  it('says nothing about lines that are not her words', async () => {
    const c = await liveCall();
    const end = await c.says([ASKS]);
    expect(await c.heard('let me think about it', end + 250, end + 1_250)).toBe(false);
    c.end();
    expect(c.events()).toEqual([]);
  }, 60_000);
});

describe("the screen's sound beside the player's words (261228, T843)", () => {
  function share() {
    const capture = {
      playerPaused: vi.fn(),
      sendUserTick: vi.fn(async (..._args: unknown[]) => true),
      echoFlush: vi.fn(async (_through?: number) => {}),
      // Loud and too short to compare: the gate asks for a flush.
      echoProbe: (t0: number, t1: number) => ({
        envelope: Array.from({ length: Math.ceil((t1 - t0) / 32) }, (_, i) => ({ t: t0 + i * 32, db: -20 })),
        transcript: '',
      }),
    };
    h.capture = new Proxy(capture as Record<string | symbol, unknown>, { get: (t, k) => (k in t ? t[k] : () => undefined) });
    return capture;
  }

  it('starts when they stop talking, and the gate and the tick are told where that was', async () => {
    const c = await liveCall();
    const { useBackseatStore } = await import('./useBackseatStore');
    useBackseatStore.setState({ sharingFor: 'x' });
    const cap = share();
    const end = Date.now();
    c.dictation.onSpeechPause!(end, false);
    c.dictation.onSpeechPause!(end, true);
    expect(cap.playerPaused.mock.calls).toEqual([[end, false], [end, true]]);
    expect(await c.heard('look at that', end - 700, end)).toBe(false);
    expect(cap.echoFlush).toHaveBeenCalledWith(end);
    c.dictation.onUtterance('look at that', { t0: end - 1_106, t1: end + 640, speechEnd: end });
    expect(cap.sendUserTick.mock.lastCall?.[1]).toMatchObject({ t1: end + 640, speechEnd: end });
    c.end();
  }, 60_000);

  it("stays out of the way of this window's own Whisper, but not of the other engines", async () => {
    for (const [config, on] of [
      [{ ai_backend_kind: 'cloud-proxy' }, true],
      [{ ai_backend_kind: 'cloud-proxy', stt_local_fallback: true }, false],
      [{ ai_backend_kind: 'local', stt_engine: 'whisper' }, false],
      [{ ai_backend_kind: 'local' }, false],
    ] as const) {
      h.config = config;
      const c = await liveCall();
      const cap = share();
      c.dictation.onSpeechPause!(Date.now(), true);
      expect(cap.playerPaused.mock.calls.length > 0, JSON.stringify(config)).toBe(on);
      c.end();
      await vi.advanceTimersByTimeAsync(2_000);
    }
  }, 60_000);
});

describe('how long her answer waited behind her own voice (261228, T843)', () => {
  it('every voice route reports it on the turn it answers; her own remarks do not', async () => {
    for (const [route, config, text] of [
      ['stream', { ai_backend_kind: 'cloud-proxy' }, 'That one is the hollow star, on the left.'],
      ['clip', { ai_backend_kind: 'cloud-proxy' }, 'The left one.'],
      ['kokoro', { ai_backend_kind: 'local', tts_engine: 'local', local_tts_model: 'kokoro' }, 'The left one.'],
    ] as const) {
      h.config = config;
      const c = await liveCall();
      const queue = h.queue as QueueCallbacks;
      const { notifyCompanionText } = await import('../voice/voiceBridge');
      const at = Date.now();
      c.dictation.onUtterance('which one is it', { t0: at - 1_500, t1: at });
      h.clips = [];
      notifyCompanionText('x', 'Nice shot.', { turn: 'A', ambientCapturedAt: Date.now() });
      notifyCompanionText('x', text, { turn: 'B' });
      const own = h.clips.find((k) => k.text === text)!;
      expect(h.clips.find((k) => k.text === 'Nice shot.')?.onHeard, route).toBeUndefined();
      own.onHeard!({ ms: 1_234, behind: 'comment' });
      queue.audible('x', text);
      const sent = track.mock.calls.filter((k) => k[0] === 'reply_latency').map((k) => k[1]);
      expect(sent.at(-1), route).toMatchObject({ outcome: 'replied', own_voice_wait_ms: 1_234, own_voice_wait_on: 'comment' });
      c.end();
      await vi.advanceTimersByTimeAsync(2_000);
    }
  }, 60_000);
});
