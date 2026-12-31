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
 */
import type * as SupabaseJs from '@supabase/supabase-js';
import { bundleRequire } from '../bundleRequire';
import { markStartup } from '../startupMarks';

let sdk: typeof SupabaseJs | null = null;

export function supabaseSdk(): typeof SupabaseJs {
  if (!sdk) {
    markStartup('supabase_load_start');
    sdk = bundleRequire()('@supabase/supabase-js') as typeof SupabaseJs;
    markStartup('supabase_loaded');
  }
  return sdk;
}
