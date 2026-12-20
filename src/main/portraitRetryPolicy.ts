/**
 * T746 (261220): pure policy for retrying a cast's failed portrait.
 *
 * A cast whose portrait step fails (vendor outage or out of balance, a proxy
 * 5xx, the network) used to save the companion with no portrait and no skin,
 * and nothing ever tried again. Now the cast marks `metadata.portrait_pending`
 * (characterSchema PORTRAIT_PENDING_KEY) and main/portraitRetry.ts retries it
 * with the backoff below. This module has no imports from the generation code
 * so uniqueGeneration.ts can use it statically.
 */

import type { PortraitPending } from '../shared/characterSchema';

/** Retries after the cast's own failure, at most. Then the user keeps Regenerate. */
export const PORTRAIT_RETRY_MAX_ATTEMPTS = 5;

/**
 * Wait before retry n+1, indexed by the retries already run. 2 min after the
 * cast, then 10 min, 1 h, 6 h, 24 h: about 31 h of cover, which spans a
 * vendor outage like 261220's (~9 h). Only counted while the app runs; a
 * retry that came due while it was closed runs shortly after the next start.
 */
export const PORTRAIT_RETRY_DELAYS_MS: readonly number[] = [
  2 * 60_000,
  10 * 60_000,
  60 * 60_000,
  6 * 60 * 60_000,
  24 * 60 * 60_000,
];

/** Shape-only failure classes (the analytics `reason_class`). */
export type PortraitFailureClass =
  | 'content_blocked'
  | 'bad_request'
  | 'refused'
  | 'auth'
  | 'quota'
  | 'server'
  | 'vendor'
  | 'timeout'
  | 'network'
  | 'postprocess'
  | 'unknown';

/**
 * Classify a failed portrait render. Retryable: vendor business codes (42002
 * out of balance and the rest: no task is created, so nothing is billed),
 * proxy 5xx, timeouts, the network, an expired session, a quota that resets.
 * Not retryable: the content check refused the image (after its own one
 * re-render), or the proxy refused the request itself (400/403/413/422),
 * which would fail the same way every time. Pure.
 */
export function classifyPortraitFailure(
  err: unknown,
  opts: { blocked?: boolean; postprocess?: boolean } = {},
): { reason: PortraitFailureClass; retryable: boolean } {
  if (opts.blocked) return { reason: 'content_blocked', retryable: false };
  if (opts.postprocess) return { reason: 'postprocess', retryable: true };
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  // The CDN download of a finished image, not a proxy answer: always worth another go.
  if (msg.includes('image download')) return { reason: 'network', retryable: true };
  const http = /http (\d{3})/.exec(msg);
  if (http) {
    const status = Number(http[1]);
    if (status === 401) return { reason: 'auth', retryable: true };
    if (status === 402 || status === 429) return { reason: 'quota', retryable: true };
    if (status === 403) return { reason: 'refused', retryable: false };
    if (status === 408) return { reason: 'timeout', retryable: true };
    if (status >= 500) return { reason: 'server', retryable: true };
    if (status >= 400) return { reason: 'bad_request', retryable: false };
  }
  if (/kusart code|kusart result|kusart create|image generation failed: /.test(msg)) {
    return { reason: 'vendor', retryable: true };
  }
  if (/timed? ?out|aborted|aborterror/.test(msg)) return { reason: 'timeout', retryable: true };
  if (/enotfound|enetunreach|getaddrinfo|dns|econnrefused|econnreset|offline|fetch failed|network/.test(msg)) {
    return { reason: 'network', retryable: true };
  }
  return { reason: 'unknown', retryable: true };
}

/** Delay before the next retry once `attempts` retries have run; null = give up. Pure. */
export function portraitRetryDelayMs(attempts: number): number | null {
  if (attempts >= PORTRAIT_RETRY_MAX_ATTEMPTS) return null;
  return PORTRAIT_RETRY_DELAYS_MS[Math.min(attempts, PORTRAIT_RETRY_DELAYS_MS.length - 1)];
}

/** The record a cast saves when its portrait failed retryably. Pure. */
export function initialPortraitPending(args: {
  styleId: string;
  reason: PortraitFailureClass;
  now: number;
}): PortraitPending {
  return {
    attempts: 0,
    next_at: new Date(args.now + PORTRAIT_RETRY_DELAYS_MS[0]).toISOString(),
    since: new Date(args.now).toISOString(),
    style_id: args.styleId,
    reason: args.reason,
  };
}

/**
 * The record after a failed retry: one more attempt and the next due time,
 * or null when the cap is reached (the caller clears the key). Pure.
 */
export function nextPortraitPending(
  prev: PortraitPending,
  reason: PortraitFailureClass,
  now: number,
): PortraitPending | null {
  const attempts = prev.attempts + 1;
  const delay = portraitRetryDelayMs(attempts);
  if (delay === null) return null;
  return { ...prev, attempts, next_at: new Date(now + delay).toISOString(), reason };
}

export function portraitRetryDue(p: PortraitPending, now: number): boolean {
  return Date.parse(p.next_at) <= now;
}

/** Where a retry run was started from. */
export type PortraitRetryTrigger = 'cast' | 'startup' | 'timer' | 'open';

/** `outcome` of the `portrait_retry` analytics event. */
export type PortraitRetryOutcome =
  /** The cast failed retryably and saved the pending record (attempt 0). */
  | 'scheduled'
  /** A retry drew and applied the portrait. */
  | 'ok'
  /** A retry failed retryably; another is scheduled. */
  | 'failed'
  /** A retry failed and the cap is reached; pending cleared. */
  | 'gave_up'
  /** The cast or a retry failed for a reason a retry cannot fix; pending cleared or never set. */
  | 'not_retryable'
  /** A portrait landed (the user's) before the retry could apply; pending cleared, nothing written. */
  | 'superseded';

/** Shape-only props of the `portrait_retry` event. */
export interface PortraitRetryProps {
  outcome: PortraitRetryOutcome;
  /** 0 for the cast's own failure, n for the n-th retry. */
  attempt: number;
  trigger: PortraitRetryTrigger;
  reason_class?: PortraitFailureClass;
  style_id: string;
  /** Whole minutes since the cast's portrait failed. */
  age_min: number;
}

/** Pure; exported for unit tests. */
export function portraitRetryProps(args: {
  outcome: PortraitRetryOutcome;
  attempt: number;
  trigger: PortraitRetryTrigger;
  reason?: PortraitFailureClass | null;
  styleId: string;
  since: string;
  now: number;
}): PortraitRetryProps {
  const since = Date.parse(args.since);
  return {
    outcome: args.outcome,
    attempt: args.attempt,
    trigger: args.trigger,
    ...(args.reason ? { reason_class: args.reason } : {}),
    style_id: args.styleId,
    age_min: Number.isFinite(since) ? Math.max(0, Math.floor((args.now - since) / 60_000)) : 0,
  };
}

/** Fire `portrait_retry`. Fire-and-forget, never throws. */
export function notePortraitRetry(props: PortraitRetryProps): void {
  void (async () => {
    try {
      const { loadAnalytics } = await import('./lazyAnalytics');
      const { capture } = await loadAnalytics();
      capture('portrait_retry', { ...props });
    } catch {
      // analytics must never affect generation
    }
  })();
}
