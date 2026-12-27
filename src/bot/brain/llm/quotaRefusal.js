// Own-key quota / billing / credit refusals (261220, T727).
//
// When a player runs on their OWN key (Gemini, OpenAI, Anthropic,
// OpenRouter, ...) and the provider says the key is out of quota, out of
// credits or has a billing problem, every turn fails the same way until the
// player fixes it with that provider. Before this the client filed those
// under `payment_required` (the Sei cloud class) and the player only ever saw
// the generic "sorry, i couldn't reply just now" line, "Reconnecting…" on a
// call, or silence while screen sharing.
//
// This module only RECOGNISES the refusal. Callers use it in local / BYOK
// mode only (main/llm/index.ts wraps BYOK providers, the bot checks
// !cloudMode); a Sei cloud 402 never goes through here and keeps the
// out-of-credits popup.
//
// Pure and dependency-free so the bot (raw ESM), main (bundled) and the
// tests share it. Shapes it recognises, from the providers' own bodies:
//  - OpenAI (and OpenAI-shaped gateways): HTTP 429 code `insufficient_quota`,
//    "You exceeded your current quota, please check your plan and billing
//    details."
//  - Gemini: HTTP 429 RESOURCE_EXHAUSTED with the same "check your plan and
//    billing details" sentence. Gemini also answers a per-minute free-tier
//    limit with that sentence, so a Gemini quota 429 is a `soft` verdict
//    unless it says `limit: 0` (no free tier for that model) or names a
//    per-day quota.
//  - Anthropic: HTTP 400 invalid_request_error "Your credit balance is too
//    low to access the Anthropic API."
//  - OpenRouter: HTTP 402 "This request requires more credits". DeepSeek:
//    HTTP 402 "Insufficient Balance". Any other BYOK 402.
//  - T823, an account that cannot pay in other words: Anthropic 402
//    `billing_error`; OpenAI 429 `billing_not_active`; xAI 429 "used all
//    available credits or reached its monthly spending limit" and 403 "team
//    doesn't have any credits or licenses yet"; OpenRouter 403 "Key limit
//    exceeded"; Qwen 400 `Arrearage`; Fireworks 412 "Account x is suspended
//    ... monthly spending limit".

/** Tag main and the bot put on an own-key quota refusal they rethrow. */
export const BYOK_QUOTA_CODE = 'BYOK_QUOTA'

// Wording that means the account cannot pay for more requests right now.
const HARD_RE =
  /insufficient_quota|credit balance|requires more credits|insufficient[ _](credits?|balance|funds)|out of credits|billing[ _]hard[ _]limit|limit: 0\b|perday|billing_error|billing_not_active|used all available credits|spending limit|have any credits|key limit exceeded|arrearage|past invoices/
// The Sei proxy's own answers: the credit wall (402 {"type":"error","error":
// {"type":"payment_required"}} or {"error":"payment_required"}) and its rate
// gate ({"error":"rate_limited","kind":...}). Never an own-key answer, even
// if one ever reached a BYOK-wrapped provider.
const SEI_PROXY_RE = /"type":"payment_required"|"error":"payment_required"|"error":"rate_limited"|"kind":"(daily_dollar|itpm|weekly|period)"/
// Wording that means a quota or billing limit, possibly a short-window one.
const SOFT_RE = /exceeded your current quota|check your plan and billing|billing details|quota exceeded|exceeded[^|]{0,40}quota/
// A region refusal can mention billing ("enable billing ... not available in
// your country"); regionRefusal.js owns those.
const REGION_RE = /provider_region_unsupported|user location is not supported|not (available|supported) in your (country|region|location)|country, region,? or territory/

/** @param {unknown} v */
function asObj(v) {
  return v && typeof v === 'object' ? /** @type {Record<string, unknown>} */ (v) : null
}

/**
 * Everything textual an error carries, lowercased: message and cause chain,
 * `.code` / `.type`, and an SDK's parsed `.error` body.
 * @param {unknown} err
 */
