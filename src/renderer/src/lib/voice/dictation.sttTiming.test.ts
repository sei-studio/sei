/**
 * 261218 (T715): the end-of-speech split, end to end through the real VAD
 * frame loop, the arbiter and the echo-gated delivery. Browser pieces are
 * stubbed as in dictation.silence.test.ts (cloud-only mode, a synthetic
 * vowel for the voice); Date.now and performance.now follow one hand-moved
 * clock, and the stubbed STT and echo gate answer when the test says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDictation } from './dictation';
import type { MicEchoInfo } from './echoGate';
import type { CloudPass } from './sttArbiter';
import { SPEECH_SUM_KEYS, speechPhasesOf, type SpeechTiming } from './sttTiming';

const FRAME = 2048;
const FRAME_MS = (FRAME / 16_000) * 1000; // 128
const WALL = 1_700_000_000_000;

let nodes: FakeWorkletNode[] = [];
let clock = 0;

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
  nodes = [];
  clock = 0;
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: () => {} }] })) },
  });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(Date, 'now').mockImplementation(() => WALL + Math.round(clock));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

function noise(n: number, rms: number, seed: number): Float32Array {
  const r = lcg(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = r();
  return scaleTo(out, rms);
}

function vowel(n: number, rms: number, offset: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = (i + offset) / 16_000;
    let v = 0;
    for (let h = 1; h <= 5; h += 1) v += Math.sin(2 * Math.PI * 180 * h * t) / h;
    out[i] = v;
  }
  return scaleTo(out, rms);
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

type Span = { t0: number; t1: number; speechEnd?: number; timing?: SpeechTiming };

async function rig(): Promise<{
  feed: (frame: Float32Array) => void;
  quiet: (n: number) => void;
  talk: (frames: number) => void;
  answerStt: (pass: CloudPass) => void;
  answerGate: (echo: boolean) => void;
  passes: number;
  pending: () => boolean;
  heard: Array<{ text: string; span?: Span }>;
  asked: MicEchoInfo[];
}> {
  const sttWaiters: Array<(p: CloudPass) => void> = [];
  const gateWaiters: Array<(echo: boolean) => void> = [];
  const r = { passes: 0, heard: [], asked: [] } as unknown as Awaited<ReturnType<typeof rig>>;
  const d = await createDictation({
    localModel: 'none',
    cloudTranscribe: () => {
      r.passes += 1;
      return new Promise<CloudPass>((resolve) => sttWaiters.push(resolve));
    },
    echoCheck: (info) => {
      r.asked.push(info);
      return new Promise<boolean>((resolve) => gateWaiters.push(resolve));
    },
    onUtterance: (text, span) => {
      r.heard.push({ text, span });
    },
    onStatus: () => {},
  });
  const node = nodes[nodes.length - 1];
  r.feed = (frame) => {
    clock += FRAME_MS;
    node.port.onmessage?.({ data: frame });
  };
  r.quiet = (n) => {
    for (let i = 0; i < n; i += 1) r.feed(noise(FRAME, 0.002, 100 + i));
  };
  r.talk = (frames) => {
    for (let i = 0; i < frames; i += 1) r.feed(vowel(FRAME, 0.05, i * FRAME));
  };
  r.pending = () => d.wordsPending();
  r.answerStt = (pass) => sttWaiters.shift()?.(pass);
  r.answerGate = (echo) => gateWaiters.shift()?.(echo);
  return r;
}

const TIMING = { route: 'proxy' as const, encodeMs: 1, setupMs: 4, upstreamMs: 690, bytes: 0 };

describe('end-of-speech split through dictation (261218)', () => {
  it('STT slower than the silence wait: endpoint, then the STT wait, then the gate', async () => {
    const r = await rig();
    r.quiet(30); // the noise floor settles
    r.talk(10); // ~1.3 s of voice
    r.quiet(2); // 256 ms of silence: the eager pass goes out
    expect(r.passes).toBe(1);
    r.quiet(3); // 640 ms: the endpoint, pass still out
    expect(r.heard).toEqual([]);
    clock += 300; // the cloud pass answers 300 ms after the endpoint
    r.answerStt({ text: 'where is the iron', timing: { ...TIMING, bytes: 52_524 } });
    await settle();
    clock += 25; // the echo gate takes 25 ms
    r.answerGate(false);
    await settle();
    expect(r.heard).toHaveLength(1);
    const span = r.heard[0].span!;
    expect(span.timing).toBeDefined();
    expect(span.speechEnd).toBe(span.timing!.speechEnd);
    const dispatchAt = Date.now() + 3; // the store's bookkeeping
    const { phases, counts, provider } = speechPhasesOf(span.timing, dispatchAt);
    const total = dispatchAt - span.speechEnd!;
    const sum = SPEECH_SUM_KEYS.reduce((n, k) => n + (phases[k] ?? 0), 0);
    expect(sum).toBe(total);
    // 600 ms END_SILENCE_MS lands on the 5th 128 ms frame.
    expect(phases.endpoint_wait_ms).toBe(640);
    expect(phases.stt_wait_ms).toBe(300);
    expect(phases.continue_hold_ms).toBe(0);
    expect(phases.echo_gate_ms).toBe(25);
    expect(phases.filler_hold_ms).toBe(3);
    expect(phases.stt_eager_lead_ms).toBe(384); // sent at 256 ms of silence
    expect(phases.stt_request_ms).toBe(684);
    expect(phases.stt_cloud_upstream_ms).toBe(690);
    expect(phases.stt_audio_ms).toBeGreaterThan(1_000);
    expect(counts.stt_upload_bytes).toBe(52_524);
    expect(provider).toBe('cloud_proxy');
  });

  it('STT faster than the silence wait: the early close is the endpoint', async () => {
    const r = await rig();
    r.quiet(30);
    r.talk(6);
    r.quiet(2); // eager pass out at 256 ms
    clock += 100;
    r.answerStt({ text: 'hi', timing: TIMING });
    await settle();
    r.answerGate(false);
    await settle();
    expect(r.heard).toHaveLength(1);
    const span = r.heard[0].span!;
    const dispatchAt = Date.now();
    const { phases } = speechPhasesOf(span.timing, dispatchAt);
    // speechEnd is counted back from the close in whole silence frames
    // (t1 - silenceMs, as since 261123), so the 100 ms the answer took
    // between two frames is not seen: up to one frame (128 ms) of the wait.
    expect(phases.endpoint_wait_ms).toBe(256);
    expect(phases.stt_wait_ms).toBe(0);
    expect(SPEECH_SUM_KEYS.reduce((n, k) => n + (phases[k] ?? 0), 0)).toBe(dispatchAt - span.speechEnd!);
  });

  it('the echo gate is told when the voice ended, also when the frames came late (261227)', async () => {
    const r = await rig();
    r.quiet(30);
    r.talk(8);
    const voiceEnd = Date.now();
    r.quiet(5);
    r.answerStt({ text: 'the hollow star', timing: TIMING });
    await settle();
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0].purpose).toBe('utterance');
    expect(r.asked[0].speechEnd).toBe(voiceEnd);
    expect(r.asked[0].t1).toBe(voiceEnd + 640);
    r.answerGate(false);
    await settle();

    // The app hangs for a second right after her line: the frames that waited
    // are all handled in one go, at the end of it. Her tail must not come out
    // of that as speech that ended a second late.
    r.quiet(20);
    r.talk(4);
    const hangFrom = clock;
    clock += 1_000 - 7 * FRAME_MS;
    r.quiet(7);
    r.answerStt({ text: 'or a question mark', timing: TIMING });
    await settle();
    expect(r.asked).toHaveLength(2);
    expect(r.asked[1].speechEnd! - (1_700_000_000_000 + hangFrom)).toBeLessThanOrEqual(1_000 - 640);
  });
});

// 261226 (T812): a companion's goodbye does not end the call meanwhile.
describe('words still on their way', () => {
  it('counts speech from its first frame until its words are delivered', async () => {
    const r = await rig();
    r.quiet(20);
    expect(r.pending()).toBe(false);
    r.talk(8);
    expect(r.pending()).toBe(true);
    r.quiet(8); // the utterance has closed
    await settle();
    expect(r.pending()).toBe(true); // transcribing
    r.answerStt({ text: 'oh wait', timing: TIMING } as unknown as CloudPass);
    await settle();
    expect(r.heard).toEqual([]);
    expect(r.pending()).toBe(true); // at the echo gate
    r.answerGate(false);
    await settle();
    expect(r.heard.map((h) => h.text)).toEqual(['oh wait']);
    expect(r.pending()).toBe(false);
  });

  it('and stops counting when the sound was no words', async () => {
    const r = await rig();
    r.quiet(20);
    r.talk(8);
    r.quiet(8);
    await settle();
    r.answerStt({ text: '', timing: TIMING } as unknown as CloudPass);
    await settle();
    expect(r.heard).toEqual([]);
    expect(r.pending()).toBe(false);
  });
});
