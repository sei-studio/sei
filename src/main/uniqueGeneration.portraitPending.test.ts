/**
 * T746 (261220): a cast whose portrait fails saves the companion
 * portrait_pending (retryable failures only), tells the progress screen a
 * retry follows, arms the retry timer and reports `portrait_retry`. Runs the
 * real generateUnique pipeline with the proxy, soulcaster, persona expansion
 * and auth mocked; nothing leaves the process.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const OWNER = '11111111-1111-4111-8111-111111111111';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
    getSelectedStorageBackend: () => 'basic_text',
  },
  app: { getPath: (_n: string) => '/tmp/sei-default', isPackaged: false },
}));
const capture = vi.fn();
vi.mock('./lazyAnalytics', () => ({ loadAnalytics: async () => ({ capture }) }));
vi.mock('./cloud/syncQueue', () => ({
  enqueueUpsert: vi.fn(async () => {}),
  enqueueDelete: vi.fn(async () => {}),
  processNext: vi.fn(async () => {}),
  kickDrain: vi.fn(),
}));
vi.mock('./apiKeyStore', () => ({ getAiBackendKind: async () => 'cloud-proxy' }));
vi.mock('./auth/supabaseClient', () => ({
  getClient: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-1', user: { id: OWNER } } } }) },
  }),
  getAuthedClient: () => {
    throw new Error('no cloud in tests');
  },
}));
vi.mock('./personaExpansion', () => ({
  expandPersona: async () => ({ expanded: 'Expanded persona.' }),
  fetchServerExpansionSystem: async () => null,
}));
vi.mock('./voice/voiceAssign', () => ({ assignedVoiceId: () => null }));
vi.mock('soulcaster', () => ({
  rollFields: () => ({ combat: { style: 'melee' }, heritage: 'human', voice: { id: 'voice-1' } }),
  CharacterSheetSchema: { safeParse: (x: unknown) => ({ success: true, data: x }) },
  stripFences: (s: string) => s,
}));
const armPortraitRetry = vi.fn();
vi.mock('./portraitRetry', () => ({ armPortraitRetry: (at: number) => armPortraitRetry(at) }));

import { _setUserDataOverride } from './paths';
import { listCharacters } from './characterStore';
import { generateUnique } from './uniqueGeneration';
import { portraitPendingOf, skinPendingOf } from '../shared/characterSchema';

const SHEET = {
  name: 'Anaya',
  gender: 'female',
  age: 24,
  age_note: null,
  background: 'beastkin',
  species_detail: 'wolf',
  personality: { tone: 'direct and candid', values: ['honesty'], quirks: ['hums'], fears: ['silence'] },
  backstory: 'Grew up on the ridge.',
  voice_style: 'low and even',
  appearance: {},
  image_prompt: 'A wolf-eared ranger with silver hair.',
  card_line: 'a wolf-eared ranger',
};

type PortraitReply = () => Response;
let portraitReply: PortraitReply;
const fetchMock = vi.fn(async (url: string | URL) => {
  const u = String(url);
  if (u.endsWith('/free/soulcast')) {
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(SHEET) }] }), { status: 200 });
  }
  if (u.includes('/generate/portrait/')) return portraitReply();
  throw new Error(`unexpected fetch ${u}`);
});

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-cast-pending-'));
  _setUserDataOverride(tmp);
  capture.mockClear();
  armPortraitRetry.mockClear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  _setUserDataOverride(null);
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function flushAnalytics(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

function cast() {
  const events: Array<{ stage: string; status: string; extra?: { retrying?: boolean } }> = [];
  return {
    events,
    run: () =>
      generateUnique(
        { requestId: 'r1', gender: 'female' } as Parameters<typeof generateUnique>[0],
        { emit: (stage, status, _m, extra) => events.push({ stage, status, ...(extra ? { extra } : {}) }) },
      ),
  };
}

describe('cast portrait failure → portrait_pending (T746)', () => {
  it('a vendor out-of-balance failure saves the companion pending a retry', async () => {
    portraitReply = () =>
      new Response(JSON.stringify({ code: 42002, message: 'insufficient balance' }), { status: 200 });
    const c = cast();
    const before = Date.now();
    const res = await c.run();
    expect(res.ok).toBe(true);

    const [saved] = await listCharacters();
    expect(saved.portrait_image).toBeNull();
    expect(saved.skin.source).toBe('none');
    expect(skinPendingOf(saved)).toBe(false);
    const p = portraitPendingOf(saved)!;
    expect(p).toMatchObject({ attempts: 0, reason: 'vendor' });
    expect(p.style_id).toMatch(/^\d+$/);
    expect(Date.parse(p.next_at)).toBeGreaterThanOrEqual(before + 2 * 60_000);

    expect(c.events).toContainEqual({ stage: 'portrait', status: 'error', extra: { retrying: true } });
    expect(armPortraitRetry).toHaveBeenCalledWith(Date.parse(p.next_at));
    await flushAnalytics();
    const ev = capture.mock.calls.filter((x) => x[0] === 'portrait_retry').map((x) => x[1]);
    expect(ev).toEqual([
      expect.objectContaining({ outcome: 'scheduled', attempt: 0, trigger: 'cast', reason_class: 'vendor' }),
    ]);
  });

  it('a proxy 5xx is retryable too', async () => {
    portraitReply = () => new Response('{}', { status: 502 });
    const res = await cast().run();
    expect(res.ok).toBe(true);
    const [saved] = await listCharacters();
    expect(portraitPendingOf(saved)).toMatchObject({ reason: 'server' });
  });

  it('a content-check refusal (blocked twice) is not retried', async () => {
    portraitReply = () =>
      new Response(
        JSON.stringify({ code: 0, data: { task_id: 't1', status: 'FAILED', error_code: 'content_blocked' } }),
        { status: 200 },
      );
    const c = cast();
    const res = await c.run();
    expect(res.ok).toBe(true);
    const [saved] = await listCharacters();
    expect(portraitPendingOf(saved)).toBeNull();
    expect(c.events).toContainEqual({ stage: 'portrait', status: 'error', extra: { retrying: false } });
    expect(armPortraitRetry).not.toHaveBeenCalled();
    await flushAnalytics();
    const ev = capture.mock.calls.filter((x) => x[0] === 'portrait_retry').map((x) => x[1]);
    expect(ev).toEqual([
      expect.objectContaining({ outcome: 'not_retryable', attempt: 0, reason_class: 'content_blocked' }),
    ]);
  });
});
