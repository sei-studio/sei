// Gemini 3 thought signatures on function calls (261221, T759).
//
// Gemini 3.x models attach a `thoughtSignature` to the functionCall parts of
// a response and REQUIRE it back when that call is replayed in the next
// request of the same turn: without it generateContent answers 400 "Function
// call is missing a thought_signature in functionCall parts" (verified
// 261221 on gemini-3.5-flash-lite). Our tool loop maps the response into
// Anthropic-shape tool_use blocks and back, which dropped the signature, so
// the first tool call of a Gemini 3 turn worked and its follow-up request
// failed (the Gemini `bad_request` class in the 261221 error report).
//
// The signature is kept here, keyed by the tool_use id the mapper invents,
// instead of on the block itself: the blocks also travel to Anthropic, which
// rejects unknown fields. Main rebuilds its provider per call, so the store is
// module-level. When a replayed call has no stored signature (history from
// another provider, an evicted entry), the first call of that model turn gets
// Google's documented placeholder, which the validator accepts (also verified
// 261221).
//
// Pure and dependency-free: the bot's and main's mappers share it.

/** Google's placeholder for a function call whose real signature is unknown. */
export const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator'

const MAX_ENTRIES = 512
const store = new Map()

/**
 * Remember the signature Gemini sent with a function call.
 * @param {string} toolUseId
 * @param {unknown} signature
 */
export function rememberThoughtSignature(toolUseId, signature) {
  if (typeof toolUseId !== 'string' || !toolUseId) return
  if (typeof signature !== 'string' || !signature) return
  store.delete(toolUseId)
  store.set(toolUseId, signature)
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next()
    if (oldest.done) break
    store.delete(oldest.value)
  }
}

/**
 * The signature of each tool_use in one assistant turn, in order: the stored
 * one, or (when none of them has one) the placeholder on the first call.
 * @param {Array<string | undefined>} toolUseIds
 * @returns {Array<string | undefined>}
 */
export function thoughtSignaturesFor(toolUseIds) {
  const sigs = toolUseIds.map((id) => (typeof id === 'string' ? store.get(id) : undefined))
  if (sigs.length > 0 && sigs.every((s) => s === undefined)) sigs[0] = SKIP_THOUGHT_SIGNATURE
  return sigs
}

/** Test seam. */
export function _resetThoughtSignaturesForTests() {
  store.clear()
}
