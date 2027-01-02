// 261230 (T857): which line the words in a prompt text belong to.
//
// A chat line of a session has an id (convoMemory). Its words are copied into
// turn texts, a waiting ask, notes about what she put off; each copy is
// wrapped in marks that carry the id. When a request is built (orchestrator
// requestMessages) the marks come off, and a line that is left out loses its
// words there, wherever they were copied. Only the id decides that, so the
// same words said again, by a teammate or in Sei's own instructions are not
// touched. The marks are private-use characters no keyboard types.

const OPEN = '\uE000'
const MID = '\uE001'
const END = '\uE002'
const MARKS = /[\uE000-\uE002]/g
const TAGGED = /\uE000([^\uE000-\uE002]*)\uE001([^\uE000-\uE002]*)\uE002/g

/**
 * @param {string | null | undefined | Array<string | null | undefined>} ids  the line, or the lines, the words come from
 * @param {string} words
 */
export function tag(ids, words) {
  const own = (Array.isArray(ids) ? ids : [ids]).filter(Boolean)
  const text = String(words ?? '').replace(MARKS, '')
  return own.length && text ? `${OPEN}${own.join(',')}${MID}${text}${END}` : text
}

/** The text without its marks. */
export const plain = (text) => String(text ?? '').replace(TAGGED, '$2')

/** The ids in it, in order. @returns {string[]} */
export const idsIn = (text) => [...new Set([...String(text ?? '').matchAll(TAGGED)].flatMap((m) => m[1].split(',')))]

/** Its lines, each still marked; words without a mark come as one of their own. @returns {string[]} */
export const linesIn = (text) => String(text ?? '').match(TAGGED) ?? []

/** `fn` on the words of a quote (cut it short, tidy it), which keeps its ids. */
export function onWords(text, fn) {
  const ids = idsIn(text)
  return ids.length ? tag(ids, fn(plain(text))) : fn(text)
}

/**
 * The text as it is sent: marks off, and the words of every line in `out`
 * replaced by what `instead` gives for its id.
 * @param {string} text
 * @param {Set<string>} out
 * @param {(id: string) => string} instead
 */
export const sentText = (text, out, instead) => text.replace(TAGGED, (_all, ids, words) => {
  const id = ids.split(',').find((x) => out.has(x))
  return id ? instead(id) : words
})

/** trim() that sees past the marks at both ends. */
export const trimmed = (text) => String(text ?? '').trim()
  .replace(/^(\uE000[^\uE000-\uE002]*\uE001)\s+/, '$1')
  .replace(/\s+(\uE002)$/, '$1')
