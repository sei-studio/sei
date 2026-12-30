/**
 * 261231 (T877): a player on their own ElevenLabs key, which cannot speak the
 * companion's voice: a Voice Library voice on a free plan, a default voice
 * ElevenLabs has retired, or one the account no longer has. Another voice
 * speaks. Against a local stand-in for api.elevenlabs.io; the voices are its
 * default voices with their real ids and labels, refusals in the shape its
 * error reference documents (how it words an expired voice is not documented,
 * so several guesses are tried).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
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
  packs: new Set<string>(),
  local: vi.fn(),
}));
vi.mock('../speech', async () => ({
  ...(await import('../speech/localVoice')),
  ...(await import('../speech/packs')),
  ...(await import('../speech/kokoro')),
  ...(await import('../speech/spokenLanguage')),
  packMissingError: (id: string) => new Error(`VOICE_PACK_MISSING:${id}`),
  synthesizeKokoro: vi.fn(),
  synthesizeLocal: h.local,
  packReady: async (id: string) => h.packs.has(id),
  releaseKokoroEngines: vi.fn(),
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

type Reply = { status: number; body: string };
/** The account behind the key. `goneAs`: how a voice in `gone` is refused. */
let account: { voices: Row[]; allowed: Set<string>; all: boolean; gone: Set<string>; goneAs: Reply; refusal: Reply; list: Answer | null };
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
    return account.list ?? { kind: 'reply', body: JSON.stringify({ voices: account.voices, has_more: false, next_page_token: null }) };
  }
  const id = /text-to-speech\/([^/]+)\//.exec(req.path)?.[1] ?? '';
  if (account.gone.has(id)) return { kind: 'reply', ...account.goneAs };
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
    goneAs: { status: 404, body: GONE },
    refusal: { status: 402, body: REFUSED },
    list: null,
  };
  h.characters = {};
  h.packs = new Set();
  h.local.mockReset().mockResolvedValue({ samples: new Float32Array([0.1]), sampleRate: 24000 });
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
    expect(notices).toEqual([{ kind: 'own-key-stand-in', characterId: id, reason: 'plan', noticeId: expect.stringMatching(/^[0-9a-f]{16}$/) }]);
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
      standIn: { reason: 'plan', noticeId: expect.any(String) },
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

  it('every candidate refused: at most three a line, each asked once, then quiet for a while', async () => {
    account.allowed = new Set();
    const id = companion('n', pool('male', 'adult', /American/));
    await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked()).toHaveLength(1 + 3);
    for (let i = 0; i < 5; i += 1) await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    // Roger, Liam, George, Bill and the neutral River.
    expect(asked()).toHaveLength(1 + 5);
    expect(listings()).toBe(1);
  });

  it('a voice nobody labelled is left out when the companion’s gender is known', async () => {
    const pirate = 'PiRaTePiRaTePiRaTePi';
    const row = { voice_id: pirate, name: 'Daniel', category: 'generated', labels: {}, is_owner: true, description: 'A deep gravelly baritone pirate' };
    account.voices = [row];
    account.allowed = new Set([pirate]);
    const woman = companion('w', pool('female', 'young', /American/));
    await expect(say(woman)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked()).toEqual([h.characters.w.metadata.voiceId]);
    // Nobody knows this companion's gender either: any voice is as good.
    const unknown = companion('u', 'OwNvOiCeOwNvOiCeOwNv', { voiceOwn: { name: 'Mine' } });
    await say(unknown);
    expect(asked().at(-1)).toBe(pirate);
  });

  it('a voice the player made comes before a default voice of the same kind', async () => {
    const mine = 'MiNeMiNeMiNeMiNeMiNe';
    account.voices = [...DEFAULTS, { voice_id: mine, name: 'Mine', category: 'generated', labels: { gender: 'female', age: 'young' }, is_owner: true }];
    account.allowed.add(mine);
    await say(companion('w', pool('female', 'young', /American/)));
    expect(asked().at(-1)).toBe(mine);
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

const ROGER = 'CwhRBWXzGAHq8TQ4Fs17';
const DARIAN = 'gOupLcAkjEnguROwi4oS';
/** Guesses at how ElevenLabs may refuse a voice it has retired. */
const WORDINGS: Array<[string, Reply]> = [
  ['404 voice_not_found', { status: 404, body: GONE }],
  ['410 voice_expired', { status: 410, body: detail('gone', 'voice_expired', 'This voice has expired.') }],
  ['400 voice_disabled', { status: 400, body: detail('invalid_request', 'voice_disabled', 'This voice is disabled.') }],
  ['403 voice_access_denied', { status: 403, body: detail('forbidden', 'voice_access_denied', 'You do not have access to this voice.') }],
  ['401 voice_retired', { status: 401, body: detail('authentication_error', 'voice_retired', 'This voice was retired.') }],
  ['404 without a word about the voice', { status: 404, body: detail('not_found', 'not_found', 'Not found.') }],
  ['bare 404', { status: 404, body: '' }],
  ['bare 400', { status: 400, body: '{}' }],
  ['bare 401', { status: 401, body: '{}' }],
];

describe('the saved voice is retired', () => {
  it.each(WORDINGS)('paid key, %s: its replacement speaks, and is kept', async (_n, goneAs) => {
    account.all = true;
    account.gone = new Set(DEFAULTS.map((v) => v.voice_id));
    account.goneAs = goneAs;
    const id = companion('r', ROGER);
    await say(id);
    await say(id);
    expect(asked()).toEqual([ROGER, DARIAN, DARIAN]);
    expect(listings()).toBe(0);
    expect(notices).toMatchObject([{ kind: 'own-key-stand-in', reason: 'retired' }, { reason: 'retired' }]);
    expect(notices[0]).toEqual(notices[1]);
    await restart();
    await say(id);
    expect(asked().slice(3)).toEqual([ROGER, DARIAN]);
    expect(h.characters[id].metadata.voiceId).toBe(ROGER);
  });

  it('free key: the replacement is refused once for all, then the nearest allowed voice', async () => {
    account.gone = new Set([ROGER]);
    const id = companion('r', ROGER);
    await say(id);
    await say(id);
    const spoke = asked().at(-1)!;
    expect(asked()).toEqual([ROGER, DARIAN, spoke, spoke]);
    expect(['Liam', 'George', 'Bill']).toContain(nameOf(spoke));
    expect(notices[0]).toMatchObject({ reason: 'retired' });
    // Another companion: this key's plan is known.
    account.gone.add('JBFqnCBsd6RMkjVDRZzb');
    await say(companion('g', 'JBFqnCBsd6RMkjVDRZzb'));
    expect(asked()).toHaveLength(6);
  });

  it('after an upgrade the replacement takes over from the nearest voice', async () => {
    account.gone = new Set([ROGER]);
    const id = companion('r', ROGER);
    await say(id);
    account.all = true;
    tts.clearOwnKeyFailures();
    await say(id);
    await restart();
    await say(id);
    expect(asked().slice(-2)).toEqual([ROGER, DARIAN]);
  });

  it('a retired voice that still works is not replaced', async () => {
    const id = companion('r', ROGER);
    await say(id);
    expect(asked()).toEqual([ROGER]);
    expect(notices).toEqual([]);
  });

  it('nothing can stand in: says the voice is retired, not that a plan is missing', async () => {
    account.gone = new Set(DEFAULTS.map((v) => v.voice_id));
    account.voices = [];
    await expect(say(companion('r', ROGER))).rejects.toThrow('VOICE_RETIRED');
  });
});

describe('the saved voice is not in the account', () => {
  const MINE = 'OwNvOiCeOwNvOiCeOwNv';
  it.each([['free', false], ['paid', true]])('%s key: the nearest voice of the account, and why', async (_n, all) => {
    account.all = all;
    account.gone = new Set([MINE]);
    const id = companion('m', MINE, { voiceOwn: { name: 'Mine', gender: 'male' } });
    await say(id);
    await say(id);
    expect(asked()).toHaveLength(3);
    expect(['Roger', 'Liam', 'George', 'Bill']).toContain(nameOf(asked()[2]));
    expect(notices[0]).toMatchObject({ reason: 'missing' });
  });

  it('a refusal about something else keeps its own error', async () => {
    account.refusal = { status: 400, body: detail('invalid_request', 'invalid_parameters', 'voice_settings.stability is out of range') };
    await expect(say(companion('m', pool('male', 'adult', /British/)))).rejects.toThrow('VOICE_TTS_FAILED: status 400');
    expect(asked()).toHaveLength(1);
  });
});

describe('a kept stand-in stops working', () => {
  it.each(WORDINGS)('%s: dropped, the next voice speaks the same line and is kept', async (_n, goneAs) => {
    const id = companion('k', pool('male', 'adult', /British/));
    await say(id);
    const first = asked().at(-1)!;
    account.gone = new Set([first]);
    account.goneAs = goneAs;
    await restart();
    await say(id);
    const second = asked().at(-1)!;
    expect(second).not.toBe(first);
    const n = asked().length;
    await say(id);
    await restart();
    await say(id);
    expect(asked().slice(n)).toEqual([second, h.characters.k.metadata.voiceId, second]);
  });

  it.each([
    ['credits used up', 401, detail('invalid_request', 'quota_exceeded', 'This request exceeds your quota'), 'VOICE_ELEVEN_QUOTA'],
    ['a limit', 429, detail('rate_limit_error', 'rate_limit_exceeded', 'Too many'), 'VOICE_RATE_LIMITED'],
    ['the key was revoked', 401, detail('authentication_error', 'invalid_api_key', 'Invalid API key'), 'VOICE_ELEVEN_KEY_INVALID'],
    ['a server error', 500, '{}', 'status 500'],
  ])('%s: its own error, and the voice is kept', async (_n, status, body, error) => {
    const id = companion('k', pool('male', 'adult', /British/));
    await say(id);
    const kept = asked().at(-1)!;
    account.gone = new Set([kept]);
    account.goneAs = { status, body };
    await expect(say(id)).rejects.toThrow(error);
    account.gone = new Set();
    await say(id);
    expect(asked().slice(2)).toEqual([kept, kept]);
  });

  it.each(['male', 'female'])('a pick of the first test build is made afresh (%s voice)', async (gender) => {
    const id = companion('k', pool('male', 'adult', /British/));
    await say(id);
    const file = JSON.parse(await readFile(h.file, 'utf8')) as { key: string };
    const old = DEFAULTS.find((v) => (v.labels as { gender: string }).gender === gender)!.voice_id;
    await writeFile(h.file, JSON.stringify({ version: 1, key: file.key, picks: { k: { saved: h.characters.k.metadata.voiceId, voice: old } } }));
    await restart();
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('George');
  });

  it('a broken entry in the file is ignored', async () => {
    const id = companion('k', pool('male', 'adult', /British/));
    await say(id);
    const file = JSON.parse(await readFile(h.file, 'utf8')) as { picks: Record<string, unknown> };
    await writeFile(h.file, JSON.stringify({ ...file, picks: { ...file.picks, other: null, third: { saved: 1 } } }));
    await restart();
    const lists = listings();
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('George');
    expect(listings()).toBe(lists); // hers is still good
    await say(companion('new', pool('female', 'young', /American/))); // looks at everybody’s picks
  });

  it('every voice refused in unclear words: one bad line condemns none, a second one ends the asking', async () => {
    const id = companion('k', pool('male', 'adult', /British/));
    await say(id);
    const n = asked().length;
    account.gone = new Set(DEFAULTS.map((v) => v.voice_id));
    account.goneAs = { status: 400, body: '{}' };
    await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    account.gone = new Set();
    await say(id);
    expect(asked().at(-1)).toBe(asked()[1]); // the same voice as before
    account.gone = new Set(DEFAULTS.map((v) => v.voice_id));
    for (let i = 0; i < 8; i += 1) await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked().length - n).toBeLessThanOrEqual(3 + 1 + 3 * 5);
    const after = asked().length;
    await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(asked()).toHaveLength(after);
  });
});

describe('a wordless 401', () => {
  it('for every voice and the list: the key, never a missing plan or permission', async () => {
    account.gone = new Set([ROGER, DARIAN, ...DEFAULTS.map((v) => v.voice_id)]);
    account.goneAs = { status: 401, body: '{}' };
    account.list = { kind: 'reply', status: 401, body: '{}' };
    const id = companion('r', ROGER);
    for (let i = 0; i < 4; i += 1) await expect(say(id)).rejects.toThrow('VOICE_ELEVEN_KEY_INVALID');
    expect(asked()).toEqual([ROGER, DARIAN, ROGER, DARIAN]); // then a minute's rest
  });
});

describe('an answer that is not about the voice', () => {
  const MINE = 'OwNvOiCeOwNvOiCeOwNv';
  const mine = (): string => companion('m', MINE, { voiceOwn: { name: 'Mine', gender: 'male' } });
  const INVOICE = detail(
    'authentication_error',
    'payment_issue',
    'Your subscription has a failed or incomplete payment. Complete the latest invoice to continue usage.',
  );
  /** Every request is refused with `answer` until the returned function is called. */
  const refuseAll = (answer: Reply): (() => void) => {
    account.gone = new Set([MINE, ROGER, DARIAN, ...DEFAULTS.map((v) => v.voice_id)]);
    account.goneAs = answer;
    return () => {
      account.gone = new Set();
      account.all = true;
    };
  };

  it.each([401, 402, 403])('an unpaid invoice (%i): says so, tries no other voice, and works again once paid', async (status) => {
    const pay = refuseAll({ status, body: INVOICE });
    for (const id of [mine(), companion('r', ROGER)]) {
      await expect(say(id)).rejects.toThrow('VOICE_ELEVEN_PAYMENT');
    }
    expect(asked()).toEqual([MINE, ROGER]);
    expect(listings()).toBe(0);
    pay();
    await say('m');
    await say('r');
    expect(asked().slice(2)).toEqual([MINE, ROGER]);
    expect(notices).toEqual([]);
  });

  it('an unpaid invoice, own voice on Sei cloud: a Sei voice speaks and says why', async () => {
    h.tts = { route: { kind: 'direct', key: 'paid-key' }, ownKeyOnCloud: true };
    refuseAll({ status: 401, body: INVOICE });
    await say(mine());
    expect(server.requests.at(-1)?.path).toBe('/tts/speech');
    expect(notices).toMatchObject([{ kind: 'own-voice-stand-in', reason: 'payment' }]);
  });

  const SPOKEN = 'I love your voice, it is free to use, a library voice';
  it.each<[string, Reply, string]>([
    ['a 422 that lists the line', { status: 422, body: JSON.stringify({ detail: [{ type: 'x', loc: ['body', 'text'], msg: 'bad', input: SPOKEN }] }) }, 'status 422'],
    ['a 422 that quotes the line', { status: 422, body: detail('invalid_request', 'invalid_text', `Cannot speak: ${SPOKEN}`) }, 'status 422'],
    ['a text too long for the voice', { status: 400, body: detail('invalid_request', 'text_too_long', 'The text is too long for this voice.') }, 'status 400'],
    ['a text limit of the free tier', { status: 400, body: detail('invalid_request', 'max_character_limit_exceeded', 'This text exceeds the limit for free tier users.') }, 'status 400'],
    ['a firewall page', { status: 403, body: '<html>No voice or video streaming here. Free plan.</html>' }, 'status 403'],
    ['somebody else’s 404 page', { status: 404, body: '<html>Not found</html>' }, 'status 404'],
    ['an unknown model', { status: 404, body: detail('not_found', 'model_not_found', 'This voice model was not found') }, 'status 404'],
  ])('%s: the own voice is not blamed', async (_n, answer, error) => {
    const undo = refuseAll(answer);
    await expect(say(mine())).rejects.toThrow(error);
    undo();
    await say('m');
    expect(asked()).toEqual([MINE, MINE]);
    expect(notices).toEqual([]);
  });

  it('a text too long for a stand-in: that voice is kept', async () => {
    const id = companion('k', pool('male', 'adult', /British/));
    await say(id);
    const kept = asked().at(-1)!;
    account.gone = new Set([kept]);
    account.goneAs = { status: 400, body: detail('invalid_request', 'text_too_long', 'The text is too long for this voice.') };
    await expect(say(id)).rejects.toThrow('status 400');
    account.gone = new Set();
    await say(id);
    expect(asked().slice(2)).toEqual([kept, kept]);
  });

  it.each<[string, Reply]>([
    ['the voice', { status: 404, body: GONE }],
    ['a paid plan', { status: 402, body: REFUSED }],
    ['a voice in words nobody knows', { status: 401, body: detail('x', 'voice_locked', 'Voices are locked.') }],
  ])('every voice refused, naming %s: asked again after a minute, not an hour', async (_n, answer) => {
    const undo = refuseAll(answer);
    const id = mine();
    for (let i = 0; i < 4; i += 1) await expect(say(id)).rejects.toThrow(/VOICE_NOT_IN_LIBRARY|VOICE_NEEDS_PAID_PLAN/);
    const n = asked().length;
    undo();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 61_000);
    try {
      await say(id);
    } finally {
      clock.mockRestore();
    }
    expect(asked().slice(n)).toEqual([MINE]);
  });

  it('another voice spoke: the refused one rests for an hour', async () => {
    account.gone = new Set([MINE]);
    await say(mine());
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 50 * 60_000);
    try {
      await say('m');
    } finally {
      clock.mockRestore();
    }
    expect(asked().filter((v) => v === MINE)).toHaveLength(1);
  });
});

