import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUNDLE_FILE, bundleSupabase } from './supabaseBundle.mjs';

const require = createRequire(import.meta.url);
const asar = createRequire(require.resolve('app-builder-lib/package.json'))('@electron/asar');
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'check-packaged-supabase.mjs');

let root;
let good;
let n = 0;
beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'sei-packaged-test-'));
  good = (await bundleSupabase()).code;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A release folder with one app per entry; null = an app without the file. */
async function release(files, options = {}) {
  const dir = path.join(root, `r${n++}`);
  mkdirSync(dir);
  for (const [i, code] of files.entries()) {
    const src = path.join(root, `src${n}-${i}`);
    mkdirSync(path.join(src, 'dist', 'main'), { recursive: true });
    writeFileSync(path.join(src, 'dist', 'main', 'index.js'), '');
    if (code !== null) writeFileSync(path.join(src, 'dist', 'main', BUNDLE_FILE), code);
    const out = path.join(dir, `app${i}`, 'resources');
    mkdirSync(out, { recursive: true });
    await asar.createPackageWithOptions(src, path.join(out, 'app.asar'), options);
  }
  return dir;
}
const run = (dir, expected = 1) => {
  const r = spawnSync(process.execPath, [CLI, dir, '--expect', String(expected)], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};

describe('check-packaged-supabase', () => {
  it('passes when every app carries a working file', async () => {
    const r = run(await release([good, good]), 2);
    expect(r.out.match(/client created/g)).toHaveLength(2);
    expect(r.status).toBe(0);
  });

  it('fails and says why when the file is missing, empty, broken or outside the archive', async () => {
    for (const [files, options, why] of [
      [[null], {}, /::error::.*supabase-js\.cjs is missing/],
      [[''], {}, /::error::.*has no createClient/],
      [['module.exports = {'], {}, /::error::.*does not load/],
      [[good], { unpack: '*.cjs' }, /::error::.*is unpacked/],
    ]) {
      const r = run(await release(files, options));
      expect(r.out).toMatch(why);
      expect(r.status).toBe(1);
    }
  });

  it('fails when one of two apps lacks it, and when an app was not built at all', async () => {
    const half = run(await release([good, null]), 2);
    expect(half.out).toMatch(/app1.*is missing/);
    expect(half.status).toBe(1);
    expect(run(await release([]))).toMatchObject({ status: 1, out: expect.stringContaining('expected 1 app.asar') });
    expect(run(await release([good]), 2).status).toBe(1);
  });
});
