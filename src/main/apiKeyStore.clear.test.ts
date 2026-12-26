/**
 * 260817 (china-compat W10) — clearApiKey.
 *
 * The provider-switch key wipe must UNLINK the key file: hasApiKey() is
 * file-existence based, so storing an encrypted empty string would still read
 * as "a key is saved" and bypass the LOCAL_NO_API_KEY guard (sending the OLD
 * vendor's key to the new provider). These tests pin unlink semantics and
 * idempotency.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (_k: string) => tmpdir() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
}));

import { _setUserDataOverride, setActiveScope } from './paths';
import { saveApiKey, loadApiKey, hasApiKey, clearApiKey, apiKeyProvider } from './apiKeyStore';
import { updateConfig } from './configStore';

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-apikey-clear-test-'));
  _setUserDataOverride(tmp);
});

afterEach(async () => {
  _setUserDataOverride(null);
  setActiveScope('local');
  if (tmp) { try { await rm(tmp, { recursive: true, force: true }); } catch { /* swallow */ } }
});

describe('clearApiKey (W10)', () => {
  it('removes a saved key so hasApiKey() flips false', async () => {
    await saveApiKey('sk-test-123');
    expect(await hasApiKey()).toBe(true);
    expect(await loadApiKey()).toBe('sk-test-123');

    await clearApiKey();
    expect(await hasApiKey()).toBe(false);
    await expect(loadApiKey()).rejects.toThrow(); // file gone, not empty
  });

  it('is idempotent: clearing with no key saved succeeds', async () => {
    expect(await hasApiKey()).toBe(false);
    await expect(clearApiKey()).resolves.toBeUndefined();
    expect(await hasApiKey()).toBe(false);
  });
});

// T823: an OpenAI key left behind by a quit during the check was later sent
// to Anthropic, because the slot did not say whose key it held.
describe('a key stays with its provider', () => {
  const use = (provider: string) => updateConfig((c) => ({ ...c, provider: provider as never }));

  it('is there for its own provider only', async () => {
    await use('anthropic');
    await saveApiKey('sk-openai', 'openai');
    expect(await apiKeyProvider()).toBe('openai');
    expect(await hasApiKey()).toBe(false);
    await expect(loadApiKey()).rejects.toThrow(/LOCAL_NO_API_KEY/);
    expect(await hasApiKey('openai')).toBe(true);
    await use('openai');
    expect(await hasApiKey()).toBe(true);
    expect(await loadApiKey()).toBe('sk-openai');
  });

  it('one saved by an older version (no owner) works as before, whatever the provider', async () => {
    await saveApiKey('sk-openai', 'openai');
    await saveApiKey('sk-old'); // the older version's write: the owner on disk is not its owner
    await use('gemini');
    expect(await apiKeyProvider()).toBeNull();
    expect(await hasApiKey()).toBe(true);
    expect(await loadApiKey()).toBe('sk-old');
  });

  it('an owner record never outlives its key', async () => {
    const { paths } = await import('./paths');
    const { writeFile } = await import('node:fs/promises');
    await saveApiKey('sk-openai', 'openai');
    // An older version writes only the key file.
    await writeFile(paths.apiKeyPath(), Buffer.from('sk-new'));
    expect(await apiKeyProvider()).toBeNull();
    expect(await loadApiKey('anthropic')).toBe('sk-new');
    await clearApiKey();
    expect(await apiKeyProvider()).toBeNull();
  });
});
