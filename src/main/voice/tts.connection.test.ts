/**
 * 261231 (T876): a voice line whose connection breaks, against a real local
 * server (voiceStandInServer.testutil.ts). A broken connection is asked once
 * more on a new one; the player never hears a line twice; answers with a
 * status, no network, and lines nobody waits for are not asked again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VOICES } from 'soulcaster';
import { startStandInServer, type StandInServer } from './voiceStandInServer.testutil';

const h = vi.hoisted(() => ({ diag: vi.fn(), route: { kind: 'proxy' } as unknown }));
vi.mock('../lazyAnalytics', () => ({
  loadAnalytics: async () => ({ captureDiagnosticThrottled: h.diag, capture: vi.fn() }),
}));
vi.mock('../auth/supabaseClient', () => ({
  getClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) } }),
}));
vi.mock('../auth/authState', () => ({
  getCurrentAuthState: () => ({ kind: 'signed_in', user: { id: '11111111-1111-4111-8111-111111111111' } }),
}));
vi.mock('../characterStore', () => ({ getCharacter: async (id: string) => ({ id, name: 'Testy', metadata: {} }) }));
vi.mock('./voiceAssign', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./voiceAssign')>()),
  resolveVoiceId: async () => VOICES[0].id,
}));
vi.mock('./ownVoices', () => ({ isOwnVoiceId: async () => false }));
vi.mock('./elevenLabsKeyStore', () => ({
  resolveElevenLabsRoute: async () => h.route,
  resolveSpeakRoute: async () => h.route,
  resolveElevenLabsKey: async () => null,
  resolveTtsRoute: async () => ({ route: h.route, ownKeyOnCloud: false }),
}));

let server: StandInServer;
let tts: typeof import('./tts');
let stt: typeof import('./stt');
const realFetch = globalThis.fetch;
const fetchSpy = vi.fn((...a: Parameters<typeof fetch>) => realFetch(...a));

beforeEach(async () => {
  server = await startStandInServer();
  vi.stubEnv('SEI_PROXY_URL', server.url);
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
  h.diag.mockReset();
  vi.resetModules();
  tts = await import('./tts');
  stt = await import('./stt');
}, 60_000);
afterEach(async () => {
  await server.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const LINE = 'this line is long enough to be streamed';
const say = (signal?: AbortSignal): Promise<ArrayBuffer> =>
  tts.voiceTts({ characterId: 'c1', text: LINE, ...(signal ? { signal } : {}) });

/** One streamed line: what the player got, and how it ended. */
async function stream(signal?: AbortSignal): Promise<{ bytes: number[]; end: string }> {
  const bytes: number[] = [];
  return await new Promise((resolve, reject) => {
    tts
      .voiceTtsStream({ characterId: 'c1', text: LINE, ...(signal ? { signal } : {}) }, (ev) => {
        if ('chunk' in ev) bytes.push(...new Uint8Array(ev.chunk));
        else resolve({ bytes, end: 'done' in ev ? 'done' : ev.error });
      })
      .catch(reject);
  });
}

const AUDIO = [0xff, 0xfb, 1, 2, 3, 4];
const events = (name: string): Array<Record<string, unknown>> =>
  h.diag.mock.calls.filter((c) => c[0] === name).map((c) => c[2] as Record<string, unknown>);

