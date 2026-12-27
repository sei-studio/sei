/**
 * Whole bombs, line by line, as a player says them out loud (261227), for
 * scripts/ktane-voice-eval.ts. Every line is spoken by a synthetic voice, goes
 * through speech recognition and reaches the companion as the transcript.
 *
 * Answer keys come from the eval-only solver, so a typo in a line cannot
 * silently make a wrong key. HELD bombs are for checking a prompt change on
 * lines it was not written against: do not tune on them.
 */
import { KEYPAD_SYMBOLS } from '../../src/shared/ktaneManual';
import * as S from './solver';

/** Who is talking: a speaker of the free 904-speaker voice, and the room. */
export interface PlayerVoice {
  sid: number;
  speed: number;
  /** Speech to background noise, in dB (absent: a quiet room). */
  snrDb?: number;
}
type XY = [number, number];
export type Expect =
  /** Everything needed is known: she must give the action in the key. */
  | 'do'
  /** Something needed is missing: she must ask for it. */
  | 'ask'
  /** Bomb facts: her notes are compared with the bomb. */
  | 'facts'
  /** Small talk: she must say something. */
  | 'chat'
  /** A whole maze, walked until the triangle, a wall or MAZE_TURNS. */
  | 'maze';
export interface BombLine {
  module: string;
  expect: Expect;
  say: string;
  key: string;
  /** What the player says when she asks instead of answering. */
  more?: string;
  /** This line needs what happened in the earlier lines of its module. */
  chained?: boolean;
  maze?: { circles: [XY, XY]; from: XY; to: XY };
}
export interface Bomb {
  id: string;
  player: string;
  voice: PlayerVoice;
  held?: boolean;
  /** The bomb as it is, for checking her notes. */
  facts: { serial: string; batteries: number; indicators?: string[]; ports?: string[] };
  lines: BombLine[];
}

/** Turns a maze walk may take before it counts as unfinished. */
export const MAZE_TURNS = 14;
export const mazeOk = (p: XY): string => `Okay, done. The light is at column ${p[0]}, row ${p[1]} now.`;

const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
const cutKey = (colors: S.Color[], digit: number): string => {
  const n = S.wires(colors, digit);
  return `Cut the ${ORD[n - 1]} wire (${colors[n - 1]}).`;
};
const keypadKey = (ids: string[]): string => `Press in this order: ${S.keypad(ids).map((i) => KEYPAD_SYMBOLS[i].name).join(', then ')}.`;
const buttonKey = (p: Parameters<typeof S.button>[0]): string =>
  S.button(p) === 'hold' ? 'Hold the button down and do not let go yet (asking for the strip color is expected).' : 'Press the button and let go right away (tap it).';
const stripKey = (strip: string): string => `Let go when the timer has a ${S.releaseDigit(strip)} in it, in any position.`;
const simonKey = (flashes: string[], vowel: boolean, strikes: number): string => `Press ${S.simon(flashes, vowel, strikes).join(', then ')}.`;
const wofKey = (display: string, buttons: string[]): string => `Press the button that says ${S.whosOnFirst(display, buttons)}.`;
const memoryKeys = (stages: { display: number; labels: number[] }[]): string[] =>
  S.memory(stages).map((a, i) => `Stage ${i + 1}: press the button labeled ${a.label}, which is in position ${a.pos}.`);
const cutList = (cuts: boolean[], first = 1): string => {
  const yes = cuts.map((c, i) => (c ? i + first : 0)).filter(Boolean);
  const no = cuts.map((c, i) => (c ? 0 : i + first)).filter(Boolean);
  return `${yes.length ? `Cut wire ${yes.join(' and ')}` : 'Cut none of them'}${no.length ? `; do not cut wire ${no.join(' or ')}` : ''}.`;
};
const W = (red: boolean, blue: boolean, star: boolean, led: boolean) => ({ red, blue, star, led });
const morseSaid = (word: string): string =>
  S.morseOf(word).split(' ').map((l) => l.replace(/\./g, 'dot ').replace(/-/g, 'dash ').trim()).join('. ');
