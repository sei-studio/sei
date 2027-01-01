/**
 * Four in a Row and Fleet Battle for the quest book and the island (T904), from the first move to the book: the real services with their
 * real rules, the real transcript on the disk, the real quest book. Only the companion's moves are a script; no model is asked.
 */
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import { judge } from '../../shared/grow';
import { battleshipCellName, parseBattleshipCell, type BATTLESHIPPlacement } from '../../shared/battleshipIpc';
import { fleetDone, fourDone, QUESTS, titleNeeds, TITLES, type QuestBookView } from '../../shared/quests';
import type { LlmProvider } from '../llm/types';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('../characterStore', () => ({ getCharacter: async (id: string) => ({ id, name: id === SUI ? 'Sui' : 'Marv', persona: { source: 'x', expanded: 'x' }, metadata: {} }) }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({ preferred_name: 'Player' }) }));
vi.mock('../chat/usageLimit', () => ({ raiseUsageLimitPopup: async () => null }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'unknown' }));
vi.mock('../chat/continuity', async (orig) => ({ ...(await orig<typeof import('../chat/continuity')>()), foldIfDue: async () => {} }));

const { SUI, MARV } = vi.hoisted(() => ({ SUI: '44444444-4444-4444-8444-444444444444', MARV: '55555555-5555-4555-8555-555555555555' }));
const MIN = 60_000;
let root = '', shift = 0, reports: [string, Record<string, unknown>][] = [];
/** What the companion does next, with anybody: a column, or the cells of a turn. */
let hers: string[] = [];

