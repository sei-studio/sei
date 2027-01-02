// src/bot/brain/llm/textJoin.js
//
// 261231 (T875): one answer can hold several pieces of text with something
// else between them: a server-side web search, a tool call, or (ChatGPT plan)
// a second message. Joined as they are, the pieces read and sound like one
// word: "Let me check Lisbon for you.The results are all over the place".
// A space goes between two such pieces when neither has one there. Text blocks
// that follow each other directly are one text cut at its citations and stay
// exactly as written (replyTextOf in web/webTools.js).
//
// Nothing the model wrote is changed. Pure, used by the bot and by main.

const SPACE = /\s/u
/** Scripts written without spaces between words, with their punctuation (Korean uses spaces). */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF01-\uFF65]/u
/** Belongs to the text before it. */
const CLOSING = /[,;:!?)\]}%»”]/u
const FULL_STOP = /[.…]/u
const SENTENCE_END = /[.…!?]/u
/** Belongs to the text after it. */
const OPENING = /[([{«“¿¡]/u

const lastChar = (s) => Array.from(s.slice(-2)).at(-1) ?? ''
const firstChar = (s) => Array.from(s.slice(0, 2))[0] ?? ''

/**
 * What goes between two pieces of text: `gap`, or '' when one of them already
 * has whitespace there, when the second starts with punctuation that belongs to
 * the first, or (for a space) in a script written without spaces.
 */
export function textGap(left, right, gap = ' ') {
  const a = lastChar(left)
  const b = firstChar(right)
  if (!a || !b || SPACE.test(a) || SPACE.test(b)) return ''
  if (CLOSING.test(b) || OPENING.test(a)) return ''
  // "you" + ". Then": the full stop is the first one's. "you." + "...so": it is not.
  if (FULL_STOP.test(b) && !SENTENCE_END.test(a)) return ''
  if (gap === ' ' && (NO_SPACES.test(a) || NO_SPACES.test(b))) return ''
  return gap
}

/**
 * The same for text that arrives in deltas: `cut()` when something other than
 * text came, `push(delta)` returns the delta with the space it needs in front.
 */
export function createTextJoiner() {
  let left = ''
  let wasCut = false
  return {
    cut() {
      wasCut = true
    },
    push(delta) {
      if (!delta) return delta
      const out = wasCut ? textGap(left, delta) + delta : delta
      wasCut = false
      left = delta
      return out
    },
  }
}

/** The text of an Anthropic-shaped content array, in order. Not trimmed. */
export function joinTextBlocks(content) {
  const join = createTextJoiner()
  let out = ''
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === 'text') out += join.push(b.text ?? '')
    else join.cut()
  }
  return out
}
