/**
 * What goes out when a turn's history no longer fits the context (261231,
 * T891). A long job adds a call and its results for every action, and a loop
 * may run for hundreds of them. Ollama used to drop the oldest messages by
 * itself; with `truncate: false` it refuses instead, so they are left out here:
 *
 *   - whole steps only, oldest first: a call never goes without its results
 *   - never the first turn (who the player is, what they asked for), the words
 *     of the player's newest line, or the newest step
 *   - older lines of the player's stay too while they fit
 *   - about half of the room is freed at once, so the start of the prompt stays
 *     the same, and is not read again, for the turns that follow
 */

/** Stands in the first turn for the steps that are gone. */
export const STEPS_LEFT_OUT = 'Some of your earlier steps on this job are left out here. The newest ones follow.'
/** How much of the room for steps is kept when some have to go. */
const KEPT_SHARE = 0.5

const blocksOf = (m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content ?? '') }])

/**
 * @param {object[]} messages  Anthropic shape, first turn first
 * @param {object} o
 * @param {{ cut?: number, lines?: number[] }} o.state  of this loop, kept between calls:
 *   cut = the first message still sent after the first turn, lines = the
 *   messages that hold a line of the player's
 * @param {(messages: object[]) => number} o.tokens  size of a request with these messages
 * @param {number} o.limit
 * @returns {object[] | null}  null = does not fit even with the newest step alone
 */
export function fitMessages(messages, { state, tokens, limit }) {
  const lines = (state.lines ?? []).filter((i) => i > 0)
  const build = (cut, kept = lines) => {
    if (cut <= 1) return messages
    const words = kept.filter((i) => i < cut).flatMap((i) => blocksOf(messages[i] ?? {}).filter((b) => b?.type === 'text'))
    const first = { ...messages[0], content: [...blocksOf(messages[0]), ...words, { type: 'text', text: STEPS_LEFT_OUT }] }
    return [first, ...messages.slice(cut)]
  }
  const now = build(state.cut ?? 0)
  if (tokens(now) <= limit) return now
  // A step starts with her answer; its results, ticks and pictures follow it.
  const starts = messages.flatMap((m, i) => (i > 1 && i >= (state.cut ?? 0) && m.role === 'assistant' ? [i] : []))
  if (!starts.length) return null
  const newest = starts[starts.length - 1]
  const least = tokens(build(newest))
  if (least <= limit) {
    const target = least + (limit - least) * KEPT_SHARE
    state.cut = starts.find((i) => tokens(build(i)) <= target) ?? newest
    return build(state.cut)
  }
  // Too many words of theirs: the oldest go, the newest line never.
  for (let from = 1; from < lines.length; from++) {
    const out = build(newest, lines.slice(from))
    if (tokens(out) > limit) continue
    state.cut = newest
    state.lines = lines.slice(from)
    return out
  }
  return null
}
