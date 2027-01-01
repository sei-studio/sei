/**
 * Reading the character's answer() call (T829). PURE.
 *
 * answer({ facts, line }) is how she talks between moves: `facts` is her own
 * note of what the answer rests on (it can name where her hidden ships are)
 * and only `line` is said. In 3 of 124 answers of the structure test Haiku 5.5
 * wrote the call out as text instead of making it:
 *
 *   answer(facts="My longest line is 3 ...", line="three stacked in column 3")
 *
 * Said as it stands, that shows the player `facts`. So a text in the shape of
 * the call is read as the call it is. This is about the shape of a tool call
 * and never about the words of a line: any text that is not one comes back as
 * null and is hers to say.
 *
 * Also read, because other models write a call these ways: the arguments as
 * JSON (`answer({"facts": ...})`, or the bare object, which is also what an
 * OpenAI-compatible adapter keeps of arguments it could not parse) and as XML
 * parameters. All of them may be cut off at the token limit. And once in 195
 * answers without the names, `answer("<facts>", "<line>")`: read when there is
 * exactly one place where the first value can end. A text that opens
 * with `answer(` but cannot be read, or that talks about `answer()`, is not a line.
 *
 * And the two arguments as labels, without the call around them:
 *
 *   facts: Kai sank my destroyer. line: lucky shot.
 *
 * Only what stands under `line` is the line. The labels count where a label
 * can stand, at the start of the text or of a new row (`line` also after the
 * end of `facts`), so a sentence with either word in it stays hers.
 */

/** A call written as text. `line` is null when no line can be read from it. */
export interface WrittenAnswer {
  line: string | null;
}

