/**
 * T746 (261220): background retry of a cast's failed portrait. The policy is
 * pure; the runner runs on the real character / portrait / skin stores in a
 * temp userData dir with an injected generator, so no KusArt, proxy or
 * cloud write is touched.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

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
vi.mock('./lazyAnalytics', () => ({
  loadAnalytics: async () => ({ capture }),
}));
vi.mock('./cloud/syncQueue', () => ({
  enqueueUpsert: vi.fn(async () => {}),
  enqueueDelete: vi.fn(async () => {}),
  processNext: vi.fn(async () => {}),
  kickDrain: vi.fn(),
}));
// The painted placeholder skin: img2skin is not what is under test.
const paintFallbackSkin = vi.fn(async (_img: Buffer, _variant: string) => png(99));
vi.mock('./skinGeneration', () => ({
  paintFallbackSkin: (img: Buffer, variant: string) => paintFallbackSkin(img, variant),
  skinVariantOf: (c: { metadata?: Record<string, unknown> }) =>
    (c.metadata?.soulcaster_sheet as { gender?: string } | undefined)?.gender === 'female' ? 'slim' : 'classic',
}));

import { _setUserDataOverride, paths } from './paths';
import { getCharacter, saveCharacter } from './characterStore';
import { applyPortrait } from './portraitStore';
import {
  _portraitRetryTimerAt,
  _resetPortraitRetryForTests,
  configurePortraitRetry,
  retryPendingPortrait,
  sweepPortraitRetries,
} from './portraitRetry';
import {
  classifyPortraitFailure,
  initialPortraitPending,
  nextPortraitPending,
  portraitRetryDelayMs,
  portraitRetryProps,
  PORTRAIT_RETRY_DELAYS_MS,
  PORTRAIT_RETRY_MAX_ATTEMPTS,
} from './portraitRetryPolicy';
import { PortraitBlockedError } from './uniqueGeneration';
import {
  PORTRAIT_PENDING_KEY,
  portraitPendingOf,
  skinPendingOf,
  type Character,
  type PortraitPending,
} from '../shared/characterSchema';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const UUID_A = '550e8400-e29b-41d4-a716-446655440000';
const UUID_B = '550e8400-e29b-41d4-a716-446655440001';
const T0 = Date.parse('2026-12-20T05:00:00.000Z');

// ── Minimal valid PNG (64x64 RGBA) with a per-tag marker chunk ─────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}
function png(tag: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(64, 0);
  ihdr.writeUInt32BE(64, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(6, 9);
  const raw = Buffer.alloc(64 * (1 + 64 * 4));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('tEXt', Buffer.from([tag])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SHEET = {
  name: 'Anaya',
  gender: 'female',
  background: 'beastkin',
  personality: { tone: 'direct and candid', values: [], quirks: [], fears: [] },
  image_prompt: 'A wolf-eared ranger with silver hair.',
};

function pending(over: Partial<PortraitPending> = {}): PortraitPending {
  return {
    attempts: 0,
    next_at: new Date(T0 - 1000).toISOString(),
    since: new Date(T0 - 2 * 60_000).toISOString(),
    style_id: '15',
    reason: 'vendor',
    ...over,
  };
}

function makeChar(over: Partial<Character> = {}, p: PortraitPending | null = pending()): Character {
  return {
    id: UUID_A,
    kind: 'unique',
    public_id: null,
    name: 'Anaya',
    persona: { source: 'A wolf-eared ranger.', expanded: 'x' },
    is_default: false,
    shared: false,
    slug: null,
    metadata: { soulcaster_sheet: SHEET, ...(p ? { [PORTRAIT_PENDING_KEY]: p } : {}) },
    created: new Date(T0 - 3 * 60_000).toISOString(),
    last_launched: null,
    playtime_ms: 0,
    portrait_image: null,
    skin: { source: 'none', mojang_username: null, png_sha256: null, applied_at: null },
    username: null,
    owner: OWNER,
    description: 'a wolf-eared ranger',
    ...over,
  };
}

function retryEvents(): Array<Record<string, unknown>> {
  return capture.mock.calls.filter((c) => c[0] === 'portrait_retry').map((c) => c[1] as Record<string, unknown>);
}

async function flushAnalytics(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

let tmp: string;
let now = T0;
const notifyUpdated = vi.fn();
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-portrait-retry-'));
  _setUserDataOverride(tmp);
  _resetPortraitRetryForTests();
  capture.mockClear();
  paintFallbackSkin.mockClear();
  notifyUpdated.mockClear();
  now = T0;
  configurePortraitRetry({
    now: () => now,
    session: async () => ({ jwt: 'jwt-1', userId: OWNER }),
    notifyUpdated,
  });
});
afterEach(async () => {
  _resetPortraitRetryForTests();
  _setUserDataOverride(null);
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('classifyPortraitFailure', () => {
  it('retries vendor business codes (42002 out of balance), 5xx, timeouts and the network', () => {
    const cases: Array<[string, string]> = [
      ['image generation failed: kusart code 42002 insufficient balance', 'vendor'],
      ['image generation failed: task failed', 'vendor'],
      ['image generation failed: HTTP 502 (/generate/portrait/create)', 'server'],
      ['image generation failed: HTTP 503 (/generate/portrait/create)', 'server'],
      ['image generation failed: HTTP 504 (/generate/portrait/result)', 'server'],
      ['image generation timed out', 'timeout'],
      ['This operation was aborted', 'timeout'],
      ['fetch failed', 'network'],
      ['getaddrinfo ENOTFOUND api.sei.gg', 'network'],
      ['image generation failed: image download HTTP 404', 'network'],
      ['image generation failed: HTTP 401 (/generate/portrait/create)', 'auth'],
      ['image generation failed: HTTP 429 (/generate/portrait/create)', 'quota'],
      ['something odd', 'unknown'],
    ];
    for (const [msg, reason] of cases) {
      expect(classifyPortraitFailure(new Error(msg)), msg).toEqual({ reason, retryable: true });
    }
  });

  it('never retries a content-check refusal or a request the proxy rejects as such', () => {
    expect(classifyPortraitFailure(new PortraitBlockedError(), { blocked: true })).toEqual({
      reason: 'content_blocked',
      retryable: false,
    });
    expect(classifyPortraitFailure(new Error('image generation failed: HTTP 400 (/generate/portrait/create)'))).toEqual({
      reason: 'bad_request',
      retryable: false,
    });
    expect(classifyPortraitFailure(new Error('image generation failed: HTTP 403 (/generate/portrait/create)'))).toEqual({
      reason: 'refused',
      retryable: false,
    });
  });
});

describe('backoff', () => {
  it('waits 2 min after the cast, grows, and gives up after the cap', () => {
    const p0 = initialPortraitPending({ styleId: '15', reason: 'vendor', now: T0 });
    expect(p0).toMatchObject({ attempts: 0, style_id: '15', reason: 'vendor' });
    expect(Date.parse(p0.next_at) - T0).toBe(PORTRAIT_RETRY_DELAYS_MS[0]);
    let p: PortraitPending | null = p0;
    const waits: number[] = [];
    for (let i = 0; i < PORTRAIT_RETRY_MAX_ATTEMPTS - 1; i++) {
      p = nextPortraitPending(p!, 'server', T0);
      expect(p).not.toBeNull();
      waits.push(Date.parse(p!.next_at) - T0);
    }
    expect(waits).toEqual(PORTRAIT_RETRY_DELAYS_MS.slice(1, PORTRAIT_RETRY_MAX_ATTEMPTS));
    expect([...waits].sort((a, b) => a - b)).toEqual(waits);
    expect(nextPortraitPending(p!, 'server', T0)).toBeNull();
    expect(portraitRetryDelayMs(PORTRAIT_RETRY_MAX_ATTEMPTS)).toBeNull();
  });

  it('builds shape-only analytics props', () => {
    expect(
      portraitRetryProps({
        outcome: 'failed',
        attempt: 2,
        trigger: 'timer',
        reason: 'vendor',
        styleId: '15',
        since: new Date(T0 - 90 * 60_000).toISOString(),
        now: T0,
      }),
    ).toEqual({ outcome: 'failed', attempt: 2, trigger: 'timer', reason_class: 'vendor', style_id: '15', age_min: 90 });
  });
});

describe('retryPendingPortrait', () => {
  it('draws the cast prompt in the cast style, applies the portrait, then the pending skin', async () => {
    await saveCharacter(makeChar());
    const fresh = png(7);
    const generate = vi.fn(async (_p: string, _s: string, _j: string, _g: string) => fresh);
    configurePortraitRetry({ generate });

    expect(await retryPendingPortrait(UUID_A, 'startup')).toBe('ok');

    expect(generate).toHaveBeenCalledTimes(1);
    const [prompt, styleId, jwt, gender] = generate.mock.calls[0];
    expect(prompt).toContain('A wolf-eared ranger');
    expect(styleId).toBe('15');
    expect(jwt).toBe('jwt-1');
    expect(gender).toBe('female');
    const c = (await getCharacter(UUID_A))!;
    expect(c.portrait_image).toBe(`${UUID_A}.png`);
    expect((await readFile(paths.portraitPath(UUID_A))).equals(fresh)).toBe(true);
    expect(portraitPendingOf(c)).toBeNull();
    expect((c.metadata as Record<string, unknown>)[PORTRAIT_PENDING_KEY]).toBeUndefined();
    // The cast's skin step: placeholder painted from the render, skin_pending kept.
    expect(paintFallbackSkin).toHaveBeenCalledWith(expect.any(Buffer), 'slim');
    expect(c.skin.source).toBe('upload');
    expect(skinPendingOf(c)).toBe(true);
    expect(notifyUpdated).toHaveBeenCalledWith(UUID_A);
    await flushAnalytics();
    expect(retryEvents()).toEqual([
      { outcome: 'ok', attempt: 1, trigger: 'startup', style_id: '15', age_min: 2 },
    ]);
    const gen = capture.mock.calls.find((call) => call[0] === 'portrait_generated')?.[1];
    expect(gen).toMatchObject({ source: 'retry', ok: true, style_id: '15' });
  });

  it('keeps a skin the user picked meanwhile', async () => {
    await saveCharacter(
      makeChar({ skin: { source: 'username', mojang_username: 'Notch', png_sha256: 'x', applied_at: null } }),
    );
    configurePortraitRetry({ generate: async () => png(7) });
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('ok');
    const c = (await getCharacter(UUID_A))!;
    expect(c.skin.source).toBe('username');
    expect(skinPendingOf(c)).toBe(false);
    expect(paintFallbackSkin).not.toHaveBeenCalled();
  });

  it('does nothing before the retry is due, when signed out, or for another account', async () => {
    const generate = vi.fn(async () => png(7));
    configurePortraitRetry({ generate });
    await saveCharacter(makeChar({}, pending({ next_at: new Date(T0 + 60_000).toISOString() })));
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('not_due');

    await saveCharacter(makeChar());
    configurePortraitRetry({ session: async () => null });
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('signed_out');

    configurePortraitRetry({ session: async () => ({ jwt: 'j', userId: OTHER }) });
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('not_owner');

    await saveCharacter(makeChar({}, null));
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('not_pending');
    expect(generate).not.toHaveBeenCalled();
  });

  it('a vendor failure (out of balance) backs off and arms the timer', async () => {
    await saveCharacter(makeChar());
    configurePortraitRetry({
      generate: async () => {
        throw new Error('image generation failed: kusart code 42002 insufficient balance');
      },
    });
    expect(await retryPendingPortrait(UUID_A, 'timer')).toBe('failed');
    const c = (await getCharacter(UUID_A))!;
    const p = portraitPendingOf(c)!;
    expect(p.attempts).toBe(1);
    expect(Date.parse(p.next_at)).toBe(T0 + PORTRAIT_RETRY_DELAYS_MS[1]);
    expect(p.style_id).toBe('15');
    expect(c.portrait_image).toBeNull();
    expect(_portraitRetryTimerAt()).toBe(T0 + PORTRAIT_RETRY_DELAYS_MS[1]);
    await flushAnalytics();
    expect(retryEvents()).toEqual([
      { outcome: 'failed', attempt: 1, trigger: 'timer', reason_class: 'vendor', style_id: '15', age_min: 2 },
    ]);
  });

  it('gives up after the last attempt and clears the pending mark', async () => {
    await saveCharacter(makeChar({}, pending({ attempts: PORTRAIT_RETRY_MAX_ATTEMPTS - 1 })));
    configurePortraitRetry({
      generate: async () => {
        throw new Error('image generation failed: HTTP 502 (/generate/portrait/create)');
      },
    });
    expect(await retryPendingPortrait(UUID_A, 'startup')).toBe('gave_up');
    expect(portraitPendingOf((await getCharacter(UUID_A))!)).toBeNull();
    await flushAnalytics();
    expect(retryEvents()[0]).toMatchObject({
      outcome: 'gave_up',
      attempt: PORTRAIT_RETRY_MAX_ATTEMPTS,
      reason_class: 'server',
    });
  });

  it('stops at a content-check refusal (blocked twice) without another try', async () => {
    await saveCharacter(makeChar());
    const generate = vi.fn(async () => {
      throw new PortraitBlockedError();
    });
    configurePortraitRetry({ generate });
    expect(await retryPendingPortrait(UUID_A, 'startup')).toBe('not_retryable');
    // renderPortraitWithRetry's own one re-render, nothing more.
    expect(generate).toHaveBeenCalledTimes(2);
    expect(portraitPendingOf((await getCharacter(UUID_A))!)).toBeNull();
    expect(_portraitRetryTimerAt()).toBeNull();
    await flushAnalytics();
    expect(retryEvents()[0]).toMatchObject({ outcome: 'not_retryable', reason_class: 'content_blocked' });
  });

  it('never draws over a portrait the user set before the retry', async () => {
    await saveCharacter(makeChar());
    const mine = png(3);
    await applyPortrait({ characterId: UUID_A, bytes: mine });
    // Any portrait write ends the pending retry.
    expect(portraitPendingOf((await getCharacter(UUID_A))!)).toBeNull();
    const generate = vi.fn(async () => png(7));
    configurePortraitRetry({ generate });
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('not_pending');
    expect(generate).not.toHaveBeenCalled();
    expect((await readFile(paths.portraitPath(UUID_A))).equals(mine)).toBe(true);
  });

  it('discards its render when the user set a portrait during it', async () => {
    await saveCharacter(makeChar());
    const mine = png(3);
    configurePortraitRetry({
      generate: async () => {
        await applyPortrait({ characterId: UUID_A, bytes: mine });
        return png(7);
      },
    });
    expect(await retryPendingPortrait(UUID_A, 'open')).toBe('superseded');
    const c = (await getCharacter(UUID_A))!;
    expect((await readFile(paths.portraitPath(UUID_A))).equals(mine)).toBe(true);
    expect(portraitPendingOf(c)).toBeNull();
    expect(c.skin.source).toBe('none');
    expect(notifyUpdated).not.toHaveBeenCalled();
  });

  it('clears a stale mark on a character that already has a portrait (e.g. synced from another device)', async () => {
    await saveCharacter(makeChar({ portrait_image: `${UUID_A}.png` }));
    const generate = vi.fn(async () => png(7));
    configurePortraitRetry({ generate });
    expect(await retryPendingPortrait(UUID_A, 'startup')).toBe('superseded');
    expect(generate).not.toHaveBeenCalled();
    expect(portraitPendingOf((await getCharacter(UUID_A))!)).toBeNull();
  });
});

describe('sweepPortraitRetries', () => {
  it('retries only due, owned characters and arms the timer for the rest', async () => {
    await saveCharacter(makeChar());
    const later = T0 + 10 * 60_000;
    await saveCharacter(makeChar({ id: UUID_B, name: 'Bram' }, pending({ next_at: new Date(later).toISOString() })));
    const generate = vi.fn(async () => png(7));
    configurePortraitRetry({ generate });

    await sweepPortraitRetries('startup');

    expect(generate).toHaveBeenCalledTimes(1);
    expect((await getCharacter(UUID_A))!.portrait_image).toBe(`${UUID_A}.png`);
    expect(portraitPendingOf((await getCharacter(UUID_B))!)).not.toBeNull();
    expect(_portraitRetryTimerAt()).toBe(later);
  });

  it('costs nothing with no pending character: no session lookup, no timer', async () => {
    await saveCharacter(makeChar({}, null));
    const session = vi.fn(async () => ({ jwt: 'j', userId: OWNER }));
    configurePortraitRetry({ session });
    await sweepPortraitRetries('startup');
    expect(session).not.toHaveBeenCalled();
    expect(_portraitRetryTimerAt()).toBeNull();
  });

  it('looks again later while signed out', async () => {
    await saveCharacter(makeChar());
    configurePortraitRetry({ session: async () => null });
    await sweepPortraitRetries('startup');
    expect(_portraitRetryTimerAt()).toBe(T0 + 15 * 60_000);
  });
});
