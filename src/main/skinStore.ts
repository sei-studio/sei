/**
 * Per-persona skin PNG storage.
 *
 * Responsibilities:
 *   - applyPng: validate PNG magic + IHDR (64×64 RGBA), write atomically under
 *     <userData>/skins/<personaId>.png, then persist skin descriptor + optional
 *     per-persona MC username via a SINGLE saveCharacter call (atomic
 *     two-field update — never half-applied).
 *   - removePng: unlink user-applied PNG (best-effort) and reset skin descriptor
 *     to 'none' (server falls through to Steve/Alex).
 *   - resolveSkinPng: source-of-truth lookup the HTTP server uses to translate
 *     a request URL into bytes (honors `skin.source`).
 *   - readSkinPng: pure helper from username → character lookup → resolveSkinPng.
 *
 * 260707: NO bundled skins ship with the app. The only bytes served are the
 * per-user cached override at <userData>/skins/<id>.png (pointed at by an
 * 'upload'/'username' descriptor). The three former defaults (sui/lyra/marv) are
 * ordinary public characters whose skin is downloaded from their cloud row by
 * cache-on-demand, exactly like any other public character — no offline
 * baseline, Steve until the cloud skin caches.
 *
 * Path-traversal safety: every caller MUST validate personaId via main/ipc.ts's
 * IdSchema (kebab-case slug regex) BEFORE calling into this module — the persona
 * id is consumed by paths.skinPngPath which builds a filesystem path component.
 * The IdSchema is the defense-in-depth gate; this module trusts its input.
 *
 * Sources:
 *   - CONTEXT.md §decisions "Skin serving: local HTTP, loopback only by default"
 *   - characterStore.ts (atomic-write + index-update pattern mirrored here)
 */
import { readFile, mkdir, unlink } from 'node:fs/promises';
import crypto from 'node:crypto';
// allowJs:true in tsconfig.node.json lets TS resolve these .js modules.
import { atomicWrite } from '../bot/brain/storage/atomicWrite.js';
import { withFileLock } from '../bot/brain/storage/fileLock.js';
import { legacyMcUsernameFromName, mcUsernameFromName } from '../bot/names.js';
import { paths } from './paths';
import { getCharacter, patchCharacter, saveCharacter } from './characterStore';
import { SKIN_PENDING_KEY, skinPendingOf, type Character, type Skin, type SkinSource } from '../shared/characterSchema';

/**
 * Read the PNG bytes that should be served for this persona, honoring its
 * skin.source descriptor. Returns null when no skin should be served
 * (`source === 'none'` OR the file the descriptor points at is missing —
 * e.g. user deleted it out-of-band).
 */
export async function resolveSkinPng(character: Character): Promise<Buffer | null> {
  const s = character.skin;

  // The only skin bytes the app serves are the cached override under
  // <userData>/skins/<id>.png, pointed at by an 'upload'/'username' descriptor.
  // 260707: sui/lyra/marv are ordinary public characters now — cache-on-demand
  // flips their skin.source to 'upload' and downloads the cloud bytes here, the
  // same as any other public character. There is NO bundled baseline: when the
  // cached file is absent (source 'none'/'bundled', or an 'upload'/'username'
  // whose bytes have not downloaded yet), we serve nothing and the skin server
  // 404s → CustomSkinLoader renders Steve until the cloud skin caches. This is
  // identical to how every other public character behaves.
  if (s.source === 'upload' || s.source === 'username') {
    try {
      return await readFile(paths.skinPngPath(character.id));
    } catch {
      /* no cached bytes on disk yet → nothing to serve */
    }
  }
  return null;
}

/** applyPng({onlyWhilePending}) found the placeholder already replaced. */
export class SkinNotPendingError extends Error {
  constructor(personaId: string) {
    super(`applyPng: '${personaId}' no longer has its placeholder skin`);
    this.name = 'SkinNotPendingError';
  }
}

/**
 * Apply a PNG: validate magic+IHDR, write atomically, sha256-verify, patch the
 * character's skin descriptor, optionally update per-persona MC username,
 * persist via a SINGLE patchCharacter call (atomic two-field update). A locked
 * read-modify-write since 261227: a launch's skin can land while her session is
 * live and stamping last_launched or playtime on the same file.
 *
 * `username` argument semantics:
 *   - undefined → leave the persisted username untouched (skin-only update)
 *   - null      → leave the persisted username untouched (renderer sentinel for "no change")
 *   - '' (empty string after trim) → clear the username (fall back to effectiveMcUsername: the folded persona name)
 *   - any other string → set as the per-persona MC username (CharacterSchema.parse
 *     inside patchCharacter validates the regex `^[A-Za-z0-9_]+$` + length 1-16)
 *
 * Defense-in-depth: we re-validate PNG bytes here even though the renderer's
 * upload dialog and the IPC schema both reject non-PNG input. Main
 * is the trust boundary — never assume the renderer already validated.
 */
