/**
 * 261218 (T715): speech_end_to_final_ms split by stage (sttTiming.ts), the
 * arbiter's per-pass trace, and the reply clock carrying both on its sample.
 */
import { describe, expect, it } from 'vitest';
import { SPEECH_SUM_KEYS, speechPhasesOf, sttProviderOf, type SpeechTiming, type SttTrace } from './sttTiming';
import { createSttArbiter } from './sttArbiter';
import { createVoiceReplyClock, type VoiceReplySample } from './replyClock';

const W = 1_700_000_000_000;

function sumOf(phases: Partial<Record<(typeof SPEECH_SUM_KEYS)[number], number>>): number {
  return SPEECH_SUM_KEYS.reduce((n, k) => n + (phases[k] ?? 0), 0);
}

describe('speechPhasesOf', () => {
  it('splits the wait into stages that add up to the total', () => {
    const t: SpeechTiming = {
      speechEnd: W,
      endpointAt: W + 640,
      stt: {
        startAt: W + 640,
        doneAt: W + 1_420,
        winner: 'cloud',
        cloudMs: 780,
        localMs: 300,
        cloud: { route: 'proxy', encodeMs: 2, setupMs: 5, upstreamMs: 740, bytes: 48_044 },
        audioMs: 1_500,
        localEngine: 'whisper',
        localQueued: 1,
      },
      sttDoneAt: W + 1_420,
      sentAt: W + 1_420,
      gateDoneAt: W + 1_431,
    };
    const { phases, counts, provider } = speechPhasesOf(t, W + 1_433);
    expect(phases).toMatchObject({
      endpoint_wait_ms: 640,
      stt_wait_ms: 780,
      continue_hold_ms: 0,
      echo_gate_ms: 11,
      filler_hold_ms: 2,
      stt_request_ms: 780,
      stt_eager_lead_ms: 0,
      stt_cloud_ms: 780,
      stt_local_ms: 300,
      stt_cloud_encode_ms: 2,
      stt_cloud_setup_ms: 5,
      stt_cloud_upstream_ms: 740,
      stt_audio_ms: 1_500,
    });
    expect(sumOf(phases)).toBe(1_433);
    expect(counts).toEqual({ stt_upload_bytes: 48_044, stt_local_queued: 1 });
    expect(provider).toBe('cloud_proxy');
  });

  it('carries the cloud upload format and the FLAC fallback flag (261222, T774)', () => {
    const base: SpeechTiming = { speechEnd: W, endpointAt: W + 640, sttDoneAt: W + 1_000 };
    const cloud = { route: 'proxy' as const, encodeMs: 6, setupMs: 2, upstreamMs: 500, bytes: 30_000 };
    const flac = speechPhasesOf({ ...base, stt: { winner: 'cloud', cloud: { ...cloud, format: 'flac', flacFallback: false } } }, W + 1_010);
    expect(flac).toMatchObject({ uploadFormat: 'flac', flacFallback: false });
    const back = speechPhasesOf({ ...base, stt: { winner: 'cloud', cloud: { ...cloud, format: 'wav', flacFallback: true } } }, W + 1_010);
    expect(back).toMatchObject({ uploadFormat: 'wav', flacFallback: true });
    const old = speechPhasesOf({ ...base, stt: { winner: 'cloud', cloud } }, W + 1_010);
    expect(old).not.toHaveProperty('uploadFormat');
    expect(old).not.toHaveProperty('flacFallback');
  });

  it('an eager pass that answered before the endpoint: no STT wait, its lead is reported', () => {
    const t: SpeechTiming = {
      speechEnd: W,
      endpointAt: W + 640,
      stt: { startAt: W + 256, doneAt: W + 560, winner: 'local', localEngine: 'whisper', localMs: 304 },
      sttDoneAt: W + 560, // before the endpoint
      sentAt: W + 640,
      gateDoneAt: W + 640,
    };
    const { phases, provider } = speechPhasesOf(t, W + 641);
    expect(phases.endpoint_wait_ms).toBe(640);
    expect(phases.stt_wait_ms).toBe(0);
    expect(phases.stt_eager_lead_ms).toBe(384);
    expect(phases.stt_request_ms).toBe(304);
    expect(sumOf(phases)).toBe(641);
    expect(provider).toBe('local_whisper');
  });

  it('a missing stamp drops its stage and the next one carries the time', () => {
    const t: SpeechTiming = { speechEnd: W, endpointAt: W + 640, sentAt: W + 1_000 };
    const { phases } = speechPhasesOf(t, W + 1_200);
    expect(phases).not.toHaveProperty('stt_wait_ms');
    expect(phases).not.toHaveProperty('echo_gate_ms');
    expect(phases.continue_hold_ms).toBe(360);
    expect(phases.filler_hold_ms).toBe(200);
    expect(sumOf(phases)).toBe(1_200);
  });

  it('stamps past the dispatch are clamped to it; a dispatch before the end of speech gives nothing', () => {
    const t: SpeechTiming = { speechEnd: W, endpointAt: W + 640, gateDoneAt: W + 9_000 };
    expect(sumOf(speechPhasesOf(t, W + 700).phases)).toBe(700);
    expect(speechPhasesOf(t, W - 5)).toEqual({ phases: {}, counts: {} });
    expect(speechPhasesOf(undefined, W)).toEqual({ phases: {}, counts: {} });
  });

  it('names the provider from the winning leg', () => {
    expect(sttProviderOf(undefined)).toBeUndefined();
    expect(sttProviderOf({ winner: 'cloud', cloud: { route: 'direct', encodeMs: 0, setupMs: 0, upstreamMs: 0, bytes: 0 } })).toBe(
      'cloud_direct',
    );
    expect(sttProviderOf({ winner: 'cloud' })).toBe('cloud_proxy');
    expect(sttProviderOf({ winner: 'local', localEngine: 'sensevoice' })).toBe('local_sensevoice');
    expect(sttProviderOf({ winner: 'none' })).toBe('none');
  });
});

