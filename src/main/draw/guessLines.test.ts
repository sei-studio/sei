import { describe, it, expect, vi } from 'vitest';
import {
  GUESS_LINES_TOOL,
  countWrongGuesses,
  judgeGuessLines,
  needsGuessVerdicts,
  type AttemptLine,
} from './guessLines';

const lines = (...xs: Array<[string, boolean | null]>): AttemptLine[] => xs.map(([text, guess]) => ({ text, guess }));
const judged = (n: number, isGuess: (i: number) => boolean): AttemptLine[] =>
  Array.from({ length: n }, (_, i) => ({ text: `g${i}`, guess: isGuess(i) }));

describe('countWrongGuesses / needsGuessVerdicts', () => {
  it('counts only lines judged to be guesses', () => {
    expect(countWrongGuesses(lines(['boat', true], ['hint?', false], ['cat', null]))).toBe(1);
  });

  it('asks only when the unjudged lines could reach the threshold', () => {
    // 5 lines can never be 6 guesses.
    expect(needsGuessVerdicts(lines(['a', null], ['b', null], ['c', null], ['d', null], ['e', null]), 6)).toBe(false);
    expect(
      needsGuessVerdicts(lines(['a', true], ['b', true], ['c', true], ['d', true], ['e', null], ['f', null]), 6),
    ).toBe(true);
    // Already there: nothing to ask.
    expect(needsGuessVerdicts([...judged(6, () => true), { text: 'x', guess: null }], 6)).toBe(false);
    // Everything judged.
    expect(needsGuessVerdicts(judged(8, (i) => i < 4), 6)).toBe(false);
  });
});

describe('judgeGuessLines', () => {
  it('sends only the unjudged lines, numbered, with a forced tool, and writes the verdicts back', async () => {
    const call = vi.fn(async () => ({
      content: [],
      toolUses: [{ id: 't1', name: GUESS_LINES_TOOL.name, input: { guesses: [1, 3] } }],
      text: '',
      usage: {},
      stopReason: 'tool_use',
    }));
    const ls = lines(['boat', true], ['is it a cat?', null], ['can you give me a hint?', null], ['a shoe', null], [
      'did you sleep well last night?',
      null,
    ]);
    expect(await judgeGuessLines({ call }, ls)).toEqual({ ok: true });
    const params = (call.mock.calls[0] as unknown[])[0] as {
      toolChoice: { name: string };
      messages: Array<{ content: string }>;
    };
    expect(params.toolChoice).toEqual({ type: 'tool', name: 'mark_guesses' });
    expect(params.messages[0].content).toBe(
      "The guesser's lines:\n1. is it a cat?\n2. can you give me a hint?\n3. a shoe\n4. did you sleep well last night?",
    );
    expect(ls.map((l) => l.guess)).toEqual([true, true, false, true, false]);
    expect(countWrongGuesses(ls)).toBe(3);
  });

  it('a failed or unusable answer leaves the lines unjudged, so they do not count', async () => {
    const ls = lines(['boat', null], ['cat', null]);
    const offline = new Error('offline');
    expect(await judgeGuessLines({ call: vi.fn(async () => { throw offline; }) }, ls)).toEqual({ ok: false, error: offline });
    expect(ls.every((l) => l.guess === null)).toBe(true);
    const noTool = vi.fn(async () => ({ content: [], toolUses: [], text: 'boat', usage: {}, stopReason: 'end_turn' }));
    expect(await judgeGuessLines({ call: noTool }, ls)).toEqual({ ok: false });
    expect(countWrongGuesses(ls)).toBe(0);
  });
});