export async function applyPng(args: {
  personaId: string;
  pngBytes: Buffer;
  source: SkinSource;
  mojangUsername?: string | null;
  username?: string | null;
  /**
   * 261027 lazy skins: true keeps `metadata.skin_pending` set (the skin being
   * applied is the free painted placeholder, the Gemini skin is still to
   * come). Anything else clears it: an uploaded, searched or generated skin
   * is final, so a later Minecraft launch must not replace it.
   */
  skinPending?: boolean;
  /**
   * 261227: apply only while `skin_pending` is still set, else throw
   * SkinNotPendingError and change nothing (a launch's generated skin must not
   * replace one the player chose while it was being made).
   */
  onlyWhilePending?: boolean;
}): Promise<{ skin: Skin; username: string | null }> {
  const { personaId, pngBytes, source, mojangUsername = null, username = undefined, skinPending, onlyWhilePending } = args;
  if (source !== 'upload' && source !== 'username') {
    throw new Error(`applyPng: invalid source '${source}' (must be 'upload' or 'username')`);
  }
  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A (8 bytes). After that comes the
  // IHDR chunk: 4-byte length + 4-byte type + 13-byte data + 4-byte CRC. The
  // IHDR data starts at offset 16: width(4) height(4) bit-depth(1) color(1)
  // compression(1) filter(1) interlace(1).
  if (pngBytes.length < 24 ||
      pngBytes[0] !== 0x89 || pngBytes[1] !== 0x50 ||
      pngBytes[2] !== 0x4E || pngBytes[3] !== 0x47) {
    throw new Error('applyPng: not a PNG (magic-byte mismatch)');
  }
  // mojangSkinLookup normalizes legacy 64×32 skins to 64×64 BEFORE
  // handing the buffer here; applyPng can safely reject anything that isn't
  // 64×64 as a defense-in-depth check against a renderer that bypasses the
  // upload validator.
  const width = pngBytes.readUInt32BE(16);
  const height = pngBytes.readUInt32BE(20);
  if (width !== 64 || height !== 64) {
    throw new Error(`applyPng: PNG must be 64×64 (got ${width}×${height})`);
  }
  await mkdir(paths.skinsDir(), { recursive: true });
  const target = paths.skinPngPath(personaId);
  const sha256 = crypto.createHash('sha256').update(pngBytes).digest('hex');
  const newSkin: Skin = {
    source,
    mojang_username: source === 'username' ? mojangUsername : null,
    png_sha256: sha256,
    applied_at: new Date().toISOString(),
  };

  // Resolve the username delta. Renderer semantics matrix is documented at the
  // top of applyPng's docblock. CharacterSchema.parse() inside patchCharacter
  // re-validates the regex + length cap when we hand it the new value.
  // SINGLE atomic write. Skin descriptor + username
  // land together so the persisted character is never half-applied.
  // The skin's lock covers the check, the PNG and the descriptor, so an upload
  // and a finishing launch skin cannot leave one's image with the other's
  // descriptor. (patchCharacter locks the character file, a different lock.)
  const character = await withFileLock(target, async () => {
    if (onlyWhilePending) {
      const current = await getCharacter(personaId);
      if (current && !skinPendingOf(current)) throw new SkinNotPendingError(personaId);
    }
    await atomicWrite(target, pngBytes);
    return await patchCharacter(personaId, (c) => {
      // null / undefined → leave character.username unchanged; '' = explicit
      // clear; anything else = explicit set (validated downstream).
      const nextUsername = typeof username === 'string' ? username.trim() || null : c.username;
      return { ...c, skin: newSkin, username: nextUsername, metadata: withSkinPending(c.metadata, skinPending === true) };
    });
  });
  if (!character) throw new Error(`applyPng: character not found '${personaId}'`);

  // Phase 11 — Mirror the updated character + skin bytes to cloud.
  // patchCharacter already enqueues an upsert; we enqueue a second one here
  // EXPLICITLY (it collapses with the first via enqueueUpsert's same-uuid
  // filter) so the cloud-mirror path is obvious at the skin call site.
  // The queue drainer re-reads <userData>/skins/<uuid>.png at drain time per
  // Pattern 4, so the freshly-written bytes are what land in Storage.
  // Defaults (D-22) never upload — skip the enqueue.
  if (!character.is_default) {
    void (async () => {
      try {
        const { enqueueUpsert } = await import('./cloud/syncQueue');
        await enqueueUpsert(character.id);
      } catch (err) {
        console.warn(`[sei] skin cloud mirror enqueue failed for ${character.id}: ${(err as Error).message}`);
      }
    })();
  }

  return { skin: newSkin, username: character.username };
}

