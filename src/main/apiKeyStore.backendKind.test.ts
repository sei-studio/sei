/**
 * ai_backend_kind change notification (260721).
 *
 * Analytics stamps a cached backend kind on every event; the cache is fed by
 * onAiBackendKindChanged. These tests pin that EVERY writer of ai_backend_kind
 * fires the listener, because the live bug was exactly one writer
 * (applyCloudDefaultForSignIn, the first-sign-in cloud default) persisting the
 * flip without telling analytics — a brand-new cloud user's whole first
 * session shipped stamped backend:'local'.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (_k: string) => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { _setUserDataOverride, setActiveScope } from './paths';
import {
  setAiBackendKind,
  getAiBackendKind,
  hasApiKey,
  applyCloudDefaultForSignIn,
  ensureCloudDefaultForSignedIn,
  onAiBackendKindChanged,
  _resetAiBackendKindListenersForTests,
} from './apiKeyStore';

let tmp: string;
let seen: string[];

beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-backendkind-test-'));
  _setUserDataOverride(tmp);
  _resetAiBackendKindListenersForTests();
  seen = [];
  onAiBackendKindChanged((kind) => seen.push(kind));
});

afterEach(async () => {
  _resetAiBackendKindListenersForTests();
  _setUserDataOverride(null);
  setActiveScope('local');
  if (tmp) { try { await rm(tmp, { recursive: true, force: true }); } catch { /* swallow */ } }
});

describe('onAiBackendKindChanged', () => {
  it('fires on the explicit switch (setAiBackendKind)', async () => {
    await setAiBackendKind('cloud-proxy');
    expect(seen).toEqual(['cloud-proxy']);
    await setAiBackendKind('local');
    expect(seen).toEqual(['cloud-proxy', 'local']);
  });

  it('fires when the sign-in cloud default actually writes', async () => {
    await applyCloudDefaultForSignIn();
    expect(seen).toEqual(['cloud-proxy']);
    expect(await getAiBackendKind()).toBe('cloud-proxy');
    // Idempotent: already cloud-proxy → no write, no notification.
    await applyCloudDefaultForSignIn();
    expect(seen).toEqual(['cloud-proxy']);
  });

  it('does not fire when an explicit user choice blocks the sign-in default', async () => {
    await setAiBackendKind('local', 'user');
    seen.length = 0;
    await applyCloudDefaultForSignIn();
    expect(seen).toEqual([]);
    expect(await getAiBackendKind()).toBe('local');
  });

  it('fires when the boot self-heal writes for a signed-in scope', async () => {
    setActiveScope('11111111-1111-4111-8111-111111111111');
    await ensureCloudDefaultForSignedIn();
    expect(seen).toEqual(['cloud-proxy']);
  });

  it("T823: a key saved for another provider still says API key, at boot and at sign-in", async () => {
    // ChatGPT plan in use, an OpenAI key kept in the slot, no recorded choice.
    setActiveScope('22222222-2222-4222-8222-222222222222');
    const { paths } = await import('./paths');
    const { updateConfig } = await import('./configStore');
    await updateConfig((c) => ({ ...c, provider: 'chatgpt' }));
    await writeFile(paths.apiKeyPath(), 'x');
    const blob = createHash('sha256').update('x').digest('hex');
    await writeFile(`${paths.apiKeyPath()}.owner`, JSON.stringify({ provider: 'openai', blob }));
    expect(await hasApiKey()).toBe(false);
    await ensureCloudDefaultForSignedIn();
    await applyCloudDefaultForSignIn();
    expect(await getAiBackendKind()).toBe('local');
    expect(seen).toEqual([]);
  });

  it('260929: a switch while the sign-in default is checking writes it to the profile it read', async () => {
    const A = '11111111-1111-4111-8111-111111111111';
    const B = '22222222-2222-4222-8222-222222222222';
    setActiveScope(A);
    const pending = applyCloudDefaultForSignIn();
    setActiveScope(B); // the account changes while hasApiKey() is awaited
    await pending;
    expect(await getAiBackendKind()).toBe('local'); // B untouched
    expect(seen).toEqual([]); // B is active: nothing to announce
    setActiveScope(A);
    expect(await getAiBackendKind()).toBe('cloud-proxy');
  });

  it('a throwing listener never breaks the config write', async () => {
    onAiBackendKindChanged(() => {
      throw new Error('boom');
    });
    await setAiBackendKind('cloud-proxy');
    expect(await getAiBackendKind()).toBe('cloud-proxy');
    expect(seen).toEqual(['cloud-proxy']);
  });
});