const KEY = `["'“”]?(?:facts|line)["'“”]?\\s*[=:]`;
/** Where the arguments start: `answer(facts=`, `answer({"line":`, `{"facts":`. */
const ARGS_AT = new RegExp(`\\banswer\\s*\\(\\s*(?=\\{?\\s*${KEY})|(?=\\{\\s*["'](?:facts|line)["']\\s*:)`, 'i');
/** Nothing but the head of the call, cut off before the first value. */
const HEAD_ONLY = /^\W*answer\s*\(\s*\{?\s*["'“]?(?:f|fa|fac|facts?|l|li|lin|line)?["'”]?$/i;
const XML_PARAM = /<(?:\w+:)?parameter(?:\s+name)?\s*=\s*["']?(facts|line)["']?\s*>([\s\S]*?)(<\/(?:\w+:)?parameter>|(?=<(?:\w+:)?parameter\b)|$)/gi;

/** `answer("...`: the values without their names. */
const UNNAMED_AT = /\banswer\s*\(\s*(?=["'“‘])/i;
/** The end of the first unnamed value: its closing quote was here, and the next value opens. */
const NEXT_UNNAMED = new RegExp(`^\\s*,\\s*(?=${KEY}|["'“‘])`, 'i');
/** Opens as the call, or talks about the tool by name: never something she says. */
const TOOL_NAMED = /^\W*answer\(|\banswer\(\)/i;

const NEXT_KEY = new RegExp(`^[\\s,({]*["'“”]?(facts|line)["'“”]?\\s*[=:]\\s*`, 'i');
/** What follows a closing quote: the next argument, the end of the call, or the end of the text. */
const AFTER_VALUE = new RegExp(`^\\s*(?:,\\s*${KEY}|,?\\s*\\}*\\s*\\)?[\\s\`;]*$|,?\\s*\\}*\\s*\\)\\s*\\n|,?\\s*\\}+\\s*\\n)`, 'i');
/** The same, less sure: the call closed and more text follows on the same line. */
const AFTER_VALUE_LOOSE = /^\s*,?\s*[)}]/;
/** The start of a facts value inside a line whose own closing quote is missing. */
const FACTS_INSIDE = /["'”]?\s*,?\s*["'“]?\bfacts["'”]?\s*[=:]\s*["'“][\s\S]*$/i;
const QUOTES: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’' };

/** `facts:` or `line:` as a label, with the quotes or bold marks around it. */
const label = (name: string): string => `(\\*\\*|__|[*_"'“])?${name}(?:\\*\\*|__|[*_"'”])?\\s*[:=：]\\s*(?:\\*\\*|__)?`;
const ROW_START = `(?:^|\\n)[\\s>#•*-]*`;
const FACTS_LABEL = new RegExp(ROW_START + label('facts'), 'i');
const LINE_LABEL = new RegExp(ROW_START + label('line'), 'i');
/** `line:` later in the row that `facts:` opened: after the end of a sentence or a part of one. */
const LINE_AFTER_FACTS = new RegExp(`[.!?…。！？,;|)"'”*_-]\\s*${label('line')}`, 'i');
const LINE_WORD = new RegExp(`\\b${label('line')}`, 'gi');

/** The line of a text with labels. Undefined when it has none; null when nothing stands under `line`. */
function readLabels(text: string): string | null | undefined {
  const facts = FACTS_LABEL.exec(text);
  let line = LINE_LABEL.exec(text);
  if (!facts && !line) return undefined;
  if (facts && !line) {
    const rest = facts.index + facts[0].length;
    const after = text.slice(rest);
    const words = [...after.matchAll(LINE_WORD)];
    line = LINE_AFTER_FACTS.exec(after) ?? (words.length === 1 ? words[0] : null);
    if (line) line.index += rest;
  }
  if (!line) return null;
  let said = text.slice(line.index + line[0].length);
  // The other way round: her note comes after the line.
  const note = FACTS_LABEL.exec(said);
  if (note) said = said.slice(0, note.index);
  said = said.trim();
  const close = QUOTES[said[0]];
  if (close && said.length > 1 && said.endsWith(close)) said = said.slice(1, -1).trim();
  return said || null;
}

export function readWrittenAnswer(text: string): WrittenAnswer | null {
  const at = ARGS_AT.exec(text);
  if (at) return { line: readArgs(text.slice(at.index + at[0].length)) };
  if (HEAD_ONLY.test(text)) return { line: null };
  const unnamed = UNNAMED_AT.exec(text);
  if (unnamed) return { line: readUnnamed(text.slice(unnamed.index + unnamed[0].length)) };
  const params = [...text.matchAll(XML_PARAM)];
  if (!params.length) {
    const labelled = readLabels(text);
    if (labelled !== undefined) return { line: labelled };
    return TOOL_NAMED.test(text) ? { line: null } : null;
  }
  const line = params.find((m) => m[1].toLowerCase() === 'line');
  return { line: line ? closedOrRead(line[2].trim(), line[3] !== '') : null };
}

/**
 * The line of a real answer() call. '' = she chose to say nothing; null = the
 * call has no line that can be read (cut off, or not filled in).
 */
export function lineOfAnswer(input: unknown): string | null {
  const args = (input ?? {}) as { line?: unknown; _raw?: unknown };
  if (typeof args.line === 'string') {
    const inner = readWrittenAnswer(args.line);
    return inner ? inner.line : args.line.trim();
  }
  // Arguments the adapter could not parse (openAIToolCallsToUses), usually cut off.
  return typeof args._raw === 'string' ? (readWrittenAnswer(args._raw)?.line ?? null) : null;
}

/** An empty value is her silence only when it was closed; cut off, it is no line at all. */
function closedOrRead(value: string, closed: boolean): string | null {
  return value || closed ? value : null;
}

function readArgs(src: string): string | null {
  let rest = src;
  for (;;) {
    const key = NEXT_KEY.exec(rest);
    if (!key) return null;
    const v = readValue(rest.slice(key[0].length));
    if (key[1].toLowerCase() === 'line') return closedOrRead(v.text.replace(FACTS_INSIDE, '').trim(), v.closed);
    rest = v.rest;
  }
}

/** The second of two values without names. Null when it is not certain where the first one, `facts`, ends. */
function readUnnamed(src: string): string | null {
  const close = QUOTES[src[0]];
  const ends: string[] = [];
  for (let i = 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === close) {
      const next = NEXT_UNNAMED.exec(src.slice(i + 1));
      if (next) ends.push(src.slice(i + 1 + next[0].length));
    }
  }
  if (ends.length !== 1) return null;
  if (NEXT_KEY.test(ends[0])) return readArgs(ends[0]);
  const v = readValue(ends[0]);
  return closedOrRead(v.text.trim(), v.closed);
}

function readValue(src: string): { text: string; rest: string; closed: boolean } {
  const close = QUOTES[src[0]];
  if (!close) {
    // No quotes: up to the next argument or the end of the call.
    const end = new RegExp(`,\\s*${KEY}|\\}?\\s*\\)\\s*$|\\n`, 'i').exec(src);
    const stop = end ? end.index : src.length;
    return { text: src.slice(0, stop), rest: src.slice(stop), closed: end !== null };
  }
  // A quote inside the value ("he said "hi" to me", Kai's) does not end it:
  // the closing one is followed by the next argument or the end of the call.
  for (const after of [AFTER_VALUE, AFTER_VALUE_LOOSE]) {
    for (let i = 1; i < src.length; i++) {
      if (src[i] === '\\') i++;
      else if (src[i] === close && after.test(src.slice(i + 1))) {
        return { text: unescape(src.slice(1, i)), rest: src.slice(i + 1), closed: true };
      }
    }
  }
  return { text: unescape(src.slice(1).replace(/\\$/, '')), rest: '', closed: false };
}

function unescape(s: string): string {
  return s.replace(/\\(?:u([0-9a-f]{4})|([\s\S]))/gi, (_m, hex: string | undefined, c: string) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : c === 'n' || c === 'r' ? '\n' : c === 't' ? ' ' : c,
  );
}
