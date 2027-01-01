/**
 * A call without a microphone (270101, T912), through the REAL useVoiceStore,
 * callMic and createDictation: only the browser (getUserMedia, the device
 * list, Web Audio) and the sounds are faked. No microphone at all or one
 * another app holds: the call goes on and the player types.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

const err = (name: string): Error => Object.assign(new Error(''), { name });

/** What getUserMedia does: an error name, or null for a working mic. */
let fails: string | null;
let inputs: string[];
let gum: ReturnType<typeof vi.fn>;
/** Set: getUserMedia waits for it. */
let gate: Promise<void> | null;
let openTracks: number;
let graphFails: boolean;
/** The device's own end (unplugged): no stop() of ours. */
let unplug: () => void;
let cfg: Record<string, unknown>;
/** Local Whisper workers booted; one is ready when the test says so. */
let workers: Array<{ onmessage: ((e: { data: unknown }) => void) | null; terminated: boolean }>;
let playerHere: ((push: { characterId: string }) => void) | null;
const changed = new Set<() => void>();
let setActive: ReturnType<typeof vi.fn>;
let greet: ReturnType<typeof vi.fn>;
let callMicIpc: ReturnType<typeof vi.fn>;
let nudge: ReturnType<typeof vi.fn>;
let track: ReturnType<typeof vi.fn>;
let chatSend: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  fails = 'NotFoundError';
  inputs = [];
  gate = null;
  openTracks = 0;
  graphFails = false;
  unplug = () => {};
  cfg = { ai_backend_kind: 'cloud-proxy' };
  workers = [];
  playerHere = null;
  changed.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  setActive = vi.fn(async () => undefined);
  greet = vi.fn(async () => undefined);
  callMicIpc = vi.fn(async () => undefined);
  nudge = vi.fn(async () => ({ messages: [] }));
  track = vi.fn();
  chatSend = vi.fn(async () => ({ messages: [] }));
  const sei = new Proxy(
    {
      platform: 'win32',
      getConfig: vi.fn(async () => cfg),
      permissionsStatus: vi.fn(async () => 'granted'),
      voiceElevenKeyStatus: vi.fn(async () => ({ present: false })),
      speechPackStatus: vi.fn(async () => ({ packs: {} })),
      voiceCallSetActive: setActive,
      voiceCallMic: callMicIpc,
      voiceGreet: greet,
      voiceIdleNudge: nudge,
      track,
      chatSend,
      onChatMessage: () => () => {},
      onVoiceTtsChunk: () => () => {},
      onVoicePlayerHere: (cb: typeof playerHere) => ((playerHere = cb), () => {}),
      onPersonaBlocked: () => () => {},
    } as Record<string | symbol, unknown>,
    { get: (t, k) => (k in t ? t[k] : vi.fn(async () => undefined)) },
  );
  (globalThis as unknown as { window: unknown }).window = {
    sei,
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  const node = () => ({ connect: () => {}, disconnect: () => {}, gain: { value: 0 }, port: { onmessage: null } });
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    destination = {};
    audioWorklet = {
      addModule: async () => {
        if (graphFails) throw err('AbortError');
      },
    };
    get currentTime(): number { return Date.now() / 1000; }
    createAnalyser() { return { ...node(), fftSize: 0, getFloatTimeDomainData: (b: Float32Array) => b.fill(0.1) }; }
    createMediaStreamSource() { return node(); }
    createGain() { return node(); }
    async close() {}
  });
  vi.stubGlobal('AudioWorkletNode', class { port = { onmessage: null }; connect(): void {} disconnect(): void {} });
  vi.stubGlobal('Worker', class {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    terminated = false;
    constructor() { workers.push(this); }
    postMessage(): void {}
    terminate(): void { this.terminated = true; }
  });
  gum = vi.fn(async () => {
    if (gate) await gate;
    if (fails) throw err(fails);
    openTracks += 1;
    let on = true;
    unplug = () => { if (on) openTracks -= 1; on = false; };
    const t = {
      stop: () => { if (on) openTracks -= 1; on = false; },
      get readyState() { return on ? 'live' : 'ended'; },
      getSettings: () => ({ deviceId: 'dev-a' }),
    };
    return { getTracks: () => [t], getAudioTracks: () => [t] };
  });
  vi.stubGlobal('navigator', {
    language: 'en-US',
    mediaDevices: {
      getUserMedia: gum,
      enumerateDevices: async () => inputs.map((deviceId) => ({ kind: 'audioinput', deviceId, label: '' })),
      addEventListener: (_t: string, f: () => void) => void changed.add(f),
      removeEventListener: (_t: string, f: () => void) => void changed.delete(f),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function dial() {
  const { useVoiceStore } = await import('./useVoiceStore');
  const mic = await import('../voice/callMic');
  const { useUiStore } = await import('./useUiStore');
  const { notifyPlayerText } = await import('../voice/voiceBridge');
  const started = useVoiceStore.getState().startCall('x');
  await vi.advanceTimersByTimeAsync(8000);
  await started;
  return { voice: useVoiceStore, mic, ui: useUiStore, typed: (text: string) => notifyPlayerText('x', text, true) };
}
const events = (name: string) => track.mock.calls.filter((c) => c[0] === name).map((c) => c[1]);
/** A device appears or leaves; Windows announces it more than once. */
async function plug(...ids: string[]): Promise<void> {
  inputs = ids;
  for (const f of [...changed]) { f(); f(); }
  await vi.advanceTimersByTimeAsync(1500);
}
const hangup = () => setActive.mock.calls.map((c) => c[0]).find((a) => a.active === false);

vi.setConfig({ testTimeout: 30_000 });

/** The last thing main was told about the player's mic, per companion. */
const told = (id = 'x') => callMicIpc.mock.calls.map((c) => c[0]).filter((c) => c.characterId === id).at(-1)?.noMic;
const report = () => hangup()?.mic;

describe('no microphone connected', () => {
  it('the call connects, she greets, and the player can type', async () => {
    const { voice, mic } = await dial();
    expect(voice.getState()).toMatchObject({ status: 'live', participants: ['x'], error: null, micBlocked: null });
    expect(greet).toHaveBeenCalledTimes(1);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'not_found', typing: true, notice: true, noSignal: false });
    // She knows it before she says hello.
    expect(callMicIpc.mock.invocationCallOrder[0]).toBeLessThan(greet.mock.invocationCallOrder[0]);
    expect(told()).toBe(true);
  });

  it('is counted as a call without a mic, not as a failed one, with no device names', async () => {
    const { voice, typed } = await dial();
    typed('hello');
    voice.getState().endCall();
    await vi.advanceTimersByTimeAsync(500);
    expect(events('surface_error')).toEqual([]);
    expect(events('call_without_mic')).toEqual([{ surface: 'voice', character_id: 'x', reason: 'not_found' }]);
    expect(report()).toMatchObject({ missing: true, missing_reason: 'not_found', found_later: false, typed: true });
  });

  it('typing answers her, and the line about the mic goes', async () => {
    const { voice, mic, typed } = await dial();
    typed('hello');
    expect(voice.getState().lastHeard).toBe('hello');
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'not_found', typing: true, notice: false });
  });

  it('a typed line that fails says so on the call, not only in the chat', async () => {
    const { voice } = await dial();
    const { useChatStore } = await import('./useChatStore');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chatSend.mockRejectedValueOnce(new Error('Connection error.'));
    void useChatStore.getState().send('x', 'hello', undefined, undefined, { typed: true });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chatSend).toHaveBeenCalledTimes(1);
    expect(voice.getState()).toMatchObject({ status: 'live', lastHeard: 'hello' });
    expect(voice.getState().callNotice).toMatch(/couldn't reply just now/);
  });

  it('nothing asks for the mic again by itself', async () => {
    await dial();
    const calls = gum.mock.calls.length;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(gum.mock.calls.length).toBe(calls);
  });

  it('speakers coming and going do not either', async () => {
    await dial();
    const calls = gum.mock.calls.length;
    for (let i = 0; i < 5; i++) await plug();
    expect(gum.mock.calls.length).toBe(calls);
  });
});

