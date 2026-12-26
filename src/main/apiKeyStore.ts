/**
 * API key persistence via Electron safeStorage.
 *
 * Sources:
 *   - PATTERNS §src/main/apiKeyStore.ts
 *   - RESEARCH §Pattern 4 + Pitfall 3 (Linux basic_text fallback)
 *   - CONTEXT D-13
 *
 * SECURITY: This module is main-process only. The renderer NEVER imports
 * from here. Plaintext crosses to utilityProcess via MessagePortMain only.
 */
import { safeStorage } from 'electron';
import { readFile, writeFile, access, mkdir, unlink, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { paths, getActiveScope, SCOPE_LOCAL } from './paths';
import { loadConfig, updateConfig } from './configStore';
import type { UserConfig } from '../shared/characterSchema';

/**
 * Persist plaintext API key encrypted by OS keychain.
 * Note: We use raw fs.writeFile (with a tmp+rename to keep it atomic) instead
 * of the brain's atomicWrite helper because that helper writes utf8 strings —
 * the encrypted blob is binary and must be written as Buffer.
 *
 * T823: `provider` says whose key it is. The slot holds one key, and before
 * this nothing recorded the vendor, so a key saved for one provider could be
 * sent to another later. A key saved without it (older versions) has no known
 * owner and is used as before.
 */
export async function saveApiKey(plaintext: string, provider?: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('KEYCHAIN_UNAVAILABLE');
  }
  const buf = safeStorage.encryptString(plaintext);
  const target = paths.apiKeyPath();
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.tmp.${process.pid}.${Date.now()}`);
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await writeFile(tmp, buf);
    await rename(tmp, target);
  } catch (err) {
    try { await unlink(tmp); } catch {}
    throw err;
  }
  await unlink(ownerPath()).catch(() => undefined);
  if (provider) await writeFile(ownerPath(), JSON.stringify({ provider, blob: blobHash(buf) }), 'utf8');
}

/** Whose key the slot holds, beside it. Tied to that exact blob, so it can never describe another key. */
const ownerPath = (): string => `${paths.apiKeyPath()}.owner`;
const blobHash = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');

/** The provider the saved key belongs to; null with no key, or one whose owner is not known. */
export async function apiKeyProvider(): Promise<string | null> {
  try {
    const [blob, raw] = await Promise.all([readFile(paths.apiKeyPath()), readFile(ownerPath(), 'utf8')]);
    const owner = JSON.parse(raw) as { provider?: unknown; blob?: unknown };
    return typeof owner.provider === 'string' && owner.blob === blobHash(blob) ? owner.provider : null;
  } catch {
    return null;
  }
}

/** True when the saved key is known to belong to another provider than `provider` (default: the one in use). */
async function isOthersKey(provider?: string): Promise<boolean> {
  const owner = await apiKeyProvider();
  return owner !== null && owner !== (provider ?? (await loadConfig()).provider ?? 'anthropic');
}

/**
 * Delete the stored key outright (260817, china-compat W10). This is what a
 * provider switch needs: hasApiKey() is file-existence based, so an encrypted
 * empty string would still read as "a key is saved" and bypass the
 * LOCAL_NO_API_KEY guard, sending the OLD vendor's key to the new provider.
 * Missing file is success (idempotent).
 */
export async function clearApiKey(): Promise<void> {
  try {
    await unlink(paths.apiKeyPath());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  await unlink(ownerPath()).catch(() => undefined);
}

/** Whether any key is saved, whoever it belongs to: a player who saved one chose their own keys. */
async function anyKeySaved(): Promise<boolean> {
  return access(paths.apiKeyPath()).then(() => true, () => false);
}

/** Whether a key is saved that `provider` (default: the one in use) may be sent. */
export async function hasApiKey(provider?: string): Promise<boolean> {
  return (await anyKeySaved()) && !(await isOthersKey(provider));
}

/**
 * Decrypt and return the plaintext API key. Throws if the file is missing
 * or decrypt fails (e.g., user is locked out of Keychain). Caller maps to
 * the `KEYCHAIN_LOCKED` ErrorClass.
 */
export async function loadApiKey(provider?: string): Promise<string> {
  if (await isOthersKey(provider)) throw new Error('LOCAL_NO_API_KEY: the saved API key belongs to another provider.');
  const buf = await readFile(paths.apiKeyPath());
  return safeStorage.decryptString(buf);
}

/**
 * Returns the safeStorage backend name. On Linux without a desktop secret
 * store this returns `'basic_text'`, signalling that encryption is using a
 * hardcoded key (effectively plaintext) — surfaced to the user as the
 * KEYCHAIN_FALLBACK_PLAINTEXT warning per RESEARCH Pitfall 3.
 *
 * Possible values: 'kwallet' | 'kwallet5' | 'kwallet6' | 'gnome_libsecret' |
 *                  'basic_text' | 'unknown' (older Electron without API)
 *
 * Phase 13 13-02 (D-57 / PATTERNS Option A): renamed from `backendKind()` to
 * `safeStorageBackendKind()` to make room for the AI-backend concept exposed
 * via `getAiBackendKind()` below. The two values answer different questions:
 *   - `safeStorageBackendKind()` → which OS keychain implementation is
 *     encrypting the on-disk secret blobs (api-key.bin / session.bin).
 *   - `getAiBackendKind()` → whether the bot routes Anthropic traffic through
 *     the user's local API key (BYOK) or through Sei's cloud proxy.
 */
export function safeStorageBackendKind(): string {
  const fn = (safeStorage as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend;
  if (typeof fn !== 'function') return 'unknown';
  try { return fn.call(safeStorage); }
  catch { return 'unknown'; }
}

/* -------------------------------------------------------------------------- */
/*  AI backend kind (Phase 13 — PROXY-11)                                     */
/* -------------------------------------------------------------------------- */

/**
 * Which AI backend is active for the current user.
 *   - 'local'       → BYOK; bot uses the on-disk `api-key.bin` to talk to
 *                      Anthropic directly. NO credits UI surfaces in the
 *                      renderer (D-57).
 *   - 'cloud-proxy' → Sei's Fly.io-hosted proxy gates Anthropic calls. The
 *                      renderer shows the pricing icon, credits screen, and
 *                      hard-stop modal off this value.
 *
 * Persisted at `<userData>/config.json` under `ai_backend_kind`. Default is
 * `'local'` so existing users (and dev/CI) see no behavior change.
 */
export type AiBackendKind = 'local' | 'cloud-proxy';

/**
 * Read the persisted AI backend kind. Defaults to `'local'` when the
 * `ai_backend_kind` field is absent from config.json (existing users + first
 * launch).
 *
 * D-57: this is the SINGLE source of truth for credits-UI visibility — every
 * gate (PricingIcon, CreditsScreen, HardStopModal) reads from a store that
 * shadows this value, never via duplicated logic.
 */
export async function getAiBackendKind(): Promise<AiBackendKind> {
  const cfg = await loadConfig();
  return cfg.ai_backend_kind ?? 'local';
}

/**
 * Persist the AI backend kind. A locked read-modify-write
 * (configStore.updateConfig) that sets only these two keys, so a concurrent
 * config write elsewhere is never reverted.
 *
 * 260703: also stamps `ai_backend_kind_source` so the sign-in cloud default
 * can tell an EXPLICIT user choice apart from a prior default write:
 *   - 'user' (the default here) → the caller is a user action (the Settings
 *     ACCOUNT MODE switch / API-key setup modal via ipc proxy:configure).
 *     applyCloudDefaultForSignIn / ensureCloudDefaultForSignedIn never
 *     override it.
 *   - 'default' → a programmatic default (sign-in transition, boot self-heal).
 */
export async function setAiBackendKind(
  kind: AiBackendKind,
  source: 'default' | 'user' = 'user',
): Promise<void> {
  await updateConfig((cfg) => ({ ...cfg, ai_backend_kind: kind, ai_backend_kind_source: source }));
  notifyAiBackendKindChanged(kind);
}

/**
 * Change notification for `ai_backend_kind`. Every writer in this module fires
 * it after persisting, so an in-memory mirror of the backend kind (analytics'
 * per-event `backend` stamp) can never go stale no matter WHICH path flips the
 * config. Born from a live mislabel (260721): applyCloudDefaultForSignIn wrote
 * 'cloud-proxy' on first sign-in but only ipc proxy:configure updated the
 * analytics cache, so a new cloud user's whole first session was stamped
 * backend:'local'.
 */
type AiBackendKindListener = (kind: AiBackendKind) => void;
const aiBackendKindListeners: AiBackendKindListener[] = [];
export function onAiBackendKindChanged(listener: AiBackendKindListener): void {
  aiBackendKindListeners.push(listener);
}
/** Test-only: drop all registered listeners (they are module-global). */
export function _resetAiBackendKindListenersForTests(): void {
  aiBackendKindListeners.length = 0;
}
function notifyAiBackendKindChanged(kind: AiBackendKind): void {
  for (const listener of aiBackendKindListeners) {
    try {
      listener(kind);
    } catch {
      /* a listener failure must never break a config write */
    }
  }
}

/**
 * Sign-in cloud default (260703 — single helper for BOTH sign-in writers:
 * authState's sign-in reconcile and profileScope's pre-push default). A
 * signed-in profile defaults to cloud billing, but ONLY when the profile has
 * not made a deliberate BYOK choice:
 *   - `ai_backend_kind_source === 'user'` → the user explicitly picked this
 *     backend in Settings; never stomp it (previously every re-sign-in
 *     force-flipped an explicit 'local' back to cloud, silently moving the
 *     user's calls onto paid credits).
 *   - 'local' WITH a stored API key → a real BYOK setup from before the
 *     source field existed; treat as deliberate.
 * Everything else (fresh profile, key-less default-'local') lands on
 * cloud-proxy, stamped source:'default'.
 */
export async function applyCloudDefaultForSignIn(): Promise<void> {
  const scope = getActiveScope();
  const cfg = await loadConfig();
  if (cfg.ai_backend_kind_source === 'user') return; // explicit choice — keep it
  if ((cfg.ai_backend_kind ?? 'local') === 'local' && (await anyKeySaved())) return; // legacy BYOK
  if (cfg.ai_backend_kind === 'cloud-proxy') return; // already there — no write
  await writeCloudDefault(scope);
}

/**
 * The cloud default, written under the config lock. An explicit user choice
 * that landed while the caller was checking (hasApiKey awaits) wins: the
 * default never stomps it.
 */
async function writeCloudDefault(scope: string): Promise<void> {
  let wrote = false;
  await updateConfig(
    (cur) => {
      if (cur.ai_backend_kind_source === 'user') return cur;
      wrote = true;
      return { ...cur, ai_backend_kind: 'cloud-proxy', ai_backend_kind_source: 'default' };
    },
    // The profile the checks read: a switch during hasApiKey() must not carry
    // the default into the next account.
    { scope },
  );
  // Listeners mirror the ACTIVE profile's kind; stay quiet if it moved.
  if (wrote && getActiveScope() === scope) notifyAiBackendKindChanged('cloud-proxy');
}

/**
 * Boot-time self-heal: ensure a signed-in profile that never received the
 * cloud default lands on cloud-proxy.
 *
 * Signed-in users default to cloud. That default is written on the signed-out→
 * signed-in TRANSITION (profileScope.switchScopeForAuth → setAiBackendKind), but
 * NOT on a session-restore launch: boot pre-points the scope from the persisted
 * session, so the INITIAL_SESSION auth event finds the scope already correct and
 * `switchScopeForAuth` early-returns. A profile whose last real transition
 * happened on a build that predates the cloud default — or whose one-time write
 * failed — therefore stays on the schema default `'local'` on every later
 * launch, showing the BYOK UI the user never asked for.
 *
 * Correct it here, at boot, after the scope + config are settled: when the
 * active profile is signed in, on `'local'`, and has NO stored API key, switch
 * it to `'cloud-proxy'`. A genuine BYOK user always has a key on disk, so a
 * deliberate local choice is never overridden; a key-less signed-in `'local'`
 * is a non-functional state that can only come from the missing default.
 *
 * No-op when signed out, already cloud-proxy, an API key is present, or the
 * user explicitly chose the backend (`ai_backend_kind_source === 'user'`,
 * 260703) — an explicit BYOK pick must survive every launch, key or no key.
 */
export async function ensureCloudDefaultForSignedIn(preloaded?: UserConfig): Promise<void> {
  const scope = getActiveScope();
  if (scope === SCOPE_LOCAL) return; // signed out → keep local
  // T723: the boot passes the config it read once (bootMigrations.ts).
  const cfg = preloaded ?? (await loadConfig());
  if ((cfg.ai_backend_kind ?? 'local') !== 'local') return; // already cloud-proxy
  if (cfg.ai_backend_kind_source === 'user') return; // explicit choice — never override it
  if (await anyKeySaved()) return; // a real BYOK choice — never override it
  await writeCloudDefault(scope);
}