function errorText(err) {
  const parts = []
  const seen = new Set()
  let cur = err
  for (let i = 0; i < 5 && cur != null && !seen.has(cur); i++) {
    seen.add(cur)
    const e = asObj(cur)
    if (!e) {
      parts.push(String(cur))
      break
    }
    for (const k of ['message', 'code', 'type']) {
      if (typeof e[k] === 'string') parts.push(e[k])
    }
    if (e.error != null) {
      try {
        parts.push(typeof e.error === 'string' ? e.error : JSON.stringify(e.error))
      } catch {
        /* circular body: the message is enough */
      }
    }
    cur = e.cause
  }
  return parts.join(' | ').toLowerCase()
}

/**
 * HTTP status from `.status` (SDK errors) or our providers' "<kind> API 429:
 * ..." / SDK "429 {...}" messages.
 * @param {unknown} err
 * @param {string} text
 */
function statusOf(err, text) {
  const s = asObj(err)?.status
  if (typeof s === 'number' && s >= 100 && s <= 599) return s
  const m = text.match(/\bapi (\d{3})\b/) ?? text.match(/^list (\d{3})\b/) ?? text.match(/^(\d{3})\b/)
  return m ? Number(m[1]) : null
}

/**
 * Own-key quota verdict for a failed provider call. `hard` = the account is
 * out of credits / quota until the player acts; `soft` = a quota answer that
 * may also be a short-window limit (Gemini); null = not a quota refusal (a
 * plain rate limit, an auth error, an abort, a network failure, ...).
 * Only meaningful in local / BYOK mode.
 * @param {unknown} err  an Error, an SDK error, or a bare error string
 * @param {string | null} [kind]  provider kind, when known. Anthropic itself
 *   never answers 402 (its billing answer is a 400 "credit balance is too
 *   low"), so for 'anthropic' a bare 402 is not read as an own-key quota.
 * @returns {'hard' | 'soft' | null}
 */
export function byokQuotaVerdict(err, kind = null) {
  if (err == null) return null
  const text = typeof err === 'string' ? err.toLowerCase() : errorText(err)
  if (!text) return null
  if (text.includes(BYOK_QUOTA_CODE.toLowerCase())) return 'hard'
  const e = asObj(err)
  const name = typeof e?.name === 'string' ? e.name : ''
  if (name === 'AbortError' || name === 'APIUserAbortError' || /\babort/.test(text)) return null
  if (REGION_RE.test(text)) return null
  if (SEI_PROXY_RE.test(text.replace(/\s+/g, ''))) return null
  const e2 = asObj(e?.error)
  if (e2 && (e2.error === 'payment_required' || e2.type === 'payment_required' || e2.error === 'rate_limited')) return null
  const status = statusOf(err, text)
  // A server error that happens to mention billing is still a server error.
  if (status != null && status >= 500) return null
  if (HARD_RE.test(text)) return 'hard'
  if (status === 402 && kind !== 'anthropic') return 'hard'
  if (SOFT_RE.test(text)) return 'soft'
  return null
}

/**
 * True when a provider refused the call because the player's own key is out
 * of quota or credits (either verdict).
 * @param {unknown} err
 * @param {string | null} [kind]
 */
export function isByokQuotaError(err, kind = null) {
  return byokQuotaVerdict(err, kind) !== null
}

/**
 * The error main and the bot rethrow for an own-key quota refusal: code
 * BYOK_QUOTA, message `BYOK_QUOTA[<kind>]: <English line>`. The renderer reads
 * the provider kind back (src/shared/byokQuota.ts) and shows the translated
 * line; the English text here is only a fallback for logs.
 * @param {string | null | undefined} kind  provider kind ('gemini', 'openai', ...)
 * @param {unknown} [cause]
 */
export function byokQuotaError(kind, cause) {
  const k = typeof kind === 'string' && /^[a-z0-9-]{1,24}$/.test(kind) ? kind : 'unknown'
  const err = new Error(`${BYOK_QUOTA_CODE}[${k}]: Your API key is out of quota or credits.`)
  // @ts-ignore  tagged like the other typed provider errors
  err.code = BYOK_QUOTA_CODE
  // @ts-ignore
  err.providerKind = k
  if (cause !== undefined) {
    // @ts-ignore
    err.cause = cause
  }
  return err
}