describe('a microphone appears during the call', () => {
  it('is listened to in the same call, once, and closed with it', async () => {
    const { voice, mic } = await dial();
    const calls = gum.mock.calls.length;
    fails = null;
    await plug('dev-a');
    expect(gum.mock.calls.length).toBe(calls + 1);
    expect(openTracks).toBe(1);
    expect(greet).toHaveBeenCalledTimes(1);
    expect(voice.getState()).toMatchObject({ status: 'live', participants: ['x'] });
    // The box stays: a line may be half written.
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, notice: false, typing: true });
    expect(told()).toBe(false);
    voice.getState().endCall();
    await vi.advanceTimersByTimeAsync(500);
    expect(openTracks).toBe(0);
    expect(report()).toMatchObject({ missing: true, found_later: true, opened: true, typed: false });
  });

  it('that will not open leaves the call in typing mode, and a flapping one is not asked for ever', async () => {
    const { voice, mic } = await dial();
    const calls = gum.mock.calls.length;
    fails = 'NotReadableError';
    for (let i = 0; i < 12; i++) await plug('dev-a');
    expect(gum.mock.calls.length - calls).toBeLessThanOrEqual(5);
    expect(voice.getState().status).toBe('live');
    // Now it is there, and somebody else has it.
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'busy', typing: true });
    expect(events('surface_error')).toEqual([]);
  });

  it('while the speech recognition fails: still typing, the mic is let go, and it is reported', async () => {
    const { voice, mic } = await dial();
    fails = null;
    graphFails = true;
    await plug('dev-a');
    expect(openTracks).toBe(0);
    expect(voice.getState().status).toBe('live');
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'speech', typing: true });
    expect(events('surface_error').map((e) => e.error_class)).toEqual(['late_mic_failed']);
    // Another device changes nothing about that; a press may.
    const calls = gum.mock.calls.length;
    await plug('dev-b');
    expect(gum.mock.calls.length).toBe(calls);
    graphFails = false;
    await mic.pickUpCallMic();
    expect(mic.useCallMicStore.getState().missing).toBeNull();
    expect(openTracks).toBe(1);
  });
});

