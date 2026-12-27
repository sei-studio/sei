/**
 * What a failed Backseat look tells the player (261220, T730). Pure; see
 * shared/backseatFailure.ts for why this exists.
 *
 * Two kinds of reason:
 *  - HARD: the same request will fail the same way until the player changes
 *    something (no key, key refused, model missing, Ollama down, a model that
 *    cannot take images). Told on the FIRST failure: the opening look runs
 *    about 2 s into the share, so the player hears why before they wonder.
 *  - SOFT: may be a blip (timeouts, 5xx, connection drops). Told only once
 *    FAILS_BEFORE_SOFT_NOTICE turns in a row have failed with no line in
 *    between, which on a fresh share is the opening look and its retry.
 *
 * Not handled here, because something else already tells the player:
 * aborts, the Sei cloud credit wall (popup), an own key out of quota
 * (T727, onByokQuota), and the ChatGPT plan's terminal codes (the plan
 * session latches them and shows its own dialog).
 */
import { surfaceErrorClass } from '../surfaceErrorClass';
import { byokQuotaKindFromMessage } from '../../shared/byokQuota';
import { ownKeyFailureOf } from '../../shared/ownKeyFailure';
import type { BackseatFailReason } from '../../shared/backseatFailure';

export interface TurnFailVerdict {
  reason: BackseatFailReason;
  hard: boolean;
}

/** The backend the turn ran on. `kind` is the provider kind ('ollama', 'gemini', ...). */
export interface TurnBackend {
  cloud: boolean;
  kind: string | null;
}

/** Soft reasons wait for this many failed turns in a row. */
export const FAILS_BEFORE_SOFT_NOTICE = 2;
/** Empty answers (own model only) wait for this many in a row, before any line. */
export const EMPTIES_BEFORE_NOTICE = 2;

/**
 * A provider saying the model cannot take the screenshot. Wording seen from
 * the providers Sei talks to: OpenRouter's 404 "No endpoints found that
 * support image input", OpenAI's 400 "image_url is only supported by certain
 * models" / "Invalid content type", DeepSeek-style "unknown variant
 * `image_url`", Ollama's "this model is missing data required for image
 * input" / "does not support images", and the generic forms.
 */
const IMAGE_UNSUPPORTED_RE =
  /no endpoints found that support image|support(s)? image input|image input (is )?not supported|image_url is only supported|unknown variant `?image_url|missing data required for image input|does not support (images?|vision|image input|multimodal)|(images?|vision|multimodal( input)?) (is |are )?not supported|not a multimodal model|model does not (accept|take) images|invalid content type.{0,40}image/i;

/** ChatGPT-plan terminal codes: the plan session shows its own dialog. */
const CHATGPT_TERMINAL_RE =
  /CHATGPT_(USAGE_LIMIT|NOT_ELIGIBLE|FORBIDDEN|UNSUPPORTED|SIGNED_OUT|PLAN_DISABLED|AUTH_REJECTED|REQUEST_REJECTED)/;

function messageOf(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur != null; i++) {
    const m = (cur as { message?: unknown })?.message;
    parts.push(typeof m === 'string' ? m : typeof cur === 'string' ? cur : '');
    cur = (cur as { cause?: unknown })?.cause;
  }
  return parts.join(' | ');
}

/**
 * Classify a failed turn. null = nothing to say here (handled elsewhere, or
 * an abort).
 */
export function classifyTurnFailure(err: unknown, backend: TurnBackend): TurnFailVerdict | null {
  const msg = messageOf(err);
  const cls = surfaceErrorClass(err);
  if (cls === 'aborted' || cls === 'byok_quota' || byokQuotaKindFromMessage(msg) !== null) return null;
  if (CHATGPT_TERMINAL_RE.test(msg)) return null;
  if (backend.cloud) {
    // The credit wall has its popup; everything else on Sei cloud is ours to
    // fix, so the player only hears about it when it keeps happening.
    if (cls === 'payment_required') return null;
    if (cls === 'network' || cls === 'connection_refused' || cls === 'tls') return { reason: 'offline', hard: false };
    return { reason: 'cloud_error', hard: false };
  }
  const ollama = backend.kind === 'ollama';
  if (cls === 'no_api_key') return { reason: 'no_api_key', hard: true };
  // Before the status classes: OpenRouter says it with a 404, OpenAI with a 400.
  if (IMAGE_UNSUPPORTED_RE.test(msg)) return { reason: 'no_vision', hard: true };
  // T823: a 403 the wrapper read as something else (a model this key may not
  // use, a firewall page) is not a refused key.
  const own = ownKeyFailureOf(msg)?.reason;
  if (own === 'refused' || (cls === 'auth' && !own)) return { reason: 'auth', hard: true };
  if (cls === 'model_not_found') return { reason: ollama ? 'ollama_model_missing' : 'model_missing', hard: true };
  if (cls === 'not_found' || own === 'not_found') return { reason: ollama ? 'ollama_model_missing' : 'model_missing', hard: true };
  if (cls === 'connection_refused' && ollama) return { reason: 'ollama_unreachable', hard: true };
  if (cls === 'timeout') return { reason: 'slow', hard: false };
  return { reason: 'provider_error', hard: false };
}

/** Per-session bookkeeping for the notice (lives on the backseat Session). */
export interface FailNoticeState {
  /** Turns failed in a row, reset by any line she says. */
  failStreak: number;
  /** Looks that came back empty in a row (own model), reset by any line. */
  emptyStreak: number;
  /** Reasons already told this session. */
  told: Set<BackseatFailReason>;
  /** Empty looks this session (backseat_ended empty_looks). */
  emptyTotal: number;
}

export function newFailNoticeState(): FailNoticeState {
  return { failStreak: 0, emptyStreak: 0, told: new Set(), emptyTotal: 0 };
}

/** She said a line: the streaks are over (a later failure starts from zero). */
export function noteTurnSpoke(st: FailNoticeState): void {
  st.failStreak = 0;
  st.emptyStreak = 0;
}

/**
 * A turn failed: the reason to tell the player now, or null. A reason is told
 * once per session, except on the player's OWN turn: they just spoke and got
 * nothing back, so they hear why again.
 */
export function failNoticeDue(
  st: FailNoticeState,
  verdict: TurnFailVerdict | null,
  fromUser: boolean,
): BackseatFailReason | null {
  st.failStreak += 1;
  if (!verdict) return null;
  if (!verdict.hard && st.failStreak < FAILS_BEFORE_SOFT_NOTICE) return null;
  if (st.told.has(verdict.reason) && !fromUser) return null;
  st.told.add(verdict.reason);
  return verdict.reason;
}

/**
 * A look came back with no line at all (not a HUD pass). Only on the
 * player's own model and only before her first line of the session: a model
 * that has been talking and skips one look is not broken, and on Sei cloud an
 * empty look is ours to fix, not the player's.
 */
export function emptyNoticeDue(
  st: FailNoticeState,
  backend: TurnBackend,
  hasSpoken: boolean,
): BackseatFailReason | null {
  st.emptyStreak += 1;
  st.emptyTotal += 1;
  if (backend.cloud || hasSpoken) return null;
  if (st.emptyStreak < EMPTIES_BEFORE_NOTICE || st.told.has('empty')) return null;
  st.told.add('empty');
  return 'empty';
}
