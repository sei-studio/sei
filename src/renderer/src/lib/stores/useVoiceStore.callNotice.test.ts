/**
 * 261220 (T730): a failure line is the call's status line until she speaks
 * again (T823: an own-key line too); a plain notice stays put. Same stubbed
 * audio harness as useVoiceStore.personaFlagged.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  dictations: [] as Array<{ stop: ReturnType<typeof vi.fn> }>,
  mic: null as Record<string, (...a: unknown[]) => void> | null,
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
    h.mic = opts as never;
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
  vi.restoreAllMocks();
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

  it('a plain notice stays when she speaks', async () => {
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

describe('a failed greeting while her voice downloads (T864)', { timeout: 30_000 }, () => {
  it.each(['before', 'after'])('main answers %s the greeting fails: the failure shows, then the download', async (order) => {
    const sei = (window as unknown as { sei: Record<string, unknown> }).sei;
    sei.getConfig = vi.fn(async () => ({ ai_backend_kind: 'local', provider: 'ollama' }));
    let answer!: (s: unknown) => void;
    sei.voiceDeviceVoiceEnsure = vi.fn(() => new Promise((r) => (answer = r)));
    const { useVoiceStore } = await import('./useVoiceStore');
    const { notifyCallNotice, notifyCompanionText } = await import('../voice/voiceBridge');
    const dial = useVoiceStore.getState().startCall('x');
    await vi.advanceTimersByTimeAsync(100);
    const steps = [
      () => answer({ state: 'downloading', packId: 'p' }),
      () => notifyCallNotice('x', 'no Ollama', { untilSpoken: true }),
    ];
    for (const step of order === 'before' ? steps : steps.reverse()) {
      step();
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(useVoiceStore.getState().callNotice).toBe('no Ollama');
    await vi.advanceTimersByTimeAsync(15_000);
    await dial;
    expect(useVoiceStore.getState().callNotice).toBe('no Ollama');
    notifyCompanionText('x', 'hey, sorry', {} as never);
    expect(useVoiceStore.getState().callNotice).toMatch(/^\[downloading a free on-device voice/);
    useVoiceStore.getState().endCall('user_hangup');
  });
});

describe('a turn that keeps failing (T823)', { timeout: 30_000 }, () => {
  it('says so once the retries run out, until her next line', async () => {
    const send = vi.fn(async () => {
      throw new Error("Error invoking remote method 'chat:send': Error: fetch failed");
    });
    (window as unknown as { sei: Record<string, unknown> }).sei.chatSend = send;
    const { useVoiceStore } = await import('./useVoiceStore');
    const { notifyCompanionText } = await import('../voice/voiceBridge');
    const dial = useVoiceStore.getState().startCall('x');
    await vi.advanceTimersByTimeAsync(900);
    notifyCompanionText('x', 'oh hey, you called.', {} as never);
    await vi.advanceTimersByTimeAsync(5000);
    await dial;
    h.mic!.onUtterance('what should we build next then', undefined as never);
    await vi.advanceTimersByTimeAsync(4000);
    expect(send).toHaveBeenCalled();
    expect(useVoiceStore.getState()).toMatchObject({ status: 'live', reconnecting: true, callNotice: '' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(send).toHaveBeenCalledTimes(4);
    expect(useVoiceStore.getState()).toMatchObject({ reconnecting: false, callNotice: 'Something went wrong. Try again.' });
    notifyCompanionText('x', 'sorry, back now', {} as never);
    expect(useVoiceStore.getState().callNotice).toBe('');
    useVoiceStore.getState().endCall('user_hangup');
  });

  it('an answer that was empty twice is not asked for again, and the call says so (T815)', async () => {
    const send = vi.fn(async () => {
      throw new Error("Error invoking remote method 'chat:send': Error: EMPTY_AT_LIMIT");
    });
    (window as unknown as { sei: Record<string, unknown> }).sei.chatSend = send;
    const { useVoiceStore } = await import('./useVoiceStore');
    const { notifyCompanionText } = await import('../voice/voiceBridge');
    const dial = useVoiceStore.getState().startCall('x');
    await vi.advanceTimersByTimeAsync(900);
    notifyCompanionText('x', 'oh hey, you called.', {} as never);
    await vi.advanceTimersByTimeAsync(5000);
    await dial;
    h.mic!.onUtterance('what should we build next then', undefined as never);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState()).toMatchObject({ status: 'live', reconnecting: false });
    expect(useVoiceStore.getState().callNotice).toMatch(/couldn't reply just now/);
    useVoiceStore.getState().endCall('user_hangup');
  });

  it.each([
    ['the named reason', "Error invoking remote method 'chat:send': Error: OWN_KEY_FAILED[openai:server_error]: openai API 500: x", /^OpenAI keeps having problems\./],
    ['the plain line', "Error invoking remote method 'chat:send': Error: fetch failed", /^Something went wrong\. Try again\.$/],
  ])('%s goes away when she next speaks by herself', async (_name, message, line) => {
    const sei = (window as unknown as { sei: Record<string, unknown> }).sei;
    sei.chatSend = vi.fn(async () => {
      throw new Error(message);
    });
    // The idle nudge delay is random: take the longest, so it comes after the failure line.
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const nudge = vi.fn(async () => ({ messages: [{ id: 'n1', role: 'companion', text: 'so, that cave', ts: 0, voice: true }] }));
    sei.voiceIdleNudge = nudge;
    const { useVoiceStore } = await import('./useVoiceStore');
    const { notifyCompanionText } = await import('../voice/voiceBridge');
    const dial = useVoiceStore.getState().startCall('x');
    await vi.advanceTimersByTimeAsync(900);
    notifyCompanionText('x', 'oh hey, you called.', {} as never);
    await vi.advanceTimersByTimeAsync(5000);
    await dial;
    h.mic!.onUtterance('what should we build next then', undefined as never);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(useVoiceStore.getState().callNotice).toMatch(line);
    expect(nudge).not.toHaveBeenCalled();
    for (let i = 0; i < 60 && nudge.mock.calls.length === 0; i += 1) await vi.advanceTimersByTimeAsync(5000);
    expect(nudge).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(useVoiceStore.getState().callNotice).toBe('');
    useVoiceStore.getState().endCall('user_hangup');
  });
});

describe('free ElevenLabs plan, another voice speaks (T877)', { timeout: 30_000 }, () => {
  const TEXT = '[speaking with another voice, theirs needs a paid ElevenLabs plan or Sei voices]';
  let push!: (p: unknown) => void;
  let stored: Record<string, string>;
  beforeEach(() => {
    stored = {};
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => stored[k] ?? null,
      setItem: (k: string, v: string) => void (stored[k] = v),
      removeItem: (k: string) => void delete stored[k],
    });
    (window as unknown as { sei: Record<string, unknown> }).sei.onVoiceTtsNotice = (cb: typeof push) => {
      push = cb;
      return () => {};
    };
  });
  afterEach(() => vi.unstubAllGlobals());
  const notice = (noticeId: string, characterId = 'x', reason = 'plan') => ({ kind: 'own-key-stand-in', characterId, reason, noticeId });

  it('is said once per companion and key, also after a restart', async () => {
    const { useVoiceStore } = await liveCall();
    push(notice('a'));
    expect(useVoiceStore.getState().callNotice).toBe(TEXT);
    useVoiceStore.setState({ callNotice: '' });
    push(notice('a'));
    expect(useVoiceStore.getState().callNotice).toBe('');
    vi.resetModules();
    const next = await liveCall();
    push(notice('a'));
    expect(next.useVoiceStore.getState().callNotice).toBe('');
    push(notice('b', 'y')); // another companion, or a new key
    expect(next.useVoiceStore.getState().callNotice).toBe(TEXT);
  });

  it.each([
    ['retired', '[speaking with another voice, ElevenLabs no longer offers theirs]'],
    ['missing', '[speaking with another voice, theirs is not in your ElevenLabs account]'],
  ])('%s: says why, without asking for a paid plan', async (reason, text) => {
    const { useVoiceStore } = await liveCall();
    push(notice('r', 'x', reason));
    expect(useVoiceStore.getState().callNotice).toBe(text);
  });

  it('with no call on screen it is kept for the next one', async () => {
    const { useVoiceStore } = await liveCall();
    useVoiceStore.setState({ participants: [] } as never);
    push(notice('a'));
    useVoiceStore.setState({ participants: ['x'] } as never);
    push(notice('a'));
    expect(useVoiceStore.getState().callNotice).toBe(TEXT);
  });
});
