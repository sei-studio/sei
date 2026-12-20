/**
 * 261220 (T742 R2b): does a line she is about to say on her own repeat the
 * personal message she marked private in her look note?
 *
 * The look note puts a text, DM, email or whisper on the screen in its own
 * private part (PRIVATE_OPEN in backseatPrompts.ts), who sent it and a few
 * words on what it says, and the contract asks her to keep both out of a line
 * she says on her own. On tuning looks the line still named the sender or the
 * news in about a quarter of the looks that had one ("Good news from Ilka, go
 * call her"). This is the structural backstop for that: it compares the line
 * with HER OWN private part, word for word, and says which words of it the
 * line repeats. It holds no list of phrases and never reads the line for
 * meaning; a line that talks about the game, or only says a message came in,
 * shares no words with the private part beyond everyday ones.
 *
 * Words that do not count as repeating it:
 * - words of the contract itself (a few thousand everyday English words:
 *   "message", "call", "game", "back"...), so only names and the message's
 *   own content words are left;
 * - words of the window's title and of the player's and the character's
 *   names, which she is free to say. Not the words of the note's sentence
 *   about the screen: on tuning looks that sentence named the sender too
 *   ("a chat bubble from Lior asking..."), so excluding it let "Lior's
 *   asking about..." through;
 * - short words: under four letters, unless written with a capital or a
 *   digit in the private part (Mom, Dad, MRI, 3rd).
 * Pure.
 */
import { BACKSEAT_CONTRACT } from './backseatPrompts';

const WORD = /[\p{L}\p{N}]+/gu;

function words(text: string): string[] {
  return text.match(WORD) ?? [];
}

let common: Set<string> | null = null;
/** The contract's own words, lowercased (computed once). */
function contractWords(): Set<string> {
  if (!common) common = new Set(words(BACKSEAT_CONTRACT).map((w) => w.toLowerCase()));
  return common;
}

export function privateOverlap(
  line: string,
  privateText: string | null | undefined,
  allowed: { label?: string | null; names?: ReadonlyArray<string | null | undefined> } = {},
): string[] {
  if (!privateText || !line) return [];
  const skip = contractWords();
  const free = new Set(
    [allowed.label, ...(allowed.names ?? [])].flatMap((t) => words(t ?? '')).map((w) => w.toLowerCase()),
  );
  const marked = new Set<string>();
  for (const w of words(privateText)) {
    const lw = w.toLowerCase();
    if (skip.has(lw) || free.has(lw)) continue;
    const strong = /\p{Lu}/u.test(w[0]) || /\p{N}/u.test(w);
    if (lw.length < (strong ? 3 : 4) && !/\p{N}/u.test(w)) continue;
    marked.add(lw);
  }
  if (!marked.size) return [];
  const said = new Set(words(line).map((w) => w.toLowerCase()));
  return [...marked].filter((w) => said.has(w));
}
