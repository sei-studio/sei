/**
 * A quiet microphone through the real frame loop (270102, T916): it is turned
 * up by the player's own voice, and by nothing else. Browser pieces are
 * stubbed as in dictation.silence.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDictation, type Dictation } from './dictation';

const FRAME = 2048;
const FRAME_MS = (FRAME / 16_000) * 1000; // 128

let nodes: FakeWorkletNode[] = [];
let clock = 0;
let getUserMedia: ReturnType<typeof vi.fn>;

class FakeAudioContext {
  close = vi.fn(async () => {});
  audioWorklet = { addModule: vi.fn(async () => {}) };
  destination = {};
  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return { connect: () => {}, disconnect: () => {} };
  }
  createGain(): { gain: { value: number }; connect: () => void; disconnect: () => void } {
    return { gain: { value: 0 }, connect: () => {}, disconnect: () => {} };
  }
}

class FakeWorkletNode {
  port = { onmessage: null as ((e: { data: unknown }) => void) | null };
  constructor() {
    nodes.push(this);
  }
  connect(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  nodes = [];
  clock = 0;
  getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: () => {} }] }));
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Deterministic noise in [-1, 1]. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function scaleTo(buf: Float32Array, rms: number): Float32Array {
  let sum = 0;
  for (const v of buf) sum += v * v;
  const k = sum > 0 ? rms / Math.sqrt(sum / buf.length) : 0;
  for (let i = 0; i < buf.length; i += 1) buf[i] *= k;
  return buf;
}

/** Hiss: breath, a fan, rustle. */
function noise(n: number, rms: number, seed = 7): Float32Array {
  const r = lcg(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = r();
  return scaleTo(out, rms);
}

/** A voiced vowel: a 180 Hz fundamental with a few harmonics. */
function vowel(n: number, rms: number, f0 = 180, offset = 0): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = (i + offset) / 16_000;
    let v = 0;
    for (let h = 1; h <= 5; h += 1) v += Math.sin(2 * Math.PI * f0 * h * t) / h;
    out[i] = v;
  }
  return scaleTo(out, rms);
}


const amp = (db: number): number => 10 ** (db / 20);

async function rig(o: { words?: (n: number) => string; saved?: number | null; echo?: boolean; late?: number } = {}) {
  const r = { clips: [] as Float32Array[], heard: [] as string[], opened: 0, saved: [] as number[], share: false };
  const d: Dictation = await createDictation({
    localModel: 'none',
    cloudTranscribe: async (audio) => {
      r.clips.push(audio);
      return o.words ? o.words(r.clips.length) : 'hello there';
    },
    onUtterance: (text) => void r.heard.push(text),
    onStatus: () => {},
    onSpeechActive: (on) => void (r.opened += on ? 1 : 0),
    shareActive: () => r.share,
    ...(o.echo ? { echoCheck: async () => true } : {}),
    speakerDelayMs: () => o.late ?? null,
    micLevels: { read: () => o.saved ?? null, write: (_t, db) => void r.saved.push(Math.round(db)) },
  });
  const node = nodes[nodes.length - 1];
  const feed = (frame: Float32Array): void => {
    clock += FRAME_MS;
    node.port.onmessage?.({ data: frame });
  };
  const room = (n: number, rms = 0.0004): void => {
    for (let i = 0; i < n; i += 1) feed(noise(FRAME, rms, 100 + i));
  };
  /** A line: `n` frames of voice at a level, and the pause after it. */
  const line = async (db: number, n = 8): Promise<void> => {
    for (let i = 0; i < n; i += 1) feed(vowel(FRAME, amp(db), 180, i * FRAME));
    for (let i = 0; i < 24; i += 1) {
      room(1);
      await vi.advanceTimersByTimeAsync(FRAME_MS);
    }
  };
  return { r, d, feed, room, line };
}

