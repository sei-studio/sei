/**
 * Why the player's OWN key or model could not answer (T823), and the line that
 * says so. Main tags a failed own-key call `OWN_KEY_FAILED[<kind>:<reason>]`
 * (main/llm/index.ts withProviderRefusals, from the typed error, never from
 * text the model or player wrote); the older tags (LOCAL_NO_API_KEY,
 * BYOK_QUOTA, MODEL_NOT_FOUND, OLLAMA_*) are read into the same list. Sei
 * cloud failures and plain network errors have no reason here.
 */
import { byokQuotaKindFromMessage, byokQuotaProviderName } from './byokQuota';
import { isModelUnavailableMessage } from './modelUnavailable';
import { PROVIDER_REGION_FALLBACK_NAME } from './providerRegion';

export const OWN_KEY_FAILED = 'OWN_KEY_FAILED';

/** Reasons main puts in the tag. */
export type OwnKeyTagReason = 'refused' | 'web_page' | 'not_found' | 'bad_request' | 'rate_limited' | 'timeout' | 'server_error';

export type OwnKeyReason = OwnKeyTagReason | 'no_key' | 'no_credit' | 'model' | 'ollama' | 'region';

/**
 * How many failures in a row before the reason is named and "Switch to Sei"
 * offered; until then the line is "try again". 1 = it does not clear by
 * itself. The rest usually do, so they are named only once they persist (a
 * free-tier daily limit is a rate limit too).
 */
export const OWN_KEY_NAMED_AFTER: Record<OwnKeyReason, number> = {
  no_key: 1,
  no_credit: 1,
  refused: 1,
  web_page: 1,
  model: 1,
  not_found: 1,
  ollama: 1,
  region: 1,
  bad_request: 2,
  rate_limited: 3,
  timeout: 3,
  server_error: 3,
};

/** i18n keys. `{provider}` is a company or product name, never translated. */
export const OWN_KEY_COPY: Record<Exclude<OwnKeyTagReason, 'timeout'>, string> = {
  refused: '{provider} refused your key. Check the key in Playtime, or switch to Sei there.',
  web_page: 'A web page answered instead of {provider}. Check your internet connection, or switch to Sei in Playtime.',
  not_found: "{provider} can't answer with the model picked in Playtime. Pick another model there, or switch to Sei.",
  bad_request: '{provider} keeps refusing these messages. Pick another model in Playtime, or switch to Sei there.',
  rate_limited: '{provider} keeps limiting your key. Wait a while, or switch to Sei in Playtime.',
  server_error: '{provider} keeps having problems. Try again later, or switch to Sei in Playtime.',
};

/**
 * Chat on an own Anthropic key always runs COMPANION_MODEL (main/chat/sdk.ts),
 * whatever is picked in Playtime, so "pick another model" would not help.
 */
export const ANTHROPIC_MODEL_COPY =
  "Your Anthropic key can't use {model}, the model chat runs on. Allow it in your Anthropic console, or switch to Sei in Playtime.";
export const ANTHROPIC_BAD_REQUEST_COPY =
  '{provider} keeps refusing these messages. Try again later, or switch to Sei in Playtime.';
const COMPANION_MODEL_NAME = 'Claude Haiku 5.5';

export interface OwnKeyFailure {
  reason: OwnKeyReason;
  /** Provider kind ('openai', ...), '' when unknown. */
  kind: string;
}

const TAG_RE = /OWN_KEY_FAILED\[([a-z0-9-]{1,24}):(refused|web_page|not_found|bad_request|rate_limited|timeout|server_error)\]/;

/** The own-key failure inside an error or its IPC-wrapped message, or null. */
export function ownKeyFailureOf(err: unknown): OwnKeyFailure | null {
  const msg = typeof err === 'string' ? err : String((err as { message?: unknown })?.message ?? err ?? '');
  const tag = TAG_RE.exec(msg);
  if (tag) return { kind: tag[1], reason: tag[2] as OwnKeyTagReason };
  const quota = byokQuotaKindFromMessage(msg);
  if (quota !== null) return { kind: quota, reason: 'no_credit' };
  if (/LOCAL_NO_API_KEY/.test(msg)) return { kind: '', reason: 'no_key' };
  if (isModelUnavailableMessage(msg)) return { kind: /MODEL_NOT_FOUND\[([a-z0-9-]+)\]/.exec(msg)?.[1] ?? '', reason: 'model' };
  if (/OLLAMA_UNREACHABLE|OLLAMA_MODEL_MISSING/.test(msg)) return { kind: 'ollama', reason: 'ollama' };
  if (/PROVIDER_REGION_UNSUPPORTED/.test(msg)) return { kind: '', reason: 'region' };
  if (/LLM_TIMEOUT/.test(msg)) return { kind: '', reason: 'timeout' };
  return null;
}

/** Put the tag in front of a failed call's message; status, code and cause stay as they were. */
export function tagOwnKeyFailure(err: unknown, kind: string, reason: OwnKeyTagReason): unknown {
  const tag = `${OWN_KEY_FAILED}[${kind}:${reason}]: `;
  if (!(err instanceof Error)) return new Error(tag + String(err), { cause: err });
  if (!TAG_RE.test(err.message)) err.message = tag + err.message;
  return err;
}

/** A message without the tag, for code that reads the provider's own words. */
export function stripOwnKeyTag(message: string): string {
  return message.replace(new RegExp(TAG_RE.source + ': ', 'gi'), '');
}

export function ownKeyLine(
  tr: (en: string, params?: Record<string, string | number>) => string,
  reason: keyof typeof OWN_KEY_COPY,
  kind: string,
): string {
  if (kind === 'anthropic' && reason === 'not_found') return tr(ANTHROPIC_MODEL_COPY, { model: COMPANION_MODEL_NAME });
  const copy = kind === 'anthropic' && reason === 'bad_request' ? ANTHROPIC_BAD_REQUEST_COPY : OWN_KEY_COPY[reason];
  return tr(copy, { provider: byokQuotaProviderName(kind) ?? tr(PROVIDER_REGION_FALLBACK_NAME) });
}
