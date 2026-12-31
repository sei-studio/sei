/**
 * Round-trip + corrupt-blob recovery + ENOENT-as-null.
 * Source: 10-RESEARCH §Pitfall A3 + 10-02-PLAN Task 2 behavior.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// safeStorage is unavailable in node-test env. Stub it BEFORE importing the
// module under test. The stub round-trips via a Buffer wrap so we exercise
// the actual fs paths.
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b: Buffer) => {
      const s = b.toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('decrypt failed');
      return s.slice(4);
    },
    getSelectedStorageBackend: () => 'gnome_libsecret',
  },
}));

import { paths, _setUserDataOverride } from '../paths';
import {
  saveJson,
  loadJson,
  removeJson,
  createSessionStorageAdapter,
  sessionBackendKind,
  assertSingleSession,
} from './sessionStore';

import { applyBootScope } from './bootScope';
import { getActiveScope, setActiveScope } from '../paths';
import { resetStartupMarksForTest, startupMarkProps } from '../startupMarks';
import { getSupabaseUrl } from '../env';
import { supabaseSdk } from './supabaseSdk';
import { _resetForTests, setStorageAdapter } from './supabaseClient';

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-sess-'));
  _setUserDataOverride(tmp);
});

afterEach(async () => {
  _setUserDataOverride(null);
  await rm(tmp, { recursive: true, force: true });
});

describe('sessionStore', () => {
  it('round-trips a JSON string via save → load', async () => {
    const payload = JSON.stringify({ access_token: 'abc', refresh_token: 'xyz' });
    await saveJson('sb-session', payload);
    const got = await loadJson('sb-session');
    expect(got).toBe(payload);
  });

  it('keeps separate values for separate keys (PKCE verifier survives session write)', async () => {
    // Supabase PKCE flow writes the code-verifier under one key, then the
    // session under another. Previously the single-blob adapter overwrote
    // the verifier when the session was stored, breaking
    // exchangeCodeForSession from the email-verification callback.
    await saveJson('sb-x-auth-token-code-verifier', 'verifier-secret');
    await saveJson('sb-x-auth-token', JSON.stringify({ access_token: 'abc' }));
    expect(await loadJson('sb-x-auth-token-code-verifier')).toBe('verifier-secret');
    expect(await loadJson('sb-x-auth-token')).toBe(JSON.stringify({ access_token: 'abc' }));
  });

  it('removeJson removes only the targeted key', async () => {
    await saveJson('k1', 'v1');
    await saveJson('k2', 'v2');
    await removeJson('k1');
    expect(await loadJson('k1')).toBeNull();
    expect(await loadJson('k2')).toBe('v2');
  });

  it('returns null when the session file does not exist (ENOENT)', async () => {
    const got = await loadJson('any-key');
    expect(got).toBeNull();
  });

  it('clears the file and returns null when the blob is corrupt', async () => {
    // Write garbage that the decrypt stub will reject
    await writeFile(paths.sessionPath(), Buffer.from('not-encrypted-bytes'));
    const got = await loadJson('any-key');
    expect(got).toBeNull();
    // File MUST have been removed
    await expect(readFile(paths.sessionPath())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removeJson is a no-op when the file does not exist', async () => {
    await expect(removeJson('any-key')).resolves.toBeUndefined();
  });

  it('sessionBackendKind() returns the stubbed backend string', () => {
    expect(sessionBackendKind()).toBe('gnome_libsecret');
  });

  // ── Single-active-session invariant (anti-abuse Outcome 1) ──────────────
  describe('assertSingleSession', () => {
    it('counts 0 sessions for an empty / missing blob', async () => {
      expect(await assertSingleSession()).toBe(0);
    });

    it('counts 1 session (auth-token only) — the normal case', async () => {
      await saveJson('sb-projref-auth-token', JSON.stringify({ access_token: 'a' }));
      expect(await assertSingleSession()).toBe(1);
    });

    it('does NOT count the PKCE code-verifier as a session', async () => {
      await saveJson('sb-projref-auth-token', JSON.stringify({ access_token: 'a' }));
      await saveJson('sb-projref-auth-token-code-verifier', 'verifier');
      expect(await assertSingleSession()).toBe(1);
    });

    it('treats chunked auth-token variants as ONE session', async () => {
      await saveJson('sb-projref-auth-token.0', 'chunk0');
      await saveJson('sb-projref-auth-token.1', 'chunk1');
      expect(await assertSingleSession()).toBe(1);
    });

    it('detects 2 sessions (different project refs) and throws when asked', async () => {
      await saveJson('sb-projA-auth-token', JSON.stringify({ access_token: 'a' }));
      await saveJson('sb-projB-auth-token', JSON.stringify({ access_token: 'b' }));
      // Without throwOnViolation it returns the count.
      expect(await assertSingleSession(false)).toBe(2);
      // With throwOnViolation it fails loud.
      await expect(assertSingleSession(true)).rejects.toThrow('SINGLE_SESSION_INVARIANT_VIOLATED');
    });

    it('a fresh sign-in (overwriting the same auth-token key) stays at 1', async () => {
      await saveJson('sb-projref-auth-token', JSON.stringify({ access_token: 'A' }));
      // Sign into B overwrites the SAME key (last-write-wins) — never a 2nd key.
      await saveJson('sb-projref-auth-token', JSON.stringify({ access_token: 'B' }));
      expect(await assertSingleSession(true)).toBe(1);
    });
  });
});

/**
 * 261231: step 0a (main/index.ts) on the real session file and the real
 * client: which profile a launch opens on, and the marks that split it.
 */
