// 261230 (T857): an answer the provider refused.
//
// A refusal comes back as an ordinary 200: stop_reason `refusal` on Anthropic
// (`stop_details.category` may name the policy), `content_filter` or a safety
// finish reason elsewhere. It can hold nothing or half an answer. Nothing in
// it may be used, and it must not stay in the history: with a refused turn
// still in the thread the calls after it were refused too (T829: 38 of 38).
// Shared by the bot and main.

const REFUSED = /^(refusal|content_filter|safety|image_safety|prohibited_content|blocklist|recitation|spii)$/i

/** @param {unknown} stopReason */
export const isRefusedStop = (stopReason) => typeof stopReason === 'string' && REFUSED.test(stopReason)

/**
 * What the refusal was filed under, for telemetry: the provider's own category
 * name, else the stop reason when it says more than "refused", else 'none'.
 * Never the explanation, which can quote the conversation.
 * @param {string | null | undefined} stopReason
 * @param {{ category?: string | null } | null} [details]
 */
export function refusalCategory(stopReason, details = null) {
  const c = String(details?.category ?? '').toLowerCase()
  if (/^[a-z][a-z_]{0,39}$/.test(c)) return c
  const s = String(stopReason ?? '').toLowerCase()
  return s && s !== 'refusal' && REFUSED.test(s) ? s : 'none'
}

/** The error the bot throws for a refused turn: a failed call, with nothing of its answer in it. */
export function refusedError(resp) {
  const category = refusalCategory(resp?.stopReason, resp?.stopDetails)
  return Object.assign(new Error(`the model refused this turn (${category})`), { name: 'RefusedAnswer', refused: true, category })
}
