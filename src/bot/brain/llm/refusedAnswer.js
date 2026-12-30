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

// 5 to 17, standing alone: not in "14:30", "2.5", "x16" or "10%".
const YOUNG_NUMBER = /(?<![\dxX]|\d[.,:])(?:[5-9]|1[0-7])(?![\d%:]|[.,]\d)/gu

/**
 * Numbers in a line that could be the age of a minor. A line that is left out
 * may be where the player said it, and it is a reason for a rightful no, so
 * the number stays. Numbers only, in any language; an age in words is not seen.
 * @param {string} text
 */
export const youngNumbers = (text) => [...new Set(String(text ?? '').normalize('NFKC').match(YOUNG_NUMBER) ?? [])]

/** What a player line that is left out reads as. */
export const WITHHELD_LINE = '(something you were not able to answer)'
export function withheldText(text) {
  const n = youngNumbers(text)
  return n.length ? `${WITHHELD_LINE.slice(0, -1)}; the number ${n.join(' and ')} was in it, which may be how old they are)` : WITHHELD_LINE
}

/** The error the bot throws for a refused turn: a failed call, with nothing of its answer in it. */
export function refusedError(resp) {
  const category = refusalCategory(resp?.stopReason, resp?.stopDetails)
  return Object.assign(new Error(`the model refused this turn (${category})`), { name: 'RefusedAnswer', refused: true, category })
}
