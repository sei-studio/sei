import { describe, expect, it } from 'vitest';
import { startOfLastTurns, startsTurn, turnsFrom } from './historyWindow';

const c = (ts: number) => ({ role: 'companion', ts });
const u = (ts: number) => ({ role: 'user', ts });

describe('history window in turns (261220)', () => {
  it('streamed sentences of one reply count as one turn; looks seconds apart do not', () => {
    // look at 0 (two sentences 300 ms apart), player at 9 s, answer at 11 s (three sentences), look at 30 s
    const rows = [c(0), c(300), u(9_000), c(11_000), c(11_250), c(11_600), c(30_000)];
    expect(turnsFrom(rows, 0)).toBe(4);
    expect(startOfLastTurns(rows, 1)).toBe(6);
    expect(startOfLastTurns(rows, 2)).toBe(3);
    expect(startOfLastTurns(rows, 3)).toBe(2);
    expect(startOfLastTurns(rows, 4)).toBe(0);
    expect(startOfLastTurns(rows, 9)).toBe(0);
  });

  it('a window that starts mid-turn counts its first row as a turn', () => {
    const rows = [c(0), c(300), c(500)];
    expect(turnsFrom(rows, 1)).toBe(1);
    expect(turnsFrom(rows, 3)).toBe(0);
  });

  it('player rows are never joined, and an older non-streamed history counts row by row', () => {
    expect(turnsFrom([u(0), u(100), c(200), u(300)], 0)).toBe(4);
    expect(turnsFrom([c(0), c(5_000), c(10_000)], 0)).toBe(3);
  });

  it('startsTurn marks the first sentence of each reply', () => {
    const rows = [c(0), c(300), u(9_000), c(11_000)];
    expect(rows.map((_, i) => startsTurn(rows, i))).toEqual([true, false, true, true]);
  });
});
