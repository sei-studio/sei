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

describe('a call written without the names of its values', () => {
  // Haiku 5.5, word for word but for her name: it was said to the player as it stands, facts included.
  const REAL_UNNAMED =
    'answer("Sui\'s fleet is placed and hidden. Kai fires first. Nothing has been fired yet.", "Fleet is set. Your shot first, Kai. I will be watching the board.")';
  const WANT = 'Fleet is set. Your shot first, Kai. I will be watching the board.';
  it('real reply: only the line', () => {
    expect(line(REAL_UNNAMED)).toBe(WANT);
    expect(line(`Mm. ${REAL_UNNAMED}`)).toBe(WANT);
  });
  it('cut off anywhere, nothing of facts comes back', () => {
    const at = REAL_UNNAMED.indexOf(WANT);
    for (let n = 'answer('.length; n < REAL_UNNAMED.length; n++) {
      const got = readWrittenAnswer(REAL_UNNAMED.slice(0, n));
      expect(got, REAL_UNNAMED.slice(0, n)).not.toBeNull();
      if (n <= at) expect(got!.line).toBeNull();
      else expect(WANT.startsWith(got!.line!)).toBe(true);
    }
  });
  it.each<[string, string | null]>([
    ["answer('carrier A1', 'none yet')", 'none yet'],
    ['answer("carrier A1", line="none yet")', 'none yet'],
    ['answer("carrier A1", "")', ''],
    // One value: no telling which one it is.
    ['answer("carrier A1 to A5")', null],
    // Two places where facts could end: not guessed.
    ['answer("Ren sank "carrier", "cruiser" of mine", "two so far")', null],
    ['answer(carrier A1, none yet)', null],
    ['That was a question, so I answer with answer(). My carrier is at A1.', null],
  ])('%s', (text, want) => {
    expect(readWrittenAnswer(text)).toEqual({ line: want });
  });
  it('the word itself is hers to use', () => {
    for (const t of ['The answer (sadly) is no', 'my answer: row D', 'answer me, Kai', 'You want an answer? Fine.']) {
      expect(readWrittenAnswer(t)).toBeNull();
    }
  });
});

describe('facts and line as labels, without the call', () => {
  it('only what stands under line is said', () => {
    expect(line('facts: Kai sank my destroyer on row D. line: you wish.')).toBe('you wish.');
    expect(line('facts: my carrier is on row J\nline: you wish.')).toBe('you wish.');
    expect(line('Facts: none\n\nLine: "you wish."')).toBe('you wish.');
    expect(line('**facts:** row J is mine\n**line:** you wish.')).toBe('you wish.');
    expect(line('- facts: row J is mine\n- line: *sighs* you wish.')).toBe('*sighs* you wish.');
    expect(line('let me look first.\nfacts: row J is mine\nline: you wish.\nand again.')).toBe('you wish.\nand again.');
    expect(line('facts：J行是我的\nline：想得美')).toBe('想得美');
    expect(line('facts: none line: you wish.')).toBe('you wish.');
    expect(line('line: you wish.')).toBe('you wish.');
    expect(line('line: you wish.\nfacts: my carrier is on row J')).toBe('you wish.');
    expect(line('facts: my longest line: 3 in column 2. line: next one: mine')).toBe('next one: mine');
  });

  it('without a clean line there is none', () => {
    // Reads like something to say, but it can as well be the note cut off before the line.
    expect(line('facts: my carrier is on row J')).toBeNull();
    expect(line('facts: my carrier is on row J\nline:')).toBeNull();
    expect(line('facts: my longest line: 3, their longest line: 2')).toBeNull();
    expect(lineOfAnswer({ line: 'facts: my carrier is on row J. line: you wish.' })).toBe('you wish.');
  });

  it('a sentence with either word in it is hers', () => {
    for (const said of [
      'the facts: you are losing',
      'straight facts, you never stood a chance',
      "here's my line: you lose",
      'three in a line: scary, right?',
      'facts. i win.',
      'finish line in sight',
      'это facts: я выигрываю',
    ]) expect(readWrittenAnswer(said), said).toBeNull();
  });
});
