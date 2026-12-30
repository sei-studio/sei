/**
 * The line for a first greeting that could not be made (T862). The app's own
 * words, never hers: every one is a line other parts of the app already show
 * for the same failure, so there is no new copy to translate.
 */
import { BACKSEAT_FAIL_COPY } from '@shared/backseatFailure';
import { byokQuotaLine } from '@shared/byokQuota';
import type { GreetingFailReason } from '@shared/greetingFailure';
import { MODEL_UNAVAILABLE_COPY } from '@shared/modelUnavailable';
import { OWN_KEY_COPY, ownKeyFailureOf, ownKeyLine } from '@shared/ownKeyFailure';
import { ERROR_COPY, errorCopyText } from './errors';
import { t } from './i18n';

/** Seen once, so nothing "keeps" happening yet: the plain line. */
const PASSING = new Set<GreetingFailReason>(['rate_limited', 'server_error', 'empty']);

const PLAIN: Partial<Record<GreetingFailReason, string>> = {
  no_key: ERROR_COPY.LOCAL_NO_API_KEY,
  model: MODEL_UNAVAILABLE_COPY,
  timeout: BACKSEAT_FAIL_COPY.slow,
  sign_in: 'Sign in to Sei first.',
  ollama: "Couldn't reach Ollama on your computer. Make sure Ollama is running.",
  ollama_model: BACKSEAT_FAIL_COPY.ollama_model_missing,
  offline: BACKSEAT_FAIL_COPY.offline,
  provider_offline: 'Could not reach the provider. Check your connection.',
  chatgpt_offline: 'Could not reach ChatGPT. Check your connection and try again.',
};

/** @param allowance the "used your allowance" line, which carries the reset time */
export function greetingLine(err: unknown, reason: GreetingFailReason, allowance: () => string): string {
  if (reason === 'allowance') return allowance();
  const plain = PLAIN[reason];
  if (plain) return t(plain);
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  const kind = ownKeyFailureOf(msg)?.kind ?? '';
  if (reason === 'no_credit') return byokQuotaLine(t, kind);
  if (reason === 'region') return errorCopyText('PROVIDER_REGION_UNSUPPORTED', t, msg);
  if (reason === 'chatgpt') {
    const code = /CHATGPT_[A-Z_]+/.exec(msg)?.[0] as keyof typeof ERROR_COPY | undefined;
    if (code && ERROR_COPY[code]) return t(ERROR_COPY[code]);
  }
  if (!PASSING.has(reason) && reason in OWN_KEY_COPY) return ownKeyLine(t, reason as keyof typeof OWN_KEY_COPY, kind);
  return t('Something went wrong. Try again.');
}