describe('listing the account’s voices', () => {
  const man = (): string => companion('l', pool('male', 'adult', /British/));
  it('a dropped connection is asked once more, in the same line', async () => {
    account.list = { kind: 'reset' };
    const real = server.fallback;
    let n = 0;
    server.fallback = (req) => {
      if (req.path.startsWith('/v2/voices') && (n += 1) === 2) account.list = null;
      return real(req);
    };
    await say(man());
    expect(listings()).toBe(2);
    expect(nameOf(asked().at(-1)!)).toBe('George');
  });

  it.each<[string, Answer, number]>([
    ['no connection', { kind: 'reset' }, 2],
    ['a server error', { kind: 'reply', status: 503, body: '{}' }, 1],
  ])('%s: forgotten after 30 seconds, not ten minutes', async (_n, list, requests) => {
    account.list = list;
    const id = man();
    await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    await expect(say(id)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(listings()).toBe(requests);
    account.list = null;
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 31_000);
    try {
      await say(id);
    } finally {
      clock.mockRestore();
    }
    expect(nameOf(asked().at(-1)!)).toBe('George');
  });

  it.each([401, 403])('a key that may not read voices (%i): says so, and asks once', async (status) => {
    account.list = { kind: 'reply', status, body: detail('authentication_error', 'missing_permissions', 'The API key is missing the permission voices_read') };
    const id = man();
    for (let i = 0; i < 3; i += 1) await expect(say(id)).rejects.toThrow('VOICE_ELEVEN_KEY_NO_VOICES');
    expect(listings()).toBe(1);
    account.list = null;
    tts.clearOwnKeyFailures(); // a new or changed key was saved
    await say(id);
    expect(nameOf(asked().at(-1)!)).toBe('George');
  });
});

