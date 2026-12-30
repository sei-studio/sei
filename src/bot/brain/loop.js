/**
 * Loop — owns the canonical `messages` array for one Sei active task cycle
 * Public API is locked:
 *
 *   appendUserTurn(blocks, { seed })
 *   appendAssistant(content)
 *   appendToolResults(results, { snapshot, eventText })
 *   demoteOlderImages()        -> replace stale image blocks with a text stub (image cap)
 *   supersedeSeedConversation() -> drop the seed's conversation + own-lines note from payloads
 *   noteTurnText({ text, past, kind, conversation }) -> how a turn's text reads once a newer one of its kind is in
 *   buildAnthropicPayload()    -> SDK-safe array (no `name` field on text blocks)
 *   iterationCount             -> number of user turns (seed counts as 0)
 *   abortController            -> shared signal for the entire loop
 *   byteSize()                 -> JSON.stringify(messages).length, for sanity caps
 *   _internal: { messages }    -> harness seam (mirrors src/llm/chains.js)
 *
 * Trim algorithm (D-43, rebuild-on-call):
 *   • `messages` stays canonical and is NEVER mutated by buildAnthropicPayload.
 *   • The output payload clones every user turn; for each text block:
 *       - drop the `name` field (Anthropic SDK schema has no `name` on text
 *         blocks — Pitfall 1)
 *       - if `name === 'snapshot'` AND this turn is NOT the last user turn, skip it
 *       - seed turns keep `seed_player` text blocks across the
 *         entire loop (D-45); the seed turn's snapshot block is still subject
 *         to the "strip if not last" rule.
 *       - once supersedeSeedConversation() ran, the seed's
 *         `recent_conversation` and `own_repeats` blocks are skipped too.
 *       - a text registered with noteTurnText is sent in its short form once
 *         a newer one has taken its place, it has been answered, and
 *         shortening it is worth storing what follows again (261227, see
 *         shortenTexts). From then on it stays short.
 *   • Tool_result blocks pass through unchanged.
 *   • The block right before the last user turn's snapshot gets a
 *     `cache_control` marker (261227): everything up to it is sent again on
 *     the next call, so it is stored once instead of being sent as new input
 *     now and stored on the next call. Only the Anthropic wire reads it; the
 *     other providers' mappers build their own blocks. (See also
 *     markBeforeChange, for a call whose history changed further up.)
 *   • Assistant turns pass through unchanged (their tool_use blocks are SDK-shaped).
 *
 * Pairing invariant (D-44, Pitfall 3): appendToolResults asserts that the
 * count and ids of `tool_use` blocks in the prior assistant turn match the
 * supplied results 1:1. Mismatched ids throw.
 *
 * Closure-private state — mirrors src/llm/inflight.js + src/llm/chains.js.
 */

import { plain } from './lineTags.js'

let _loopId = 1

// The seed blocks a mid-loop conversation replaces (supersedeSeedConversation).
const SEED_SUPERSEDED_BLOCKS = new Set(['recent_conversation', 'own_repeats'])
// The blocks a text registered with noteTurnText can sit in.
const TURN_TEXT_BLOCKS = new Set(['event', 'player_message'])
// A stored part of a request is dropped this long after its last use.
const STORED_MS = 5 * 60_000
// How old the stored point before a change may be to still count on it.
const STORED_SAFE_MS = STORED_MS - 30_000
// Shortening a text changes the history from there on, so what follows is
// stored again instead of read. Worth it when that is at most this share of
// what goes: the few calls until the next line then pay it back.
const MAX_KEPT_SHARE = 0.5
// Stands in a turn whose words were all left out (it may not be empty).
const NOTHING_LEFT = '(nothing to answer here)'
// What a turn told her that was said or happened then, as opposed to who she is and what she knows.
const TALK_BLOCKS = new Set([...TURN_TEXT_BLOCKS, 'recent_conversation', 'own_repeats'])
// Stands for an image block when sizes are compared (its data is not text).
const IMAGE_SIZE = 1_000