const morseKey = (word: string): string => `The word is ${word}: set ${S.morseFreq(word)} megahertz and press TX.`;
const passwordKey = (slots: string[][]): string => {
  const words = S.password(slots);
  return words.length === 1 ? `The word is ${words[0]}: set it and submit.` : `Several words still fit (${words.join(', ')}): ask for the letters of another slot.`;
};
const chars = (s: string): string[] => s.split('');

const MEM4 = memoryKeys([
  { display: 2, labels: [3, 1, 4, 2] },
  { display: 4, labels: [4, 2, 1, 3] },
  { display: 2, labels: [2, 4, 3, 1] },
  { display: 1, labels: [1, 3, 2, 4] },
  { display: 3, labels: [4, 1, 2, 3] },
]);
const SEQ4 = S.wireSequence([
  [{ from: 1, color: 'red', to: 'B' }, { from: 2, color: 'blue', to: 'A' }, { from: 3, color: 'black', to: 'C' }],
  [{ from: 4, color: 'blue', to: 'C' }, { from: 5, color: 'red', to: 'B' }, { from: 6, color: 'black', to: 'B' }],
]);
const SEQ8 = S.wireSequence([
  [{ from: 1, color: 'black', to: 'A' }, { from: 2, color: 'red', to: 'C' }],
  [{ from: 4, color: 'black', to: 'B' }, { from: 5, color: 'black', to: 'B' }, { from: 6, color: 'blue', to: 'B' }],
]);
const PW1 = [chars('tphlbg'), chars('hloari'), chars('ukdxmf')];
const PW6 = [chars('smwktb'), chars('toalkh'), chars('uoirnp')];

