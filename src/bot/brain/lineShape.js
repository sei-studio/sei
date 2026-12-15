// src/bot/brain/lineShape.js — the shape of a player line, for telemetry (261216, T701).
//
// Why: the field "no reply" rate counted every typed line in the
// denominator, so "ok" and "lol" that need no answer counted as misses
// (eval/trend REPORT-261216, class 1 blind spots). This classifies a line
// ON THE DEVICE into a closed enum; only the enum leaves the bot process,
// never the text.
//
//   question   ends with a question mark, or starts with a question word or
//              an auxiliary verb ("where are you", "can you get wood")
//   short_ack  at most four words, all of them acknowledgement or laughter
//              ("ok", "lol", "thanks", "nice one"), or no words at all
//              (only punctuation or emoji)
//   yes_no     at most three words starting with a yes or no ("yes", "nah",
//              "sure go ahead"): often an answer to her question that does
//              want something done, so kept apart from short_ack
//   other      everything else (orders, statements)
//
// English word lists only; a line in another language is `question` when it
// carries a question mark and `other` otherwise, unless it has no letters.

export const LINE_SHAPES = Object.freeze(['question', 'short_ack', 'yes_no', 'other'])

const ACK_WORDS = new Set([
  'ok', 'okay', 'okk', 'okie', 'oki', 'k', 'kk', 'kay', 'alright', 'aight', 'ight', 'right',
  'lol', 'lmao', 'lmfao', 'rofl', 'haha', 'hah', 'ha', 'hehe', 'heh', 'xd', 'xdd',
  'thanks', 'thank', 'you', 'thx', 'ty', 'tysm', 'thanku', 'np', 'cool', 'nice', 'neat', 'great',
  'awesome', 'good', 'gg', 'wow', 'oh', 'ah', 'ahh', 'ohh', 'oof', 'hmm', 'hm', 'mhm', 'mm',
  'cute', 'one', 'job', 'work', 'dude', 'bro', 'man', 'got', 'it', 'gotcha', 'kewl', 'sweet',
  'lovely', 'perfect', 'fine', 'same', 'true', 'yay', 'woo', 'damn', 'dang', 'omg', 'bet',
])
const YES_NO_WORDS = new Set([
  'yes', 'yeah', 'yea', 'ya', 'yep', 'yup', 'yus', 'sure', 'no', 'nah', 'nope', 'naw', 'nop', 'y', 'n',
])
const QUESTION_START = new Set([
  'what', 'whats', "what's", 'where', 'wheres', "where's", 'why', 'how', 'hows', "how's", 'who',
  'whos', "who's", 'when', 'which', 'whose', 'can', 'could', 'will', 'would', 'should', 'shall',
  'do', 'does', 'did', 'are', 'is', 'am', 'was', 'were', 'have', 'has', 'had', 'may', 'wanna',
  'got', 'cn', 'r', 'u',
])
// "u good" / "r u ok": short-form questions only count with a second word.
const NEEDS_SECOND = new Set(['got', 'cn', 'r', 'u'])

/**
 * Classify a player line. Returns a LINE_SHAPES member; never throws.
 * @param {unknown} text
 * @returns {'question'|'short_ack'|'yes_no'|'other'}
 */
export function lineShape(text) {
  try {
    const raw = String(text ?? '').trim()
    if (/[?？]\s*$/.test(raw) || /[?？]/.test(raw.slice(-4))) return 'question'
    const words = raw.toLowerCase()
      .replace(/[’`]/g, "'")
      .split(/[^\p{L}\p{N}']+/u)
      .map((w) => w.replace(/^'+|'+$/g, ''))
      .filter(Boolean)
    if (words.length === 0) return 'short_ack'
    // Letters repeated for effect ("okkkk", "lolll", "hahahaha", "yesss").
    const squash = (w) => w.replace(/(.)\1{2,}/g, '$1$1')
    const norm = words.map((w) => {
      const s = squash(w)
      if (/^(ha)+h?$/.test(s) || /^(he)+h?$/.test(s)) return 'haha'
      if (/^lo+l+$/.test(s)) return 'lol'
      if (/^o+k+$/.test(s)) return 'ok'
      if (/^ye+s+$/.test(s)) return 'yes'
      if (/^no+$/.test(s)) return 'no'
      return s
    })
    if (norm.length <= 3 && YES_NO_WORDS.has(norm[0])) return 'yes_no'
    if (norm.length <= 4 && norm.every((w) => ACK_WORDS.has(w))) return 'short_ack'
    if (QUESTION_START.has(norm[0]) && (!NEEDS_SECOND.has(norm[0]) || norm.length >= 2)) {
      // "got it" / "u too" are acknowledgements, caught above; anything else
      // opening with these reads as a question.
      return 'question'
    }
    return 'other'
  } catch {
    return 'other'
  }
}