describe('a microphone another app holds', () => {
  it('the call goes on; a press of the mic button tries once', async () => {
    fails = 'NotReadableError';
    inputs = ['dev-a'];
    const { voice, mic, ui } = await dial();
    expect(voice.getState()).toMatchObject({ status: 'live', error: null });
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'busy', typing: true, notice: true });
    expect(greet).toHaveBeenCalledTimes(1);
    mic.closeMicNotice();
    const calls = gum.mock.calls.length;
    await mic.pickUpCallMic();
    expect(gum.mock.calls.length).toBe(calls + 1);
    // The press is answered: the line is back.
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'busy', notice: true });

    fails = null;
    ui.getState().setCallMuted(true);
    await mic.pickUpCallMic();
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, notice: false });
    expect(ui.getState().callMuted).toBe(false);
    expect(openTracks).toBe(1);
  });

  it('presses while one opening is still running do not pile up', async () => {
    fails = 'NotReadableError';
    inputs = ['dev-a'];
    const { mic } = await dial();
    const calls = gum.mock.calls.length;
    let release = (): void => {};
    gate = new Promise((r) => (release = r));
    const first = mic.pickUpCallMic();
    void mic.pickUpCallMic();
    void mic.pickUpCallMic();
    release();
    await first;
    expect(gum.mock.calls.length).toBe(calls + 1);
  });
});

