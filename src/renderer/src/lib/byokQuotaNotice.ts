/**
 * Once-per-window gate for the own-key quota line (261220, T727).
 *
 * A key that is out of quota fails EVERY turn: each chat message, each
 * backseat screen tick, each voice utterance. The line ("Your Gemini key is
 * out of quota or credits. ...") goes into a character's chat thread at most
 * once per BYOK_QUOTA_NOTICE_WINDOW_MS; failed turns inside that window add
 * nothing, since the line is already the latest thing she "said". Chat and
 * backseat share the key (both write into the same thread). The live-call
 * status line is not gated: it is a single state, not a new row.
 *
 * Cleared on an account switch (scopeReset.ts).
 */

/** One line per character per this many ms. */
export const BYOK_QUOTA_NOTICE_WINDOW_MS = 10 * 60_000;

const lastShownAt = new Map<string, number>();

/**
 * True when the line should be shown for this character now (and records
 * it); false when it was already shown inside the window.
 */
export function claimByokQuotaNotice(characterId: string, now: number = Date.now()): boolean {
  const last = lastShownAt.get(characterId);
  if (last !== undefined && now - last < BYOK_QUOTA_NOTICE_WINDOW_MS) return false;
  lastShownAt.set(characterId, now);
  return true;
}

/** Forget every shown line (account switch, tests). */
export function resetByokQuotaNotices(): void {
  lastShownAt.clear();
}
