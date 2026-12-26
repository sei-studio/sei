// "The provider refused this API key" (T823).
//
// A wrong, revoked or mistyped own key fails every call the same way until the
// player changes it. This module only RECOGNISES the refusal, from the HTTP
// status and the provider's own error code; callers use it in local / BYOK
// mode only. Pure and dependency-free (bot: raw ESM, main: bundled).
//
//  - 401 from any provider.
//  - Gemini answers a bad key with HTTP 400 (API_KEY_INVALID), xAI with 400
//    "Incorrect API key provided".
//  - A 403 only when the body is about the key: a bare 403 is as often a
//    firewall, or OpenRouter's moderation, which leave the key alone.

const KEY_RE =
  /api_key_invalid|api key not valid|invalid[ _](x-)?api[ _-]?key|incorrect api key|authentication_error|permission_error/
const MODERATION_RE = /"flagged_input"|"reasons":|requires moderation/

/** ErrorClass for a session a refused key stopped. */
export const KEY_REFUSED_CODE = 'INVALID_API_KEY'
/** Refused turns in a row that stop a session: one can be a provider hiccup. */
export const KEY_REFUSED_LIMIT = 2

/**
 * What the bot reports, tagged like main's own (src/shared/ownKeyFailure.ts),
 * so the panel can name the provider.
 * @param {string} kind
 */
export function keyRefusedMessage(kind) {
  return `OWN_KEY_FAILED[${kind}:refused]: The provider refused the API key.`
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
export function isKeyRefusedError(err) {
  const e = err && typeof err === 'object' ? /** @type {Record<string, unknown>} */ (err) : null
  let text = String(e?.message ?? err ?? '')
  if (e?.error != null) {
    try {
      text += ` | ${JSON.stringify(e.error)}`
    } catch {
      /* circular body: the message is enough */
    }
  }
  const m = /\bAPI (\d{3})\b/i.exec(text) ?? /\blist (\d{3})\b/.exec(text) ?? /^(\d{3})\b/.exec(text)
  const status = typeof e?.status === 'number' ? e.status : m ? Number(m[1]) : null
  if (status === 401) return true
  if (status !== 400 && status !== 403) return false
  const low = text.toLowerCase()
  return KEY_RE.test(low) && !MODERATION_RE.test(low)
}
