/**
 * T746 (261220): background retry of a cast's failed portrait.
 *
 * On 261220 a KusArt balance outage left 36 new users' companions with no
 * portrait and no skin: the cast swallows a portrait failure (it must never
 * fail the cast) and nothing tried again. Now the cast saves
 * `metadata.portrait_pending` (portraitRetryPolicy.ts) when the failure is
 * one a retry can fix, and this module draws the portrait later:
 *
 *   - triggers: ~30 s after app start, opening the character
 *     (chars:open-prepare), and a timer armed for the earliest due retry;
 *   - backoff 2 min, 10 min, 1 h, 6 h, 24 h, then it gives up (Regenerate
 *     on the card stays the manual way);
 *   - only the signed-in OWNER retries; one retry runs at a time;
 *   - a success writes what a successful cast writes: the portrait
 *     (applyPortrait), then the painted placeholder skin with skin_pending,
 *     so the billed Minecraft skin is made at the first launch;
 *   - a portrait that landed meanwhile (the user's upload or Regenerate) is
 *     never overwritten: any portrait write clears the pending key
 *     (portraitStore.addPortraitVersion), and the retry re-reads the row
 *     before and after rendering.
 *
 * No pending character = no timer and no network: the startup pass is one
 * local library read.
 */

import {
  portraitPendingOf,
  PORTRAIT_PENDING_KEY,
  SKIN_PENDING_KEY,
  type Character,
  type PortraitPending,
} from '../shared/characterSchema';
import {
  nextPortraitPending,
  notePortraitRetry,
  portraitRetryDue,
  portraitRetryProps,
  type PortraitFailureClass,
  type PortraitRetryOutcome,
  type PortraitRetryTrigger,
} from './portraitRetryPolicy';
import type { PortraitGenerateFn } from './uniqueGeneration';

/** First pass after app start (auth and token refresh settle first). */
export const PORTRAIT_RETRY_STARTUP_DELAY_MS = 30_000;
/** Shortest timer: a due retry still waits this long (no hot loop on a past due time). */
export const PORTRAIT_RETRY_MIN_TIMER_MS = 5_000;
/** While signed out, look again this often (only while something is pending). */
export const PORTRAIT_RETRY_SIGNED_OUT_RECHECK_MS = 15 * 60_000;

export interface PortraitRetryDeps {
  now: () => number;
  /** The signed-in session, or null. */
  session: () => Promise<{ jwt: string; userId: string } | null>;
  /** Raw-PNG producer; undefined = the real KusArt round trip. */
  generate?: PortraitGenerateFn;
  /** Tell the renderer the character's card changed. */
  notifyUpdated: (characterId: string) => void;
}

async function defaultSession(): Promise<{ jwt: string; userId: string } | null> {
  const { getClient } = await import('./auth/supabaseClient');
  const session = (await getClient().auth.getSession()).data.session;
  const jwt = session?.access_token;
  const userId = session?.user?.id;
  return jwt && userId ? { jwt, userId } : null;
}

const DEFAULT_DEPS: PortraitRetryDeps = {
  now: () => Date.now(),
  session: defaultSession,
  notifyUpdated: () => {},
};

let deps: PortraitRetryDeps = { ...DEFAULT_DEPS };
const inflight = new Set<string>();
let sweeping: Promise<void> | null = null;
let timer: { at: number; handle: ReturnType<typeof setTimeout> } | null = null;

export function configurePortraitRetry(patch: Partial<PortraitRetryDeps>): void {
  deps = { ...deps, ...patch };
}

/** What one retry run did (the PortraitRetryOutcome, or why nothing ran). */
export type PortraitRetryRunResult =
  | PortraitRetryOutcome
  | 'not_pending'
  | 'not_due'
  | 'not_owner'
  | 'signed_out'
  | 'busy';

function hasPortrait(c: Character): boolean {
  return typeof c.portrait_image === 'string' && c.portrait_image.length > 0;
}

/** Drop the pending key (no-op when already gone). */
async function clearPending(id: string): Promise<void> {
  const { patchCharacter } = await import('./characterStore');
  await patchCharacter(id, (c) => {
    const meta = { ...((c.metadata as Record<string, unknown> | undefined) ?? {}) };
    if (!(PORTRAIT_PENDING_KEY in meta)) return c;
    delete meta[PORTRAIT_PENDING_KEY];
    return { ...c, metadata: meta };
  });
}

