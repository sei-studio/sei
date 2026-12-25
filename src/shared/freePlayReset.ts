/**
 * "Free play resets in N days (Tuesday, Sep 30)." The credit wall's pause
 * line (260926).
 *
 * Analytics 260926: 17% of active users hit the weekly free allowance, and of
 * those 16 only 1 ever came back. The wall read as an exit: nothing on it said
 * that free play comes back by itself every week. Every wall surface (the
 * usage-limit popup, the plan screen, the voice error, the Draw! pause, the
 * chess quiet notice) now carries this one line, so the answer to "when can I
 * play again" is always on screen.
 *
 * The timestamp is `CreditsStatus.resets_at`, which the `my_plan` view already
 * derives server-side (end of the current window: 3 days for paid plans, 1 day
 * for free once the daily windows are live). It is '' when unknown (signed
 * out, a brand-new account with no usage row yet, a failed read), and then
 * every helper here returns null so callers simply omit the line.
 *
 * Shared because main (the chess notice) and the renderer (everything else)
 * both need it, and both need the same wording. Pure apart from Intl, and every
 * date is read in LOCAL time: "tomorrow" means the user's tomorrow.
 */

import { formatMessage, joinSentences, uiLocaleTag, type UiLanguage } from './uiLanguage';
import { FREE_PLAY_RESET_ADDED } from './addedLanguageCopy';

/** Any app UI language (en and zh keep their hand-written sentences below). */
export type ResetLang = UiLanguage;
export type ResetPlan = 'free' | 'quest' | 'party';

const DAY_MS = 86_400_000;

/**
 * Whether the account's plan allowance resets every day (261224: free accounts,
 * once their daily windows are live) rather than every 3 days (paid plans, and
 * free accounts until their first daily window). `periodDays` is
 * `CreditsStatus.period_days` (my_plan.period_days, the length of the current
 * window). Unknown (an older server, signed out, a failed read) reads as the
 * 3-day schedule, which is what every plan had before the change.
 */
export function resetsDaily(periodDays: number | null | undefined): boolean {
  return periodDays === 1;
}

/**
 * Calendar days from `nowMs` to `resetsAt` in local time (0 = later today,
 * 1 = tomorrow), plus the parsed instant. null when the stamp is missing,
 * unparseable, or already in the past (a stale snapshot must not promise a
 * reset that has happened).
 */
export function resetCountdown(
  resetsAt: string | null | undefined,
  nowMs: number,
): { days: number; atMs: number } | null {
  if (!resetsAt) return null;
  const atMs = Date.parse(resetsAt);
  if (!Number.isFinite(atMs) || atMs <= nowMs) return null;
  const startOfDay = (ms: number): number => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  // round, not floor: a DST day is 23 or 25 hours long.
  const days = Math.max(0, Math.round((startOfDay(atMs) - startOfDay(nowMs)) / DAY_MS));
  return { days, atMs };
}

/** "Tuesday, Sep 30" / "9月30日星期二" / "30 de set., terça-feira"... */
export function formatResetDate(atMs: number, lang: ResetLang): string {
  return new Intl.DateTimeFormat(uiLocaleTag(lang), {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  }).format(new Date(atMs));
}

function formatResetTime(atMs: number, lang: ResetLang): string {
  return new Intl.DateTimeFormat(uiLocaleTag(lang), {
    hour: 'numeric',
    minute: '2-digit',
    // en keeps "9:30 PM" and zh "21:30" as before; the others use their
    // locale's own clock (24 h for ja/ru/pt-BR/es).
    hour12: lang === 'en' ? true : lang === 'zh' ? false : undefined,
  }).format(new Date(atMs));
}

/**
 * The full sentence, period included, or null when there is no usable reset
 * time. Free accounts read "Free play resets..."; a subscriber who spent the
 * period's allowance reads "Your allowance resets...", because for them
 * nothing about it is free.
 *
 *   en: Free play resets in 3 days (Tuesday, Sep 30).
 *       Free play resets tomorrow at 9:30 PM.
 *       Free play resets today at 9:30 PM.
 *   zh: 免费游玩将在3天后重置（9月30日星期二）。
 */