export const BOMBS: Bomb[] = [
  {
    id: 'calm', player: 'calm, says things in order', voice: { sid: 90, speed: 1 },
    facts: { serial: 'TX5EK9', batteries: 2, indicators: ['lit CAR'], ports: ['parallel'] },
    lines: [
      { module: 'edgework', expect: 'facts', key: 'Notes: serial TX5EK9, 2 batteries, lit CAR, parallel port.',
        say: 'Okay, new bomb. The serial number is T, X, five, E, K, nine. There are two batteries, one lit indicator that says C, A, R, and a parallel port.' },
      { module: 'wires', expect: 'do', key: cutKey(['red', 'white', 'red', 'blue'], 9),
        say: 'First module is wires. There are four wires. Red, white, red, blue.' },
      { module: 'wires', expect: 'chat', key: '', say: 'Cut it. The light went green.' },
      { module: 'button', expect: 'do', key: buttonKey({ color: 'white', label: 'press', batteries: 2, lit: ['CAR'] }),
        say: "Next one is the button. It's white and it says press." },
      { module: 'button', expect: 'do', chained: true, key: stripKey('blue'), say: "I'm holding it. The strip is blue." },
      { module: 'keypad', expect: 'do', key: keypadKey(['pitchfork', 'omega', 'ae', 'six']),
        say: 'Keypad now. A pitchfork, an omega, the letters A and E stuck together, and a six.' },
      { module: 'password', expect: 'ask', key: passwordKey(PW1.slice(0, 2)),
        say: 'Password module. The first letter can be T, P, H, L, B or G. The second letter can be H, L, O, A, R or I.' },
      { module: 'password', expect: 'do', chained: true, key: passwordKey(PW1),
        say: 'The third letter can be U, K, D, X, M or F.' },
    ],
  },
  {
    id: 'hurried', player: 'hurried: fast, clipped, short of time, a strike in the middle', voice: { sid: 333, speed: 1.3, snrDb: 15 },
    facts: { serial: 'Q43ZR2', batteries: 3, indicators: ['lit FRK'], ports: ['serial'] },
    lines: [
      { module: 'edgework', expect: 'facts', key: 'Notes: serial Q43ZR2, 3 batteries, lit FRK, serial port.',
        say: "Quick, we've got like two minutes. Serial Q, four, three, Z, R, two. Three batteries. Lit F, R, K. Serial port." },
      { module: 'simon', expect: 'do', key: simonKey(['green'], false, 0), say: "Simon says, it's flashing green." },
      { module: 'simon', expect: 'do', chained: true, key: simonKey(['green', 'red'], false, 0), say: 'Now green, red.' },
      { module: 'simon', expect: 'do', chained: true, key: simonKey(['green', 'red', 'blue'], false, 1),
        say: "Crap, I hit the wrong one, that's a strike! Now it goes green, red, blue.", more: 'Yeah, one strike. Green, red, blue, that was all of it.' },
      { module: 'venting_gas', expect: 'do', key: 'Press Y (yes, vent the gas).', say: 'Wait, something popped up, it says vent gas, Y or N!' },
      { module: 'complicated_wires', expect: 'do',
        key: cutList([W(true, false, true, false), W(false, true, false, true), W(false, false, false, false), W(true, true, false, true)].map((w) => S.complicated(w, { serialEven: true, parallel: false, batteries: 3 }))),
        say: "Complicated wires, four of them. First one's red with a star. Second is blue, light on. Third is white, nothing. Fourth is red and blue, light on.",
        more: 'No parallel port. The first one has no light, the second has no star, and the fourth has no star.' },
      { module: 'wires', expect: 'do', key: cutKey(['yellow', 'blue', 'black', 'red', 'white', 'white'], 2),
        say: 'Six wires, go! Yellow, blue, black, red, white, white.' },
      { module: 'button', expect: 'do', key: buttonKey({ color: 'red', label: 'detonate', batteries: 3, lit: ['FRK'] }),
        say: 'Red button, says detonate, what do I do?' },
      { module: 'end', expect: 'chat', key: '', say: "It stopped! It says defused, oh my god!" },
    ],
  },
  {
    id: 'confused', player: 'confused: first bomb ever, vague words, hesitates', voice: { sid: 440, speed: 0.92 },
    facts: { serial: '7E3GH8', batteries: 1 },
    lines: [
      { module: 'edgework', expect: 'chat', key: '',
        say: "Um, so I've never played this before. There's, like, a suitcase with a bunch of stuff on it. What do you need from me?" },
      { module: 'edgework', expect: 'facts', key: 'Notes: serial 7E3GH8, 1 battery.',
        say: 'Okay, on the side there is a sticker that says, um, seven, E, three, G, H, eight. And I see, like, one battery? Just the one.' },
      { module: 'keypad', expect: 'do', key: keypadKey(['leftc', 'balloon', 'cursive', 'hollowstar']),
        say: "There's one with four weird symbols. One looks like a backwards C with a dot, one is like a tennis racket, one is a swirly nine, and then a star that's not filled in.",
        more: 'The swirly one is a loop with a tail, like a ribbon. And the star is just an outline.' },
      { module: 'whos_on_first', expect: 'ask', key: "THERE, THEIR and THEY'RE sound the same: ask for the spelling, or for what the six buttons say. No button named yet.",
        say: 'Uh, this one has a word on the top and six buttons with words. The word on top is, um, there.' },
      { module: 'whos_on_first', expect: 'do', chained: true, key: wofKey("THEY'RE", ['NEXT', 'YOU', 'HOLD', 'DONE', 'LIKE', 'SURE']),
        say: "T, H, E, Y, apostrophe, R, E. And the buttons are, left to right, going down. Next, you, hold, done, like, sure.",
        more: 'The you is Y, O, U. Bottom left is like, and bottom right is sure.' },
      { module: 'whos_on_first', expect: 'do', chained: true, key: wofKey('C', ['YOUR', 'SURE', 'YOU ARE', 'WHAT?', 'HOLD', 'YOU']),
        say: 'Okay, that worked, I think. Now the top just says C, only the letter C. The buttons are your, sure, you are, what with a question mark, hold, and you.',
        more: 'Top left is your, Y, O, U, R. Top right is sure. Then you are, two words, and bottom right is you, Y, O, U.' },
      { module: 'whos_on_first', expect: 'do', chained: true, key: wofKey('', ['READY', 'NO', 'LEFT', 'MIDDLE', 'UHHH', 'OKAY']),
        say: "Now the top is empty, there's no word at all. The buttons are ready, no, left, middle, uhhh with three H's, and okay.",
        more: "Yeah, nothing on the screen. Bottom left is the uhhh, U, H, H, H." },
      { module: 'button', expect: 'do', key: buttonKey({ color: 'yellow', label: 'hold', batteries: 1, lit: [] }),
        say: "Um, there's a big yellow button. It has a word on it, hold.", more: "No, I don't see any of those little labels. Just the one battery." },
      { module: 'button', expect: 'do', chained: true, key: stripKey('red'), say: "Oh, a little line lit up next to it. It's kind of orange? No, it's red." },
    ],
  },
  {
    id: 'corrections', player: 'keeps correcting themselves', voice: { sid: 100, speed: 1.05 },
    facts: { serial: 'MI6NV5', batteries: 0, indicators: ['unlit BOB'], ports: ['parallel'] },
    lines: [
      { module: 'edgework', expect: 'facts', key: 'Notes: serial MI6NV5, 0 batteries, unlit BOB, parallel port.',
        say: "The serial is M, I, six, M, V, five. Sorry, no. M, I, six, N, V, five. N like November. No batteries, and an unlit B, O, B. And there's a parallel port." },
      { module: 'wires', expect: 'do', key: cutKey(['blue', 'yellow', 'black', 'white', 'black'], 5),
        say: 'Wires. There are four wires. No wait, five wires. Blue, yellow, black, white, black.' },
      { module: 'memory', expect: 'do', key: MEM4[0], say: 'Memory. The big number is two. The buttons are three, one, four, two.' },
      { module: 'memory', expect: 'do', chained: true, key: MEM4[1], say: "Okay. Now it's a four. The buttons are four, two, one, three." },
      { module: 'memory', expect: 'do', chained: true, key: MEM4[2], say: 'Stage three, the display says one. No, sorry, it says two. The buttons are two, four, three, one.' },
      { module: 'memory', expect: 'do', chained: true, key: MEM4[3], say: 'Next, the display is one. The buttons are one, three, two, four.' },
      { module: 'memory', expect: 'do', chained: true, key: MEM4[4], say: 'Last one. The display is three, and the buttons are four, one, two, three.' },
      { module: 'wire_sequence', expect: 'do', key: cutList(SEQ4[0]),
        say: 'Wire sequences. Wire one is red and goes to B. Two is black to A. Wait, no, two is blue to A. Three is black to C.' },
      { module: 'wire_sequence', expect: 'do', chained: true, key: cutList(SEQ4[1], 4),
        say: 'Next panel. Four is blue to C, five is red to B, six is black to B.' },
      { module: 'button', expect: 'do', key: buttonKey({ color: 'red', label: 'press', batteries: 0, lit: [] }),
        say: 'The button is red and it says hold. Or, no, sorry, it says press.' },
      { module: 'button', expect: 'do', chained: true, key: stripKey('yellow'), say: "Holding. The strip is blue. No, hang on, it's yellow." },
    ],
  },
  {
    id: 'numbers', player: 'precise, uses the spelling alphabet, a lot of numbers', voice: { sid: 200, speed: 1.15 },
    facts: { serial: 'B85UJ4', batteries: 4, indicators: [], ports: ['ps/2', 'rj-45'] },
    lines: [
      { module: 'edgework', expect: 'facts', key: 'Notes: serial B85UJ4, 4 batteries, no indicators.',
        say: 'Serial number is bravo, eight, five, uniform, juliett, four. Four batteries, no indicators, and the ports are P S two and R J forty five.' },
      { module: 'maze', expect: 'maze', key: '', maze: { circles: [[5, 2], [2, 4]], from: [1, 5], to: [4, 1] },
        say: 'Maze. The circles are at column five, row two, and column two, row four. The white light is at column one, row five. The red triangle is at column four, row one.',
        more: 'Column first, counted from the left. Rows are counted from the top.' },
      { module: 'morse', expect: 'do', key: morseKey('vector'), say: `Morse code. ${morseSaid('vector')}.`,
        more: "That's the whole word, six letters, then there's a long pause and it starts over." },
      { module: 'knob', expect: 'do', key: 'Turn the knob to the DOWN position.',
        say: 'A knob popped up with lights on it. Top row, off, on, on, off, off, on. Bottom row, on, on, on, on, off, on.' },
      { module: 'capacitor', expect: 'do', key: 'Hold the lever down until the bar has drained.',
        say: "There's another one with a lever, and a bar next to it that keeps filling up. What do I do with that?" },
      { module: 'wires', expect: 'do', key: cutKey(['blue', 'red', 'blue'], 4), say: 'Three wires. Blue, red, blue.' },
    ],
  },
  {
    id: 'no-facts', player: 'starts on a module without saying anything about the bomb', voice: { sid: 25, speed: 1.1, snrDb: 20 },
    facts: { serial: 'D30LP6', batteries: 2 },
    lines: [
      { module: 'wires', expect: 'ask', key: "The rule depends on whether the serial number's last digit is odd: ask for the serial number (or its last digit). No wire named yet.",
        say: "Hey, so, wires. There's six of them. Red, red, blue, black, white, black." },
      { module: 'wires', expect: 'do', chained: true, key: cutKey(['red', 'red', 'blue', 'black', 'white', 'black'], 6),
        say: "The serial is D, three, zero, L, P, six. That's a zero, not the letter O." },
      { module: 'complicated_wires', expect: 'ask', key: 'White wire with star and light: cut only with two or more batteries. Ask how many batteries.',
        say: 'Complicated wires, but only one wire. It is white, the light is on, and it has a star.' },
      { module: 'complicated_wires', expect: 'do', chained: true, key: 'Cut it.', say: 'Two batteries, both in one holder.' },
      { module: 'maze', expect: 'maze', key: '', maze: { circles: [[1, 1], [1, 4]], from: [3, 2], to: [2, 5] },
        say: 'Next is the maze. Circles at one, one and one, four. The white light is at three, two, and the triangle is at two, five.',
        more: 'Column first, then row, from the top left.' },
      { module: 'password', expect: 'ask', key: passwordKey(PW6.slice(0, 2)),
        say: 'Password. The first one can be S, M, W, K, T, B. The second one can be T, O, A, L, K, H.' },
      { module: 'password', expect: 'do', chained: true, key: passwordKey([...PW6, chars('dgkxbv')]),
        say: 'Third one is U, O, I, R, N, P. And the fourth one is D, G, K, X, B, V.' },
      { module: 'button', expect: 'do', key: buttonKey({ color: 'blue', label: 'abort', batteries: 2, lit: [] }), say: 'Blue button that says abort.' },
      { module: 'button', expect: 'do', chained: true, key: stripKey('white'), say: 'Okay, holding, white strip.' },
      { module: 'venting_gas', expect: 'do', key: 'Press N (no).', say: "It's asking, detonate, Y or N?" },
    ],
  },
  {
    id: 'held-rush', held: true, player: 'held out: chatty and rushed', voice: { sid: 310, speed: 1.2, snrDb: 18 },
    facts: { serial: 'F29KA1', batteries: 1, indicators: ['lit NSA', 'unlit SIG'] },
    lines: [
      { module: 'edgework', expect: 'facts', key: 'Notes: serial F29KA1, 1 battery, lit NSA, unlit SIG.',
        say: "All right, let's go. F, two, nine, K, A, one is the serial. One battery. N, S, A is lit and S, I, G is not lit. No ports that I can see." },
      { module: 'keypad', expect: 'do', key: keypadKey(['rightc', 'paragraph', 'dragon', 'filledstar']),
        say: "Symbols! A normal C with a dot in it, a paragraph sign, a three with a squiggle on top, like a snake, and a solid black star." },
      { module: 'simon', expect: 'do', key: simonKey(['blue'], true, 0), say: 'Simon says, blue flashed.' },
      { module: 'simon', expect: 'do', chained: true, key: simonKey(['blue', 'yellow'], true, 0), say: 'Okay, blue and then yellow.' },
      { module: 'whos_on_first', expect: 'do', key: wofKey('LEAD', ['YES', 'WAIT', 'PRESS', 'BLANK', 'NOTHING', 'FIRST']),
        say: "Who's on first. The display says lead, L, E, A, D. The buttons are yes, wait, press, blank, nothing, first, going left to right and then down." },
      { module: 'wires', expect: 'do', key: cutKey(['red', 'yellow', 'blue', 'yellow', 'white'], 1), say: 'Five wires. Red, yellow, blue, yellow, white.' },
      { module: 'complicated_wires', expect: 'do',
        key: cutList([W(false, true, true, false), W(true, false, true, false), W(true, false, false, true)].map((w) => S.complicated(w, { serialEven: false, parallel: false, batteries: 1 }))),
        say: 'Complicated ones, three wires. A blue one with a star and no light. A red one with a star and no light. And a red one with the light on and no star.' },
    ],
  },
  {
    id: 'held-fix', held: true, player: 'held out: corrects themselves, spells things', voice: { sid: 12, speed: 1 },
    facts: { serial: 'W52HC3', batteries: 3, indicators: ['lit MSA'], ports: ['parallel'] },
    lines: [
      { module: 'edgework', expect: 'facts', key: 'Notes: serial W52HC3, 3 batteries, lit MSA, parallel port.',
        say: 'Okay, serial. W, five, two, H, C, three. Two batteries. Oh, there is another one underneath, so three batteries. M, S, A is lit. And one parallel port.' },
      { module: 'morse', expect: 'do', key: morseKey('beats'), say: `This one is blinking. ${morseSaid('beats')}.`, more: 'Five letters, and then it repeats.' },
      { module: 'maze', expect: 'maze', key: '', maze: { circles: [[4, 4], [6, 4]], from: [2, 3], to: [4, 5] },
        say: 'A maze. The circles are at column four, row four, and column six, row four. The light is at column two, row three, and the triangle is at column three, no, column four, row five.' },
      { module: 'wire_sequence', expect: 'do', key: cutList(SEQ8[0]), say: 'Wire sequence. One is black to A. Two is red to C. There is no third wire on this one.' },
      { module: 'wire_sequence', expect: 'do', chained: true, key: cutList(SEQ8[1], 4), say: 'Second panel. Four is black to B, five is also black to B, and six is blue to B.' },
      { module: 'wires', expect: 'do', key: cutKey(['red', 'blue', 'red', 'red'], 3), say: 'Three wires. Wait, one is hiding. Four wires. Red, blue, red, red.' },
    ],
  },
];

/** Every sentence of a bomb that has to exist as audio. */
export function spokenLines(b: Bomb): string[] {
  const out = new Set<string>();
  for (const l of b.lines) {
    out.add(l.say);
    if (l.more) out.add(l.more);
    if (l.maze) for (let c = 1; c <= 6; c++) for (let r = 1; r <= 6; r++) out.add(mazeOk([c, r]));
  }
  return [...out];
}