describe('a quiet microphone', () => {
  it('a voice under the level is heard from its second line on, with its beginning', async () => {
    const { r, d, room, line } = await rig();
    room(60);
    await line(-44);
    expect(r.opened).toBe(0);
    await line(-44);
    expect(r.heard).toEqual(['hello there']);
    // All eight frames of the line are in the clip, and it is loud enough.
    expect(r.clips[0].length).toBeGreaterThanOrEqual(8 * FRAME);
    await line(-44);
    await line(-44);
    expect(r.heard).toHaveLength(3);
    expect(d.micGain()).toMatchObject({ gain: 14 });
    expect(r.saved.at(-1)).toBe(-44);
  });

  it('a player who always answers at once is heard too', async () => {
    const { r, d, room, line } = await rig();
    room(60);
    for (let i = 0; i < 6; i += 1) {
      d.setHold(true);
      room(12);
      d.setHold(false);
      room(2);
      await line(-44, 10);
    }
    expect(r.heard).toHaveLength(5);
    expect(d.micGain().gain).toBe(14);
    expect(r.saved.at(-1)).toBe(-44);
  });

  it('one that was learned before is heard from the first line', async () => {
    const { r, d, room, line } = await rig({ saved: -44 });
    expect(d.micGain().gain).toBe(14);
    room(60);
    await line(-44);
    expect(r.heard).toHaveLength(1);
  });

  it('an ordinary and a loud one reach recognition bit for bit as before', async () => {
    for (const db of [-26, -10]) {
      const { r, d, room, line } = await rig();
      room(60);
      for (let i = 0; i < 4; i += 1) await line(db);
      expect(r.heard).toHaveLength(4);
      expect(d.micGain().gain).toBe(0);
      const said = vowel(FRAME, amp(db));
      expect(Array.from(r.clips[3].subarray(2 * FRAME, 2 * FRAME + 64))).toEqual(Array.from(said.subarray(0, 64)));
    }
  });

  it('follows the slider when it is moved on the call', async () => {
    const { d, room } = await rig({ saved: -44 });
    d.setGateScale(0.5);
    room(1);
    expect(d.micGain().gain).toBe(8);
    d.setGateScale(1);
    expect(d.micGain().gain).toBe(14);
  });

  it('never leaves the range when a turned-up one is shouted into', async () => {
    const { r, d, room, line } = await rig({ saved: -46 });
    room(60);
    await line(-8);
    expect(Math.max(...r.clips[0].map(Math.abs))).toBeLessThanOrEqual(1);
    await line(-8);
    await line(-8);
    expect(d.micGain().gain).toBe(0);
  });
});

describe('what must not turn it up', () => {
  it('a fan, a hiss: no voice in it', async () => {
    const { r, d, room } = await rig();
    room(60);
    for (let i = 0; i < 6; i += 1) {
      room(8, amp(-44));
      room(8);
    }
    expect(r.opened).toBe(0);
    expect(d.micGain().gain).toBe(0);
  });

  it('a voice with no words behind it: taken back after two clips', async () => {
    const { r, d, room, line } = await rig({ words: () => '' });
    room(60);
    await line(-44);
    await line(-44);
    expect(d.micGain().gain).toBe(14);
    await line(-44);
    room(1);
    expect(d.micGain().gain).toBe(0);
    expect(r.saved).toEqual([]);
  });

  it('her own line, and the room right after it', async () => {
    const { r, d, room, line } = await rig();
    room(60);
    for (let i = 0; i < 4; i += 1) {
      d.setHold(true);
      await line(-44);
      d.setHold(false);
      await line(-44, 6);
    }
    expect(r.opened).toBe(0);
    expect(d.micGain().gain).toBe(0);
  });

  it('her voice from late speakers: the guess is taken back', async () => {
    const { r, d, room, line } = await rig({ echo: true });
    room(60);
    for (let i = 0; i < 12; i += 1) {
      d.setHold(true);
      room(12);
      d.setHold(false);
      await line(-44, 14);
    }
    expect(r.opened).toBeGreaterThan(0);
    expect(r.opened).toBe(1);
    expect(r.heard).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(d.micGain()).toEqual({ level: null, gain: 0 });
  });

  it('her voice from speakers known to be late: not even a guess', async () => {
    const { r, d, room, line } = await rig({ late: 2_400 });
    room(60);
    for (let i = 0; i < 6; i += 1) {
      d.setHold(true);
      room(12);
      d.setHold(false);
      await line(-44, 20);
    }
    expect(r.opened).toBe(0);
    expect(d.micGain().gain).toBe(0);
  });

  it('a line judged to be her echo', async () => {
    const { r, d, room, line } = await rig({ echo: true });
    room(60);
    for (let i = 0; i < 5; i += 1) await line(-36);
    expect(r.heard).toEqual([]);
    expect(d.micGain()).toEqual({ level: null, gain: 0 });
  });

  it('the sound of a shared screen', async () => {
    const { r, d, room, line } = await rig();
    r.share = true;
    room(60);
    for (let i = 0; i < 4; i += 1) await line(-44);
    expect(r.opened).toBe(0);
    for (let i = 0; i < 4; i += 1) await line(-36);
    expect(d.micGain().gain).toBe(0);
  });

  it('a television, once the player was heard on this microphone', async () => {
    const { r, d, room, line } = await rig({ saved: -25 });
    room(60);
    for (let i = 0; i < 6; i += 1) await line(-44);
    expect(r.opened).toBe(0);
    expect(d.micGain().gain).toBe(0);
  });
});