describe('a connection that breaks before any audio', () => {
  it.each(['close', 'reset'] as const)('%s on a kept-alive connection as the line is sent: the line is spoken', async (kind) => {
    await say(); // leaves a pooled connection behind
    await new Promise((r) => setTimeout(r, 30));
    server.script = [{ kind }];
    expect([...new Uint8Array(await say())]).toEqual(AUDIO);
    expect(server.requests).toHaveLength(3);
    // The broken one was the pooled connection; the second try did not reuse it.
    expect(server.requests[1].conn).toBe(server.requests[0].conn);
    expect(server.requests[2].conn).not.toBe(server.requests[1].conn);
    expect(server.requests[2].body).toBe(server.requests[1].body);
    await vi.waitFor(() =>
      expect(events('voice_retry')).toEqual([
        { surface: 'tts', provider: 'sei_cloud', phase: 'request', cause: kind === 'close' ? 'closed' : 'reset', outcome: 'saved' },
      ]),
    );
    expect(events('voice_tts_failed')).toEqual([]);
  });

  it('the second try does not take another pooled connection either', async () => {
    // Two lines at once leave two idle connections.
    server.fallback = () => ({ kind: 'reply', delayMs: 80 });
    await Promise.all([say(), say()]);
    const pooled = new Set(server.requests.map((r) => r.conn));
    expect(pooled.size).toBe(2);
    await new Promise((r) => setTimeout(r, 30));
    server.script = [{ kind: 'reset' }];
    await say();
    expect(pooled.has(server.requests[3].conn)).toBe(false);
  });

  it('a whole clip cut off half way: asked once more, the half is never played', async () => {
    server.script = [{ kind: 'cut', body: Buffer.from([9, 9]) }];
    expect([...new Uint8Array(await say())]).toEqual(AUDIO);
    expect(server.requests).toHaveLength(2);
  });

  it('a stream refused at the request, or cut before its first chunk: spoken once', async () => {
    server.script = [{ kind: 'reset' }];
    expect(await stream()).toEqual({ bytes: AUDIO, end: 'done' });
    server.script = [{ kind: 'cut' }];
    expect(await stream()).toEqual({ bytes: AUDIO, end: 'done' });
    expect(server.requests).toHaveLength(4);
    await vi.waitFor(() => expect(events('voice_retry').map((e) => [e.phase, e.outcome])).toEqual([['request', 'saved'], ['body', 'saved']]));
  });
});

describe('no second try', () => {
  it('a stream that already gave audio: never asked again, so nothing is said twice', async () => {
    server.script = [{ kind: 'cut', body: Buffer.from([7, 7, 7]) }];
    const got = await stream();
    expect(got.bytes).toEqual([7, 7, 7]);
    expect(got.end).toMatch(/^VOICE_TTS_FAILED/);
    expect(server.requests).toHaveLength(1);
    await vi.waitFor(() => expect(events('voice_tts_failed')).toMatchObject([{ phase: 'mid_stream', net_cause: 'reset' }]));
  });

  it('two breaks in a row: one second try, then the line fails as before', async () => {
    server.fallback = () => ({ kind: 'reset' });
    await expect(say()).rejects.toThrow(/^VOICE_TTS_FAILED/);
    expect(server.requests).toHaveLength(2);
    await expect(stream()).rejects.toThrow(/^VOICE_TTS_FAILED/);
    expect(server.requests).toHaveLength(4);
    // Cut before the first chunk, then again: still one second try in all.
    server.fallback = () => ({ kind: 'cut' });
    expect((await stream()).end).toMatch(/^VOICE_TTS_FAILED/);
    expect(server.requests).toHaveLength(6);
    await vi.waitFor(() => expect(events('voice_retry').map((e) => e.outcome)).toEqual(['failed', 'failed', 'failed']));
  });

  it.each([
    [429, 'VOICE_RATE_LIMITED'],
    [402, 'VOICE_NO_CREDITS'],
    [401, 'VOICE_TTS_FAILED: status 401'],
    [400, 'VOICE_TTS_FAILED: status 400'],
    [500, 'VOICE_TTS_FAILED: status 500'],
  ])('an answer with status %i', async (status, error) => {
    server.fallback = () => ({ kind: 'reply', status, body: '{}' });
    await expect(say()).rejects.toThrow(error);
    await expect(stream()).rejects.toThrow(error);
    expect(server.requests).toHaveLength(2);
  });

  it('a limit answered to the second try is reported as the limit', async () => {
    server.script = [{ kind: 'reset' }, { kind: 'reply', status: 429, body: '{}' }];
    await expect(say()).rejects.toThrow('VOICE_RATE_LIMITED');
    server.script = [{ kind: 'cut' }, { kind: 'reply', status: 429, body: '{}' }];
    expect((await stream()).end).toMatch(/^VOICE_RATE_LIMITED/);
    expect(server.requests).toHaveLength(4);
  });

  it.each([
    ['refused', 'ECONNREFUSED', 'connect'],
    ['dns', 'ENOTFOUND', 'getaddrinfo'],
    ['unreachable', 'ENETUNREACH', 'connect'],
    ['connect_timeout', 'UND_ERR_CONNECT_TIMEOUT', undefined],
    ['tls', 'CERT_HAS_EXPIRED', undefined],
  ])('offline (%s): one attempt per line, no storm', async (cause, code, syscall) => {
    fetchSpy.mockImplementation(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code, syscall }) });
    });
    try {
      for (let i = 0; i < 5; i += 1) await expect(say()).rejects.toThrow('VOICE_TTS_FAILED: fetch failed');
      expect(fetchSpy).toHaveBeenCalledTimes(5);
      await vi.waitFor(() => expect(events('voice_tts_failed')[0]).toMatchObject({ error_class: 'network', net_cause: cause }));
      expect(events('voice_retry')).toEqual([]);
    } finally {
      fetchSpy.mockImplementation((...a) => realFetch(...a));
    }
  });
});

