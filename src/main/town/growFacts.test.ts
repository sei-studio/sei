/** What the island's growth reads out of a transcript (T845). */
import { expect, it } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import { judge } from '../../shared/grow';
import { factsInPieces, factsOf, kindOfGame } from './growFacts';

const T = Date.UTC(2026, 9, 5, 17);
const MIN = 60_000;
let n = 0;
const row = (m: Partial<ChatMessage>): ChatMessage => ({ id: `m${n++}`, role: 'user', text: 'x', ts: T, ...m });
const play = (game: string, minutes: number, more = {}): ChatMessage => row({ role: 'system', event: { kind: 'play', game, durationMs: minutes * MIN, ...more } });

it('knows every game the app writes, and takes anything else for a shared screen', () => {
  expect(['minecraft', 'stardew', 'dontstarve', 'Chess', 'Draw!', 'Backseat', 'Roblox', 'constructor'].map(kindOfGame)).toEqual(['world', 'farm', 'wild', 'chess', 'draw', 'watch', 'watch', 'watch']);
});
it('knows our two board games by the names their services write, and counts only what was written with its moves', async () => {
  const { CONNECT4_GAME_NAME } = await import('../connect4/connect4Service');
  const { BATTLESHIP_GAME_NAME } = await import('../battleship/battleshipService');
  expect([CONNECT4_GAME_NAME, BATTLESHIP_GAME_NAME].map(kindOfGame)).toEqual(['four', 'fleet']);
  const four = (moves: string, left?: string): ChatMessage => play(CONNECT4_GAME_NAME, 20, { four: { moves, player: 'r', ...(left ? { left } : {}) } });
  const facts = factsOf('a', [
    play(CONNECT4_GAME_NAME, 20, { result: 'Ann won.' }), play(BATTLESHIP_GAME_NAME, 20), play(CONNECT4_GAME_NAME, 20, { four: 7 }), play('Chess', 20, { four: { moves: '1213121', player: 'r' } }),
    four('1213121'), four('14241474'), four('12', 'abandoned'), four('12', 'resign'), four('77353621335564321157', 'resign'),
  ], 0, 60);
  expect(facts.map((f) => [f.kind, judge(f).counts, judge(f).won])).toEqual([
    ['four', false, false], ['fleet', false, false], ['four', false, false], ['chess', false, false], ['four', true, true], ['four', true, false], ['four', false, false], ['four', false, false], ['four', true, false],
  ]);
  expect(judge(facts[0]).minutes).toBe(0);
  // Both services are loaded for their names.
}, 60_000);
it('counts typed lines by day, with those typed in a call, and none that were spoken', () => {
  const day = 24 * 60 * MIN;
  const facts = factsOf('a', [row({ ts: T - day }), row({}), row({ ts: T + MIN, voice: true, typed: true }), row({ voice: true }), row({ role: 'companion' })], 0, 60);
  expect(facts.map((f) => [f.id, f.lines])).toEqual([['chat:a:2026-10-04', 1], ['chat:a:2026-10-05', 2]]);
});
it('says how much was spoken in a call', () => {
  const rows = [row({ ts: T - 9 * MIN, voice: true }), row({ ts: T - 5 * MIN, voice: true }), row({ ts: T - 60 * MIN, voice: true }), row({ role: 'system', event: { kind: 'call', durationMs: 10 * MIN } })];
  const [f] = factsOf('a', rows, 0, 60);
  expect([f.kind, f.lines, judge(f).counts]).toEqual(['call', 2, true]);
  expect(judge(factsOf('a', [rows[3]], 0, 60)[0]).counts).toBe(false);
});
it('a thousand calls are read as fast as one: what was said is gone through once', async () => {
  const rows: ChatMessage[] = [];
  let looked = 0;
  for (let c = 0; c < 1000; c++) {
    for (let i = 0; i < 20; i++) rows.push(Object.defineProperty(row({ ts: T + c * 60 * MIN + i * MIN }), 'voice', { get: () => (looked++, true) }));
    rows.push(row({ role: 'system', ts: T + c * 60 * MIN + 20 * MIN, event: { kind: 'call', durationMs: 20 * MIN } as ChatMessage['event'] }));
  }
  const facts = factsOf('a', rows, 0, 60);
  expect([facts.length, new Set(facts.map((f) => f.lines))]).toEqual([1000, new Set([20])]);
  expect(looked).toBeLessThan(4 * 20_000);
  // Piece by piece it is the same, and others have their turn in between.
  let turns = 0;
  const other = setInterval(() => { turns += 1; }, 0);
  expect(await factsInPieces('a', rows, 0, 60, 500)).toEqual(facts);
  clearInterval(other);
  expect(turns).toBeGreaterThan(1);
});
it('lines that are not in order are still found', () => {
  const rows = [5, 1, 3].map((m) => row({ ts: T + m * MIN, voice: true }));
  rows.push(row({ role: 'system', ts: T + 6 * MIN, event: { kind: 'call', durationMs: 2 * MIN } as ChatMessage['event'] }));
  expect(factsOf('a', rows, 0, 60)[0].lines).toBe(2);
});
it('reads who won at chess, and does not count a game that was left', () => {
  const moves = Array.from({ length: 40 }, () => ({ san: 'e4', uci: 'e2e4' }));
  const board = (winner: string | null, reason: string): object => ({ chess: { moves, playerColor: 'w', aiElo: 1200, result: { winner, reason } } });
  const facts = factsOf('a', [play('Chess', 9, board('w', 'checkmate')), play('Chess', 9, board('b', 'checkmate')), play('Chess', 9, board(null, 'abandoned')), play('Chess', 9)], 0, 60);
  expect(facts.map((f) => [f.finished, f.won, f.moves])).toEqual([[true, true, 20], [true, false, 20], [false, false, 20], [false, false, 0]]);
});
it('leaves out what is older than asked for, but not the morning of a day that is still counted', () => {
  const facts = factsOf('a', [row({ ts: T - 6 * 60 * MIN }), row({}), { ...play('minecraft', 60), ts: T - 6 * 60 * MIN }], T - 60 * MIN, 60);
  expect(facts.map((f) => [f.kind, f.lines])).toEqual([['chat', 2]]);
});
it('a broken row is no row', () => {
  const bad = [row({ ts: Number.NaN }), row({ role: 'system', event: { kind: 'play', game: 'minecraft', durationMs: 'long' } as never }), row({ role: 'system', event: null as never })];
  expect(factsOf('a', bad, 0, 60)).toEqual([]);
});