/** The app, started. `again`: a new process, nothing of the one before is in memory. */
async function boot(again = false) {
  if (again) vi.resetModules();
  const paths = await import('../paths');
  paths._setUserDataOverride(root);
  const four = await import('../connect4/connect4Service'), fleet = await import('../battleship/battleshipService');
  const { drainScopedWrites } = await import('../profile/scopeBarrier');
  const { IslandAccount } = await import('../islandAccount/account'), { Quests } = await import('./quests'), { rowsSince } = await import('../town/growRows');
  const { factsOf } = await import('../town/growFacts');
  const tool = (name: string, input: unknown): object => ({ type: 'tool_use', id: `t${Math.random()}`, name, input });
  const turnOf = (): object => {
    for (const who of [SUI, MARV]) {
      const c = four.getCONNECT4State(who), b = fleet.getBATTLESHIPState(who);
      if (c?.status === 'active' && c.turn !== c.playerColor && hers.length) return tool('play', { column: Number(hers.shift()) });
      if (b?.status === 'preparing' && b.aiFleet === 'placing') return tool('place_fleet', { ships: FLEET_OF_HERS });
      if (b?.status === 'active' && b.turn === 'ai' && hers.length) return tool('fire', { cells: hers.shift()!.split(' ') });
    }
    return { type: 'text', text: '(silence)', citations: null };
  };
  const provider = {
    kind: 'anthropic', model: 'script', backend: 'local', vision: 'no', streaming: false,
    call: async () => ({ content: [turnOf()], toolUses: [], text: '', usage: { input_tokens: 1, output_tokens: 1 }, stopReason: 'end_turn' }),
  } as unknown as LlmProvider;
  const deps = { pushState: () => {}, pushChatMessage: () => {}, isSummoned: () => false };
  four.initCONNECT4Service(deps);
  fleet.initBATTLESHIPService(deps);
  four.__setConnect4TestHooks({ provider, sleep: async () => {} });
  fleet.__setBattleshipTestHooks({ provider, sleep: async () => {}, boardSlackMs: 0 });
  const now = (): number => Date.now() + shift;
  const account = new IslandAccount({
    scope: () => 'local', turn: () => 0, switching: () => false, dir: () => path.join(root, 'island'), session: async () => null, now, random: () => 0,
    changed: () => {}, report: () => {}, lang: async () => 'en', atLeast: () => true,
  } as never);
  const file = (id: string): string => path.join(paths.paths.memoryDir(id), 'chat.jsonl');
  const quests = new Quests({
    account: () => account, begun: async () => true, people: async () => [SUI, MARV].map((id) => ({ id, name: id, own: false, created: 0, housed: true })), mcNames: (n: string) => [n],
    hasLook: async () => false, growth: async () => null, memoryDir: (id: string) => paths.paths.memoryDir(id), rows: (id: string, from: number) => rowsSince(file(id), from),
    done: () => {}, report: (e: string, p: Record<string, unknown>) => reports.push([e, p]), now, tz: () => 0,
  } as never);
  quests.show(true);
  const rows = async (who = SUI): Promise<ChatMessage[]> =>
    (await readFile(file(who), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as ChatMessage);
  return {
    four, fleet, file, quests, drain: drainScopedWrites, rows,
    /** Like index.ts when the app is closed. */
    quit: async (): Promise<void> => {
      await four.shutdownCONNECT4();
      await fleet.shutdownBATTLESHIP();
      await drainScopedWrites();
      quests.show(false);
    },
    events: async (who = SUI): Promise<Extract<ChatMessage['event'], { kind: 'play' }>[]> =>
      (await rows(who)).flatMap((m) => (m.event?.kind === 'play' ? [m.event] : [])),
    /** What the island grows by. */
    growth: async (who = SUI): Promise<[string, boolean, boolean][]> => factsOf(who, await rows(who), 0, 0).map((f) => [f.kind, judge(f).counts, judge(f).won]),
    async book(): Promise<QuestBookView> {
      await drainScopedWrites();
      shift += MIN;
      return (await quests.look())!;
    },
  };
}
let app: Awaited<ReturnType<typeof boot>>;
const done = (v: QuestBookView, chapter: string): string[] => v.quests.filter((q) => q.chapter === chapter && q.state === 'done').map((q) => q.id.split('.')[1]).sort();
const won = (v: QuestBookView, set: string): string[] => v.titles.filter((t) => t.id.startsWith(`${set}.`) && t.state === 'won').map((t) => t.id);

async function until(ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 8000; !ok(); await new Promise((r) => setTimeout(r, 2))) if (Date.now() > end) throw new Error('nothing happened');
}
/** All moves of a game, both sides in order, until they are used up. */
async function playFour(moves: string, player: 'r' | 'y' = 'r', who = SUI): Promise<void> {
  const mine = [...moves].filter((_, i) => (i % 2 === 0) === (player === 'r'));
  hers = [...moves].filter((_, i) => (i % 2 === 0) !== (player === 'r'));
  await app.four.startCONNECT4(who, { playerColor: player });
  const s = () => app.four.getCONNECT4State(who)!;
  for (const col of mine) {
    await until(() => s().turn === player && !s().aiThinking);
    expect((await app.four.playerMove(who, Number(col) - 1)).ok).toBe(true);
  }
  await until(() => s().status === 'ended' || (hers.length === 0 && s().turn === player && !s().aiThinking));
  expect(s().history.map((h) => h.column + 1).join('')).toBe(moves);
  await app.drain();
}

