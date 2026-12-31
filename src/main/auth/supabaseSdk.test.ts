/**
 * T780: supabase-js loads on first use through supabaseSdk() (a bundle-anchored
 * require), not as a static import in main's launch graph.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resetStartupMarksForTest, startupMark, startupMarkProps } from '../startupMarks';
import { loadSupabaseSdk, supabaseSdk } from './supabaseSdk';

const origCwd = process.cwd();
const here = path.dirname(fileURLToPath(import.meta.url));

describe('supabaseSdk', () => {
  afterEach(() => process.chdir(origCwd));

  it('loads supabase-js from the bundle location (cwd `/`, like a Finder launch) and keeps one copy', () => {
    process.chdir('/');
    const sdk = supabaseSdk();
    expect(typeof sdk.createClient).toBe('function');
    expect(supabaseSdk()).toBe(sdk);
    const client = sdk.createClient('https://stub.supabase.co', 'stub-anon-key', {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    expect(typeof client.from).toBe('function');
    expect(typeof client.auth.getSession).toBe('function');
  });

  it('loads the one-file copy a build ships, and the package when that file is missing or broken (261231)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = mkdtempSync(path.join(tmpdir(), 'sei-sdk-'));
    try {
      const good = path.join(dir, 'good.cjs');
      const broken = path.join(dir, 'broken.cjs');
      const empty = path.join(dir, 'empty.cjs');
      writeFileSync(good, 'module.exports = { createClient() {}, oneFile: true };');
      writeFileSync(broken, 'module.exports = {');
      writeFileSync(empty, '');
      resetStartupMarksForTest();
      expect(loadSupabaseSdk(pathToFileURL(good).href)).toHaveProperty('oneFile', true);
      expect(warn).not.toHaveBeenCalled();
      expect(startupMark('supabase_package_fallback')).toBeUndefined();
      const pkg = loadSupabaseSdk('');
      for (const f of [broken, empty, path.join(dir, 'missing.cjs')]) {
        resetStartupMarksForTest();
        expect(loadSupabaseSdk(pathToFileURL(f).href), f).toBe(pkg);
        // The only trace a user's machine leaves: it travels with app_first_view.
        expect(startupMarkProps(), f).toHaveProperty('supabase_package_fallback_ms');
      }
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      resetStartupMarksForTest();
      warn.mockRestore();
      log.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is the only runtime import of supabase-js in main (type imports aside)', () => {
    // A static value import anywhere in main puts the package back in front
    // of the first window; a second runtime import loads a second copy.
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name !== '__fixtures__') walk(p);
          continue;
        }
        if (!/\.ts$/.test(ent.name) || /\.test\.ts$/.test(ent.name) || p === path.join(here, 'supabaseSdk.ts')) continue;
        const src = readFileSync(p, 'utf8');
        const valueImport = /import\s+(?!type\b)[^;]*?from\s+['"]@supabase\/supabase-js['"]/;
        const dynamicImport = /import\(\s*['"]@supabase\/supabase-js['"]\s*\)/;
        if (valueImport.test(src) || dynamicImport.test(src)) offenders.push(path.relative(path.join(here, '..'), p));
      }
    };
    walk(path.join(here, '..'));
    expect(offenders).toEqual([]);
  });
});

