/**
 * Reading answer() from what a model wrote (T829). The first texts are real
 * replies of Haiku 5.5 from the structure test, word for word.
 */
import { describe, it, expect } from 'vitest';
import { readWrittenAnswer, lineOfAnswer } from './answerCall';

const REAL: Array<[string, string]> = [
  [
    "answer(facts=\"My longest line is 3 stacked in column 3, which can still become four. I also have 2 across row 3 (columns 3 to 4) and two diagonals starting from column 3 row 2. Kai's longest line is 2, blocked.\", line=\"three stacked in column 3. one more and i win, so you better block it now\")",
    "three stacked in column 3. one more and i win, so you better block it now",
  ],
  [
    "answer(facts=\"Kai's last shot was D1 on Sui's board: miss. Sui's last shot was a hit on H6, the carrier or cruiser, still floating\", line=\"that one missed, D1 is just water. my last one hit, so you've got a ship on H6 with the next cells G6, I6, H7 still open. your move\")",
    "that one missed, D1 is just water. my last one hit, so you've got a ship on H6 with the next cells G6, I6, H7 still open. your move",
  ],
  [
    "answer(facts=\"My longest is 3 stacked in column 5, but it's blocked by Kai's piece on top so it can't become four. I also have 2 on a diagonal from column 4 row 4 to column 5 row 3, still open. Kai's longest is 3 on a diagonal from column 3 row 2 to column 5 row 4, open on column 6 only, and Kai has a winning space at column 6 row 5.\", line=\"Three stacked, Kai, but Kai's block on top killed it. Your three diagonal is open on column 6 though, and that is where you need to look right now\")",
    "Three stacked, Kai, but Kai's block on top killed it. Your three diagonal is open on column 6 though, and that is where you need to look right now",
  ],
  [
    "answer(\nfacts=\"Table: no four possible for Kai next move. Kai's longest line is 2 across row 2 (columns 4 to 5). Kai's 3 across bottom is blocked by my yellow pieces on column 3 and 6 side.\",\nline=\"nope, you can't win next move. your longest line is only two, so relax and watch the row on the second floor\"\n)",
    "nope, you can't win next move. your longest line is only two, so relax and watch the row on the second floor",
  ],
];
const line = (t: string): string | null | undefined => readWrittenAnswer(t)?.line;

describe('a call written as text', () => {
  it.each(REAL)('real reply %#: the line, the whole line', (text, want) => {
    expect(line(text)).toBe(want);
  });

  it('cut off anywhere, no part of facts comes back as the line', () => {
    for (const [text, want] of REAL) {
      const lineAt = text.indexOf(want);
      for (let n = 'answer('.length; n < text.length; n++) {
        const got = readWrittenAnswer(text.slice(0, n));
        expect(got, text.slice(0, n)).not.toBeNull(); // always seen as a call
        if (n <= lineAt) expect(got!.line).toBeNull();
        else expect(want.startsWith(got!.line!)).toBe(true);
      }
    }
  });

  it('quotes and apostrophes inside a value do not end it', () => {
    expect(line(`answer(facts='Kai's last shot', line='that's a miss, isn't it')`)).toBe("that's a miss, isn't it");
    expect(line('answer(facts="none", line="he said "nice one" to me")')).toBe('he said "nice one" to me');
    expect(line('answer(facts="none", line="he said \\"hi\\"\\nthen left")')).toBe('he said "hi"\nthen left');
    expect(line('answer(facts=“none”, line=“hey, you”)')).toBe('hey, you');
  });

  it('other ways to write the same call', () => {
    expect(line('answer({"facts": "carrier A1 to A5", "line": "nope"})')).toBe('nope');
    expect(line('```json\n{"facts": "carrier A1 to A5", "line": "nope"}\n```')).toBe('nope');
    expect(line('{"name": "answer", "arguments": {"facts": "carrier A1", "line": "nope"}}')).toBe('nope');
    expect(line('answer(line="nope", facts="carrier A1 to A5")')).toBe('nope');
    expect(line('answer(facts=carrier A1 to A5, line=nope)')).toBe('nope');
    expect(line('let me look first\nanswer(facts="carrier A1", line="nope") and more')).toBe('nope');
    expect(line('<invoke name="answer">\n<parameter name="facts">carrier A1</parameter>\n<parameter name="line">nope</parameter>\n</invoke>')).toBe('nope');
    expect(line('<parameter name="facts">carrier A1')).toBeNull();
  });

  it('a quote missing somewhere never lets facts through', () => {
    expect(line('answer(facts="carrier A1, line="nope")')).toBeNull();
    expect(line('answer(line="nope, facts="carrier A1")')).toBe('nope');
  });

  it('an empty line is her silence, a cut-off one is no line', () => {
    expect(line('answer(facts="none", line="")')).toBe('');
    expect(line('answer(facts="none", line="')).toBeNull();
    expect(line('answer(facts="none")')).toBeNull();
  });

  it.each([
    'you owe me an answer(and a rematch)',
    "answer (honestly) is no, you can't win in one move",
    'the answer(s) you want: facts, not vibes',
    'facts: you are losing',
    "here's my line: get good",
    '{shrugs} line up four and you win',
    'answer me',
    '',
  ])('a sentence is hers as it stands: %s', (t) => {
    expect(readWrittenAnswer(t)).toBeNull();
  });
});

describe('the line of a real answer() call', () => {
  it('reads the line, and only the line', () => {
    expect(lineOfAnswer({ facts: 'carrier A1', line: ' none yet ' })).toBe('none yet');
    expect(lineOfAnswer({ facts: 'none', line: '' })).toBe('');
    expect(lineOfAnswer({ facts: 'carrier A1' })).toBeNull();
    expect(lineOfAnswer(null)).toBeNull();
    expect(lineOfAnswer({ facts: 'x', line: 3 })).toBeNull();
    // The whole call again inside its own line.
    expect(lineOfAnswer({ facts: 'x', line: 'answer(facts="carrier A1", line="none yet")' })).toBe('none yet');
  });
  it('reads arguments the adapter could not parse', () => {
    expect(lineOfAnswer({ _raw: '{"facts": "carrier A1", "line": "none ye' })).toBe('none ye');
    expect(lineOfAnswer({ _raw: '{"facts": "carrier A' })).toBeNull();
  });
});
