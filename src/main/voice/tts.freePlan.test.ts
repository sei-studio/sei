/**
 * 261231 (T877): a player on their own FREE ElevenLabs key. ElevenLabs refuses
 * the companion's (Voice Library) voice, so an allowed voice of that account
 * speaks. Against a local stand-in for api.elevenlabs.io; the voices are its
 * default voices with their real ids and labels, refusals in the shape its
 * error reference documents.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VOICES } from 'soulcaster';
import type { TtsNotice } from './tts';
import { startStandInServer, type Answer, type StandInServer } from './voiceStandInServer.testutil';

const h = vi.hoisted(() => ({
  diag: vi.fn(),
  tts: { route: { kind: 'direct', key: 'free-key' } as { kind: string; key?: string }, ownKeyOnCloud: false },
  characters: {} as Record<string, { id: string; name: string; metadata: Record<string, unknown> }>,
  file: '',
}));
vi.mock('../lazyAnalytics', () => ({
  loadAnalytics: async () => ({ captureDiagnosticThrottled: h.diag, capture: vi.fn() }),
}));
vi.mock('../paths', async (importOriginal) => {
  const real = await importOriginal<typeof import('../paths')>();
  return { ...real, paths: { ...real.paths, freePlanVoicesPath: () => h.file } };
});
vi.mock('../auth/supabaseClient', () => ({
  getClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) } }),
}));
vi.mock('../auth/authState', () => ({
  getCurrentAuthState: () => ({ kind: 'signed_in', user: { id: '11111111-1111-4111-8111-111111111111' } }),
}));
vi.mock('../characterStore', () => ({
  getCharacter: async (id: string) => h.characters[id] ?? null,
  listCharacters: async () => Object.values(h.characters),
  saveCharacter: vi.fn(async () => {
    throw new Error('a stand-in must never change the companion');
  }),
}));
vi.mock('./elevenLabsKeyStore', () => ({
  resolveElevenLabsRoute: async () => h.tts.route,
  resolveSpeakRoute: async () => h.tts.route,
  resolveElevenLabsKey: async () => h.tts.route.key ?? null,
  resolveOwnVoiceKey: async () => h.tts.route.key ?? null,
  resolveTtsRoute: async () => h.tts,
}));

type Row = Record<string, unknown> & { voice_id: string };
const premade = (voice_id: string, name: string, gender: string, age: string, accent: string, more: string[] = []): Row => ({
  voice_id,
  name,
  category: 'premade',
  labels: { gender, age, accent, language: 'en' },
  is_owner: false,
  sharing: null,
  verified_languages: ['en', ...more].map((language) => ({ language, model_id: 'eleven_flash_v2_5' })),
});
/** ElevenLabs' default voices (ids and labels as its API lists them). */
const DEFAULTS: Row[] = [
  premade('CwhRBWXzGAHq8TQ4Fs17', 'Roger', 'male', 'middle_aged', 'american', ['fr', 'de', 'nl', 'es']),
  premade('EXAVITQu4vr4xnSDxMaL', 'Sarah', 'female', 'young', 'american', ['fr', 'ar', 'zh', 'es', 'hi']),
  premade('TX3LPaxmHKxFdv7VOQHJ', 'Liam', 'male', 'young', 'american', ['de', 'pt', 'cs', 'pl', 'tr', 'hi']),
  premade('JBFqnCBsd6RMkjVDRZzb', 'George', 'male', 'middle_aged', 'british', ['fr', 'ar', 'ja', 'cs', 'fil', 'es', 'hi']),
  premade('SAz9YHcvj6GT2YYXdXww', 'River', 'neutral', 'middle_aged', 'american', ['it', 'fr', 'pt', 'zh']),
  premade('Xb7hH8MSUJpSbSDYk0k2', 'Alice', 'female', 'middle_aged', 'british', ['it', 'fr', 'ar', 'ja', 'pl', 'hi']),
  premade('cgSgspJ2msm6clMCkdW9', 'Jessica', 'female', 'young', 'american', ['fr', 'ar', 'ja', 'zh', 'de', 'cs', 'hi']),
  premade('pqHfZKP75CvOlQylNhV4', 'Bill', 'male', 'old', 'american', ['fr', 'ar', 'zh', 'de', 'cs']),
];
const nameOf = (id: string): string => String(DEFAULTS.find((v) => v.voice_id === id)?.name ?? id);

const detail = (type: string, code: string, message: string): string =>
  JSON.stringify({ detail: { type, code, message, status: code, request_id: 'r' } });
const REFUSED = detail('payment_required', 'paid_plan_required', 'Free users cannot use library voices via the API.');
const GONE = detail('not_found', 'voice_not_found', 'A voice with voice_id was not found.');

