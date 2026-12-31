#!/usr/bin/env node
// CI, after electron-builder: the one-file supabase-js is inside every built
// app and works (scripts/lib/packagedSupabase.mjs).
//
//   node scripts/check-packaged-supabase.mjs release --expect 1
//
// --expect is the number of built apps (macOS builds two, arm64 and x64).
import { checkAsar, findAsars } from './lib/packagedSupabase.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--expect');
const expected = at >= 0 ? Number(args[at + 1]) : NaN;
const dir = args[0];
if (!dir || dir.startsWith('--') || !(expected >= 1)) {
  console.error('usage: check-packaged-supabase.mjs <dir> --expect <number of apps>');
  process.exit(2);
}
try {
  const archives = findAsars(dir);
  if (archives.length !== expected) {
    throw new Error(`expected ${expected} app.asar under ${dir}, found ${archives.length}: ${archives.join(', ') || 'none'}`);
  }
  for (const a of archives) console.log(`packaged supabase-js OK (${process.platform}): ${a}, ${checkAsar(a)} bytes, client created`);
} catch (err) {
  console.log(`::error::${err.message}`);
  process.exit(1);
}