describe('no voice of the account: the on-device voice', () => {
  const nobody = (): string => {
    account.voices = [];
    return companion('d', pool('male', 'adult', /British/));
  };
  it('speaks when its language is installed, with the reason; clip, stream and read-aloud', async () => {
    h.packs.add('tts-en');
    const id = nobody();
    expect((await say(id)).byteLength).toBeGreaterThan(0);
    expect(h.local).toHaveBeenCalledWith(expect.any(String), 'en-m');
    expect(notices).toMatchObject([{ kind: 'own-key-stand-in', reason: 'plan' }]);
    const got: string[] = [];
    await new Promise<void>((done, fail) => {
      tts
        .voiceTtsStream({ characterId: id, text: 'and one more line for the road' }, (ev) => {
          got.push('chunk' in ev ? 'chunk' : 'done' in ev ? 'done' : ev.error);
          if (!('chunk' in ev)) done();
        })
        .catch(fail);
    });
    expect(got).toEqual(['chunk', 'done']);
    expect(await tts.chatReadAloudTts({ characterId: id, text: 'hello there' })).toMatchObject({ ok: true, standIn: { reason: 'plan' } });
    expect(asked()).toHaveLength(1);
    expect(h.diag.mock.calls.filter((c) => c[0] === 'voice_tts_failed')).toEqual([]);
  });

  it.each<[string, string[], string]>([
    ['nothing installed', [], 'hello there, how are you today?'],
    ['only another language installed', ['tts-zh'], 'hello there, how are you today?'],
    ['a language it does not speak', ['tts-en', 'tts-zh'], 'こんにちは、元気ですか？'],
  ])('%s: the notice, no download', async (_n, packs, text) => {
    packs.forEach((p) => h.packs.add(p));
    const id = nobody();
    if (/[ぁ-ん]/.test(text)) h.characters[id].metadata.language = 'ja';
    await expect(say(id, text)).rejects.toThrow('VOICE_NEEDS_PAID_PLAN');
    expect(h.local).not.toHaveBeenCalled();
  });

  it('a voice of the account comes first', async () => {
    h.packs.add('tts-en');
    await say(companion('d', pool('male', 'adult', /British/)));
    expect(h.local).not.toHaveBeenCalled();
  });

  it('used-up credits stay an error, as before', async () => {
    h.packs.add('tts-en');
    account.refusal = { status: 401, body: detail('invalid_request', 'quota_exceeded', 'This request exceeds your quota') };
    await expect(say(nobody())).rejects.toThrow('VOICE_ELEVEN_QUOTA');
    expect(h.local).not.toHaveBeenCalled();
  });
});