export function formatResetLine(
  resetsAt: string | null | undefined,
  nowMs: number,
  opts: { lang: ResetLang; plan?: ResetPlan },
): string | null {
  const c = resetCountdown(resetsAt, nowMs);
  if (!c) return null;
  const { lang } = opts;
  const free = (opts.plan ?? 'free') === 'free';
  if (lang === 'zh') {
    const subject = free ? '免费游玩' : '你的额度';
    if (c.days === 0) return `${subject}将在今天${formatResetTime(c.atMs, lang)}重置。`;
    if (c.days === 1) return `${subject}将在明天${formatResetTime(c.atMs, lang)}重置。`;
    const date = formatResetDate(c.atMs, lang);
    return `${subject}将在${c.days}天后重置（${date}）。`;
  }
  if (lang !== 'en') {
    const copy = FREE_PLAY_RESET_ADDED[lang];
    if (c.days === 0) {
      return formatMessage(free ? copy.freeToday : copy.allowanceToday, { time: formatResetTime(c.atMs, lang) }, lang);
    }
    if (c.days === 1) {
      return formatMessage(free ? copy.freeTomorrow : copy.allowanceTomorrow, { time: formatResetTime(c.atMs, lang) }, lang);
    }
    const date = formatResetDate(c.atMs, lang);
    return formatMessage(free ? copy.freeDays : copy.allowanceDays, { n: c.days, date }, lang);
  }
  const subject = free ? 'Free play' : 'Your allowance';
  if (c.days === 0) return `${subject} resets today at ${formatResetTime(c.atMs, lang)}.`;
  // 261224: with daily free windows "tomorrow" is the common case, and the
  // time says more than the date does.
  if (c.days === 1) return `${subject} resets tomorrow at ${formatResetTime(c.atMs, lang)}.`;
  const date = formatResetDate(c.atMs, lang);
  return `${subject} resets in ${c.days} days (${date}).`;
}

/**
 * The one system line a game surface posts when the companion goes quiet on
 * the wall but the game keeps going (chess: the engine keeps moving, 260926).
 * Carries the reset line when known.
 */
export function quietCompanionNotice(opts: {
  name: string;
  lang: ResetLang;
  plan?: ResetPlan;
  resetsAt: string | null | undefined;
  nowMs: number;
}): string {
  const { name, lang } = opts;
  const free = (opts.plan ?? 'free') === 'free';
  // Party is the top plan: there is nothing to upgrade to, so only top up.
  const top = opts.plan === 'party';
  const reset = formatResetLine(opts.resetsAt, opts.nowMs, { lang, plan: opts.plan });
  if (lang === 'zh') {
    const lead = free
      ? `你的免费游玩已用完，${name}会继续安静地陪你下完这局，但暂时不会聊天。`
      : `当前额度已用完，${name}会继续安静地陪你下完这局，但暂时不会聊天。`;
    return `${lead}${reset ?? ''}${top ? '充值' : '充值或升级'}可以让TA更早开口。`;
  }
  if (lang !== 'en') {
    const copy = FREE_PLAY_RESET_ADDED[lang];
    const lead = formatMessage(free ? copy.quietFree : copy.quietAllowance, { name }, lang);
    const cta = top ? copy.ctaTopUp : copy.ctaTopUpOrUpgrade;
    return joinSentences(lang, joinSentences(lang, lead, reset ?? ''), cta);
  }
  const lead = free
    ? `You're out of free play for now, so ${name} will keep playing quietly, with no chat.`
    : `Your allowance is used up for now, so ${name} will keep playing quietly, with no chat.`;
  const cta = top ? 'Top up to bring them back sooner.' : 'Top up or upgrade to bring them back sooner.';
  return `${lead}${reset ? ` ${reset}` : ''} ${cta}`;
}

/** What config.free_play_wall holds: one account's remembered wall. */
export interface StoredWall {
  user_id: string;
  resets_at: string;
}

/**
 * "Your free play is back" launch banner bookkeeping (260926). Pure so the
 * rules are testable without a store:
 *
 *   - `stored` is the wall remembered the last time an account was seen AT it
 *     (config.free_play_wall), or null. It only counts for the account that
 *     wrote it: config.json is per profile and survives switching accounts,
 *     so another account's entry is treated as nothing remembered (and is
 *     overwritten, not acted on, when this account reaches the wall).
 *   - At the wall: remember the current resets_at (keep the old one when the
 *     snapshot has none).
 *   - Off the wall with a remembered reset that has PASSED: show the banner
 *     once and forget it.
 *   - Off the wall BEFORE the remembered reset: the wall was lifted by a top up
 *     or an upgrade, not by the weekly reset, so "free play is back" would be
 *     wrong. Forget it silently.
 *   - Unknown snapshots (failed read, BYOK, signed out) change nothing.
 *
 * `store` is the value to persist: a string, null to clear, or undefined to
 * leave config untouched.
 */
export function decideFreePlayBanner(
  stored: StoredWall | null | undefined,
  userId: string | null | undefined,
  snap: { cloud: boolean; snapshotFailed: boolean; over_limit: boolean; resets_at: string },
  nowMs: number,
): { show: boolean; store: StoredWall | null | undefined } {
  if (!userId || !snap.cloud || snap.snapshotFailed) return { show: false, store: undefined };
  const mine = stored && stored.user_id === userId ? stored.resets_at : null;
  if (snap.over_limit) {
    const next = snap.resets_at || mine;
    if (!next || next === mine) return { show: false, store: undefined };
    return { show: false, store: { user_id: userId, resets_at: next } };
  }
  // Another account's memory (or none): nothing to say, and nothing to clear.
  if (!mine) return { show: false, store: undefined };
  const at = Date.parse(mine);
  if (Number.isFinite(at) && at <= nowMs) return { show: true, store: null };
  return { show: false, store: null };
}