/**
 * Reset a persona's skin to 'none' (server falls through to Steve/Alex). The
 * username is NOT touched — the user can clear it independently via the skin
 * editor's username field.
 *
 * The on-disk PNG under <userData>/skins/<id>.png is unlinked best-effort; if
 * the user never applied one (source was 'none' all along), the unlink hits
 * ENOENT which we swallow.
 */
export async function removePng(personaId: string): Promise<Skin> {
  const newSkin: Skin = {
    source: 'none',
    mojang_username: null,
    png_sha256: null,
    applied_at: new Date().toISOString(),
  };
  // Same lock as applyPng: a launch's skin finishing now must see the removal.
  await withFileLock(paths.skinPngPath(personaId), async () => {
    const character = await getCharacter(personaId);
    if (!character) throw new Error(`removePng: character not found '${personaId}'`);
    try {
      await unlink(paths.skinPngPath(personaId));
    } catch {
      /* ignore ENOENT — best-effort cleanup */
    }
    // A removed skin is a choice too: no Gemini skin at the next launch.
    await saveCharacter({ ...character, skin: newSkin, metadata: withSkinPending(character.metadata, false) });
  });
  return newSkin;
}

/**
 * `metadata` with the lazy-skin marker set or removed (261027, see
 * skinGeneration.ts). Removed rather than stored as false so characters that
 * never had the marker round-trip unchanged.
 */
function withSkinPending(
  metadata: Record<string, unknown> | undefined,
  pending: boolean,
): Record<string, unknown> {
  const next = { ...(metadata ?? {}) };
  if (pending) next[SKIN_PENDING_KEY] = true;
  else delete next[SKIN_PENDING_KEY];
  return next;
}

/**
 * Pure-read helper used by the skin HTTP server: takes a username, finds the
 * matching character, calls resolveSkinPng.
 *
 * Username match strategy (loose, on purpose):
 *   1. Case-insensitive match on `character.username` (the per-persona field)
 *   2. Case-insensitive derived-name fallback (`mcUsernameFromName(character.name)`,
 *      the name a character with no username logs in as, accents folded) so a
 *      renderer that hasn't wired character.username yet still resolves the
 *      right character on first launch.
 *   3. 261027 alias: the name the OLD rule derived (accents deleted, "Sofa"
 *      for "Sofía"), tried only when nothing matched 1 or 2, so a request
 *      under a pre-fold name (a CSL client or preview still holding it) still
 *      gets the character's skin. Skins are stored by character id, so the
 *      rename moves no file; this only keeps the old URL answering.
 *
 * 260707: no bundled-default fallback. sui/lyra/marv are ordinary public
 * characters; when one isn't cached locally yet, this returns null and the skin
 * server 404s → Steve, identical to any other public character whose cloud skin
 * has not downloaded.
 */
export async function readSkinPng(args: {
  username: string;
  listCharacters: () => Promise<Character[]>;
}): Promise<Buffer | null> {
  const match = await findSkinOwner(args);
  return match ? await resolveSkinPng(match) : null;
}

/** The character an in-game name belongs to (readSkinPng's match rule). */
export async function findSkinOwner(args: {
  username: string;
  listCharacters: () => Promise<Character[]>;
}): Promise<Character | null> {
  const all = await args.listCharacters();
  // Case-insensitive comparison — MC usernames preserve case in display but
  // upstream CSL/preview consumers occasionally lowercase the slug. The skin
  // server's URL regex (skinServer.ts) restricts the path to [A-Za-z0-9_]{1,16}
  // so this is a pure case-fold compare on the request side; the character
  // side is folded by mcUsernameFromName.
  const wantLower = args.username.toLowerCase();
  return (
    all.find(
      (c) =>
        (c.username && c.username.toLowerCase() === wantLower) ||
        mcUsernameFromName(c.name).toLowerCase() === wantLower,
    ) ??
    // Only after every current name missed: a real character named "Sofa"
    // keeps its own skin even while "Sofía" (old name Sofa) exists.
    all.find((c) => legacyMcUsernameFromName(c.name).toLowerCase() === wantLower) ??
    null
  );
}