describe('the call ends while a microphone opens', () => {
  it('a late one is let go and nothing comes back', async () => {
    const { voice, mic } = await dial();
    let release = (): void => {};
    gate = new Promise((r) => (release = r));
    fails = null;
    await plug('dev-a');
    voice.getState().endCall();
    release();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(openTracks).toBe(0);
    expect(voice.getState()).toMatchObject({ status: 'idle', participants: [] });
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
  });

  it('hung up while the first opening still waits: no typing mode for a call that is over', async () => {
    let release = (): void => {};
    gate = new Promise((r) => (release = r));
    const { useVoiceStore } = await import('./useVoiceStore');
    const { useCallMicStore } = await import('../voice/callMic');
    const started = useVoiceStore.getState().startCall('x');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(gum).toHaveBeenCalledTimes(1);
    useVoiceStore.getState().endCall();
    release();
    await vi.advanceTimersByTimeAsync(8_000);
    await started;
    expect(useVoiceStore.getState()).toMatchObject({ status: 'idle', participants: [], error: null });
    expect(useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
    expect(events('call_without_mic')).toEqual([]);
  });
});

describe('the call ends while the speech model loads', () => {
  const slowModel = () => { cfg = { ai_backend_kind: 'cloud-proxy', stt_local_fallback: true }; };
  const ready = () => workers.at(-1)!.onmessage?.({ data: { type: 'ready' } });

  it('hung up on the first dial: the microphone is let go at once', async () => {
    slowModel();
    fails = null;
    inputs = ['dev-a'];
    const { useVoiceStore } = await import('./useVoiceStore');
    void useVoiceStore.getState().startCall('x');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(workers).toHaveLength(1);
    expect(openTracks).toBe(1);
    useVoiceStore.getState().endCall();
    expect(openTracks).toBe(0);
    // The model may finish: a next call finds it in the cache.
    expect(workers[0].terminated).toBe(false);
    ready();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(workers[0].terminated).toBe(true);
    expect(useVoiceStore.getState()).toMatchObject({ status: 'idle', error: null });
    expect(events('surface_error')).toEqual([]);
  });

  it('hung up while a late microphone waits for it: let go at once', async () => {
    slowModel();
    const { voice, mic } = await dial();
    fails = null;
    await plug('dev-a');
    expect(openTracks).toBe(1);
    // Meanwhile the button says that something is happening.
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'not_found', opening: true });
    voice.getState().endCall();
    expect(openTracks).toBe(0);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, opening: false });
    ready();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(workers.every((w) => w.terminated)).toBe(true);
    expect(events('surface_error')).toEqual([]);
    expect(voice.getState().status).toBe('idle');
  });

  it('another microphone picked meanwhile: the first one is let go at once', async () => {
    slowModel();
    const { mic } = await dial();
    fails = null;
    await plug('dev-a');
    void mic.applyMicDeviceToCall('dev-b');
    await vi.advanceTimersByTimeAsync(100);
    expect(gum.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(openTracks).toBe(1);
    ready();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(openTracks).toBe(1);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, opening: false });
  });

  it('a call that goes on is listened to once the model is there', async () => {
    slowModel();
    const { mic } = await dial();
    fails = null;
    await plug('dev-a');
    ready();
    await vi.advanceTimersByTimeAsync(500);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, opening: false });
    expect(openTracks).toBe(1);
  });
});

describe('a microphone unplugged in the middle of a call', () => {
  const heardCall = async () => {
    fails = null;
    inputs = ['dev-a'];
    const d = await dial();
    d.mic.callMicNote.line(); // she has heard them
    return d;
  };

  it('for good: the call goes over to typing, and listens again when one returns', async () => {
    const { voice, mic } = await heardCall();
    const calls = gum.mock.calls.length;
    fails = 'NotFoundError';
    unplug();
    await plug();
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: 'not_found', typing: true, notice: true });
    expect(voice.getState()).toMatchObject({ status: 'live', participants: ['x'] });
    expect(told()).toBe(true);
    // No input in the list: nothing was asked for, and nothing is from here.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gum.mock.calls.length).toBe(calls);
    fails = null;
    await plug('dev-b');
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, notice: false });
    expect(told()).toBe(false);
    expect(openTracks).toBe(1);
    voice.getState().endCall();
    await vi.advanceTimersByTimeAsync(500);
    expect(openTracks).toBe(0);
    expect(report()).toMatchObject({ missing: true, lost: true, missing_reason: 'not_found', found_later: true, typed: false });
    expect(events('call_without_mic')).toEqual([]);
  });

  it('with another one there: the call moves to it and says nothing', async () => {
    const { mic } = await heardCall();
    const seen = new Set<unknown>();
    mic.useCallMicStore.subscribe((s) => seen.add(s.missing).add(s.typing).add(s.notice));
    unplug();
    await plug('dev-b');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(openTracks).toBe(1);
    expect([...seen].filter(Boolean)).toEqual([]);
    expect(told()).not.toBe(true);
  });

  it('back within seconds: nothing is shown', async () => {
    const { mic } = await heardCall();
    unplug();
    fails = 'NotFoundError';
    await plug();
    fails = null;
    await plug('dev-a');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(openTracks).toBe(1);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
  });

  it('ended with no word from the device list: opened again once', async () => {
    const { mic } = await heardCall();
    const calls = gum.mock.calls.length;
    unplug();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gum.mock.calls.length).toBe(calls + 1);
    expect(openTracks).toBe(1);
    expect(mic.useCallMicStore.getState().missing).toBeNull();
  });

  it('a mic that works is never reopened by a device change', async () => {
    const { mic } = await heardCall();
    const calls = gum.mock.calls.length;
    for (let i = 0; i < 4; i++) await plug('dev-a', `dev-${i}`);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gum.mock.calls.length).toBe(calls);
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
  });
});

