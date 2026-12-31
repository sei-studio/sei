// "The model picked in Playtime is not available" (261221, T759).
//
// An own-key provider that does not serve the picked model answers every
// call the same way until the player picks another one: Gemini's 404
// NOT_FOUND "This model models/gemini-2.5-flash is no longer available to new
// users" (a retired id) or "models/x is not found for API version v1beta",
// OpenAI's 404 code `model_not_found` ("The model `x` does not exist or you do
// not have access to it"). Before this the client filed Google's retired-model
// answer as a bare `not_found`, showed "try again in a moment" and retried it
// on calls ("Reconnecting…", 4 failed requests per spoken line).
//
// 261231 (T898): Groq says 400 `model_decommissioned` ("has been
// decommissioned and is no longer supported"), Together 400
// `model_not_available` ("Unable to access non-serverless model x").
//
// This module only RECOGNISES the answer, from the status and the provider's
// error body (code / status / message) first and its wording second (bodies
// are cut at 500 chars, so the JSON may not parse). Main tags it
// (src/main/llm/index.ts withProviderRefusals) as `MODEL_NOT_FOUND[<kind>]`
// so the renderer can show one line and skip the call retry
// (src/shared/modelUnavailable.ts), and surface_error files it as
// `model_not_found`. Ollama keeps its own OLLAMA_MODEL_MISSING tag.
//
// Pure and dependency-free so the bot (raw ESM), main (bundled) and the
// tests share it.

/** Tag main puts on a model-unavailable answer it rethrows. */
export const MODEL_NOT_FOUND_CODE = 'MODEL_NOT_FOUND'

// Wording that means the MODEL is missing or retired (never "does not support
// tools/images", which are other classes).
const MODEL_TEXT_RE =
  /model_not_found|no longer available|models\/[^\s"|]+ is not found|model[^|"]{0,80}(?:not found|does not exist|has been (?:deprecated|retired|discontinued|shut down)|is (?:deprecated|retired|discontinued))|not_found_error[^|]{0,80}model/

const GONE_CODES = new Set(['model_not_found', 'model_decommissioned', 'model_not_available'])

function asObj(v) {
  return v && typeof v === 'object' ? /** @type {Record<string, unknown>} */ (v) : null
}

function messageOf(err) {
  if (typeof err === 'string') return err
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
    if (typeof e.message === 'string') parts.push(e.message)
    cur = e.cause
  }
  return parts.join(' | ')
}

/**
 * The provider's error object from our adapters' "<kind> API <status>: <body>"
 * message or an SDK error's parsed `.error`. null when there is none or the
 * body was cut before it closed.
 * @param {unknown} err
 * @param {string} msg
 */
function providerErrorBody(err, msg) {
  const e = asObj(err)
  const sdk = asObj(e?.error)
  if (sdk) return asObj(sdk.error) ?? sdk
  const m = /\bAPI \d{3}: (\{[\s\S]*\})/.exec(msg)
  if (!m) return null
  try {
    const parsed = asObj(JSON.parse(m[1]))
    return asObj(parsed?.error) ?? parsed
  } catch {
    return null
  }
}

function statusOf(err, msg) {
  const s = asObj(err)?.status
  if (typeof s === 'number' && s >= 100 && s <= 599) return s
  const m = /\bAPI (\d{3})\b/i.exec(msg) ?? /^(\d{3})\b/.exec(msg)
  return m ? Number(m[1]) : null
}

/**
 * True when the provider said the requested model is missing or retired.
 * @param {unknown} err  an Error, an SDK error, or a bare message
 */
export function isModelUnavailableError(err) {
  if (err == null) return false
  const msg = messageOf(err)
  if (msg.includes(MODEL_NOT_FOUND_CODE) || asObj(err)?.code === MODEL_NOT_FOUND_CODE) return true
  // A server error can pass, even one that names the model (a gateway with no
  // free channel says model_not_found in a 503).
  const status = statusOf(err, msg)
  if (status !== null && status >= 500) return false
  const body = providerErrorBody(err, msg)
  // Structural first: OpenAI's code, Gemini's NOT_FOUND status on a model call.
  if (body) {
    const code = typeof body.code === 'string' ? body.code.toLowerCase() : ''
    if (GONE_CODES.has(code)) return true
    const bodyStatus = typeof body.status === 'string' ? body.status.toUpperCase() : ''
    const bodyMsg = typeof body.message === 'string' ? body.message.toLowerCase() : ''
    if (bodyStatus === 'NOT_FOUND' && /\bmodels?\b/.test(bodyMsg)) return true
  }
  const text = msg.toLowerCase()
  if (status === 404 || status === 410) return MODEL_TEXT_RE.test(text)
  // A retired model can come back as a 400 on some gateways; only its exact
  // wording counts there.
  return /no longer available to new users|model_not_found|model_decommissioned|model_not_available/.test(text)
}

/**
 * The error main rethrows for a model-unavailable answer: code
 * MODEL_NOT_FOUND, message `MODEL_NOT_FOUND[<kind>]: <English line>`. The
 * renderer reads the tag (src/shared/modelUnavailable.ts) and shows its own
 * translated line; the English text here is only a fallback for logs.
 * @param {string | null | undefined} kind
 * @param {unknown} [cause]
 */
export function modelUnavailableError(kind, cause) {
  const k = typeof kind === 'string' && /^[a-z0-9-]{1,24}$/.test(kind) ? kind : 'unknown'
  const err = new Error(`${MODEL_NOT_FOUND_CODE}[${k}]: The model picked in Playtime is not available.`)
  // @ts-ignore  tagged like the other typed provider errors
  err.code = MODEL_NOT_FOUND_CODE
  // @ts-ignore
  err.providerKind = k
  if (cause !== undefined) {
    // @ts-ignore
    err.cause = cause
  }
  return err
}
