/**
 * Canonical userData path resolution. ALL `<userData>/...` reads/writes
 * across main process must funnel through here so test harnesses can
 * later override `userDataOverride` if needed.
 *
 * Source: CONTEXT D-09 (paths under app.getPath('userData')).
 *
 * ── Per-profile partitioning (260603) ──────────────────────────────────────
 * Local data is partitioned by ACCOUNT SCOPE so that signing into a different
 * Supabase account (or the pre-login anonymous state) gets a fully isolated
 * bucket. There are two tiers of path:
 *
 *   DEVICE-GLOBAL  — one per install, shared across every account on the
 *     machine: the Supabase session blob (it IS the auth identity, so it can't
 *     live under an account it identifies), the MC-install wizard state, logs,
 *     temp files, and the legacy slug→UUID migration marker. These resolve
 *     from `userDataRoot()`.
 *
 *   PROFILE-SCOPED — one per account: config (mc_username / preferred_name /
 *     provider / api-backend kind), the BYOK api key, characters, skins,
 *     portraits, the (local-only, never-cloud) memory store, the cloud sync
 *     queue, the defaults-seeded tracker, and the local→cloud "modal shown"
 *     flag. These resolve from `profileRoot()` =
 *     `<userData>/profiles/<scopeId>/…`.
 *
 * `scopeId` is either the literal `'local'` (anonymous / signed-out) or a
 * Supabase auth user UUID. Switching accounts re-points `profileRoot()` at a
 * different directory, which is what makes a different account "start fresh
 * like a new install" — the per-account stores simply aren't there.
 */
import { app } from 'electron';
import path from 'node:path';

let userDataOverride: string | null = null;

/** TEST-ONLY: override userData root. Production code must not call this. */
export function _setUserDataOverride(p: string | null): void {
  userDataOverride = p;
}

function userDataRoot(): string {
  return userDataOverride ?? app.getPath('userData');
}

/** The anonymous / signed-out profile scope. */
export const SCOPE_LOCAL = 'local';

const SCOPE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let activeScopeId: string = SCOPE_LOCAL;

/**
 * Set the active profile scope. Accepts a Supabase auth user UUID or the
 * literal `'local'` (and `null`, treated as `'local'`). Any other value throws
 * — the scope id is path-joined into `profiles/<scopeId>`, so a slug with a
 * slash or `..` would escape the userData root. UUIDs and `'local'` are the
 * only shapes the auth layer ever produces.
 */
export function setActiveScope(scopeId: string | null): void {
  if (scopeId == null || scopeId === SCOPE_LOCAL) {
    activeScopeId = SCOPE_LOCAL;
    return;
  }
  if (!SCOPE_UUID_RE.test(scopeId)) {
    throw new Error(`Invalid profile scope id (expected UUID or 'local'): ${scopeId}`);
  }
  activeScopeId = scopeId.toLowerCase();
}

/** The currently-active profile scope id (`'local'` or a user UUID). */
export function getActiveScope(): string {
  return activeScopeId;
}

/** Absolute path to the active profile's data root. */
function profileRootDir(): string {
  return path.join(userDataRoot(), 'profiles', activeScopeId);
}

/** Absolute path to a specific profile's data root (scope-independent). */
export function profileRootFor(scopeId: string): string {
  const safe = scopeId === SCOPE_LOCAL || SCOPE_UUID_RE.test(scopeId);
  if (!safe) throw new Error(`Invalid profile scope id: ${scopeId}`);
  return path.join(userDataRoot(), 'profiles', scopeId.toLowerCase());
}

