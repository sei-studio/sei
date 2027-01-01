/**
 * How much of the plan is left, in the words and the steps the island uses for it: twelve cells on the page and the light round the
 * button in the town (T904). Only cloud accounts have it.
 */
import type { PlanTier } from '@shared/ipc';
import { resetCountdown } from '@shared/freePlayReset';
import { t, uiLocale } from '../../lib/i18n';
import { useCreditsStore } from '../../lib/stores/useCreditsStore';

export const CELLS = 12;
/** From here on it is "Almost out". */
export const LOW = 2;

/** 0 only when nothing is left, 12 only when nothing is gone. */
export function cellsLeft(usedPct: number): number {
  const left = 100 - Math.max(0, Math.min(100, usedPct));
  if (left <= 0 || left >= 100) return left <= 0 ? 0 : CELLS;
  return Math.max(1, Math.min(CELLS - 1, Math.round((left / 100) * CELLS)));
}

/** `extra`: the plan itself is used up, and credits that were bought answer now. */
export function leftWords(cells: number, extra = false): string {
  if (extra) return t('Using extra credits');
  if (cells <= 0) return t('Empty');
  if (cells <= LOW) return t('Almost out');
  if (cells <= 4) return t('About a third left');
  if (cells <= 7) return t('About half left');
  if (cells <= 8) return t('About two thirds left');
  return cells < CELLS ? t('Most of it left') : t('Full');
}

/** "Fills up again on Friday", or null when the time is not known. */
export function fillsUpWords(resetsAt: string | null | undefined, nowMs: number): string | null {
  const c = resetCountdown(resetsAt, nowMs);
  if (!c) return null;
  if (c.days === 0) return t('Fills up again today');
  if (c.days === 1) return t('Fills up again tomorrow');
  return t('Fills up again on {day}', { day: new Intl.DateTimeFormat(uiLocale(), c.days < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' }).format(new Date(c.atMs)) });
}

/** "January 14" */
export function dayWords(iso: string | null): string | null {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) ? new Intl.DateTimeFormat(uiLocale(), { month: 'long', day: 'numeric' }).format(at) : null;
}

/** The plan and what is left of it; `cells` is null while the account is not known, and without a Sei account. `extra`: see leftWords. */
export function useUsageLeft(): { plan: PlanTier; cells: number | null; extra: boolean } {
  const plan = useCreditsStore((s) => s.plan);
  const cells = useCreditsStore((s) => (s.initialized && !s.snapshotFailed && s.ai_backend_kind === 'cloud-proxy' ? cellsLeft(s.usage_pct) : null));
  const more = useCreditsStore((s) => !s.over_limit && s.extra_credits_total > s.extra_credits_used);
  return { plan, cells, extra: cells === 0 && more };
}
