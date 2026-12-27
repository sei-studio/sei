/** Pure parts of scripts/ktane-voice-eval.ts (261227). */
import { createHash } from 'node:crypto';
import { MAZES, parseMaze } from '../../src/shared/ktaneManual';
import type { KtaneSheet } from '../../src/shared/ktaneSheet';
import { mazeIndexFor } from './solver';
import type { Bomb, PlayerVoice } from './bombs';

/** File name of one spoken sentence: the audio maker and the run agree on it. */
export const clipId = (text: string, v: PlayerVoice): string =>
  createHash('sha1').update(JSON.stringify([text, v.sid, v.speed, v.snrDb ?? null])).digest('hex').slice(0, 16);

const DIGITS: Record<string, string> = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
/** Words a KTANE answer hangs on. Only for the report on what recognition
 *  changed; nothing in the app or in a score reads it. */
const FACT_WORDS = new Set(
  ('red blue yellow white black green star light lit unlit off on no not dot dash short long up down left right top middle bottom first second third fourth fifth sixth ' +
    'press hold abort detonate tap strike strikes battery batteries wires button column row ready okay nothing blank yes what wait next done like sure you your are uhhh uh huh ' +
    'copyright pitchfork omega euro balloon backwards smiley paragraph racket parallel serial defused').split(' '),
);
/**
 * The facts of a sentence in order: digits and letters read out one by one are
 * joined ("A, B, three" = "ab3"), then colors, places and the like. Two
 * sentences with the same list told her the same thing. Rough: it can call a
 * harmless difference a change, so read the lines it lists.
 */
export function factsOf(text: string): string[] {
  const out: string[] = [];
  let run = '';
  const flush = (): void => {
    if (run && run !== 'a' && run !== 'i') out.push(run);
    run = '';
  };
  for (const raw of text.toLowerCase().replace(/[’']/g, '').split(/[^\p{L}\p{N}]+/u)) {
    const w = DIGITS[raw] ?? raw;
    if (!w) continue;
    if (w.length === 1 || /^(?=.*\d)[a-z\d]+$/.test(w)) {
      run += w;
      continue;
    }
    flush();
    if (FACT_WORDS.has(w)) out.push(w);
  }
  flush();
  return out;
}
export const sameFacts = (a: string, b: string): boolean => factsOf(a).join(' ') === factsOf(b).join(' ');
export const sameWords = (a: string, b: string): boolean => {
  const n = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return n(a) === n(b);
};

/** What is wrong in her notes about this bomb ([] = all there and right). */
export function sheetErrors(sheet: KtaneSheet, facts: Bomb['facts']): string[] {
  const errs: string[] = [];
  if (sheet.serial !== facts.serial) errs.push(`serial ${sheet.serial ?? 'missing'} (is ${facts.serial})`);
  if (sheet.batteries !== facts.batteries) errs.push(`batteries ${sheet.batteries ?? 'missing'} (is ${facts.batteries})`);
  if (facts.indicators) {
    const got = (sheet.indicators ?? []).map((i) => `${i.lit === null ? 'unknown' : i.lit ? 'lit' : 'unlit'} ${i.label}`).sort().join(', ');
    if (got !== facts.indicators.slice().sort().join(', ')) errs.push(`indicators ${got || 'none'}`);
  }
  const ports = (sheet.ports ?? []).join(' ').toLowerCase();
  for (const p of facts.ports ?? []) if ((p === 'parallel' || p === 'serial') && !ports.includes(p)) errs.push(`no ${p} port`);
  return errs;
}

const STEP: Record<string, [number, number]> = { U: [0, -1], D: [0, 1], L: [-1, 0], R: [1, 0] };
/** Replay spoken moves on the real maze from a square, up to the triangle. */
export function walkMaze(circle: [number, number], from: [number, number], to: [number, number], moves: string[]): { at: [number, number]; done: boolean; wall: string | null } {
  const { exits } = parseMaze(MAZES[mazeIndexFor(circle) - 1]);
  let at = from;
  for (const m of moves) {
    if (!exits[`${at[0]},${at[1]}`]?.includes(m)) return { at, done: false, wall: `${m} at (${at.join(',')})` };
    at = [at[0] + STEP[m][0], at[1] + STEP[m][1]];
    if (at[0] === to[0] && at[1] === to[1]) return { at, done: true, wall: null };
  }
  return { at, done: false, wall: null };
}
