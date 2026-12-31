/**
 * What goes out when a turn's history no longer fits the context (261231,
 * T891). A long job adds a call and its results for every action, and a loop
 * may run for hundreds of them. Ollama used to drop the oldest messages by
 * itself; with `truncate: false` it refuses instead, so they are left out here:
 *
 *   - whole steps only, oldest first: a call never goes without its results
 *   - never the first turn (who the player is, what they asked for), the
 *     player's newest line, or the newest step
 *   - what was said in the steps that go stays as one short talk: the player's
 *     lines while they fit, her answers to them and her newest lines. The first
 *     turn still asks for a hello and an answer, so without her own words she
 *     would say both again. A line she has not answered keeps its whole text.
 *   - about half of the room is freed at once, so the start of the prompt stays
 *     the same, and is not read again, for the turns that follow
 */

/** Stands in the first turn for the steps that are gone. */
export const STEPS_LEFT_OUT = 'Some of your earlier steps on this job are left out here. The newest ones follow.'
/** How much of the room for steps is kept when some have to go. */
const KEPT_SHARE = 0.5
/** Of her own lines, besides her answers to the player's lines. */
const OWN_LINES = 6

const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: 'text', text: String(m?.content ?? '') }])
const textOf = (r) => (typeof r?.content === 'string' ? r.content : (r?.content ?? []).map((b) => b?.text ?? '').join(''))

/** What she said in one step. Not a say() that was held back: its result starts with "not sent" (orchestrator _sendSayLine). */
function spoken(step, results) {
  const held = new Set(blocksOf(results).filter((b) => b?.type === 'tool_result' && (b.is_error || /^not sent/.test(textOf(b)))).map((b) => b.tool_use_id))
  return blocksOf(step)
    .filter((b) => b?.type === 'tool_use' && b.name === 'say' && !held.has(b.id))
    .map((b) => String(b.input?.text ?? '').trim())
    .filter(Boolean)
}

/** The talk of the steps before `cut`: the blocks that stand for it in the first turn. */
function talk(messages, { cut, lines, open, own }) {
  const said = []
  for (let i = 1; i < cut; i++) {
    if (messages[i].role === 'assistant') for (const text of spoken(messages[i], messages[i + 1])) said.push({ at: i, text })
  }
  const lastSaid = said.at(-1)?.at ?? -1
  const shown = lines.filter((l) => l.at > 0 && l.at < cut)
  const waits = (l) => l.at === open || l.at > lastSaid
  const answers = [0, ...shown.map((l) => l.at)].map((at) => said.find((s) => s.at > at))
  const mine = said.filter((s, i) => answers.includes(s) || i >= said.length - own)
  const rows = [
    ...shown.filter((l) => !waits(l)).map((l) => ({ at: l.at, row: l.text })),
    ...mine.map((s) => ({ at: s.at, row: `you: ${s.text}` })),
  ].sort((a, b) => a.at - b.at).map((r) => r.row)
  const blocks = []
  if (said.length) {
    const done = open === 0 ? 'You have already greeted the player.' : 'You have already greeted the player and answered what stands above.'
    blocks.push({ type: 'text', text: `What was said after that, oldest first. Lines marked "you:" are yours.\n${rows.join('\n')}\n${done}` })
  }
  for (const l of shown.filter(waits)) blocks.push(...blocksOf(messages[l.at]).filter((b) => b?.type === 'text'))
  return blocks
}

/**
 * @param {object[]} messages  Anthropic shape, first turn first
 * @param {object} o
 * @param {{ cut?: number, lines?: {at: number, text: string}[], owed?: number|null }} o.state  of this loop, kept between calls:
 *   cut = the first message still sent after the first turn, lines = the
 *   player's lines (`at` = the message that holds it, `text` = who said what),
 *   owed = the one she still owes an answer now. `open` (owed when it was cut)
 *   and `own` are ours: what stands in the first turn must not change before
 *   the next cut.
 * @param {(messages: object[]) => number} o.tokens  size of a request with these messages
 * @param {number} o.limit
 * @returns {object[] | null}  null = does not fit even with the newest step alone
 */
export function fitMessages(messages, { state, tokens, limit }) {
  const build = ({ cut = 0, lines = state.lines ?? [], open = state.owed ?? null, own = OWN_LINES }) => {
    if (cut <= 1) return messages
    const first = {
      ...messages[0],
      content: [...blocksOf(messages[0]), ...talk(messages, { cut, lines, open, own }), { type: 'text', text: STEPS_LEFT_OUT }],
    }
    return [first, ...messages.slice(cut)]
  }
  const take = (o) => {
    Object.assign(state, { cut: o.cut, open: state.owed ?? null, own: o.own ?? OWN_LINES }, o.lines ? { lines: o.lines } : {})
    return build(o)
  }
  const now = build({ cut: state.cut, open: state.open, own: state.own })
  if (tokens(now) <= limit) return now
  // A step starts with her answer; its results, ticks and pictures follow it.
  const starts = messages.flatMap((m, i) => (i > 1 && i >= (state.cut ?? 0) && m.role === 'assistant' ? [i] : []))
  if (!starts.length) return null
  const newest = starts[starts.length - 1]
  const least = tokens(build({ cut: newest }))
  if (least <= limit) {
    const target = least + (limit - least) * KEPT_SHARE
    return take({ cut: starts.find((i) => tokens(build({ cut: i })) <= target) ?? newest })
  }
  // Too much talk: the oldest of it goes, the player's newest line never.
  const lines = (state.lines ?? []).filter((l) => l.at > 0)
  for (let from = 1; from <= lines.length; from++) {
    const o = from < lines.length ? { cut: newest, lines: lines.slice(from) } : { cut: newest, lines: lines.slice(-1), own: 0 }
    if (tokens(build(o)) <= limit) return take(o)
  }
  return null
}