describe('the sample of a retired voice', () => {
  it('own key: what a call would speak, without a call notice, and never from the disk cache', async () => {
    account.all = true;
    account.gone = new Set([ROGER]);
    const id = companion('r', ROGER);
    expect((await tts.voicePreviewTts({ characterId: id })).byteLength).toBeGreaterThan(0);
    expect((await tts.voicePreviewTts({ voiceId: ROGER, characterId: id })).byteLength).toBeGreaterThan(0);
    expect(asked()).toEqual([ROGER, DARIAN, DARIAN]);
    expect(notices).toEqual([]);
    await expect(readFile(h.file)).rejects.toThrow(); // playing a sample picks nothing
  });

  it('nothing can stand in: the error the picker turns into "no longer available"', async () => {
    account.gone = new Set([ROGER]);
    account.voices = [];
    await expect(tts.voicePreviewTts({ characterId: companion('r', ROGER) })).rejects.toThrow('VOICE_RETIRED');
  });

  it('Sei cloud: the proxy gets the old id and swaps it', async () => {
    h.tts = { route: { kind: 'proxy' }, ownKeyOnCloud: false };
    await tts.voicePreviewTts({ characterId: companion('r', ROGER) });
    expect(server.requests.map((r) => r.path)).toEqual(['/tts/speech']);
  });
});
