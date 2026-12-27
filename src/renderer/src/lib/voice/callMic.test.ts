/**
 * The live call's mic (261228, T853): the line comes up once, survives a
 * change of view, and the call moves to another input only while it has not
 * heard the player. The dictation is a stub; the raw listen is the real
 * micRawProbe over a stubbed browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type M = typeof import('./callMic');
let m: M;
let raw: number | 'refuse' | 'dead';
let asked: MediaStreamConstraints[];
let changed: Set<() => void>;
let ended: boolean;
let switched: Array<string | undefined>;
let missing: boolean;
let refuse: boolean;
const onFallback = vi.fn<() => void>();
let saved: Record<string, unknown>;

const dictation = {
  micTrack: () => ({ deviceId: 'dev-a', ended }),
  switchMic: async (id: string | undefined) => {
    if (refuse) throw new DOMException('busy', 'NotReadableError');
    switched.push(id);
    ended = false;
    return { fellBack: missing };
  },
};

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  raw = 0;
  asked = [];
  changed = new Set();
  ended = false;
  switched = [];
  missing = false;
  refuse = false;
  saved = {};
  onFallback.mockReset();
  vi.stubGlobal('window', {
    sei: {
      track: vi.fn(),
      getConfig: async () => ({ kept: 1 }),
      saveConfig: async (c: Record<string, unknown>) => void (saved = c),
    },
  });
  vi.stubGlobal('AudioContext', class {
    get currentTime(): number { return raw === 'dead' ? 0 : Date.now() / 1000; }
    createAnalyser() {
      return { fftSize: 0, getFloatTimeDomainData: (b: Float32Array) => b.fill(typeof raw === 'number' ? raw : 0) };
    }
    createMediaStreamSource() { return { connect: () => {} }; }
    async close() {}
  });
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async (c: MediaStreamConstraints) => {
        asked.push(c);
        if (raw === 'refuse') throw new DOMException('busy', 'NotReadableError');
        const track = { stop: () => {}, readyState: 'live' };
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
      addEventListener: (_t: string, f: () => void) => void changed.add(f),
      removeEventListener: (_t: string, f: () => void) => void changed.delete(f),
    },
  });
  m = await import('./callMic');
});
afterEach(() => {
  m.endCallMic();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const shown = (): boolean => m.useCallMicStore.getState().noSignal;
const frame = (rms: number): void =>
  m.callMicFrame({ rms, ms: 128, hold: false, openLevel: 0.012, noiseFloor: 0.001, voicedMs: () => 0 });
async function run(ms: number, rms: number | null): Promise<void> {
  for (let left = ms; left > 0; left -= 128) {
    await vi.advanceTimersByTimeAsync(128);
    if (rms !== null) frame(rms);
  }
}
function call(deviceId?: string): void {
  m.beginCallMic({ dictation: () => dictation as never, shareActive: () => false, onFallback, deviceId, muted: false });
  m.callMicLive();
  m.callMicNote.join('x');
}
const plug = async (): Promise<void> => {
  for (const f of changed) { f(); f(); } // one change, announced twice
  await vi.advanceTimersByTimeAsync(900);
};
const report = () => m.callMicFor('x', true).mic!;

describe('the line', () => {
  it('comes up after a raw listen on the same device with every step off', async () => {
    call();
    await run(21_500, 0);
    expect(shown()).toBe(false); // still listening
    expect(asked).toEqual([{ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, deviceId: { exact: 'dev-a' } } }]);
    await run(2_500, 0);
    expect(shown()).toBe(true);
  });

  it.each([
    ['the raw device has room noise', 0.00003, 'signal'],
    ['the listen is refused', 'refuse', 'failed'],
    ['the listen never ran', 'dead', 'failed'],
  ] as const)('not when %s', async (_n, r, probe) => {
    raw = r;
    call();
    await run(200_000, 0);
    expect(shown()).toBe(false);
    expect(asked).toHaveLength(1);
    expect(report()).toMatchObject({ hint: 'none', probe });
  });

  it('is not asked again after Just listening, and is gone with the call', async () => {
    call();
    await run(24_000, 0);
    m.justListening();
    await run(300_000, 0);
    expect(shown()).toBe(false);
    expect(asked).toHaveLength(1);
    expect(report()).toMatchObject({ hint: 'no_signal', hint_action: 'just_listening' });
    m.endCallMic();
    expect(changed.size).toBe(0);
    await run(60_000, null);
    expect(asked).toHaveLength(1);
  });
});

describe('another input', () => {
  it('a pick is saved and moves the call when it has heard nothing', async () => {
    call();
    await run(24_000, 0);
    m.checkCallMic(true);
    expect(m.takeMicSilentNote('x')).toEqual({ micSilent: true });
    await m.pickCallMic('dev-b');
    expect(switched).toEqual(['dev-b']);
    expect(saved).toEqual({ kept: 1, mic_device_id: 'dev-b' });
    expect(m.useCallMicStore.getState()).toMatchObject({ noSignal: false, checking: true });
    await run(1_000, 0.02);
    m.callMicNote.line();
    expect(report()).toMatchObject({ hint: 'no_signal', hint_action: 'device_picked', heard_after_hint: true, device: 'picked', reopened: 1, told: true });
  });

  it('a call that has heard the player keeps its mic; the pick is only saved', async () => {
    call();
    m.callMicNote.speech();
    m.callMicNote.line();
    await m.pickCallMic('dev-b');
    expect(switched).toEqual([]);
    expect(saved).toMatchObject({ mic_device_id: 'dev-b' });
    ended = true;
    await plug();
    expect(switched).toEqual([]);
  });

  it('a device that will not open says so and changes nothing', async () => {
    call();
    await run(24_000, 0);
    m.checkCallMic(true);
    refuse = true;
    await m.pickCallMic('dev-b');
    expect(m.useCallMicStore.getState()).toMatchObject({ failed: true, noSignal: true });
  });

  it('unplugged and back before anything was heard: the default, then the picked one again', async () => {
    call('dev-a');
    await run(3_000, 0.0006);
    ended = true;
    missing = true;
    await plug();
    expect(switched).toEqual(['dev-a']); // openMicStream falls back by itself
    expect(onFallback).toHaveBeenCalledTimes(1);
    missing = false;
    await run(6_000, 0); // the default gives nothing
    await plug();
    expect(switched).toEqual(['dev-a', 'dev-a']);
    await run(1_000, 0.0006);
    expect(shown()).toBe(false);
    expect(report()).toMatchObject({ device: 'picked', reopened: 2 });
  });

  it('a change that has nothing to do with a working mic is ignored', async () => {
    call();
    await run(3_000, 0.0006);
    await plug();
    expect(switched).toEqual([]);
  });

  it('a device that flaps is not reopened for ever', async () => {
    call();
    for (let i = 0; i < 12; i += 1) {
      ended = true;
      await plug();
    }
    expect(switched).toHaveLength(5);
  });

  it('a listen on the old device says nothing about the new one', async () => {
    call();
    await run(21_500, 0); // the raw listen has started
    await m.applyMicDeviceToCall('dev-b');
    await run(3_000, 0);
    expect(shown()).toBe(false);
  });
});