describe('arbiter trace (telemetry only)', () => {
  /** A promise resolved by hand, and a wall clock moved by hand. */
  function deferred<T>(): { p: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const p = new Promise<T>((r) => (resolve = r));
    return { p, resolve };
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  it('cloud first: cloud wins, its leg and main timing recorded, the local leg later', async () => {
    let now = 0;
    const local = deferred<string>();
    const cloud = deferred<{ text: string; timing: SttTrace['cloud'] }>();
    const transcribe = createSttArbiter({
      local: () => local.p,
      cloud: () => cloud.p,
      graceMs: 400,
      now: () => now,
    });
    const trace: SttTrace = {};
    const out = transcribe(new Float32Array(16), undefined, trace);
    now = 700;
    cloud.resolve({ text: 'hello', timing: { route: 'proxy', encodeMs: 1, setupMs: 3, upstreamMs: 650, bytes: 44 } });
    expect(await out).toBe('hello');
    expect(trace).toMatchObject({ startAt: 0, doneAt: 700, winner: 'cloud', cloudMs: 700 });
    expect(trace.cloud?.upstreamMs).toBe(650);
    expect(trace.localMs).toBeUndefined();
    now = 900;
    local.resolve('hullo');
    await flush();
    expect(trace.localMs).toBe(900);
  });

  it('local first with words, cloud past the grace: local wins', async () => {
    let now = 0;
    const cloud = deferred<string | null>();
    const transcribe = createSttArbiter({
      local: async () => {
        now = 300;
        return 'hi there';
      },
      cloud: () => cloud.p,
      graceMs: 1, // real timer, kept tiny
      now: () => now,
    });
    const trace: SttTrace = {};
    const text = await transcribe(new Float32Array(16), undefined, trace);
    expect(text).toBe('hi there');
    expect(trace).toMatchObject({ winner: 'local', localMs: 300 });
    expect(trace.cloudMs).toBeUndefined();
    cloud.resolve(null);
  });

  it('cloud-only failure is winner none; the race result never depends on the trace', async () => {
    const transcribe = createSttArbiter({ local: null, cloud: async () => null, graceMs: 400 });
    const trace: SttTrace = {};
    expect(await transcribe(new Float32Array(16), undefined, trace)).toBe('');
    expect(trace.winner).toBe('none');
    expect(await transcribe(new Float32Array(16))).toBe(''); // no trace: same answer
  });
});

describe('reply clock sample carries the split', () => {
  it('sub-phases are on the sample and add up to speech_end_to_final_ms', () => {
    let t = 1_000;
    const samples: VoiceReplySample[] = [];
    const clock = createVoiceReplyClock({
      now: () => t,
      wallNow: () => W + t,
      report: (s) => samples.push(s),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    const speechEnd = W + t - 1_310;
    const timing: SpeechTiming = {
      speechEnd,
      endpointAt: speechEnd + 640,
      stt: {
        startAt: speechEnd + 256,
        doneAt: speechEnd + 1_100,
        winner: 'cloud',
        cloudMs: 844,
        localEngine: null,
        cloud: { route: 'proxy', encodeMs: 7, setupMs: 3, upstreamMs: 820, bytes: 41_000, format: 'flac', flacFallback: false },
      },
      sttDoneAt: speechEnd + 1_100,
      sentAt: speechEnd + 1_100,
      gateDoneAt: speechEnd + 1_300,
    };
    clock.utterance(1, 'backseat', speechEnd, timing);
    t += 2_000;
    clock.audible();
    const s = samples[0];
    expect(s.speech_end_to_final_ms).toBe(1_310);
    expect(s).toMatchObject({
      endpoint_wait_ms: 640,
      stt_wait_ms: 460,
      continue_hold_ms: 0,
      echo_gate_ms: 200,
      filler_hold_ms: 10,
      stt_eager_lead_ms: 384,
      stt_request_ms: 844,
      stt_provider: 'cloud_proxy',
      stt_cloud_upstream_ms: 820,
      stt_upload_format: 'flac',
      stt_flac_fallback: false,
    });
    expect(sumOf(s)).toBe(s.speech_end_to_final_ms);
  });

  it('no timing (a barge delivery): no split, the sample is as before', () => {
    let t = 1_000;
    const samples: VoiceReplySample[] = [];
    const clock = createVoiceReplyClock({
      now: () => t,
      wallNow: () => W + t,
      report: (s) => samples.push(s),
      setTimer: () => 0,
      clearTimer: () => {},
    });
    clock.utterance(1, 'app');
    t += 100;
    clock.audible();
    for (const k of [...SPEECH_SUM_KEYS, 'stt_provider', 'stt_request_ms', 'stt_upload_format', 'stt_flac_fallback']) expect(samples[0]).not.toHaveProperty(k);
  });
});