/** The account behind the key. */
let account: { voices: Row[]; allowed: Set<string>; all: boolean; gone: Set<string>; refusal: { status: number; body: string } };
let server: StandInServer;
let tts: typeof import('./tts');
let notices: TtsNotice[];
const realFetch = globalThis.fetch;

/** Voice ids asked for, in order. */
const asked = (): string[] =>
  server.requests.flatMap((r) => /text-to-speech\/([^/]+)\//.exec(r.path)?.[1] ?? []);
const listings = (): number => server.requests.filter((r) => r.path.startsWith('/v2/voices')).length;

function elevenLabs(req: { path: string; headers: Record<string, string> }): Answer {
  if (req.path.startsWith('/tts/speech')) return { kind: 'reply' };
  if (req.headers['xi-api-key'] === 'wrong-key') {
    return { kind: 'reply', status: 401, body: detail('authentication_error', 'invalid_api_key', 'Invalid API key') };
  }
  if (req.path.startsWith('/v2/voices')) {
    return { kind: 'reply', body: JSON.stringify({ voices: account.voices, has_more: false, next_page_token: null }) };
  }
  const id = /text-to-speech\/([^/]+)\//.exec(req.path)?.[1] ?? '';
  if (account.gone.has(id)) return { kind: 'reply', status: 404, body: GONE };
  if (account.all || account.allowed.has(id)) return { kind: 'reply' };
  return { kind: 'reply', status: account.refusal.status, body: account.refusal.body };
}

/** A new app run (memory gone, files kept). */
async function restart(): Promise<void> {
  vi.resetModules();
  tts = await import('./tts');
  notices = [];
  tts.onTtsNotice((n) => notices.push(n));
}

beforeEach(async () => {
  server = await startStandInServer();
  server.fallback = elevenLabs;
  vi.stubEnv('SEI_PROXY_URL', server.url);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    realFetch(String(url).replace('https://api.elevenlabs.io', server.url), init),
  );
  h.file = path.join(mkdtempSync(path.join(os.tmpdir(), 'freeplan-')), 'free-plan-voices.json');
  h.diag.mockReset();
  h.tts = { route: { kind: 'direct', key: 'free-key' }, ownKeyOnCloud: false };
  account = {
    voices: [...DEFAULTS],
    allowed: new Set(DEFAULTS.map((v) => v.voice_id)),
    all: false,
    gone: new Set(),
    refusal: { status: 402, body: REFUSED },
  };
  h.characters = {};
  await restart();
}, 60_000);
afterEach(async () => {
  await server.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Pool = { id: string; gender: string; age: string; vibe: string };
const pool = (gender: string, age: string, vibe: RegExp): string =>
  (VOICES as Pool[]).find((v) => v.gender === gender && v.age === age && vibe.test(v.vibe))!.id;
function companion(id: string, voiceId: string, metadata: Record<string, unknown> = {}): string {
  h.characters[id] = { id, name: id, metadata: { voiceId, ...metadata } };
  return id;
}
const say = (characterId: string, text = 'hello there, how are you today?'): Promise<ArrayBuffer> =>
  tts.voiceTts({ characterId, text });

describe('four companions on a free key', () => {
  // [name, saved voice, language, who may stand in]
  const CAST: Array<[string, () => string, string | undefined, string[]]> = [
    ['a young American woman', () => pool('female', 'young', /American/), undefined, ['Sarah', 'Jessica']],
    ['a British man', () => pool('male', 'adult', /British/), undefined, ['George']],
    ['an old American man', () => pool('male', 'elder', /American/), undefined, ['Bill']],
    ['a Japanese-speaking man', () => pool('male', 'young', /American/), 'ja', ['George']],
  ];
  it.each(CAST)('%s: the refused line itself is spoken, in the nearest voice', async (id, saved, language, expected) => {
    companion(id, saved(), language ? { language } : {});
    const audio = await say(id, language === 'ja' ? 'こんにちは、元気ですか？' : undefined);
    expect(audio.byteLength).toBeGreaterThan(0);
    expect(asked()[0]).toBe(saved());
    expect(asked()).toHaveLength(2);
    expect(expected).toContain(nameOf(asked()[1]));
    expect(notices).toEqual([{ kind: 'free-plan-voice', characterId: id, noticeId: expect.stringMatching(/^[0-9a-f]{16}$/) }]);
    // Same voice, without another refusal, for the lines after it; also streamed.
    await say(id);
    const ends: string[] = [];
    await new Promise<void>((done) => {
      void tts.voiceTtsStream({ characterId: id, text: 'and one more line for the road' }, (ev) => {
        if ('chunk' in ev) return;
        ends.push('done' in ev ? 'done' : ev.error);
        done();
      });
    });
    expect(ends).toEqual(['done']);
    expect(asked().slice(1)).toEqual([asked()[1], asked()[1], asked()[1]]);
    expect(listings()).toBe(1);
    expect(h.characters[id].metadata.voiceId).toBe(saved());
    expect(h.diag.mock.calls.filter((c) => c[0] === 'voice_tts_failed')).toEqual([]);
  });

  it('keeps each companion’s voice across restarts, without listing again', async () => {
    for (const [id, saved, language] of CAST) companion(id, saved(), language ? { language } : {});
    const before: Record<string, string> = {};
    for (const [id] of CAST) {
      await say(id);
      before[id] = asked().at(-1)!;
    }
    await restart();
    const lists = listings();
    for (const [id] of [...CAST].reverse()) {
      await say(id);
      expect(asked().at(-1)).toBe(before[id]);
    }
    expect(listings()).toBe(lists);
    const file = await readFile(h.file, 'utf8');
    expect(file).not.toContain('free-key');
  });

  it('a reply of several lines asked for together: one listing, one voice', async () => {
    const id = companion('trio', pool('female', 'adult', /American/));
    await Promise.all([say(id), say(id), say(id)]);
    expect(listings()).toBe(1);
    expect(new Set(asked().filter((v) => v !== h.characters[id].metadata.voiceId)).size).toBe(1);
  });

  it('the first line streamed: refused before any audio, spoken by the stand-in', async () => {
    const id = companion('st', pool('male', 'adult', /British/));
    const bytes: number[] = [];
    await new Promise<void>((done, fail) => {
      tts
        .voiceTtsStream({ characterId: id, text: 'the very first line of the call' }, (ev) => {
          if ('chunk' in ev) bytes.push(...new Uint8Array(ev.chunk));
          else done();
        })
        .catch(fail);
    });
    expect(bytes).toHaveLength(6);
    expect(nameOf(asked()[1])).toBe('George');
  });

  it('read-aloud uses it too and says so in its result, not as a call notice', async () => {
    const id = companion('ra', pool('male', 'adult', /British/));
    expect(await tts.chatReadAloudTts({ characterId: id, text: 'hello there' })).toMatchObject({
      ok: true,
      provider: 'elevenlabs_key',
      freePlanNoticeId: expect.any(String),
    });
    expect(notices).toEqual([]);
  });
});

describe('which voices may stand in', () => {
  it('never the opposite gender: only women in the account, a man stays silent with the clear error', async () => {
    account.voices = DEFAULTS.filter((v) => (v.labels as { gender: string }).gender === 'female');
    const id = companion('m', pool('male', 'adult', /British/));
    await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked()).toHaveLength(1);
    expect(notices).toEqual([]);
  });

  it('an account without default voices: a voice the player designed, never a library copy', async () => {
    const designed = 'AbCdEfGhIjKlMnOpQrSt';
    const row = (voice_id: string, category: string, extra: Record<string, unknown>): Row => ({ voice_id, name: 'x', category, labels: {}, ...extra });
    account.voices = [
      row('LiBrArYcOpYaaaaaaaaa', 'professional', { is_owner: false, labels: { gender: 'male' } }),
      row('LiBrArYcOpYbbbbbbbbb', 'generated', { is_owner: false, labels: { gender: 'male' } }),
      row('LiBrArYcOpYccccccccc', 'generated', { sharing: { status: 'copied' }, labels: { gender: 'male' } }),
      row(designed, 'generated', { is_owner: true, description: 'A warm old man with a deep voice' }),
    ];
    account.allowed = new Set([designed]);
    const id = companion('m', pool('male', 'elder', /./));
    await say(id);
    expect(asked()).toEqual([h.characters[id].metadata.voiceId, designed]);
  });

  it('nothing allowed: today’s error, and the account is not asked again on every line', async () => {
    account.voices = [];
    const id = companion('q', pool('female', 'young', /./));
    for (let i = 0; i < 6; i += 1) await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked()).toHaveLength(1);
    expect(listings()).toBe(1);
  });

  it('a default voice that is gone is skipped, and the next one kept', async () => {
    account.gone = new Set(['EXAVITQu4vr4xnSDxMaL']);
    const id = companion('g1', pool('female', 'young', /American/));
    companion('g2', pool('female', 'young', /American/));
    await say(id);
    await say('g2');
    const spoken = JSON.parse(await readFile(h.file, 'utf8')) as { picks: Record<string, { voice: string }> };
    expect([spoken.picks.g1.voice, spoken.picks.g2.voice]).toEqual(['cgSgspJ2msm6clMCkdW9', 'cgSgspJ2msm6clMCkdW9']);
  });

  it('every candidate refused: at most three tries, then quiet for a while', async () => {
    account.allowed = new Set();
    const id = companion('n', pool('male', 'adult', /American/));
    for (let i = 0; i < 5; i += 1) await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked()).toHaveLength(1 + 3);
  });

  it('a male own voice without a gender label follows the companion’s sheet', async () => {
    const own = 'OwNvOiCeOwNvOiCeOwNv';
    const id = companion('own', own, { voiceOwn: { name: 'Mine' }, soulcaster_sheet: { gender: 'male' }, voiceOwnBy: undefined });
    await say(id);
    expect(['Roger', 'Liam', 'George', 'Bill']).toContain(nameOf(asked().at(-1)!));
  });
});

