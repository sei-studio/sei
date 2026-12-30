/**
 * Why a new companion's first greeting could not be made (T862).
 *
 * The greeting runs because the player opened her chat, not because they said
 * something, so a failure had no failed message to stand under and the chat
 * stayed empty without a word. Main tags the failure
 * `GREETING_FAILED[<source>:<error class>]` in front of the error's own
 * message (the tags of T823 and the ChatGPT plan stay readable behind it); the
 * renderer shows one line of the app's own with one button. An error without
 * the tag is not a failed greeting (an account switch refused it).
 */
import type { ChatMessage } from './ipc';
import { ownKeyFailureOf, type OwnKeyReason } from './ownKeyFailure';

/** Hanging up leaves a "called for 9 seconds" row, also when nobody said a
 * word: with nothing else in the chat, she has still not said hello. */
export const nothingSaid = (rows: ReadonlyArray<Pick<ChatMessage, 'event'>>): boolean =>
  rows.every((m) => m.event?.kind === 'call');

export type GreetingSource = 'cloud' | 'chatgpt' | 'ollama' | 'byok';

export type GreetingFailReason =
  | OwnKeyReason
  /** Ollama answered, but does not have the picked model. */
  | 'ollama_model'
  /** The player's own model answered with nothing. */
  | 'empty'
  /** No connection to the provider / to ChatGPT / to Sei. */
  | 'provider_offline'
  | 'chatgpt_offline'
  | 'offline'
  /** The ChatGPT plan needs the player (limit, sign-in, plan). */
  | 'chatgpt'
  /** Sei no longer accepts the sign-in. */
  | 'sign_in'
  /** Out of Sei playtime. */
  | 'allowance'
  | 'other';

/**
 * The one button under the line:
 *  - `retry`: fixed outside Sei, or passes by itself;
 *  - `back_to_sei`: only the setup in Playtime can fix it, and Sei can answer meanwhile;
 *  - `sign_in`: sign in to Sei again;
 *  - `playtime`: the same, where there is no Sei plan to go back to (or it is what ran out).
 */
export type GreetingAction = 'retry' | 'sign_in' | 'back_to_sei' | 'playtime';

const TAG_RE = /GREETING_FAILED\[(cloud|chatgpt|ollama|byok):([a-z0-9_]{1,64})\]: /;

/** Main: the error with the tag in front. A new one: some messages are read-only (DOMException). */
export function tagGreetingFailure(err: unknown, source: GreetingSource, errorClass: string): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(`GREETING_FAILED[${source}:${errorClass}]: ${message}`, { cause: err });
}

const NOT_REACHED = new Set(['network', 'connection_refused', 'timeout', 'tls']);

/** The reason inside a failed chat:opened, or null when it was not a failed greeting. */
export function greetingFailReason(err: unknown): GreetingFailReason | null {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  const tag = TAG_RE.exec(msg);
  if (!tag) return null;
  const [, source, cls] = tag;
  if (source === 'cloud') {
    if (/CLOUD_CREDITS_DEPLETED/.test(msg)) return 'allowance';
    if (cls === 'sign_in') return 'sign_in';
    return NOT_REACHED.has(cls) ? 'offline' : 'other';
  }
  if (/OLLAMA_MODEL_MISSING/.test(msg)) return 'ollama_model';
  if (/CHATGPT_(USAGE_LIMIT|SIGNED_OUT|PLAN_DISABLED|NOT_ELIGIBLE|FORBIDDEN|AUTH_REJECTED|REQUEST_REJECTED|UNSUPPORTED)/.test(msg)) return 'chatgpt';
  const own = ownKeyFailureOf(msg);
  if (own) return own.reason;
  if (cls.startsWith('empty_')) return 'empty';
  if (cls === 'timeout') return 'timeout';
  if (NOT_REACHED.has(cls)) return source === 'chatgpt' ? 'chatgpt_offline' : 'provider_offline';
  return 'other';
}

const NEEDS_SETUP = new Set<GreetingFailReason>(['no_key', 'no_credit', 'refused', 'model', 'not_found', 'bad_request', 'region']);

export function greetingAction(reason: GreetingFailReason, canUseSei: boolean): GreetingAction {
  if (reason === 'sign_in') return 'sign_in';
  if (reason === 'chatgpt' || reason === 'allowance') return 'playtime';
  if (NEEDS_SETUP.has(reason)) return canUseSei ? 'back_to_sei' : 'playtime';
  return 'retry';
}

/** Fixed in another window (start Ollama, reconnect, top up a key), so coming back to Sei is reason to try again. */
const FIXED_OUTSIDE = new Set<GreetingFailReason>(['ollama', 'ollama_model', 'offline', 'provider_offline', 'chatgpt_offline', 'web_page', 'no_credit']);

export function greetingFixedOutside(reason: GreetingFailReason): boolean {
  return FIXED_OUTSIDE.has(reason);
}

/**
 * The renderer's row for it is `<prefix><reason>-<time>`: the app's own words,
 * never saved, never hers (no preview, no bubble in her room).
 */
export const GREETING_ROW_PREFIX = 'local-err-greeting-';

/** The reason in such a row's id, or null for any other row. */
export function greetingRowReason(id: string): GreetingFailReason | null {
  if (!id.startsWith(GREETING_ROW_PREFIX)) return null;
  return id.slice(GREETING_ROW_PREFIX.length).replace(/-[^-]*$/, '') as GreetingFailReason;
}
