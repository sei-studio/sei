/**
 * voiceStt (260724) — request routing, WAV encoding, result contract.
 *
 * Pins: the direct route (dev env key / BYOK stored key, 260725) posts
 * multipart to ElevenLabs' /v1/speech-to-text with the pinned scribe model;
 * the proxy route posts a raw audio/wav body to the proxy with the Bearer
 * JWT; no credentials (BYOK with no key, or cloud signed out) →
 * { unavailable, reason:'no-credentials' } (not a throw); terminal upstream
 * statuses (401/402/403/503, and a daily-cap 429) →
 * { unavailable, reason:'upstream' }; transient failures throw (the renderer
 * falls back to local for that utterance only) — including a burst 429 and a
 * failed session read, both of which used to latch cloud STT off for the whole
 * call; the WAV encoder emits a valid 16-bit mono 16kHz header.
 *
 * 261222 (T774): the upload format. Direct sends lossless FLAC from the
 * start; the proxy route sends WAV until a proxy answer carries
 * `x-sei-stt-flac: 1`; a refused FLAC (400/415/422) is re-sent as WAV in the
 * same pass and that route stays on WAV; other failures are not retried. Every
 * FLAC sent decodes to exactly the WAV's samples.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGetSession, mockResolveRoute } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockResolveRoute: vi.fn(),
}));
vi.mock('../auth/supabaseClient', () => ({
  getClient: () => ({ auth: { getSession: mockGetSession } }),
}));
vi.mock('./elevenLabsKeyStore', () => ({
  resolveElevenLabsRoute: mockResolveRoute,
}));

import { voiceStt, encodeWav, laughEventOnly, normalizeSttText, resetSttUploadFormatForTests } from './stt';
import { decodeFlacMono16 } from './flacDecode.testutil';

const fetchSpy = vi.fn();

/** A 0.5s silent utterance (Float32 16kHz mono), as the renderer sends it. */
function pcm(samples = 8_000): ArrayBuffer {
  return new Float32Array(samples).buffer;
}

function okText(text: string, extra: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({ text, language_code: 'en', language_probability: 0.97, ...extra }),
    { status: 200 },
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockReset();
  mockGetSession.mockResolvedValue({ data: { session: { access_token: 'jwt-123' } } });
  mockResolveRoute.mockResolvedValue({ kind: 'proxy' });
  resetSttUploadFormatForTests();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('encodeWav', () => {
  it('emits a valid 16-bit mono 16kHz RIFF header and scaled samples', () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]));
    const view = new DataView(wav);
    const tag = (o: number, n: number) =>
      String.fromCharCode(...new Uint8Array(wav, o, n));
    expect(tag(0, 4)).toBe('RIFF');
    expect(tag(8, 4)).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(view.getUint32(40, true)).toBe(10); // 5 samples × 2 bytes
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.trunc(0.5 * 0x7fff)); // setInt16 truncates
    expect(view.getInt16(48, true)).toBe(-0.5 * 0x8000);
    expect(view.getInt16(50, true)).toBe(0x7fff); // +1 clamps to int16 max
    expect(view.getInt16(52, true)).toBe(-0x8000); // -1 hits int16 min
  });
});

describe('normalizeSttText', () => {
  it('strips non-laughter tags, collapses whitespace, downgrades em dashes', () => {
    expect(normalizeSttText(' (coughs) tell me a  joke [clicking] — now ')).toBe(
      'tell me a joke - now',
    );
  });

  it('maps laughter events to "haha" (260725 expressions)', () => {
    expect(normalizeSttText('(laughs) no way')).toBe('haha no way');
    expect(normalizeSttText('(laughter)')).toBe('haha');
    expect(normalizeSttText('that was [chuckles] something (giggling)')).toBe(
      'that was haha something haha',
    );
  });

  it('keeps interjections and punctuation as-is', () => {
    expect(normalizeSttText('Awww, really?!')).toBe('Awww, really?!');
    expect(normalizeSttText('Ohhhh!')).toBe('Ohhhh!');
  });
});

describe('laughEventOnly (261127)', () => {
  it('is true for a transcript that is only laughter tags', () => {
    expect(laughEventOnly('(laughs)')).toBe(true);
    expect(laughEventOnly(' [laughter] (breathing) ')).toBe(true);
    expect(laughEventOnly('(giggles).')).toBe(true);
  });
  it('is false with any word, and for non-laugh tags alone', () => {
    expect(laughEventOnly('(laughs) no way')).toBe(false);
    expect(laughEventOnly('(breathing)')).toBe(false);
    expect(laughEventOnly('haha')).toBe(false);
    expect(laughEventOnly('')).toBe(false);
  });
});