describe('interrupted', () => {
  it('cut off before the connection breaks: no second try, and not a failure', async () => {
    const line = new AbortController();
    server.fallback = (req) => {
      void req;
      line.abort();
      return { kind: 'reset' };
    };
    await expect(say(line.signal)).rejects.toThrow('VOICE_INTERRUPTED');
    expect(server.requests).toHaveLength(1);
    await vi.waitFor(() =>
      expect(events('voice_retry')).toMatchObject([{ phase: 'request', cause: 'reset', outcome: 'skipped' }]),
    );
    expect(events('voice_tts_failed')).toEqual([]);
  });

  it('a stream cut off before its body breaks: counted once, as skipped', async () => {
    const line = new AbortController();
    server.fallback = () => {
      line.abort();
      return { kind: 'cut' };
    };
    expect(await stream(line.signal)).toEqual({ bytes: [], end: expect.stringMatching(/^VOICE_INTERRUPTED/) });
    expect(server.requests).toHaveLength(1);
    await vi.waitFor(() => expect(events('voice_retry')).toMatchObject([{ outcome: 'skipped' }]));
    expect(events('voice_tts_failed')).toEqual([]);
  });

  it.each(['clip', 'stream'] as const)('cut off during the second try (%s): it ends at once and gives nothing', async (how) => {
    const line = new AbortController();
    server.script = [{ kind: 'reset' }, { kind: 'hang' }];
    const at = Date.now();
    const run = how === 'clip' ? say(line.signal) : stream(line.signal);
    const ended = expect(run).rejects.toThrow('VOICE_INTERRUPTED');
    await vi.waitFor(() => expect(server.requests).toHaveLength(2));
    line.abort();
    await ended;
    expect(Date.now() - at).toBeLessThan(3_000);
    await vi.waitFor(() => expect(events('voice_retry').map((e) => e.outcome)).toEqual(['interrupted']));
    expect(events('voice_tts_failed')).toEqual([]);
  });

  it('a stream whose body broke, cut off during the second try: ends without a failure', async () => {
    const line = new AbortController();
    server.script = [{ kind: 'cut' }, { kind: 'hang' }];
    const run = stream(line.signal);
    await vi.waitFor(() => expect(server.requests).toHaveLength(2));
    line.abort();
    expect(await run).toEqual({ bytes: [], end: expect.stringMatching(/^VOICE_INTERRUPTED/) });
    expect(events('voice_tts_failed')).toEqual([]);
  });

  it('an interruption does not stop a first request that works (as before)', async () => {
    const line = new AbortController();
    server.fallback = () => {
      line.abort();
      return { kind: 'reply' };
    };
    expect([...new Uint8Array(await say(line.signal))]).toEqual(AUDIO);
  });
});

describe('speech to text has the same second try', () => {
  const pcm = (): ArrayBuffer => new Float32Array(8_000).buffer;
  const TEXT = JSON.stringify({ text: 'hello there', language_code: 'en', language_probability: 0.9 });

  it('a broken connection: the utterance is still heard', async () => {
    server.script = [{ kind: 'reset' }];
    server.fallback = () => ({ kind: 'reply', body: TEXT });
    expect(await stt.voiceStt({ pcm: pcm() })).toMatchObject({ text: 'hello there' });
    expect(server.requests).toHaveLength(2);
    await vi.waitFor(() => expect(events('voice_retry')).toMatchObject([{ surface: 'stt', outcome: 'saved' }]));
  });

  it('breaks twice, or answers with a status: fails as before', async () => {
    server.fallback = () => ({ kind: 'reset' });
    await expect(stt.voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED');
    expect(server.requests).toHaveLength(2);
    server.fallback = () => ({ kind: 'reply', status: 500, body: '{}' });
    await expect(stt.voiceStt({ pcm: pcm() })).rejects.toThrow('VOICE_STT_FAILED: status 500');
    expect(server.requests).toHaveLength(3);
  });
});