describe('who is left alone', () => {
  it('a paid key keeps the companion’s own voice; nothing is listed or written', async () => {
    account.all = true;
    const id = companion('p', pool('male', 'adult', /British/));
    await say(id);
    await say(id);
    expect(asked()).toEqual([h.characters[id].metadata.voiceId, h.characters[id].metadata.voiceId]);
    expect(listings()).toBe(0);
    await expect(readFile(h.file)).rejects.toThrow();
    expect(notices).toEqual([]);
  });

  it('an upgraded plan gets the saved voice back (after a restart, or the key saved again)', async () => {
    const id = companion('up', pool('male', 'adult', /British/));
    await say(id);
    account.all = true;
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('George'); // not asked for on every line
    tts.clearOwnKeyFailures();
    await say(id);
    expect(asked().at(-1)).toBe(h.characters[id].metadata.voiceId);
    await restart();
    await say(id);
    expect(asked().at(-1)).toBe(h.characters[id].metadata.voiceId);
  });

  it('another key decides afresh', async () => {
    const id = companion('k', pool('female', 'young', /American/));
    await say(id);
    h.tts = { route: { kind: 'direct', key: 'other-key' }, ownKeyOnCloud: false };
    account.voices = DEFAULTS.filter((v) => v.name === 'Alice');
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('Alice');
  });

  it.each([
    ['a wrong key', 401, detail('authentication_error', 'invalid_api_key', 'Invalid API key'), 'VOICE_ELEVEN_KEY_INVALID'],
    ['no credits', 401, detail('invalid_request', 'quota_exceeded', 'This request exceeds your quota'), 'VOICE_ELEVEN_QUOTA'],
    ['a limit', 429, detail('rate_limit_error', 'rate_limit_exceeded', 'Too many. Free plan: 2'), 'VOICE_RATE_LIMITED'],
    ['free use switched off for the account', 401, detail('x', 'detected_unusual_activity', 'Unusual activity detected. Free Tier usage disabled.'), 'VOICE_NEEDS_PAID_PLAN'],
    ['a server error', 500, '{}', 'VOICE_TTS_FAILED: status 500'],
  ])('%s keeps its own error; no other voice is tried', async (_n, status, body, error) => {
    account.refusal = { status, body };
    const id = companion('w', pool('male', 'adult', /British/));
    await expect(say(id)).rejects.toThrow(error);
    expect(asked()).toHaveLength(1);
    expect(listings()).toBe(0);
    expect(notices).toEqual([]);
  });

  it.each([400, 403, 404, 422])('the free-plan answer under status %i is recognised too', async (status) => {
    account.refusal = { status, body: REFUSED };
    const id = companion('s', pool('male', 'adult', /British/));
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('George');
  });

  it('Sei cloud, no own key: the proxy gets the saved voice, ElevenLabs is never asked', async () => {
    h.tts = { route: { kind: 'proxy' }, ownKeyOnCloud: false };
    const id = companion('c', pool('male', 'adult', /British/));
    await say(id);
    expect(server.requests.map((r) => r.path)).toEqual(['/tts/speech']);
    expect(notices).toEqual([]);
  });

  it('an own voice on Sei cloud whose key is refused still falls back to a Sei voice', async () => {
    h.tts = { route: { kind: 'direct', key: 'free-key' }, ownKeyOnCloud: true };
    const id = companion('oc', 'OwNvOiCeOwNvOiCeOwNv', { voiceOwn: { name: 'Mine', gender: 'male' } });
    await say(id);
    expect(server.requests.at(-1)?.path).toBe('/tts/speech');
    expect(listings()).toBe(0);
    expect(notices).toMatchObject([{ kind: 'own-voice-stand-in', reason: 'plan' }]);
  });

  it('interrupted while the stand-in is looked for: nothing more is asked', async () => {
    const line = new AbortController();
    const id = companion('i', pool('male', 'adult', /British/));
    server.fallback = (req) => {
      if (req.path.startsWith('/v2/voices')) line.abort();
      return elevenLabs(req);
    };
    await expect(tts.voiceTts({ characterId: id, text: 'hello there', signal: line.signal })).rejects.toThrow('VOICE_INTERRUPTED');
    expect(asked()).toHaveLength(1);
  });

  it('a stand-in that cannot be remembered still speaks', async () => {
    h.file = '/proc/nowhere/free-plan-voices.json';
    const id = companion('ro', pool('male', 'adult', /British/));
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('George');
    await unlink(h.file).catch(() => {});
  });
});