describe('voiceStt', () => {
  it('proxy path: raw wav body + Bearer JWT, no language pin, detection relayed', async () => {
    fetchSpy.mockResolvedValue(okText('hello', { language_code: 'fr', language_probability: 0.91 }));
    const res = await voiceStt({ pcm: pcm() });
    expect(res).toEqual({
      text: 'hello',
      languageCode: 'fr',
      languageProbability: 0.91,
      // 261218 (T715): main's side of the pass, telemetry only.
      timing: { route: 'proxy', encodeMs: expect.any(Number), setupMs: expect.any(Number), upstreamMs: expect.any(Number), bytes: 44 + 8_000 * 2, format: 'wav', flacFallback: false },
    });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.sei.gg/stt/transcribe');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer jwt-123');
    expect((init.headers as Record<string, string>)['content-type']).toBe('audio/wav');
    const body = init.body as ArrayBuffer;
    expect(body.byteLength).toBe(44 + 8_000 * 2);
  });

  it('a laugh-only transcript is flagged audioEvent "laugh"; a laugh in words is not (261127)', async () => {
    fetchSpy.mockResolvedValueOnce(okText('(laughs)'));
    await expect(voiceStt({ pcm: pcm() })).resolves.toMatchObject({ text: 'haha', audioEvent: 'laugh' });
    fetchSpy.mockResolvedValueOnce(okText('(laughs) no way'));
    const words = await voiceStt({ pcm: pcm() });
    expect(words).toMatchObject({ text: 'haha no way' });
    expect('audioEvent' in words).toBe(false);
  });

  it('direct route (dev env / BYOK key): multipart to ElevenLabs with pinned model, no language_code', async () => {
    mockResolveRoute.mockResolvedValue({ kind: 'direct', key: 'dev-key' });
    fetchSpy.mockResolvedValue(okText('hi there'));
    const res = await voiceStt({ pcm: pcm() });
    expect(res).toEqual({
      text: 'hi there',
      languageCode: 'en',
      languageProbability: 0.97,
      // 261222 (T774): a lossless FLAC, far smaller than the 16,044-byte WAV.
      timing: expect.objectContaining({ route: 'direct', bytes: expect.any(Number) }),
    });
    expect((res as { timing: { bytes: number } }).timing.bytes).toBeLessThan(200);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect((init.headers as Record<string, string>)['xi-api-key']).toBe('dev-key');
    const form = init.body as FormData;
    expect(form.get('model_id')).toBe('scribe_v1');
    expect(form.get('tag_audio_events')).toBe('true');
    // Unpinned by default: Scribe detects per utterance for the auto-switch.
    expect(form.get('language_code')).toBeNull();
    expect((form.get('file') as Blob).type).toBe('audio/flac');
    expect((form.get('file') as File).name).toBe('utterance.flac');
  });

  it('a language pin (261202) rides as ?language= on the proxy and language_code direct', async () => {
    fetchSpy.mockImplementation(async () => okText('こんにちは', { language_code: 'ja', language_probability: 1 }));
    await voiceStt({ pcm: pcm(), language: 'ja' });
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.sei.gg/stt/transcribe?language=ja');
    mockResolveRoute.mockResolvedValue({ kind: 'direct', key: 'dev-key' });
    await voiceStt({ pcm: pcm(), language: 'ko' });
    expect((fetchSpy.mock.calls[1][1].body as FormData).get('language_code')).toBe('ko');
  });

  it('a malformed or null pin is dropped, never sent upstream (261202)', async () => {
    fetchSpy.mockImplementation(async () => okText('hello'));
    await voiceStt({ pcm: pcm(), language: 'ja&x=1' });
    await voiceStt({ pcm: pcm(), language: null });
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.sei.gg/stt/transcribe');
    expect(fetchSpy.mock.calls[1][0]).toBe('https://api.sei.gg/stt/transcribe');
  });

  it('confidence (261101): the least sure word on the direct route, the relayed field on the proxy', async () => {
    mockResolveRoute.mockResolvedValue({ kind: 'direct', key: 'dev-key' });
    fetchSpy.mockResolvedValue(
      okText('No, wait', {
        words: [
          { text: 'No,', type: 'word', logprob: -0.62 },
          { text: ' ', type: 'spacing', logprob: -9 },
          { text: '(laughs)', type: 'audio_event', logprob: -5 },
          { text: 'wait', type: 'word', logprob: -0.01 },
        ],
      }),
    );
    expect(await voiceStt({ pcm: pcm() })).toMatchObject({ text: 'No, wait', minWordLogprob: -0.62 });

    mockResolveRoute.mockResolvedValue({ kind: 'proxy' });
    fetchSpy.mockResolvedValue(okText('Stop', { min_word_logprob: -0.004 }));
    expect(await voiceStt({ pcm: pcm() })).toMatchObject({ text: 'Stop', minWordLogprob: -0.004 });

    // A words array with no logprob (or no word tokens) reports nothing.
    fetchSpy.mockResolvedValue(okText('', { words: [{ text: ' ', type: 'spacing' }] }));
    expect(await voiceStt({ pcm: pcm() })).not.toHaveProperty('minWordLogprob');
  });

  it('tolerates a proxy that strips the detection fields', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ text: 'hey' }), { status: 200 }));
    const res = await voiceStt({ pcm: pcm() });
    expect(res).toEqual({ text: 'hey', timing: expect.objectContaining({ route: 'proxy' }) });
  });

  it('signed out with no key → { unavailable, reason:"no-credentials" }, no network call', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    const res = await voiceStt({ pcm: pcm() });
    expect(res).toEqual({ unavailable: true, reason: 'no-credentials' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('BYOK with no stored key → { unavailable, reason:"no-credentials" }, never the proxy', async () => {
    mockResolveRoute.mockResolvedValue({ kind: 'unconfigured' });
    const res = await voiceStt({ pcm: pcm() });
    expect(res).toEqual({ unavailable: true, reason: 'no-credentials' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a session READ FAILURE throws instead of latching the call off', async () => {
    // 260726: this used to return { unavailable, reason:'no-credentials' },
    // which the renderer latches as a SILENT whole-call disable — one flaky
    // getSession (or a refresh in flight) deafened a signed-in user for the
    // rest of the call.
    mockGetSession.mockRejectedValue(new Error('network'));
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
    mockGetSession.mockResolvedValue({ data: { session: null }, error: new Error('refresh failed') });
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([401, 402, 403, 503])('terminal upstream %d → { unavailable, reason:"upstream" }', async (status) => {
    fetchSpy.mockResolvedValue(new Response('nope', { status }));
    const res = await voiceStt({ pcm: pcm() });
    expect(res).toEqual({ unavailable: true, reason: 'upstream' });
  });

  // 260726: a burst 429 (Cloudflare's 20 req/10s flood guard, or ElevenLabs
  // rate-limiting overlapping utterances) is NOT terminal — latching it left
  // the companion deaf for the rest of the call on the default 'none' local
  // model. Only the daily spend cap is terminal.
  it('a burst 429 throws (retried next utterance)', async () => {
    fetchSpy.mockResolvedValue(new Response('too many requests', { status: 429 }));
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
  });

  it('a daily-cap 429 → { unavailable, reason:"upstream" }', async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: 'rate_limited', kind: 'daily_dollar', retry_after_seconds: 3600 }), {
        status: 429,
      }),
    );
    expect(await voiceStt({ pcm: pcm() })).toEqual({ unavailable: true, reason: 'upstream' });
    // A long Retry-After is the same signal when the body says nothing.
    fetchSpy.mockResolvedValue(new Response('nope', { status: 429, headers: { 'retry-after': '3600' } }));
    expect(await voiceStt({ pcm: pcm() })).toEqual({ unavailable: true, reason: 'upstream' });
  });

  it('a short Retry-After stays transient', async () => {
    fetchSpy.mockResolvedValue(new Response('nope', { status: 429, headers: { 'retry-after': '10' } }));
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
  });

  it('transient upstream 500 → throws (renderer falls back to local once)', async () => {
    fetchSpy.mockResolvedValue(new Response('boom', { status: 500 }));
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
  });

  it('network failure → throws', async () => {
    fetchSpy.mockRejectedValue(new Error('ECONNRESET'));
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
  });

  it('an unreadable success body throws instead of resolving a silent ""', async () => {
    // 260726: the body read now rides the same abort deadline as the request
    // (a half-dead socket used to strand the utterance forever), and a body
    // that cannot be parsed is transient, never trusted as "not speech".
    fetchSpy.mockResolvedValue(new Response('<html>gateway</html>', { status: 200 }));
    await expect(voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
  });

  it('a body that never finishes aborts on the request deadline', async () => {
    vi.useFakeTimers();
    try {
      fetchSpy.mockImplementation(async (_url: string, init: RequestInit) => {
        const signal = init.signal as AbortSignal;
        // 200 with headers in, then a body that goes quiet forever.
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            signal.addEventListener('abort', () => {
              try {
                controller.error(new Error('This operation was aborted'));
              } catch {
                /* already errored */
              }
            });
          },
        });
        return new Response(body, { status: 200 });
      });
      const p = voiceStt({ pcm: pcm() });
      const assertion = expect(p).rejects.toThrow('VOICE_STT_FAILED');
      await vi.advanceTimersByTimeAsync(9_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Speech-like Float32 clip: harmonics under a syllable envelope + noise. */
function speechPcm(samples = 32_000): ArrayBuffer {
  const out = new Float32Array(samples);
  let seed = 1;
  for (let i = 0; i < samples; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const t = i / 16_000;
    const env = Math.max(0, Math.sin(Math.PI * 3 * t)) ** 2;
    let v = 0;
    for (let h = 1; h <= 5; h += 1) v += Math.sin(2 * Math.PI * 150 * h * t) / h;
    out[i] = 0.4 * env * v + (seed / 0x7fffffff - 0.5) * 0.004;
  }
  return out.buffer;
}

/** The Int16 samples inside an uploaded body, whatever its format. */
function uploadedSamples(body: ArrayBuffer | Uint8Array | Blob): Int16Array {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
  if (String.fromCharCode(...bytes.subarray(0, 4)) === 'fLaC') {
    return decodeFlacMono16(bytes, { maxSamples: 1_000_000 }).samples;
  }
  return new Int16Array(bytes.slice(44).buffer);
}

function flacOk(text: string): Response {
  return new Response(JSON.stringify({ text }), { status: 200, headers: { 'x-sei-stt-flac': '1' } });
}

describe('voiceStt upload format (261222, T774)', () => {
  const wavSamples = (): Int16Array => new Int16Array(encodeWav(new Float32Array(speechPcm())).slice(44));

  it('proxy: WAV until the proxy says it takes FLAC, then FLAC with the same samples', async () => {
    fetchSpy.mockImplementation(async () => flacOk('hello'));
    const first = await voiceStt({ pcm: speechPcm() });
    const second = await voiceStt({ pcm: speechPcm() });
    const [, init1] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [url2, init2] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect((init1.headers as Record<string, string>)['content-type']).toBe('audio/wav');
    expect(url2).toBe('https://api.sei.gg/stt/transcribe');
    expect((init2.headers as Record<string, string>)['content-type']).toBe('audio/flac');
    expect((init2.headers as Record<string, string>).Authorization).toBe('Bearer jwt-123');
    const flac = init2.body as Uint8Array;
    expect(String.fromCharCode(...flac.subarray(0, 4))).toBe('fLaC');
    // Lossless: the FLAC decodes to exactly the WAV's samples.
    expect(Array.from(uploadedSamples(flac))).toEqual(Array.from(wavSamples()));
    expect(Array.from(uploadedSamples(init1.body as ArrayBuffer))).toEqual(Array.from(wavSamples()));
    const bytes = (r: unknown): number => (r as { timing: { bytes: number } }).timing.bytes;
    expect(bytes(first)).toBe(44 + 32_000 * 2);
    expect(bytes(second)).toBe(flac.byteLength);
    expect(bytes(second)).toBeLessThan(bytes(first));
    expect(first).toMatchObject({ timing: { format: 'wav', flacFallback: false } });
    expect(second).toMatchObject({ timing: { format: 'flac', flacFallback: false } });
  });

  it('proxy without the header (the deployed proxy) only ever gets WAV', async () => {
    fetchSpy.mockImplementation(async () => okText('hello'));
    for (let i = 0; i < 3; i += 1) await voiceStt({ pcm: speechPcm() });
    for (const [, init] of fetchSpy.mock.calls as Array<[string, RequestInit]>) {
      expect((init.headers as Record<string, string>)['content-type']).toBe('audio/wav');
    }
  });

  it('proxy refuses the FLAC (400): the same clip goes again as WAV at once, and WAV from then on', async () => {
    fetchSpy.mockImplementationOnce(async () => flacOk('warm')); // learns FLAC
    fetchSpy.mockImplementationOnce(
      async () => new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400, headers: { 'x-sei-stt-flac': '1' } }),
    );
    fetchSpy.mockImplementation(async () => flacOk('hello'));
    await voiceStt({ pcm: speechPcm() });
    const res = await voiceStt({ pcm: speechPcm() });
    expect(res).toMatchObject({ text: 'hello', timing: { bytes: 44 + 32_000 * 2, format: 'wav', flacFallback: true } });
    const types = (fetchSpy.mock.calls as Array<[string, RequestInit]>).map(
      ([, init]) => (init.headers as Record<string, string>)['content-type'],
    );
    expect(types).toEqual(['audio/wav', 'audio/flac', 'audio/wav']);
    // Latched: the header no longer turns FLAC back on this run.
    await voiceStt({ pcm: speechPcm() });
    expect((fetchSpy.mock.calls[3][1] as RequestInit).headers).toMatchObject({ 'content-type': 'audio/wav' });
  });

  it('a non-format failure of a FLAC upload is not retried (500 throws as before)', async () => {
    fetchSpy.mockImplementationOnce(async () => flacOk('warm'));
    fetchSpy.mockImplementationOnce(async () => new Response('boom', { status: 500 }));
    await voiceStt({ pcm: speechPcm() });
    await expect(voiceStt({ pcm: speechPcm() })).rejects.toThrow('VOICE_STT_FAILED');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('direct: a refused FLAC (422) is re-sent as WAV in the same pass, then WAV stays', async () => {
    mockResolveRoute.mockResolvedValue({ kind: 'direct', key: 'k' });
    fetchSpy.mockImplementationOnce(async () => new Response('{"detail":"bad file"}', { status: 422 }));
    fetchSpy.mockImplementation(async () => okText('hi'));
    await expect(voiceStt({ pcm: speechPcm() })).resolves.toMatchObject({
      text: 'hi',
      timing: { format: 'wav', flacFallback: true },
    });
    // Latched: the route no longer takes FLAC, so WAV is not a fallback now.
    await expect(voiceStt({ pcm: speechPcm() })).resolves.toMatchObject({ timing: { format: 'wav', flacFallback: false } });
    const files = (fetchSpy.mock.calls as Array<[string, RequestInit]>).map(
      ([, init]) => ((init.body as FormData).get('file') as Blob).type,
    );
    expect(files).toEqual(['audio/flac', 'audio/wav', 'audio/wav']);
    const sent = (fetchSpy.mock.calls as Array<[string, RequestInit]>).map(([, init]) => (init.body as FormData).get('file') as Blob);
    for (const f of sent) {
      expect(Array.from(uploadedSamples(new Uint8Array(await f.arrayBuffer())))).toEqual(Array.from(wavSamples()));
    }
  });

  it('a clip under 16 samples goes as WAV (FLAC needs a block of 16+), flagged as a fallback', async () => {
    mockResolveRoute.mockResolvedValue({ kind: 'direct', key: 'k' });
    fetchSpy.mockImplementation(async () => okText('hm'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await voiceStt({ pcm: new Float32Array(15).fill(0.1).buffer });
    expect(res).toMatchObject({ text: 'hm', timing: { format: 'wav', flacFallback: true, bytes: 44 + 15 * 2 } });
    const file = ((fetchSpy.mock.calls[0][1] as RequestInit).body as FormData).get('file') as Blob;
    expect(file.type).toBe('audio/wav');
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('flac encode failed'));
    warn.mockRestore();
    // 16 samples is FLAC again.
    await voiceStt({ pcm: new Float32Array(16).fill(0.1).buffer });
    const file2 = ((fetchSpy.mock.calls[1][1] as RequestInit).body as FormData).get('file') as Blob;
    expect(file2.type).toBe('audio/flac');
  });

  it('a 401 on a FLAC upload stays terminal (no WAV retry)', async () => {
    mockResolveRoute.mockResolvedValue({ kind: 'direct', key: 'k' });
    fetchSpy.mockResolvedValue(new Response('no', { status: 401 }));
    await expect(voiceStt({ pcm: speechPcm() })).resolves.toEqual({ unavailable: true, reason: 'upstream' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