describe('who typed', () => {
  it('a spoken line is not a typed one; a line sent as typed is', async () => {
    fails = null;
    inputs = ['dev-a'];
    const { voice } = await dial();
    const { useChatStore } = await import('./useChatStore');
    // The way the director sends what they said.
    await useChatStore.getState().send('x', 'hello there', undefined, []);
    voice.getState().endCall();
    await vi.advanceTimersByTimeAsync(500);
    expect(report()).toMatchObject({ typed: false });

    setActive.mockClear();
    const again = await dial();
    await useChatStore.getState().send('x', 'hello there', undefined, undefined, { typed: true });
    again.voice.getState().endCall();
    await vi.advanceTimersByTimeAsync(500);
    expect(report()).toMatchObject({ typed: true });
  });
});

describe('a line in the game chat', () => {
  it('counts as being there, on any call', async () => {
    fails = null;
    inputs = ['dev-a'];
    const { voice } = await dial();
    for (let m = 0; m < 14; m++) {
      await vi.advanceTimersByTimeAsync(60_000);
      playerHere?.({ characterId: 'x' });
    }
    expect(voice.getState()).toMatchObject({ status: 'live', inactivityPrompt: false });
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(voice.getState().status).toBe('idle');
  });
});

describe('what stays as it was', () => {
  it('refused access: the call fails with its own card', async () => {
    fails = 'NotAllowedError';
    const { voice, mic } = await dial();
    expect(voice.getState().status).toBe('error');
    expect(voice.getState().micBlocked).not.toBeNull();
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
    expect(events('surface_error').map((e) => e.error_class)).toEqual(['call_setup_failed']);
    expect(events('call_without_mic')).toEqual([]);
  });

  it('a mic that works: no typing mode, and main is never told otherwise', async () => {
    fails = null;
    inputs = ['dev-a'];
    const { voice, mic } = await dial();
    expect(voice.getState().status).toBe('live');
    expect(mic.useCallMicStore.getState()).toMatchObject({ missing: null, typing: false });
    expect(callMicIpc.mock.calls.filter((c) => c[0].noMic)).toEqual([]);
    voice.getState().endCall();
    await vi.advanceTimersByTimeAsync(500);
    expect(report()).toMatchObject({ missing: false, missing_reason: 'none', found_later: false });
  });

  it('the audio graph failing with a mic that opened: an error, as before', async () => {
    fails = null;
    graphFails = true;
    const { voice } = await dial();
    expect(voice.getState().status).toBe('error');
    expect(openTracks).toBe(0);
  });
});

describe('two companions on a call without a mic', () => {
  it('the one who joins is told too', async () => {
    const { voice } = await dial();
    voice.getState().addParticipant('y');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(voice.getState().participants).toEqual(['x', 'y']);
    expect(told('y')).toBe(true);
    fails = null;
    await plug('dev-a');
    expect([told('x'), told('y')]).toEqual([false, false]);
  });
});

describe('the quiet of a player who types', () => {
  const firstNudge = async (keys: boolean): Promise<number> => {
    const { voice, typed } = await dial();
    typed('hm');
    for (let s = 0; s < 120; s++) {
      if (keys && s < 60) voice.getState().noteTyping();
      await vi.advanceTimersByTimeAsync(1_000);
      if (nudge.mock.calls.length) return s;
    }
    return 999;
  };
  it('is given time to write an answer', async () => {
    const s = await firstNudge(false);
    expect(s).toBeGreaterThanOrEqual(18);
    expect(s).toBeLessThan(40);
  });
  it('is no quiet while keys are pressed', async () => {
    const s = await firstNudge(true);
    expect(s).toBeGreaterThanOrEqual(60);
    expect(s).toBeLessThan(110);
  });
});