export const paths = {
  // ── Device-global (one per install, never per-account) ───────────────────
  userData: userDataRoot,
  /** Root of the `profiles/` tree (device-global container of all scopes). */
  profilesDir: () => path.join(userDataRoot(), 'profiles'),
  sessionPath: () => path.join(userDataRoot(), 'session.bin'),
  logsDir: () => path.join(userDataRoot(), 'logs'),
  // 261104 SeiLink: installed room art packs (<dir>/<presetId>/manifest.json).
  // Device-global, not per profile: art is the same for every account.
  seilinkPacksDir: () => path.join(userDataRoot(), 'seilink', 'packs'),
  // 261105 Anima: downloaded face sets (packs/<an-id>/) and which character
  // uses which (index.json). Device-global: packs are content-addressed by
  // the portrait, the same for every account that sees her.
  animaDir: () => path.join(userDataRoot(), 'anima'),
  // Wizard state JSON. Persists which MC installs the user ticked,
  // `hasRunOnce` (gates the first-launch modal vs the settings-reopen flow),
  // and the last skin-server port (used for port-drift detection on bootstrap).
  // Device-global: the linked MC installs are a property of the MACHINE, not
  // the signed-in account.
  wizardStatePath: () => path.join(userDataRoot(), 'skin-setup-state.json'),
  // D-23 / RESEARCH §Pattern 6: idempotency marker for the slug→UUID rename.
  // Device-global — the legacy on-disk format predates per-account profiles.
  migrationManifestPath: () => path.join(userDataRoot(), 'migration-uuid-rename.json'),
  // In-app updater state (quick/260604-uoy). Records the last-launched version
  // and any stashed post-update "what's new" changelog so it can be shown on
  // the next launch. DEVICE-GLOBAL by design: the installed app version is a
  // property of the MACHINE/install, not of any signed-in account — it must
  // survive account switches and sign-outs (mirrors wizardStatePath's tier).
  updateStatePath: () => path.join(userDataRoot(), 'update-state.json'),
  // Notices inbox state (260725). Caches the last-fetched notices feed plus the
  // announced/read id sets that drive the auto-open-once rule and the unread
  // dots. DEVICE-GLOBAL for the same reason as updateStatePath: a notice is an
  // announcement to the INSTALL, delivered on the same cadence as the update
  // check, and must not re-announce itself on every account switch.
  noticesStatePath: () => path.join(userDataRoot(), 'notices.json'),
  // 261231 (T891): the last Ollama model the player was told is too slow for
  // games (ollamaGameNotice.ts). Device-global: it is about this computer.
  ollamaNoticePath: () => path.join(userDataRoot(), 'ollama-notice.json'),
  // 260603: one-shot marker that the global→profile partition has run for
  // this install. Device-global (the partition is a one-time layout upgrade).
  partitionMarkerPath: () => path.join(userDataRoot(), 'profiles-partitioned.json'),
  // 261023: which accounts were already offered the own-key (local profile)
  // import on this device. Device-global like the local profile it is about:
  // the offer is for whoever signs in here, and must not repeat every launch.
  localImportOfferedPath: () => path.join(userDataRoot(), 'local-import-offered.json'),

  // ── Anti-abuse / DDOS-guard (260603) — DEVICE-GLOBAL by design ────────────
  // These describe the MACHINE, not any signed-in account, so they MUST stay
  // in the device-global tier and survive account switches / sign-outs — never
  // under profiles/<scope>/.

  // Random, locally-generated UUID v4 (NOT hardware fingerprinting, NOT PII)
  // backing the device-global trial-claim gate (one trial per device OR per
  // account, whichever is more restrictive).
  deviceIdPath: () => path.join(userDataRoot(), 'device-id.json'),

  // Rolling-window log of signup ATTEMPT timestamps (no emails / no PII) that
  // backs the escalating per-device account-creation cooldown.
  signupAttemptsPath: () => path.join(userDataRoot(), 'signup-attempts.json'),

  // 261017 (issue #46): the ChatGPT-plan `ext_agent_host_id` (urn:uuid:v4).
  // DEVICE-GLOBAL: the SIWC docs define it per HOST (the machine the app runs
  // on), stable across sign-ins and accounts. Opaque, not a credential.
  chatgptHostIdPath: () => path.join(userDataRoot(), 'chatgpt-host-id.json'),
  // 261023: "Continue with ChatGPT" Sei-login registration (issued client id,
  // subject, email, last ID token as the reauth hint), so the next login on
  // this machine reuses the client the proxy already trusts (one step, no
  // email code). DEVICE-GLOBAL because it is read while signed out.
  // safeStorage-encrypted; holds no access or refresh token.
  chatgptLoginRegistrationPath: () => path.join(userDataRoot(), 'chatgpt-login-registration.bin'),

  // ── Profile-scoped (one per account; re-points on account switch) ─────────
  /** Active profile's data root. */
  profileRoot: profileRootDir,
  configPath: () => path.join(profileRootDir(), 'config.json'),
  /** Avatar library rows this profile will not download again (failed import, refused delete). */
  avatarLibrarySkipPath: () => path.join(profileRootDir(), 'avatar-library-skip.json'),
  /** Stand-in voices for a free ElevenLabs key (voice/freePlanVoice.ts). */
  freePlanVoicesPath: () => path.join(profileRootDir(), 'free-plan-voices.json'),
  charactersDir: () => path.join(profileRootDir(), 'characters'),
  characterPath: (id: string) => path.join(profileRootDir(), 'characters', `${id}.json`),
  characterPortraitPath: (id: string) => path.join(profileRootDir(), 'characters', `${id}.png`),
  indexPath: () => path.join(profileRootDir(), 'characters', 'index.json'),
  apiKeyPath: () => path.join(profileRootDir(), 'api_key.bin'),
  // 261017 (issue #46): ChatGPT-plan registrations + token sets, encrypted
  // with safeStorage (like api_key.bin). Profile-scoped like the BYOK key.
  chatgptAccountsPath: () => path.join(profileRootDir(), 'chatgpt_accounts.bin'),
  // BYOK ElevenLabs voice key (260725) — same safeStorage-encrypted blob
  // pattern as api_key.bin, profile-scoped for the same reason.
  elevenLabsKeyPath: () => path.join(profileRootDir(), 'elevenlabs_key.bin'),
  // 261103: the user's own Fish Audio API key (Local voice > Fish Audio), the
  // same safeStorage-encrypted blob pattern.
  fishKeyPath: () => path.join(profileRootDir(), 'fish_audio_key.bin'),
  memoryDir: (characterId: string) => path.join(profileRootDir(), 'memory', characterId),
  // 260725 knowledge: user-uploaded reference files injected into every AI
  // surface (chat / voice / chess / Minecraft bot). Deliberately OUTSIDE
  // memoryDir so resetMemoryForCharacter (which rm -rf's the memory dir)
  // never wipes user-provided knowledge. Layout: index.json manifest +
  // <entryUuid>.md content files (filenames are always our own UUIDs — an
  // uploaded file's name never becomes a path component).
  knowledgeDir: (characterId: string) => path.join(profileRootDir(), 'knowledge', characterId),
  // 260804 avatar: an imported Live2D model (extracted zip + manifest.json)
  // for the character's always-on-top avatar overlay tile. Outside memoryDir
  // for the same reason as knowledgeDir (reset-memory must never wipe it).
  // The model's own file tree keeps its original names (a model3.json
  // references textures/expressions by relative path), so entry names are
  // sanitized at IMPORT time (avatarStore) rather than validated here.
  avatarsDir: (characterId: string) => path.join(profileRootDir(), 'avatars', characterId),
  // 261104 SeiLink: a companion's room state (RoomState JSON, a few KB).
  // Outside memoryDir so a memory reset keeps her room. The id is validated
  // by roomStore (UUID) before this is called.
  seilinkRoomPath: (characterId: string) => path.join(profileRootDir(), 'seilink', 'rooms', `${characterId}.json`),
  // T845: where everybody is in the town of the island home. One file for the
  // whole party; never in a character's own data, which can be shared.
  townPath: () => path.join(profileRootDir(), 'town', 'town.json'),
  // T845: what the player has on the island: coins, parts, houses, land. Kept
  // apart from town.json, which may be lost without harm.
  growthPath: () => path.join(profileRootDir(), 'town', 'growth.json'),
  // Per-persona skin PNG storage. Files live under
  // <profileRoot>/skins/<personaId>.png. The persona id has already been
  // validated by main/ipc.ts's IdSchema (kebab-case slug regex, no '.', '/',
  // or '\\') before any of these path-builders is invoked, so path.join's
  // normalization never has to deal with an escape-attempting component.
  skinsDir: () => path.join(profileRootDir(), 'skins'),
  skinPngPath: (personaId: string) => path.join(profileRootDir(), 'skins', `${personaId}.png`),

  // ── Phase 11 additions — Source: 11-RESEARCH §Component Responsibilities ──

  // D-28: portrait moves from inline base64 data URL to a file/object.
  // Local cache layout mirrors the Storage bucket layout:
  // <profileRoot>/portraits/<uuid>.png. The caller (Plan 11-06) is responsible
  // for validating that `uuid` is a UUID v4 before invoking, so path.join's
  // normalization never has to defend against escape-attempting components.
  portraitPath: (uuid: string) => path.join(profileRootDir(), 'portraits', `${uuid}.png`),
  portraitsDir: () => path.join(profileRootDir(), 'portraits'),
  // 261111: per-version copies of cloud portraits this profile has downloaded
  // (cloud/portraitCache.ts), so a portrait is fetched at most once per
  // version even after the character's own files are removed (reconcile
  // sweep, re-open from the World tab).
  portraitCacheDir: () => path.join(profileRootDir(), 'cache', 'portraits'),

  // Claude's Discretion (CONTEXT §sync retry queue shape):
  // JSON-file persistent queue mirroring apiKeyStore.ts atomic-write semantics.
  // Drained by syncWorker.ts (Plan 11-08) when network returns. Profile-scoped
  // so a different account never drains another account's queued cloud ops.
  syncQueuePath: () => path.join(profileRootDir(), 'sync-queue.json'),

  // 260516-x62 / 11-05: tracker of which bundled defaults (sui/lyra/clawd)
  // have been seeded into THIS profile, so user deletions persist per-account.
  defaultsSeededPath: () => path.join(profileRootDir(), 'defaults-seeded.json'),

  // Plan 11-18 (D-20): one-shot local→cloud migration modal "shown" flag.
  // Existence of this file means the user has already dismissed (or completed)
  // the auto-mount migration prompt at least once. Profile-scoped — each
  // account decides independently whether to push its local-only characters
  // to the cloud.
  migrationModalShownPath: () => path.join(profileRootDir(), 'migration-modal-shown.json'),

  // First-summon skin-setup nudge "shown" flag. Existence means the user has
  // already seen the one-time "run skin setup" prompt that fires when they
  // first try to summon a character. Profile-scoped (mirrors
  // migrationModalShownPath) so each account is nudged at most once; the
  // Settings → re-run setup entry remains available regardless.
  skinSetupPromptShownPath: () => path.join(profileRootDir(), 'skin-setup-prompt-shown.json'),
};