/** Store the next pending record, unless a portrait landed or the key was cleared meanwhile. */
async function storePending(id: string, next: PortraitPending): Promise<void> {
  const { patchCharacter } = await import('./characterStore');
  await patchCharacter(id, (c) => {
    if (hasPortrait(c) || !portraitPendingOf(c)) return c;
    return { ...c, metadata: { ...(c.metadata ?? {}), [PORTRAIT_PENDING_KEY]: next } };
  });
}

/**
 * Run one retry for `id` when it is pending, due, owned by the signed-in
 * user and not already running. `force` skips the due check (tests and the
 * cast's own timer). Never throws.
 */
export async function retryPendingPortrait(
  id: string,
  trigger: PortraitRetryTrigger,
  opts: { force?: boolean; session?: { jwt: string; userId: string } | null } = {},
): Promise<PortraitRetryRunResult> {
  if (inflight.has(id)) return 'busy';
  inflight.add(id);
  try {
    return await runRetry(id, trigger, opts);
  } catch (err) {
    console.warn(`[sei] portrait retry for ${id} failed unexpectedly: ${(err as Error)?.message ?? String(err)}`);
    return 'not_pending';
  } finally {
    inflight.delete(id);
  }
}

async function runRetry(
  id: string,
  trigger: PortraitRetryTrigger,
  opts: { force?: boolean; session?: { jwt: string; userId: string } | null },
): Promise<PortraitRetryRunResult> {
  const { getCharacter } = await import('./characterStore');
  const char = await getCharacter(id);
  const pending = char ? portraitPendingOf(char) : null;
  if (!char || !pending) return 'not_pending';
  const attempt = pending.attempts + 1;
  const note = (outcome: PortraitRetryOutcome, reason?: PortraitFailureClass | null, styleId?: string): void =>
    notePortraitRetry(
      portraitRetryProps({
        outcome,
        attempt,
        trigger,
        reason: reason ?? null,
        styleId: styleId || pending.style_id,
        since: pending.since,
        now: deps.now(),
      }),
    );

  if (hasPortrait(char)) {
    await clearPending(id);
    note('superseded');
    return 'superseded';
  }
  if (!opts.force && !portraitRetryDue(pending, deps.now())) return 'not_due';
  const session = opts.session !== undefined ? opts.session : await deps.session();
  if (!session) return 'signed_out';
  if (char.owner !== session.userId) return 'not_owner';

  const { renderPendingPortrait } = await import('./uniqueGeneration');
  const r = await renderPendingPortrait({
    character: char,
    styleId: pending.style_id,
    jwt: session.jwt,
    ...(deps.generate ? { generate: deps.generate } : {}),
  });

  // Re-read: the user may have set a portrait (or deleted the companion)
  // during the ~10-60 s render.
  const latest = await getCharacter(id);
  if (!latest) return 'not_pending';
  if (hasPortrait(latest) || !portraitPendingOf(latest)) {
    await clearPending(id);
    note('superseded', null, r.styleId);
    return 'superseded';
  }

  if (!r.ok) {
    console.warn(`[sei] portrait retry ${attempt} for ${id} failed (${r.reason}): ${String((r.error as Error)?.message ?? r.error)}`);
    if (!r.retryable) {
      await clearPending(id);
      note('not_retryable', r.reason, r.styleId);
      return 'not_retryable';
    }
    const next = nextPortraitPending(portraitPendingOf(latest) ?? pending, r.reason, deps.now());
    if (!next) {
      await clearPending(id);
      note('gave_up', r.reason, r.styleId);
      return 'gave_up';
    }
    await storePending(id, next);
    note('failed', r.reason, r.styleId);
    armPortraitRetry(Date.parse(next.next_at));
    return 'failed';
  }

  // Success: exactly what a successful cast writes. applyPortrait stores the
  // portrait (and clears the pending key in the same write).
  try {
    const { applyPortrait } = await import('./portraitStore');
    await applyPortrait({ characterId: id, bytes: r.bytes });
  } catch (err) {
    const next = nextPortraitPending(pending, 'postprocess', deps.now());
    console.warn(`[sei] portrait retry ${attempt} for ${id} could not save: ${(err as Error).message}`);
    if (next) {
      await storePending(id, next);
      armPortraitRetry(Date.parse(next.next_at));
    } else {
      await clearPending(id);
    }
    note(next ? 'failed' : 'gave_up', 'postprocess', r.styleId);
    return next ? 'failed' : 'gave_up';
  }
  await applySkinLikeCast(id, r.skinSource);
  note('ok', null, r.styleId);
  try {
    deps.notifyUpdated(id);
  } catch {
    /* the renderer refreshes on its next read anyway */
  }
  return 'ok';
}

