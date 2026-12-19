/**
 * The boot's one-shot data migrations and self-heals (main/index.ts steps
 * 0b to 1b-2), run in order after the profile scope is known and before the
 * skin server, the bot supervisor and the IPC handlers.
 *
 * T723 (launch speed, 261219): on every launch, also when nothing needs
 * migrating, these used to read and parse the profile's config.json five
 * times (one per gate) and list the whole character library (every character
 * file, one after the other) to find the three shipped characters. Main's
 * thread is busy loading the window then, so each awaited read also waited
 * its turn behind that work. Now:
 *   - config.json is read once, after the partition move and before the
 *     first gate, and that snapshot answers every gate. Each step's gate is a
 *     key only that step writes, and every write still goes through
 *     updateConfig, which re-reads the file under its lock and re-checks the
 *     gate, so a stale snapshot can only cost a redundant check, never a lost
 *     or doubled write. If the read itself fails, each step reads for itself
 *     as before (same error, same place).
 *   - the defaults heal reads only the three shipped characters' files, in
 *     parallel (migration.ts loadLocalDefaultCopies).
 * Every migration still runs, in the same order, with the same marker checks,
 * so a profile from any older version gets all of them. A failure in one step
 * is logged with the same message and the next step runs, as before.
 */
import { runFirstLaunchMigration, runUuidRenameMigration, runDefaultsToWorldMigration } from './migration';
import { migrateGlobalToProfile } from './profile/partitionMigration';
import { applyLocaleDetection } from './localeDetect';
import { ensureCloudDefaultForSignedIn } from './apiKeyStore';
import { backfillTotalPlaytimeOnce, loadConfig } from './configStore';
import type { UserConfig } from '../shared/characterSchema';

export interface BootMigrationsResult {
  /** Wall ms per step, in run order (log line and field read). */
  stepsMs: Record<string, number>;
  /** False when the single config read failed and the steps read for themselves. */
  configShared: boolean;
}

export async function runBootMigrations(
  log: { warn: (m: string) => void } = { warn: (m) => console.warn(`[sei] ${m}`) },
): Promise<BootMigrationsResult> {
  const stepsMs: Record<string, number> = {};
  let at = performance.now();
  const lap = (name: string): void => {
    const now = performance.now();
    stepsMs[name] = Math.round(now - at);
    at = now;
  };

  // 0b. One-shot global→profile partition. Relocates a pre-existing install's
  //     global per-account data (config, characters, skins, portraits, memory,
  //     api key, sync queue, trackers) into the active scope. Idempotent via
  //     profiles-partitioned.json. MUST run BEFORE the legacy migrations and
  //     default-seeding below so they operate on the profile-scoped layout
  //     (and before the config snapshot: it moves config.json).
  try {
    await migrateGlobalToProfile();
  } catch (err) {
    log.warn(`partition migration failed: ${(err as Error).message}`);
  }
  lap('partition');

  // 1. Migration before any character is summoned (D-10). Never touches the
  //    profile config.
  try { await runFirstLaunchMigration(); }
  catch (err) { log.warn(`migration failed: ${(err as Error).message}`); }
  lap('first_launch');

  // The one config read the gates below share (see the header). A failed read
  // leaves it undefined, and each step then loads the config itself.
  let config: UserConfig | undefined;
  try { config = await loadConfig(); }
  catch { config = undefined; }
  lap('config');

  // 1a. Slug→UUID rename (Phase 11 D-23). Idempotent via
  //     <userData>/migration-uuid-rename.json. MUST run BEFORE botSupervisor
  //     is wired (Pitfall 7: rename mid-summon would corrupt skinServer
  //     state) and BEFORE any cloud-mirror call could fire (Plan 11-07/08
  //     gate on isCloudWriteAllowed()). Runs AFTER runFirstLaunchMigration
  //     so a migrated sui/lyra/clawd carries its new UUID downstream into
  //     the seed step. Also runs the added_default_ids backfill.
  try { await runUuidRenameMigration({ config }); }
  catch (err) { log.warn(`uuid-rename migration failed: ${(err as Error).message}`); }
  lap('uuid_rename');

  // 1b. 260707: sui/lyra/marv ship NO bundle baseline. They are ordinary
  // user-owned public World characters, delivered like any other public
  // character (World tab + cache-on-demand from their cloud rows). Fresh
  // installs hold no local copy at all; the only local-copy population left is
  // pre-0.4 installs that once seeded `is_default:true` copies.
  //
  // 1b-1. Convert any leftover local `is_default` copy of the three into the
  // normal owned/public World shape (is_default:false, owner =
  // DEFAULT_CHARACTERS_OWNER, kind:'custom', cloud_updated_at:null). After the
  // flip, cache-on-demand's refreshFromCloud pulls the authoritative persona /
  // portrait / skin from the cloud row on next open — no bundle re-assert
  // needed. Idempotent (state-gated heal + config.defaults_to_world_migrated);
  // a no-op on a fresh install that has no is_default files.
  try { await runDefaultsToWorldMigration(config); }
  catch (err) { log.warn(`defaults→world migration failed: ${(err as Error).message}`); }
  lap('defaults_to_world');

  // 1b-4. First-launch UI language detection (260816, china-compat): a
  // Chinese system locale switches the UI to zh, once, only while the user
  // has never chosen a language. See localeDetect.ts for the exact rule.
  // Never throws.
  await applyLocaleDetection(config);
  lap('locale');

  // 1b-3. Cloud-default self-heal. The signed-in→cloud default is written on the sign-in
  // TRANSITION only; a session-restore launch re-points the scope at
  // boot, so that transition never re-fires and a profile stuck on the schema
  // default 'local' (e.g. last signed in on a build predating the default) would
  // keep showing BYOK. Flip a signed-in, key-less 'local' profile to cloud-proxy
  // here. No-op for signed-out, already-cloud, or genuine BYOK (key present).
  try { await ensureCloudDefaultForSignedIn(config); }
  catch (err) { log.warn(`ensureCloudDefaultForSignedIn failed: ${(err as Error).message}`); }
  lap('cloud_default');

  // 1b-2. One-time backfill of the profile-wide cumulative playtime total from
  // existing characters' playtime_ms (so historical time shows in the UsageBar
  // tooltip). Idempotent via the `total_playtime_backfilled` config flag. Runs
  // after seeding (characters exist) and before botSupervisor is wired so no
  // session can race the read-modify-write.
  try { await backfillTotalPlaytimeOnce(config); }
  catch (err) { log.warn(`playtime backfill failed: ${(err as Error).message}`); }
  lap('playtime');

  return { stepsMs, configShared: config !== undefined };
}
