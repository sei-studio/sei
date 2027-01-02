// Checks the one-file supabase-js (supabaseBundle.mjs) in a PACKAGED app. When
// it is missing or broken the app falls back to the installed package and
// still starts, so no launch test would notice. This takes the file out of
// app.asar, loads it from an empty temp folder and makes a client.
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BUNDLE_FILE } from './supabaseBundle.mjs';

const require = createRequire(import.meta.url);
// electron-builder's own copy, the one that wrote the archive.
const asar = createRequire(require.resolve('app-builder-lib/package.json'))('@electron/asar');

/** Every app.asar below `dir`. */
export function findAsars(dir) {
  const found = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name === 'app.asar') found.push(p);
      else if (e.isDirectory() && e.name !== 'app.asar.unpacked' && e.name !== 'node_modules') walk(p);
    }
  };
  walk(dir);
  return found.sort();
}

/** Throws, naming the archive, unless its supabase-js file loads and makes a client. Returns the file's size. */
export function checkAsar(archive) {
  // asar splits the path on the platform's own separator.
  const inside = path.join('dist', 'main', BUNDLE_FILE);
  const fail = (why) => {
    throw new Error(`${archive}: dist/main/${BUNDLE_FILE} ${why}`);
  };
  let stat;
  try {
    stat = asar.statFile(archive, inside);
  } catch (err) {
    fail(`is missing (${err.message})`);
  }
  if (!stat) fail('is missing');
  if (stat.unpacked) fail('is unpacked, it has to be inside the archive');
  const code = asar.extractFile(archive, inside);
  const dir = mkdtempSync(path.join(tmpdir(), 'sei-packaged-supabase-'));
  try {
    const file = path.join(dir, BUNDLE_FILE);
    writeFileSync(file, code);
    let sdk;
    try {
      sdk = require(file);
    } catch (err) {
      fail(`does not load: ${err.message}`);
    }
    if (typeof sdk.createClient !== 'function') fail('has no createClient');
    const client = sdk.createClient('https://example.invalid/supabase', 'k', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    if (typeof client?.auth?.getSession !== 'function') fail('makes no working client');
    return code.length;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
