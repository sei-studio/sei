/**
 * The supabase-js package, loaded on first use (T780, launch speed).
 *
 * A static import put supabase-js and its sub-packages (auth-js, realtime-js,
 * postgrest-js, storage-js, functions-js, phoenix: about 50 files) in main's
 * import, in front of the first window. Nothing before the window needs it:
 * the first client is made in the boot-scope step (persistedSessionUserId),
 * after the window exists. So the package loads the first time a client is
 * made instead.
 *
 * Synchronous on purpose: getClient() and the other client factories are
 * synchronous and have ~100 callers. `bundleRequire` (createRequire anchored
 * to this bundle, never the cwd: see bundleRequire.ts) loads the package's
 * CommonJS build (its `require` export), the same code as the ESM build. Every
 * main-process runtime use goes through here, so only one copy of the package
 * is ever loaded. Tests mock this module.
 *
 * 261231: a build ships the package as one file inside app.asar
 * (scripts/lib/supabaseBundle.mjs), because the ~40 files of the installed
 * package sit unpacked on disk and each had to be opened during the launch.
 * The installed package is the fallback, and what dev tests load.
 */
import { fileURLToPath } from 'node:url';
import type * as SupabaseJs from '@supabase/supabase-js';
import { bundleRequire } from '../bundleRequire';
import { markStartup } from '../startupMarks';

let sdk: typeof SupabaseJs | null = null;

/** file: URL of the one-file copy, filled in by the main build; undefined outside one. */
const BUNDLE_URL = import.meta.env.SEI_SUPABASE_BUNDLE as string | undefined;

/** The one-file copy, else the installed package. */
export function loadSupabaseSdk(bundleUrl: string | undefined = BUNDLE_URL): typeof SupabaseJs {
  if (bundleUrl) {
    try {
      const one = bundleRequire()(fileURLToPath(bundleUrl)) as typeof SupabaseJs;
      // An empty file loads fine, as {}: nobody could sign in on it.
      if (typeof one.createClient !== 'function') throw new Error('it has no createClient');
      return one;
    } catch (err) {
      markStartup('supabase_package_fallback');
      console.warn(`[sei] supabase-js bundle not loaded, using the package: ${(err as Error).message}`);
    }
  }
  return bundleRequire()('@supabase/supabase-js') as typeof SupabaseJs;
}

export function supabaseSdk(): typeof SupabaseJs {
  if (!sdk) {
    markStartup('supabase_load_start');
    sdk = loadSupabaseSdk();
    markStartup('supabase_loaded');
  }
  return sdk;
}
