/**
 * Which of the player's lines were guesses (T775, 261222).
 *
 * While the character draws, the chat is both the guess box and table talk.
 * The engine's forced restart (AUTO_CLEAR_WRONG_GUESSES in drawService) used
 * to count EVERY non-winning line as a wrong guess, so "can you give me a
 * hint?" and "did you sleep well?" pushed the picture toward the wipe. The
 * nightly test (261222) saw the wipe fire with a hint request and an
 * off-topic question among its six lines in 7 of 8 held-out turns, and the
 * off-topic question then got "Starting over" instead of an answer.
 *
 * Telling a guess from talk is a judgement about what the player meant, so it
 * is the model's call, not a phrase list. It is asked only when the lines of
 * the current attempt could reach the threshold, in one small batched call
 * with a forced tool, and each line is judged once. The character's persona
 * and the secret word are not in it: the question is only "does this line
 * name something the picture might be".
 */
import type { LlmProvider, LlmToolDef } from '../llm/types';
import { COMPANION_MODEL } from '../../shared/llmCatalog';

/** One player line on the current attempt that was not the word. */
export interface AttemptLine {
  text: string;
  /** true = a guess at the picture, false = other talk, null = not judged yet. */
  guess: boolean | null;
}

export const GUESS_LINES_TOOL: LlmToolDef = {
  name: 'mark_guesses',
  description: 'Record which of the numbered lines are guesses at what the picture is.',
  input_schema: {
    type: 'object',
    properties: {
      guesses: {
        type: 'array',
        description: 'The numbers of the lines that are guesses. Empty when none are.',
        items: { type: 'integer' },
      },
    },
    required: ['guesses'],
  },
};

export const GUESS_LINES_SYSTEM =
  'You sort chat lines from a drawing and guessing game. One player is drawing a picture, and the other ' +
  'player types lines while they try to work out what it is. A line is a guess when it names something the ' +
  'picture might be, even when it is phrased as a question ("is it a boat?") or comes with other words ' +
  '("hmm maybe a boat", "a boat or a shoe"). A line that only asks for a hint or for more drawing, reacts, ' +
  'jokes, complains, or talks about something else is not a guess. Call mark_guesses exactly once.';

/** Guesses judged so far on this attempt. Unjudged lines do not count. */
export function countWrongGuesses(lines: readonly AttemptLine[]): number {
  return lines.filter((l) => l.guess === true).length;
}

/**
 * True when judging the unjudged lines could change whether `threshold` is
 * reached: some lines are unjudged, and counting all of them as guesses would
 * reach it while the judged guesses alone do not.
 */
export function needsGuessVerdicts(lines: readonly AttemptLine[], threshold: number): boolean {
  const known = countWrongGuesses(lines);
  if (known >= threshold) return false;
  const unknown = lines.filter((l) => l.guess === null).length;
  return unknown > 0 && known + unknown >= threshold;
}

/**
 * The outcome of one judging call. `error` is the caught error when the call
 * threw (abort included); a call that answered without a usable mark_guesses
 * has ok false and no error.
 */
export interface GuessJudgeResult {
  ok: boolean;
  error?: unknown;
}

/**
 * Judge every unjudged line in one call and write the verdicts onto `lines`.
 * When the call fails or gives no usable answer, the lines stay unjudged (they
 * do not count) and the caller decides when to ask again.
 */
export async function judgeGuessLines(
  llm: Pick<LlmProvider, 'call'>,
  lines: AttemptLine[],
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<GuessJudgeResult> {
  const open = lines.filter((l) => l.guess === null);
  if (open.length === 0) return { ok: true };
  const numbered = open.map((l, i) => `${i + 1}. ${l.text.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
  try {
    const res = await llm.call({
      model: COMPANION_MODEL, // helper call: never the own key's picked model
      maxTokens: 120,
      system: GUESS_LINES_SYSTEM,
      tools: [GUESS_LINES_TOOL],
      toolChoice: { type: 'tool', name: GUESS_LINES_TOOL.name },
      messages: [{ role: 'user', content: `The guesser's lines:\n${numbered}` }],
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    const use = res.toolUses.find((t) => t.name === GUESS_LINES_TOOL.name);
    const raw = (use?.input as { guesses?: unknown } | undefined)?.guesses;
    if (!Array.isArray(raw)) return { ok: false };
    const picked = new Set(raw.map((n) => Number(n)).filter((n) => Number.isInteger(n)));
    open.forEach((l, i) => {
      l.guess = picked.has(i + 1);
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}