/**
 * @param {object} opts
 * @param {number} opts.iterationCap
 * @param {{warn:Function,info?:Function,error?:Function,debug?:Function}} [opts.logger]
 */
export function createLoop({ iterationCap, logger = console, speakReminder = null } = {}) {
  // 0 = unlimited (no cap); the orchestrator's runIterations skips the check
  // when cap <= 0. Reject only missing / negative / non-integer values.
  if (iterationCap == null || !Number.isInteger(iterationCap) || iterationCap < 0) {
    throw new Error('createLoop requires iterationCap >= 0 (0 = unlimited)')
  }
  // 260619: the say() reminder used to ride only on the SEED turn, so every
  // mid-loop continuation turn (a long gather/dig/craft chain) carried no say()
  // contract at all — the model kept acting and dumped any speech into its
  // private text, which is never sent (the "Sui silent through a whole build"
  // bug). When set, appendToolResults restates it as the last block of every
  // continuation turn so the contract is present on EVERY turn, not just the seed.

  /** @type {Array<{role:'user'|'assistant', content:any[], seed?:boolean}>} */
  const messages = []
  let iterationCount = 0
  const startedAt = Date.now()
  // Mutable so the orchestrator's
  // replaceAbortController can swap in a fresh instance via
  // _setAbortController without resorting to Object.defineProperty
  // on the returned getter. The loop's abortController getter still
  // returns the active reference; consumers re-read on each access.
  let abortController = new AbortController()
  const id = `loop-${_loopId++}-${startedAt.toString(36)}`
  // 261118 (pass 58): set once a later turn of this loop carries its own copy
  // of the conversation (a player line that landed mid-loop). From then on
  // the seed turn's conversation and own-lines note are left out of the
  // payload, so the turn shows her recent lines once, not twice over. A bit
  // she just made ("you still owe me a wood run") was reused in 84% of
  // mid-loop "thanks" replies with both copies and 56% with only the newest
  // (pass58-probe thanks_owe), the same as a fresh loop.
  let seedConversationSuperseded = false
  // 261227: texts written for one turn, oldest first (noteTurnText).
  /** @type {Array<{text:string, past:string, kind:'line'|'checkin', conversation:boolean, blk?:object, turn?:number, sentAt?:number, short?:boolean}>} */
  const turnTexts = []
  // 261227: how much of the history the last answered call sent (turns), when
  // that was, and the first turn that reads differently since (Infinity =
  // none). See shortenTexts.
  let storedTurns = 0
  let storedAt = 0
  let changedFrom = Infinity

  function appendUserTurn(blocks, { seed = false } = {}) {
    if (!Array.isArray(blocks)) throw new Error('appendUserTurn: blocks must be an array')
    const turn = { role: 'user', content: blocks.slice(), seed: !!seed }
    messages.push(turn)
    // Per D-44: iteration count tracks user turns; seed counts as 0 (the seed
    // turn establishes the starting state, the first NON-seed user turn is
    // iteration 1). For non-seed Loops (which is the common case once Plan
    // 3-02 is not yet wired) the very first user turn IS iteration 1.
    if (!seed) iterationCount += 1
  }

  function appendAssistant(content) {
    if (!Array.isArray(content)) throw new Error('appendAssistant: content must be an array')
    storedTurns = messages.length
    storedAt = Date.now()
    changedFrom = Infinity
    messages.push({ role: 'assistant', content: content.slice() })
  }

  function appendToolResults(results, { snapshot, eventText } = {}) {
    if (!Array.isArray(results)) throw new Error('appendToolResults: results must be an array')
    // Pairing invariant (D-44, Pitfall 3)
    const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant')
    if (!lastAssistant) {
      throw new Error('appendToolResults: no prior assistant turn to pair against')
    }
    const toolUses = lastAssistant.content.filter(b => b && b.type === 'tool_use')
    if (toolUses.length !== results.length) {
      throw new Error(
        `appendToolResults: expected ${toolUses.length} results to pair with prior tool_uses, got ${results.length}`
      )
    }
    const expectedIds = new Set(toolUses.map(u => u.id))
    for (const r of results) {
      if (!r || r.type !== 'tool_result') {
        throw new Error('appendToolResults: every result must have type:"tool_result"')
      }
      if (!expectedIds.has(r.tool_use_id)) {
        throw new Error(`appendToolResults: tool_use_id ${r.tool_use_id} does not match any prior tool_use`)
      }
    }
    const content = [
      ...results,
      ...(eventText ? [{ type: 'text', name: 'event', text: eventText }] : []),
      ...(snapshot ? [{ type: 'text', name: 'snapshot', text: snapshot }] : []),
      // Last block = highest recency, read right before the model responds.
      ...(speakReminder ? [{ type: 'text', name: 'speak_reminder', text: speakReminder }] : []),
    ]
    appendUserTurn(content, { seed: false })
  }

  /**
   * Image retention cap: replace every image block currently in history with a
   * short text placeholder. Called by the orchestrator right BEFORE it appends
   * a fresh frame, so the canonical history never holds more than one image —
   * bounding both byteSize() and the per-call payload (each 256px frame is
   * ~7KB base64 / ~90 input tokens that would otherwise be re-sent on EVERY
   * subsequent iteration of the loop). This is a deliberate exception to the
   * "canonical is append-only" posture: the newest view supersedes older ones
   * the way the newest snapshot supersedes older snapshots (D-43) — but unlike
   * the snapshot rule it must shrink the CANONICAL array, not just the payload,
   * or long follow-loops accumulate dead base64 in memory.
   */
  function demoteOlderImages() {
    for (const [t, turn] of messages.entries()) {
      if (turn.role !== 'user') continue
      for (let i = 0; i < turn.content.length; i++) {
        const blk = turn.content[i]
        if (blk && blk.type === 'image') {
          changedFrom = Math.min(changedFrom, t)
          turn.content[i] = { type: 'text', text: '[a picture was shown here on an earlier turn; it has been removed and is no longer visible to you]' }
        }
      }
    }
  }

  /**
   * 261227: a player line that lands mid-loop brings the whole conversation
   * and the instructions for answering it, and a check-in its own. Every one
   * of them stayed in the history, so ten lines in, the loop carried ten
   * conversations and ten copies of the same instructions. Once a newer one
   * is in, the older reads as `past`: what happened (who said what, which
   * check-in), nothing else.
   *
   *   text          the text as the turn carries it (its block may hold more)
   *   past          what it reads as afterwards
   *   kind          'line' (someone's line) or 'checkin'
   *   conversation  it carries the conversation: only a newer text that also
   *                 does replaces it
   *
   * The newest line text always stays whole, however many turns ago it came,
   * and so does one she has not said anything after: until then it is the line
   * to answer. Nothing in the turn being answered is ever shortened. A text
   * that is not found in the history word for word is left alone. When an
   * older one goes short is decided in shortenTexts.
   */
  function noteTurnText({ text, past, kind, conversation = false } = {}) {
    if (typeof text !== 'string' || !text || typeof past !== 'string' || !past.trim()) return
    if (past.length >= text.length) return
    turnTexts.push({ text, past, kind: kind === 'checkin' ? 'checkin' : 'line', conversation: conversation === true })
  }

  /** Finds the block of every registered text that is in the history by now. */
  function locateTexts() {
    for (const t of turnTexts) {
      if (t.blk) continue
      // The same words twice are two blocks, oldest first.
      const taken = new Set(turnTexts.filter((o) => o.text === t.text).map((o) => o.blk))
      for (const [i, m] of messages.entries()) {
        if (m.role !== 'user') continue
        t.blk = m.content.find((b) => b?.type === 'text' && TURN_TEXT_BLOCKS.has(b.name) && !taken.has(b) && b.text.includes(t.text))
        if (t.blk) { t.turn = i; t.sentAt = Date.now(); break }
      }
    }
    return turnTexts.filter((t) => t.blk)
  }

  const saidAfter = (turn) => messages.some((m, i) => i > turn && m.role === 'assistant' &&
    m.content.some((b) => b?.type === 'tool_use' && b.name === 'say'))

  /** Characters the turns from `from` up to `to` hold as they are sent now. */
  function sizeOfTurns(from, to) {
    let n = 0
    for (let i = from; i < to; i++) {
      for (const b of messages[i]?.content ?? []) {
        if (!b || b.name === 'snapshot') continue
        if (b.type === 'image') n += IMAGE_SIZE
        else if (b.type === 'text') n += plain(b.text).length
        else n += JSON.stringify(b.input ?? b.content ?? '').length
      }
    }
    for (const t of turnTexts) if (t.short && t.turn >= from && t.turn < to) n -= plain(t.text).length - plain(t.past).length
    return n
  }

  /**
   * 261227: decides which replaced texts go short on this call. The provider
   * keeps what the last call sent and reads it back as long as not a single
   * character of it differs, so shortening on every new line made each line
   * store the whole loop again: the call the player waits for was the dearest
   * and the slowest one. So it goes in batches, and between them nothing
   * earlier changes. A batch takes the oldest text it can such that what
   * follows it, and must be stored again, is small next to what goes
   * (MAX_KEPT_SHARE). Where the history changes anyway (the seed's transcript
   * left, a picture was replaced) or nothing is stored any more (a long
   * pause), it costs nothing.
   */
  function shortenTexts(lastUserIdx) {
    if (turnTexts.length < 2) return
    const sent = locateTexts()
    const ready = sent.filter((t, i) => {
      if (t.short || t.turn === lastUserIdx) return false
      const newer = sent.slice(i + 1)
      if (t.kind === 'checkin') return newer.length > 0
      return newer.some((n) => n.kind === 'line' && (!t.conversation || n.conversation)) && saidAfter(t.turn)
    }).sort((x, y) => x.turn - y.turn)
    const now = Date.now()
    const readTo = now - storedAt >= STORED_MS ? 0 : Math.min(storedTurns, changedFrom)
    const goes = (list) => list.reduce((n, t) => n + plain(t.text).length - plain(t.past).length, 0)
    for (let i = 0; i < ready.length; i++) {
      const batch = ready.slice(i)
      const from = now - batch[0].sentAt < STORED_SAFE_MS ? batch[0].turn : 0
      const again = sizeOfTurns(from, readTo) - goes(batch.filter((t) => t.turn < readTo))
      if (again > goes(batch) * MAX_KEPT_SHARE) continue
      for (const t of batch) t.short = true
      changedFrom = Math.min(changedFrom, batch[0].turn)
      return
    }
  }

  /** `talkLeftOut` (261230, T857): this one call goes without what the turns before the last one said. */
  function buildAnthropicPayload({ talkLeftOut = false } = {}) {
    // Find the index of the last user turn (snapshot stays only on this one).
    let lastUserIdx = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') { lastUserIdx = i; break }
    }

    shortenTexts(lastUserIdx)
    const past = new Map()
    for (const t of turnTexts) if (t.short) past.set(t.blk, [...(past.get(t.blk) ?? []), t])
    const out = []
    for (let i = 0; i < messages.length; i++) {
      const turn = messages[i]
      if (turn.role === 'assistant') {
        // Pass through; deep-clone to keep canonical safe.
        out.push({ role: 'assistant', content: turn.content.map(b => ({ ...b })) })
        continue
      }
      // User turn — rebuild content with trim rules
      const newContent = []
      for (const blk of turn.content) {
        if (!blk || typeof blk !== 'object') continue
        if (talkLeftOut && i !== lastUserIdx && (blk.type === 'image' || TALK_BLOCKS.has(blk.name))) continue
        if (blk.type === 'tool_result') {
          newContent.push({ ...blk })
          continue
        }
        if (blk.type === 'text') {
          const isSnapshot = blk.name === 'snapshot'
          // Snapshot stripped from any non-last user turn (applies to seed too — D-45).
          if (isSnapshot && i !== lastUserIdx) continue
          if (turn.seed && seedConversationSuperseded && SEED_SUPERSEDED_BLOCKS.has(blk.name)) continue
          // Strip the `name` field — Anthropic SDK schema has no `name` on text blocks.
          const { name: _omit, ...rest } = blk
          const short = past.get(blk)
          newContent.push(short
            ? { ...rest, text: short.reduce((s, t) => s.replace(t.text, () => t.past), rest.text) }
            : { ...rest })
          continue
        }
        // Unknown block type — pass through deep-cloned.
        newContent.push({ ...blk })
      }
      if (talkLeftOut && !newContent.length) newContent.push({ type: 'text', text: NOTHING_LEFT })
      const marked = i === lastUserIdx && !turn.seed && markBeforeSnapshot(turn.content, newContent)
      out.push({ role: 'user', content: newContent })
      if (marked) markBeforeChange(out)
    }
    return out
  }

  /**
   * `content` and `sent` are the same blocks in the same order (nothing of the
   * last user turn is left out). The snapshot leaves the turn on the next call
   * and what follows it is restated, so the marker goes on the block before.
   */
  function markBeforeSnapshot(content, sent) {
    const at = content.filter((b) => b && typeof b === 'object').findIndex((b) => b.type === 'text' && b.name === 'snapshot')
    if (at <= 0) return false
    sent[at - 1] = { ...sent[at - 1], cache_control: { type: 'ephemeral' } }
    return true
  }

  /**
   * On a call whose history changed further up, the part before the change is
   * still stored, but a marker finds what is stored only a few blocks back
   * (20). So the last answer before the change is marked: its end was stored
   * when the turn after it was sent. It stays until the call is answered, so a
   * cut-off call and its repeat find the same point.
   */
  function markBeforeChange(out) {
    for (let i = Math.min(changedFrom, out.length) - 1; changedFrom !== Infinity && i >= 0; i--) {
      if (out[i].role !== 'assistant') continue
      const at = out[i].content.findLastIndex((b) => b && b.type !== 'thinking' && b.type !== 'redacted_thinking')
      if (at < 0) continue
      out[i].content[at] = { ...out[i].content[at], cache_control: { type: 'ephemeral' } }
      return
    }
  }

  /**
   * 261230 (T857): the call on the turns after her last answer was refused.
   * What those turns told her goes (their line, the event, a picture), since
   * any of it may be what was refused; the results of her own tool calls stay,
   * they must follow the calls, and so does the world. A snapshot leaves the
   * turn on the next call, so it does not count as something left in it.
   */
  function dropRefused() {
    for (let i = messages.findLastIndex((m) => m.role === 'assistant') + 1; i < messages.length; i++) {
      if (messages[i].role !== 'user') continue
      const kept = messages[i].content.filter((b) => b?.type === 'tool_result' || b?.name === 'snapshot')
      messages[i].content = kept.some((b) => b.type === 'tool_result') ? kept : [{ type: 'text', text: NOTHING_LEFT }, ...kept]
      changedFrom = Math.min(changedFrom, i)
    }
  }

  /** A later turn carries the conversation, so the seed's copy is stale. */
  function supersedeSeedConversation() {
    if (!seedConversationSuperseded && messages.some((m) => m.seed && m.content.some((b) => SEED_SUPERSEDED_BLOCKS.has(b?.name)))) changedFrom = 0
    seedConversationSuperseded = true
  }

  function byteSize() {
    return JSON.stringify(messages).length
  }

  return {
    appendUserTurn,
    appendAssistant,
    appendToolResults,
    demoteOlderImages,
    dropRefused,
    supersedeSeedConversation,
    noteTurnText,
    buildAnthropicPayload,
    byteSize,
    get iterationCount() { return iterationCount },
    get startedAt() { return startedAt },
    get abortController() { return abortController },
    // Expose a setter so the orchestrator's replaceAbortController can swap
    // controllers cleanly. Validates the
    // argument shape — must look like an AbortController.
    _setAbortController(c) {
      if (!c || typeof c.abort !== 'function' || !c.signal) {
        throw new Error('_setAbortController: AbortController-shaped instance required')
      }
      abortController = c
    },
    get id() { return id },
    _internal: { messages },
  }
}
