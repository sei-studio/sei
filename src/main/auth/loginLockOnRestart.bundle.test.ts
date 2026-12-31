/**
 * 261231: every restart / sign-in / sign-out test of loginLockOnRestart.test.ts
 * again, on the one-file supabase-js a build ships (scripts/lib/supabaseBundle.mjs)
 * instead of the installed package.
 */
import { afterAll, expect, it, vi } from 'vitest';

const shipped = vi.hoisted(() => ({ dir: '', loads: 0 }));

vi.mock('@supabase/supabase-js', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { bundleSupabase, BUNDLE_FILE } = await import('../../../scripts/lib/supabaseBundle.mjs');
  const { loadSupabaseSdk } = await vi.importActual<typeof import('./supabaseSdk')>('./supabaseSdk');
  shipped.dir = mkdtempSync(path.join(tmpdir(), 'sei-supabase-login-'));
  const file = path.join(shipped.dir, BUNDLE_FILE);
  writeFileSync(file, (await bundleSupabase()).code);
  shipped.loads += 1;
  return { ...loadSupabaseSdk(pathToFileURL(file).href) };
});

await import('./loginLockOnRestart.test');

it('ran on the shipped file', () => {
  expect(shipped.loads).toBe(1);
});

afterAll(async () => {
  const { rmSync } = await import('node:fs');
  rmSync(shipped.dir, { recursive: true, force: true });
});
