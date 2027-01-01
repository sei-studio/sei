/**
 * 261226 (T816): the few settings a profile switch must not drop.
 *
 * config.json is per profile, so signing in moves to a config that has none of
 * what the player set before. For most settings the default is fine. These are
 * not:
 *
 *   - `ui_language`. Boot detection (localeDetect.ts) writes it only into the
 *     profile active at launch, 'local' for a new player. Signing in part way
 *     through onboarding then turned the app, and the companion, English until
 *     the next launch; a language picked by hand on the globe never came back.
 *   - `analytics_opt_out`. A privacy choice made signed out was gone after
 *     signing in.
 *   - The island home (T845): `home_view`, its side rail, and how far its tour
 *     and first hints are. Signing in from the island put the player back in
 *     Classic.
 *
 * profileScope.ts reads the profile being left, then calls this before it
 * tells the renderer to reload.
 */
import type { ScopeChangedEvent } from '../../shared/ipc';
import type { UserConfig } from '../../shared/characterSchema';
import type { UiLanguage } from '../../shared/uiLanguage';

type Settings = Pick<
  UserConfig,
  | 'ui_language'
  | 'analytics_opt_out'
  | 'analytics_choice_at'
  | 'analytics_opt_out_left_behind'
  | 'home_view'
  | 'island_rail'
  | 'island_seen'
>;

/**
 * Pure: the new profile's settings after the move, from what it has, what the
 * profile being left had, and the system language (null = English).
 *
 * Language: a value the new profile has always stands, an explicit 'en'
 * included. Otherwise signing in takes the language of the signed-out profile
 * (the one the player was just looking at), and every other move takes the
 * system language: one account's language is not carried to another account,
 * nor to the signed-out profile the next person signs in from. With neither,
 * it stays absent, which reads as English (writing 'en' would look like a
 * choice).
 *
 * Opt-out: only ever carried towards more privacy.
 *   - Signing in: a new account takes it. An account that says "on" takes it
 *     when the player switched analytics off while signed out (product call
 *     261227), unless they used the account's own switch later than that. "On"
 *     by itself proves nothing: accepting the terms writes it too. An opt-out
 *     without a date is from a version before the date and so older than any
 *     dated choice, but it is still their no. (Betas 3 to 5 could leave one
 *     behind on sign-out without a mark; that reads as a no as well.) An
 *     opt-out marked `analytics_opt_out_left_behind` may be another person's
 *     and does not change an account that says "on".
 *   - Signing out keeps it whatever the signed-out profile says, because this
 *     device's signed-out events count towards the last account (analytics.ts
 *     identifyUser).
 *   - Account to account it stays with its owner.
 *
 * Home view: only when signing in, and only into a profile that never had one
 * (a 'classic' it has is a choice). The rail comes with it. Of what the island
 * has shown, the tour and the hints come along, unless the account has its
 * own; the rest of `island_seen` names companions and stays.
 */
export function carriedSettings(
  current: Settings,
  leaving: Settings,
  reason: ScopeChangedEvent['reason'],
  systemLanguage: UiLanguage | null,
): Settings {
  const out: Settings = {};
  if (current.ui_language === undefined) {
    const language = (reason === 'sign-in' ? leaving.ui_language : undefined) ?? systemLanguage;
    if (language) out.ui_language = language;
  }
  if (reason === 'sign-in' && current.home_view === undefined && leaving.home_view !== undefined) {
    out.home_view = leaving.home_view;
    if (current.island_rail === undefined && leaving.island_rail !== undefined) out.island_rail = leaving.island_rail;
    const { tour, hints } = leaving.island_seen ?? {};
    if (current.island_seen === undefined && (tour !== undefined || hints !== undefined)) {
      out.island_seen = { ...(tour !== undefined ? { tour } : {}), ...(hints !== undefined ? { hints } : {}) };
    }
  }
  if (leaving.analytics_opt_out === true && current.analytics_opt_out !== true) {
    const ownNo = leaving.analytics_opt_out_left_behind !== true;
    const carry =
      reason === 'sign-out' ||
      (reason === 'sign-in' &&
        (current.analytics_opt_out === undefined ||
          (ownNo &&
            (current.analytics_choice_at === undefined ||
              (leaving.analytics_choice_at ?? '') > current.analytics_choice_at))));
    if (carry) {
      out.analytics_opt_out = true;
      out.analytics_choice_at = undefined; // carried, not chosen in this profile
      if (reason === 'sign-out') out.analytics_opt_out_left_behind = true;
    }
  }
  return out;
}

/** The settings of the active profile, read before the scope moves. Never throws. */
export async function readLeavingSettings(): Promise<Settings> {
  try {
    const { loadConfig } = await import('../configStore');
    const cfg = await loadConfig();
    return {
      ui_language: cfg.ui_language,
      analytics_opt_out: cfg.analytics_opt_out,
      analytics_choice_at: cfg.analytics_choice_at,
      analytics_opt_out_left_behind: cfg.analytics_opt_out_left_behind,
      home_view: cfg.home_view,
      island_rail: cfg.island_rail,
      island_seen: cfg.island_seen,
    };
  } catch (err) {
    console.warn(`[sei] carrySettings: reading the old profile failed: ${(err as Error).message}`);
    return {};
  }
}

/**
 * Tell analytics what the new profile's settings are, then save the carried
 * ones into `scope`. Never throws. When the write fails, the language is left
 * to the next launch's detection; the opt-out still applies to this session.
 */
export async function carrySettingsInto(
  scope: string,
  leaving: Settings,
  reason: ScopeChangedEvent['reason'],
): Promise<void> {
  try {
    const { loadConfig, updateConfig } = await import('../configStore');
    const { systemUiLanguage } = await import('../localeDetect');
    const { noteProfileSwitched } = await import('../analytics');
    const system = systemUiLanguage();
    const current = await loadConfig();
    const patch = carriedSettings(current, leaving, reason, system);
    noteProfileSwitched({ ...current, ...patch });
    if (Object.keys(patch).length === 0) return;
    // Decided again inside the lock: a pick that landed in between wins.
    await updateConfig((c) => ({ ...c, ...carriedSettings(c, leaving, reason, system) }), { scope });
  } catch (err) {
    console.warn(`[sei] carrySettings: settling the new profile failed: ${(err as Error).message}`);
  }
}