/**
 * The cast's skin step for a character whose portrait just landed: only when
 * it still has no skin (a skin the user picked meanwhile is kept). The painted
 * placeholder goes on with skin_pending set; if painting fails, skin_pending
 * alone is set, so the real skin is still made at the first launch.
 */
async function applySkinLikeCast(id: string, skinSource: Buffer): Promise<void> {
  const { getCharacter, patchCharacter } = await import('./characterStore');
  const c = await getCharacter(id);
  if (!c || c.skin.source !== 'none') return;
  try {
    const { paintFallbackSkin, skinVariantOf } = await import('./skinGeneration');
    const png = await paintFallbackSkin(skinSource, skinVariantOf(c));
    const { applyPng } = await import('./skinStore');
    await applyPng({ personaId: id, pngBytes: png, source: 'upload', skinPending: true });
  } catch (err) {
    console.warn(`[sei] portrait retry: placeholder skin for ${id} failed: ${(err as Error).message}`);
    await patchCharacter(id, (cur) =>
      cur.skin.source !== 'none' ? cur : { ...cur, metadata: { ...(cur.metadata ?? {}), [SKIN_PENDING_KEY]: true } },
    ).catch(() => null);
  }
}

/**
 * Retry every due pending portrait the signed-in user owns, one at a time,
 * then arm the timer for the earliest one still pending. Single-flight.
 */
export function sweepPortraitRetries(trigger: PortraitRetryTrigger): Promise<void> {
  if (sweeping) return sweeping;
  sweeping = (async () => {
    try {
      const { listCharacters } = await import('./characterStore');
      const pendingChars = (await listCharacters()).filter((c) => portraitPendingOf(c) !== null);
      if (pendingChars.length === 0) return;
      const session = await deps.session();
      if (!session) {
        armPortraitRetry(deps.now() + PORTRAIT_RETRY_SIGNED_OUT_RECHECK_MS);
        return;
      }
      for (const c of pendingChars) {
        if (c.owner !== session.userId) continue;
        const p = portraitPendingOf(c);
        if (p && portraitRetryDue(p, deps.now())) {
          await retryPendingPortrait(c.id, trigger, { session });
        }
      }
      // Arm for whatever is still pending (a failed retry already armed its own).
      const { getCharacter } = await import('./characterStore');
      let earliest: number | null = null;
      for (const c of pendingChars) {
        if (c.owner !== session.userId) continue;
        const fresh = await getCharacter(c.id).catch(() => null);
        const p = fresh ? portraitPendingOf(fresh) : null;
        if (!p) continue;
        const at = Date.parse(p.next_at);
        if (earliest === null || at < earliest) earliest = at;
      }
      if (earliest !== null) armPortraitRetry(earliest);
    } catch (err) {
      console.warn(`[sei] portrait retry sweep failed: ${(err as Error)?.message ?? String(err)}`);
    } finally {
      sweeping = null;
    }
  })();
  return sweeping;
}

/**
 * Make sure a sweep runs at `atMs` (epoch ms) or earlier. Keeps an earlier
 * timer; floors the wait at PORTRAIT_RETRY_MIN_TIMER_MS. unref'd, so it never
 * holds the app open.
 */
export function armPortraitRetry(atMs: number): void {
  if (!Number.isFinite(atMs)) return;
  const now = deps.now();
  const at = Math.max(atMs, now + PORTRAIT_RETRY_MIN_TIMER_MS);
  if (timer && timer.at <= at) return;
  if (timer) clearTimeout(timer.handle);
  const handle = setTimeout(() => {
    timer = null;
    void sweepPortraitRetries('timer');
  }, at - now);
  (handle as { unref?: () => void }).unref?.();
  timer = { at, handle };
}

/** Opening a character: retry its portrait now if one is due. Fire-and-forget. */
export function kickPortraitRetry(id: string): void {
  void retryPendingPortrait(id, 'open');
}

/** App start: wire the renderer push and schedule the first pass. */
export function initPortraitRetry(opts: { notifyUpdated: (characterId: string) => void }): void {
  configurePortraitRetry({ notifyUpdated: opts.notifyUpdated });
  const handle = setTimeout(() => void sweepPortraitRetries('startup'), PORTRAIT_RETRY_STARTUP_DELAY_MS);
  (handle as { unref?: () => void }).unref?.();
}

/** Tests only. */
export function _resetPortraitRetryForTests(): void {
  if (timer) clearTimeout(timer.handle);
  timer = null;
  sweeping = null;
  inflight.clear();
  deps = { ...DEFAULT_DEPS };
}

/** Tests only: when the armed timer fires (epoch ms), or null. */
export function _portraitRetryTimerAt(): number | null {
  return timer?.at ?? null;
}