describe('boot scope from session.bin', () => {
  const A = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
  const B = '7a2b3c4d-5e6f-4a70-8b8c-9d0e1f2a3b4c';
  const session = (id: string, expiresAt: number): string =>
    JSON.stringify({ access_token: 'a.b.c', refresh_token: 'rt', expires_at: expiresAt, user: { id } });
  const now = (): number => Math.floor(Date.now() / 1000);
  let client: ReturnType<ReturnType<typeof supabaseSdk>['createClient']>;
  let key: string;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    launch();
  });
  afterEach(() => {
    _resetForTests();
    setActiveScope(null);
    vi.restoreAllMocks();
  });

  /** A fresh process: no client, no marks, the scope not known yet. */
  function launch(): void {
    _resetForTests();
    resetStartupMarksForTest();
    setActiveScope(null);
    const storage = createSessionStorageAdapter();
    setStorageAdapter(storage);
    // The real client on main's URL (the storage key comes from it), but doing
    // nothing on its own: main's keeps refreshing after a test has ended.
    client = supabaseSdk().createClient(getSupabaseUrl(), 'k', {
      auth: { storage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true },
    });
    key = (client.auth as unknown as { storageKey: string }).storageKey;
  }
  const sessionMarks = (): string[] => Object.keys(startupMarkProps()).filter((k) => k.startsWith('session_'));

  it('a valid and an expired session both open on the account, without waiting on the network', async () => {
    for (const exp of [now() + 3600, now() - 86_400]) {
      await saveJson(key, session(A, exp));
      expect(await applyBootScope({ client })).toBe(A);
      expect(getActiveScope()).toBe(A);
    }
    expect(sessionMarks()).toEqual(['session_file_read_ms', 'session_decrypted_ms']);
    expect(fetchSpy.mock.calls.length).toBe(0);
  });

  it('no session file opens on local, with no decrypt mark', async () => {
    expect(await applyBootScope({ client })).toBeNull();
    expect(getActiveScope()).toBe('local');
    expect(sessionMarks()).toEqual(['session_file_read_ms']);
  });

  it('a broken session file, or one holding only a sign-in verifier, opens on local', async () => {
    await writeFile(paths.sessionPath(), Buffer.from('not-encrypted-bytes'));
    expect(await applyBootScope({ client })).toBeNull();
    expect(sessionMarks()).toEqual(['session_file_read_ms']);
    await saveJson(`${key}-code-verifier`, 'v');
    expect(await applyBootScope({ client })).toBeNull();
    expect(getActiveScope()).toBe('local');
  });

  it('two accounts on one computer: each launch opens on the one signed in last', async () => {
    await saveJson(key, session(A, now() + 3600));
    expect(await applyBootScope({ client })).toBe(A);
    await saveJson(key, session(B, now() + 3600));
    launch();
    expect(await applyBootScope({ client })).toBe(B);
    expect(getActiveScope()).toBe(B);
  });

  it('the marks carry times only, nothing of the session', async () => {
    await saveJson(key, session(A, now() + 3600));
    await applyBootScope({ client });
    for (const v of Object.values(startupMarkProps())) expect(Number.isInteger(v)).toBe(true);
  });
});
