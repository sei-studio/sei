import { isBuiltin } from 'node:module';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUNDLE_FILE, BUNDLE_URL_TOKEN, bundleSupabase, supabaseBundlePlugin } from './supabaseBundle.mjs';

const require = createRequire(import.meta.url);
let dir;
let built;

beforeAll(async () => {
  built = await bundleSupabase();
  // Outside the repo: nothing the bundle still required could resolve here.
  dir = mkdtempSync(path.join(tmpdir(), 'sei-supabase-bundle-'));
  writeFileSync(path.join(dir, BUNDLE_FILE), built.code);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('bundleSupabase (261231)', () => {
  it('needs nothing but Node itself', () => {
    expect(built.externals.filter((m) => !isBuiltin(m))).toEqual([]);
    expect(built.inputs.length).toBeGreaterThan(20); // the files a launch no longer opens
  });

  it('exports what the package exports and makes a client on the same storage key', () => {
    const pkg = require('@supabase/supabase-js');
    const one = require(path.join(dir, BUNDLE_FILE));
    expect(Object.keys(one).sort()).toEqual(Object.keys(pkg).sort());
    const make = (sdk) =>
      sdk.createClient('https://api.sei.gg/supabase', 'k', { auth: { persistSession: false, autoRefreshToken: false } });
    // A different key would sign every user out on update.
    expect(make(one).auth.storageKey).toBe(make(pkg).auth.storageKey);
    expect(one.AuthError.name).toBe(pkg.AuthError.name);
  });
});

describe('supabaseBundlePlugin', () => {
  it('emits the file and puts its URL into supabaseSdk.ts, and nowhere else', async () => {
    const plugin = supabaseBundlePlugin();
    const ctx = {
      emitFile: vi.fn(() => 'REF'),
      error: (m) => {
        throw new Error(m);
      },
    };
    await plugin.buildStart.call(ctx);
    expect(ctx.emitFile).toHaveBeenCalledWith(expect.objectContaining({ type: 'asset', fileName: BUNDLE_FILE }));
    const src = `const u = ${BUNDLE_URL_TOKEN} as string`;
    expect(plugin.transform.call(ctx, src, '/repo/src/main/auth/supabaseSdk.ts').code).toBe(
      'const u = import.meta.ROLLUP_FILE_URL_REF as string',
    );
    expect(plugin.transform.call(ctx, src, 'C:\\repo\\src\\main\\auth\\supabaseSdk.ts').code).toContain('REF');
    expect(plugin.transform.call(ctx, src, '/repo/src/main/env.ts')).toBeNull();
    // A renamed token would quietly ship the slow path: the build fails instead.
    expect(() => plugin.transform.call(ctx, 'const u = 1', '/repo/src/main/auth/supabaseSdk.ts')).toThrow(/not found/);
  });
});