const FLEET_OF_HERS = [
  { ship: 'carrier', line: 'row A', cells: ['A1', 'A2', 'A3', 'A4', 'A5'] }, { ship: 'battleship', line: 'row C', cells: ['C1', 'C2', 'C3', 'C4'] },
  { ship: 'cruiser', line: 'row E', cells: ['E1', 'E2', 'E3'] }, { ship: 'submarine', line: 'row G', cells: ['G1', 'G2', 'G3'] }, { ship: 'destroyer', line: 'row I', cells: ['I1', 'I2'] },
];
/** In the columns 10, 8, 6, 4 and 2, downwards from row A. */
const FLEET_OF_MINE: BATTLESHIPPlacement[] = (['carrier', 'battleship', 'cruiser', 'submarine', 'destroyer'] as const).map((name, i) => ({ name, row: 0, col: 9 - 2 * i, horizontal: false }));
const cellsOf = (names: string): { row: number; col: number }[] => names.split(' ').map((n) => parseBattleshipCell(n)!);
/** Turn by turn, the player first: two shots, then three each. */
async function playFleet(mine: string[], ai: string[], who = SUI): Promise<void> {
  hers = ai.slice();
  await app.fleet.startBATTLESHIP(who);
  await app.fleet.placeFleet(who, FLEET_OF_MINE);
  const s = () => app.fleet.getBATTLESHIPState(who)!;
  for (const turn of mine) {
    await until(() => s().status === 'active' && s().turn === 'player' && !s().aiThinking);
    expect(await app.fleet.playerMove(who, cellsOf(turn))).toMatchObject({ ok: true });
  }
  await until(() => s().status === 'ended' || (hers.length === 0 && s().turn === 'player' && !s().aiThinking));
  await app.drain();
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'boards-'));
  [shift, hers, reports] = [0, [], []];
  app = await boot();
});
afterEach(async () => {
  await app.quit();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

// Red: player.
const THEY_WIN = '14241474', FOUR_UP = '1213121';
/** They have three in column 7, the player puts one on top, and wins with a slanted line. */
const SLANTED = '172727733434464', FIVE = '112244553';
const FULL = '773536213355643211576164565614277172224443';
/** They have three at the bottom, open on both sides; and one that is open on one side only. */
const LOST = '737435', NOT_YET = '127374';

describe('what can be proven', () => {
  it('is everything of these two games, and the title for a first quest in every game', () => {
    for (const c of ['four', 'fleet']) expect(QUESTS.filter((q) => q.chapter === c && !q.needs)).toHaveLength(8);
    const needs = (id: string): string | null => titleNeeds(TITLES.find((t) => t.id === id)!);
    for (const t of ['four.bronze', 'four.silver', 'four.gold', 'four.star', 'fleet.bronze', 'fleet.silver', 'fleet.gold', 'fleet.star', 'all.gold']) expect(needs(t)).toBeNull();
    // All titles of rank gold: the one of the farm is still missing.
    expect(needs('all.star')).toBe('stardew_mod');
  });
});

describe('Four in a Row', () => {
  it('a whole chapter, game by game', async () => {
    await playFour(THEY_WIN);
    expect((await app.events()).at(-1)).toMatchObject({ game: 'Four in a Row', four: { moves: THEY_WIN, player: 'r' } });
    let v = await app.book();
    expect(done(v, 'four')).toEqual(['end']);
    expect(await app.growth()).toEqual([['four', true, false]]);
    await playFour(FOUR_UP);
    v = await app.book();
    expect(done(v, 'four')).toEqual(['end', 'revenge', 'six_discs', 'win']);
    expect(won(v, 'four')).toEqual(['four.bronze']);
    await playFour(SLANTED);
    v = await app.book();
    expect(done(v, 'four')).toEqual(['end', 'revenge', 'six_discs', 'slanted', 'stop_three', 'twice', 'win']);
    await playFour(FULL);
    v = await app.book();
    expect(done(v, 'four')).toHaveLength(8);
    expect(won(v, 'four')).toEqual(['four.bronze', 'four.silver', 'four.gold']);
    await playFour(FIVE);
    v = await app.book();
    expect(won(v, 'four')).toEqual(['four.bronze', 'four.silver', 'four.gold', 'four.star']);
    expect(v.quests.find((q) => q.id === 'four.full_board')!.who).toEqual([SUI]);
    expect(await app.growth()).toEqual([['four', true, false], ['four', true, true], ['four', true, true], ['four', true, false], ['four', true, true]]);
    expect(reports.some(([e]) => e === 'quest_proof_ignored' || e === 'quest_book_error')).toBe(false);
  });
  it('the player as yellow, who did not begin', async () => {
    await playFour(`2${FOUR_UP}`, 'y');
    const v = await app.book();
    expect(done(v, 'four')).toEqual(['end', 'six_discs', 'win']);
  });
  it('giving up is a loss only when the board was lost, and never a win or an end', async () => {
    await playFour('14');
    await app.four.resign(SUI);
    await playFour(FOUR_UP);
    expect((await app.events()).map((e) => e.four?.left)).toEqual(['resign', undefined]);
    expect(done(await app.book(), 'four')).toEqual(['end', 'six_discs', 'win']);
    await playFour(NOT_YET);
    await app.four.resign(SUI);
    await playFour(FOUR_UP);
    expect(done(await app.book(), 'four')).toEqual(['end', 'six_discs', 'win']);
    // Left, however bad it looked.
    await playFour(LOST);
    await app.four.endCONNECT4(SUI);
    await app.drain();
    expect(fourDone((await app.events()).at(-1)!.four)).toMatchObject({ left: 'abandoned', won: null });
    await playFour(LOST);
    await app.four.resign(SUI);
    await app.drain();
    expect(fourDone((await app.events()).at(-1)!.four)!.won).toBe(false);
    await playFour(FOUR_UP);
    expect(done(await app.book(), 'four')).toEqual(['end', 'revenge', 'six_discs', 'win']);
    expect((await app.growth()).map(([, counts]) => counts)).toEqual([false, true, false, true, false, false, true]);
  });
  it('an app that is closed in the middle: nothing of that game, everything before it once', async () => {
    await playFour(FOUR_UP);
    const before = await app.book();
    await playFour(LOST);
    expect(app.four.isCONNECT4Active(SUI)).toBe(true);
    await app.quit();
    app = await boot(true);
    expect(app.four.getCONNECT4State(SUI)).toBeNull();
    expect((await app.events()).map((e) => e.four?.left)).toEqual([undefined, 'abandoned']);
    const after = await app.book();
    expect(done(after, 'four')).toEqual(done(before, 'four'));
    expect(after.quests.find((q) => q.id === 'four.win')!.at).toBe(before.quests.find((q) => q.id === 'four.win')!.at);
    // A round that was left does not stand between two that were won.
    await playFour(FOUR_UP);
    expect(done(await app.book(), 'four')).toEqual(['end', 'six_discs', 'twice', 'win']);
  });
});

describe('Fleet Battle', () => {
  const ALL = ['I1 I2', 'E1 E2 E3', 'G1 G2 G3', 'C1 C2 C3', 'C4 A1 A2', 'A3 A4 A5'];
  const WATER = ['J1 J2 J3', 'J4 J5 J6', 'J7 J8 J9', 'I1 I2 I3', 'I4 I5 I6'];
  const HER_ALL = ['A10 B10 C10', 'D10 E10 A8', 'B8 C8 D8', 'A6 B6 C6', 'A4 B4 C4', 'A2 B2 J1'];
  it('won without being hit once', async () => {
    await playFleet(ALL, WATER);
    expect((await app.events())[0]).toMatchObject({ game: 'Fleet Battle', fleet: { starts: 'player', turns: '1d,000,11r,000,11s,000,111,000,b11,000,11c' } });
    const v = await app.book();
    expect(done(v, 'fleet')).toEqual(['end', 'first_shot', 'none_lost', 'smallest_first', 'three_hits', 'win']);
    expect(won(v, 'fleet')).toEqual(['fleet.bronze', 'fleet.silver', 'fleet.star']);
    expect(await app.growth()).toEqual([['fleet', true, true]]);
    expect(reports.some(([e]) => e === 'quest_proof_ignored' || e === 'quest_book_error')).toBe(false);
  });
  it('won with the last ship, when they had only one left too', async () => {
    await playFleet(ALL, HER_ALL.slice(0, 5));
    const v = await app.book();
    expect(done(v, 'fleet')).toEqual(['end', 'first_shot', 'last_boats', 'one_left', 'smallest_first', 'three_hits', 'win']);
    expect(won(v, 'fleet')).toEqual(['fleet.bronze', 'fleet.silver']);
  });
  it('their victory is nobody\'s win, and brings what the player did hit', async () => {
    await playFleet(['J1 J2', 'J3 J4 J5', 'J6 J7 J8', 'H1 H2 H3', 'H4 H5 A1', 'A2 A3 J9'], HER_ALL);
    expect(app.fleet.getBATTLESHIPState(SUI)!.result).toEqual({ winner: 'ai', reason: 'all-ships-sunk' });
    expect(done(await app.book(), 'fleet')).toEqual(['end', 'three_hits']);
    expect(await app.growth()).toEqual([['fleet', true, false]]);
  });
  it('given up early counts for nothing; after ten turns it was time together, but no end', async () => {
    await playFleet(ALL.slice(0, 2), WATER.slice(0, 2));
    await app.fleet.resign(SUI);
    await app.drain();
    expect(done(await app.book(), 'fleet')).toEqual([]);
    const water = (rows: string, from: number, n: number): string[] =>
      Array.from({ length: n }, (_, i) => Array.from({ length: 3 }, (_, k) => { const c = 3 * i + k; return battleshipCellName(rows.charCodeAt(Math.floor(c / (11 - from))) - 65, from - 1 + (c % (11 - from))); }).join(' '));
    await playFleet(['I1 I2', ...water('BDFHJ', 6, 8), 'C6 C7 C8'], water('FGHIJ', 1, 10));
    await app.fleet.resign(SUI);
    await app.drain();
    expect(fleetDone((await app.events())[1].fleet)).toMatchObject({ over: false, left: 'resign', won: null, turns: 10 });
    expect(done(await app.book(), 'fleet')).toEqual(['first_shot', 'smallest_first']);
    expect(await app.growth()).toEqual([['fleet', false, false], ['fleet', true, false]]);
  });
  it('an app that is closed in the middle', async () => {
    await playFleet(ALL.slice(0, 5), WATER);
    await app.quit();
    app = await boot(true);
    expect(app.fleet.getBATTLESHIPState(SUI)).toBeNull();
    expect((await app.events())[0].fleet).toMatchObject({ left: 'abandoned' });
    expect(done(await app.book(), 'fleet')).toEqual([]);
    expect(await app.growth()).toEqual([['fleet', false, false]]);
    await playFleet(ALL, WATER);
    expect(done(await app.book(), 'fleet')).toHaveLength(6);
  });
});

describe('the transcript', () => {
  const hersOf = (v: QuestBookView): string[] => v.quests.filter((q) => q.who.includes(SUI) && q.chapter !== 'first').map((q) => q.id);
  it('from before, and with moves that are none: readable, and proves nothing', async () => {
    await playFour(FOUR_UP, 'r', MARV);
    const file = app.file(SUI);
    await mkdir(path.dirname(file), { recursive: true });
    const row = (game: string, more: object): Promise<void> =>
      appendFile(file, `${JSON.stringify({ id: `o${Math.random()}`, role: 'system', text: 'You and Sui played.', ts: Date.now() - 9 * MIN, event: { kind: 'play', game, durationMs: 20 * MIN, result: 'Player won against Sui with four in a row.', ...more } })}\n`);
    await row('Four in a Row', {});
    await row('Fleet Battle', {});
    expect(await app.growth()).toEqual([['four', false, false], ['fleet', false, false]]);
    let v = await app.book();
    expect(hersOf(v)).toEqual([]);
    expect(reports.some(([e]) => e === 'quest_proof_ignored')).toBe(false);
    for (const four of ['x', {}, { moves: '1111111', player: 'r' }, { moves: '12', player: 'r' }, { moves: '1213121', player: 'r', left: 'resign' }, { moves: '12131215', player: 'r' }]) await row('Four in a Row', { four });
    await row('Fleet Battle', { fleet: { starts: 'player', turns: '1d,dd' } });
    v = await app.book();
    expect(hersOf(v)).toEqual([]);
    expect(done(v, 'four')).toEqual(['end', 'six_discs', 'win']);
    expect(reports.filter(([e]) => e === 'quest_proof_ignored')).toEqual([['quest_proof_ignored', { game: 'transcript', reason: 'bad_row' }]]);
    expect(JSON.parse(await readFile(file, 'utf8').then((t) => t.split('\n')[0]))).toMatchObject({ text: 'You and Sui played.' });
  });
  it('the rules here and in the game agree, over many games', async () => {
    let seed = 7;
    const rand = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const ends = { r: 0, y: 0, none: 0 };
    for (let n = 0; n < 1500; n++) {
      const board = Array.from({ length: 6 }, () => Array<'r' | 'y' | null>(7).fill(null));
      let moves = '', winner: 'r' | 'y' | null = null;
      while (!winner && moves.length < 42) {
        const col = Math.floor(rand() * 7), row = app.four.dropRow(board, col), color = moves.length % 2 ? 'y' : 'r';
        if (row < 0) continue;
        board[row][col] = color;
        moves += col + 1;
        if (app.four.isWinningPiece(board, row, col)) winner = color;
        else if (moves.length < 42) expect(fourDone({ moves, player: 'r' })).toBeNull();
      }
      ends[winner ?? 'none'] += 1;
      expect(fourDone({ moves, player: 'r' })).toMatchObject({ over: true, won: winner ? winner === 'r' : null, full: !winner });
    }
    expect(Math.min(ends.r, ends.y, ends.none)).toBeGreaterThan(0);
  });
});
