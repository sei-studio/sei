/** The quest book with real files: transcripts as the app writes them, the island's own account file, and a new start in between. */
import { analyticsString } from '../analyticsText';
import { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import type { Growth } from '../../shared/grow';
import type { QuestsDone } from '../../shared/quests';
import { watchDstDeeds } from '../../bot/adapter/dontstarve/deeds.js';
import { IslandAccount, type AccountWorld } from '../islandAccount/account';
import { rowsSince } from '../town/growRows';
import { madeByPlayer } from './own';
import { Quests, type QuestPerson } from './quests';
import { questFacts } from './rows';

vi.setConfig({ testTimeout: 60_000 });
vi.mock('../paths', () => ({ getActiveScope: () => 'local', paths: {} }));

const MIN = 60_000, HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 7, 18);
let root = '', now = T0, scope = 'local', turn = 0, switching = false;
/** Every number arrives as it was sent: analyticsText.ts takes out whatever could be a text or an address. */
const sent = (p: Record<string, unknown>): void => { for (const [k, v] of Object.entries(p)) if (typeof v === 'string') expect(analyticsString(k, v), k).toBe(v); };
let people: QuestPerson[], growth: Growth | null, reports: [string, Record<string, unknown>][], told: QuestsDone[];
let account: IslandAccount, q: Quests;

function start(): void {
  account = new IslandAccount({
    scope: () => scope, turn: () => turn, switching: () => switching, dir: (s: string) => path.join(root, s, 'island'), session: async () => null, now: () => now, random: () => 0,
    changed: () => {}, report: () => {}, lang: async () => 'en', atLeast: () => true,
  } as unknown as AccountWorld);
  const memoryDir = (id: string): string => path.join(root, scope, 'memory', id);
  q = new Quests({
    account: () => account, begun: () => readFile(path.join(root, scope, 'island', 'account.json')).then(() => true, () => false), people: async () => people, mcNames: (n) => [n], hasLook: async () => false, growth: async () => growth,
    memoryDir, rows: (id, from) => rowsSince(path.join(memoryDir(id), 'chat.jsonl'), from), done: (d) => told.push(d), report: (e, p) => { sent(p); reports.push([e, p]); }, now: () => now, tz: () => 0,
  });
  q.show(true);
}
let n = 0;
async function row(who: string, m: Partial<ChatMessage>): Promise<void> {
  const dir = path.join(root, scope, 'memory', who);
  await mkdir(dir, { recursive: true });
  await appendFile(path.join(dir, 'chat.jsonl'), `${JSON.stringify({ id: `r${n++}`, role: 'system', text: '', ts: now, ...m })}\n`);
}
const play = (who: string, game: string, minutes: number, more = {}): Promise<void> => row(who, { event: { kind: 'play', game, durationMs: minutes * MIN, ...more } });
const deed = (what: string, by: string, all: string[], more = {}): Promise<void> => q.deed('sui', { type: 'deed', game: 'minecraft', deed: what, by, people: all, how: 'said', ...more });
const state = async (id: string): Promise<string> => (await q.look())!.quests.find((x) => x.id === id)!.state;
const later = (ms: number): void => void (now += ms);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'quests-'));
  [now, scope, turn, switching, growth, reports, told] = [T0, 'local', 0, false, null, [], []];
  people = [{ id: 'sui', name: 'Sui', own: false, created: 0, housed: true }, { id: 'marv', name: 'Marv', own: true, created: T0 - 90 * 24 * HOUR, housed: true }];
  start();
});
afterEach(async () => {
  q.show(false);
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** Somebody is in the world on these days, as the companion's own listener tells it. Winter is from day 21 to 35. */
async function days(all: number[]): Promise<void> {
  const posts: unknown[] = [], events = new EventEmitter();
  const state = { world: null as unknown, ents: new Map() };
  let t = 0;
  const off = watchDstDeeds({ events, state, session: 'w1', playerName: () => 'Kai', playerUserid: () => 'KU_1' }, (p: unknown) => posts.push(p), { now: () => (t += 2000) });
  for (const day of all) {
    const season = day < 21 ? 'autumn' : day < 36 ? 'winter' : 'spring';
    state.world = { day, phase: 'day', season, seasonDays: (day < 21 ? 21 : day < 36 ? 36 : 56) - day, caves: false };
    for (let i = 0; i < 3; i++) events.emit('obs');
  }
  off();
  for (const p of posts) await q.deed('sui', JSON.parse(JSON.stringify(p)));
}
const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe('a companion of your own', () => {
  it('is what the workshop shows under it: made by hand, not the one from the start', () => {
    const c = { id: 'x', is_default: false, kind: 'custom', owner: 'me' } as const;
    expect([madeByPlayer(c, 'me', []), madeByPlayer({ ...c, owner: undefined } as never, null, [])]).toEqual([true, true]);
    expect([madeByPlayer({ ...c, kind: 'unique' } as never, 'me', []), madeByPlayer({ ...c, is_default: true }, 'me', []), madeByPlayer(c, 'you', []), madeByPlayer(c, null, ['x'])]).toEqual([false, false, false, false]);
  });
});

describe('the past', () => {
  it('counts once what the transcripts prove, and says it as one', async () => {
    now = T0 - 40 * 24 * HOUR;
    for (let i = 0; i < 3; i++) await row('sui', { role: 'user', ts: now + i });
    await row('sui', { role: 'companion', text: 'x'.repeat(200), clip: { path: 'c.mp4', reason: 'a win' } });
    later(MIN);
    await play('sui', 'Backseat', 30);
    await play('marv', 'Roblox', 30);
    await play('sui', 'minecraft', 45);
    await play('marv', 'minecraft', 45);
    await play('sui', 'Chess', 9);
    now = T0;
    const v = (await q.look())!;
    expect(v.quests.filter((x) => x.state === 'done').map((x) => x.id).sort()).toEqual([
      'backseat.moment', 'backseat.new_game', 'company.backseat', 'company.met', 'company.world', 'first.backseat', 'first.companion', 'first.house', 'first.play', 'first.write', 'minecraft.world',
    ]);
    // When it was, not when it was counted.
    expect(v.quests.find((x) => x.id === 'minecraft.world')!.at).toBe(T0 - 40 * 24 * HOUR + MIN);
    expect(told).toHaveLength(1);
    expect(told[0].past).toBe(true);
    expect(reports.map(([e]) => e)).toEqual(['quests_past_counted']);
    later(HOUR);
    await q.look();
    start();
    later(HOUR);
    await q.look();
    expect(told).toHaveLength(1);
  });
  it('a new player is told of no past, and of everything after it', async () => {
    people = [{ id: 'sui', name: 'Sui', own: false, created: 0, housed: true }, { id: 'pip', name: 'Pip', own: true, created: now - 5 * MIN, housed: true }];
    await row('sui', { role: 'companion', text: 'hi' });
    await row('sui', { role: 'user', text: 'hi' });
    later(MIN);
    expect((await q.look())!.quests.filter((x) => x.state === 'done').length).toBeGreaterThan(1);
    expect(told).toEqual([]);
    later(MIN);
    await play('sui', 'minecraft', 30);
    await q.look();
    expect(told.flatMap((d) => [d.past, ...d.quests.map((x) => x.id)])).toContain('first.play');
    expect(told.some((d) => d.past)).toBe(false);
  });
  it('is read again only from two days ago', async () => {
    await play('sui', 'minecraft', 30);
    await q.look();
    later(24 * HOUR);
    await play('marv', 'Draw!', 5, { draw: { done: true, won: true, shown: '1', guess: '1' } });
    expect(await state('draw.win')).toBe('done');
    expect(told.at(-1)!.past).toBe(false);
    expect(reports.filter(([e]) => e === 'quest_completed').map(([, p]) => p.quest)).toContain('draw_end');
  });
});

describe('Minecraft', () => {
  beforeEach(async () => void (await q.look()));
  it('counts what the only person there did, for every companion who was there, and is on the disk at once', async () => {
    await deed('diamond', 'Kai', ['Kai']);
    later(1000);
    await q.deed('marv', { game: 'minecraft', deed: 'diamond', by: 'Kai', people: ['Kai'] });
    start();
    const v = (await q.look())!.quests.find((x) => x.id === 'minecraft.diamond')!;
    expect([v.state, ...v.who.sort()]).toEqual(['done', 'marv', 'sui']);
    expect(told.filter((d) => d.quests.some((x) => x.id === 'minecraft.diamond'))).toHaveLength(1);
  });
  it('never counts a companion, a stranger or creative mode', async () => {
    // The bot had not heard of Marv yet.
    await deed('diamond', 'Marv', ['Marv', 'Kai']);
    await deed('nether', 'Kai', ['Kai'], { creative: true });
    await deed('alone', 'Kai', []);
    await deed('sleep', 'Tom', ['Kai', 'Tom']);
    await deed('sleep', 'Tom', ['Kai', 'Tom']);
    await deed('nonsense', 'Kai', ['Kai']);
    await q.deed('sui', { game: 'minecraft', deed: 'tame', by: 'two words', people: [] });
    expect((await q.look())!.quests.some((x) => x.chapter === 'minecraft' && x.state === 'done')).toBe(false);
    expect((await q.look())!.ask).toBeNull();
    expect(reports.filter(([e]) => e === 'quest_proof_ignored').map(([, p]) => p.reason)).toEqual(['companion', 'creative', 'stranger']);
    // Alone here before: Kai is the player, also when somebody else is there.
    await deed('sleep', 'Kai', ['Kai', 'Tom']);
    expect(await state('minecraft.sleep')).toBe('done');
  });
  it('asks once when it cannot know, also after a new start', async () => {
    await deed('diamond', 'Kai', ['Kai', 'Tom']);
    const when = now;
    await deed('nether', 'Tom', ['Kai', 'Tom']);
    later(HOUR);
    start();
    const v = (await q.look())!;
    expect(v.ask).toEqual({ game: 'minecraft', names: ['Kai', 'Tom'] });
    expect(await state('minecraft.diamond')).toBe('open');
    const after = (await q.iAm('Kai'))!;
    expect(after.ask).toBeNull();
    expect(after.quests.find((x) => x.id === 'minecraft.diamond')).toMatchObject({ state: 'done', at: when, who: ['sui'] });
    expect(await state('minecraft.nether')).toBe('open');
    expect(await q.iAm('Kai')).toMatchObject({ ask: null });
    // No name goes to the numbers, and none into the book that goes to the account.
    expect(JSON.stringify(reports)).not.toMatch(/Kai|Tom/);
    const file = JSON.parse(await readFile(path.join(root, 'local', 'island', 'account.json'), 'utf8')) as { book: unknown };
    expect(JSON.stringify(file.book)).not.toMatch(/Kai|Tom/);
  });
  it('is nobody\'s business on the classic home', async () => {
    q.show(false);
    await deed('diamond', 'Kai', ['Kai']);
    q.show(true);
    expect(await state('minecraft.diamond')).toBe('open');
  });
});

describe('the farm and the wild', () => {
  const wild = (what: string, day: number): Promise<void> => q.deed('sui', { game: 'dontstarve', deed: what, world: 'w1', day });
  it('counts a season, a fire, and a winter lived through', async () => {
    await q.look();
    await q.deed('sui', { game: 'stardew', deed: 'season' });
    await wild('fire', 2);
    await days(range(20, 30));
    later(HOUR);
    start();
    await days(range(31, 36));
    const done = (await q.look())!.quests.filter((x) => x.state === 'done').map((x) => x.id);
    expect(done).toEqual(expect.arrayContaining(['stardew.season', 'dst.fire', 'dst.winter', 'dst.whole_winter']));
    expect(done).not.toContain('dst.back');
  });
  it('does not when nobody was there for a part of it: the player may have died', async () => {
    await days([...range(20, 22), ...range(27, 36)]);
    expect(await state('dst.winter')).toBe('done');
    expect(await state('dst.whole_winter')).toBe('open');
  });
  it('lets three days of it go, its first and its last among them (product call 270102)', async () => {
    await days([19, 20]);
    // She is called again on the second day, misses one in the middle, and comes back when it is spring.
    await days([...range(22, 27), ...range(29, 34)]);
    expect(await state('dst.whole_winter')).toBe('open');
    await days([37]);
    expect(await state('dst.whole_winter')).toBe('done');
    // It was there when she came: nobody saw it come.
    expect(await state('dst.winter')).toBe('open');
  });
  it('does not when the player died in it', async () => {
    await days(range(20, 25));
    await wild('died', 25);
    await wild('back', 25);
    await days(range(26, 36));
    expect(await state('dst.whole_winter')).toBe('open');
    expect(await state('dst.back')).toBe('done');
  });
});

describe('the pages', () => {
  it('open a quest again and wear what was earned', async () => {
    await deed('diamond', 'Kai', ['Kai']);
    for (const d of ['sleep', 'iron_pick', 'tame']) await deed(d, 'Kai', ['Kai']);
    expect((await q.wear('minecraft.bronze'))!.code).toBe('ok');
    expect((await q.wear('minecraft.gold'))!.code).toBe('not_owned');
    expect((await q.reset('minecraft.diamond'))).toMatchObject({ code: 'ok' });
    expect((await q.reset('minecraft.diamond'))!.code).toBe('not_finished');
    expect((await q.reset('days.d3'))!.code).toBe('not_finished');
    expect((await q.reset('no.such'))!.code).toBe('not_finished');
    expect((await q.look())!.worn).toBe('minecraft.bronze');
    later(MIN);
    await deed('diamond', 'Kai', ['Kai']);
    expect(await state('minecraft.diamond')).toBe('done');
    expect(reports.filter(([e]) => e === 'quest_reset' || e === 'title_worn')).toEqual([['title_worn', { title_id: 'minecraft_bronze' }], ['quest_reset', { quest: 'minecraft_diamond', chapter: 'minecraft' }]]);
  });
  it('have nothing of another account', async () => {
    await deed('diamond', 'Kai', ['Kai']);
    scope = 'other';
    turn++;
    q.switched();
    expect(await state('minecraft.diamond')).toBe('open');
    scope = 'local';
    turn++;
    q.switched();
    expect(await state('minecraft.diamond')).toBe('done');
  });
  it('lose nothing to a wiped memory', async () => {
    await q.look();
    q.show(false);
    later(HOUR);
    await play('sui', 'dontstarve', 30);
    await q.beforeWipe();
    await rm(path.join(root, 'local', 'memory', 'sui'), { recursive: true });
    q.show(true);
    expect(await state('dst.wild')).toBe('done');
  });
  it('write nothing for a player who never had the island', async () => {
    q.show(false);
    await play('sui', 'dontstarve', 30);
    await q.beforeWipe();
    await expect(readFile(path.join(root, 'local', 'island', 'account.json'))).rejects.toThrow();
  });
});

describe('chess the companion gave up (T904 review)', () => {
  const uci = (list: string): { uci: string; san: string }[] => list.split(' ').map((m) => ({ uci: m, san: m }));
  const gaveUp = (moves: string, reason = 'forfeit'): Promise<void> =>
    play('sui', 'Chess', 9, { chess: { moves: uci(moves), playerColor: 'w', result: { winner: reason === 'forfeit' ? 'w' : null, reason }, aiElo: 2200 } });
  const star = async (): Promise<string> => (await q.look())!.titles.find((x) => x.id === 'chess.star')!.state;
  it('is no win when it was talked into it', async () => {
    await gaveUp('e2e4 e7e5');
    later(MIN);
    // Ten moves each, and nothing is decided.
    await gaveUp('g1f3 g8f6 f3g1 f6g8 '.repeat(5).trim());
    later(MIN);
    await gaveUp('g1f3 g8f6 f3g1 f6g8 '.repeat(5).trim(), 'draw-agreed');
    later(MIN);
    expect(await state('chess.end')).toBe('done');
    expect([await state('chess.win'), await state('chess.nobody'), await star()]).toEqual(['open', 'open', 'open']);
  });
  it('is one when the board says so', async () => {
    await gaveUp(`e2e4 e7e5 g1f3 d8g5 f3g5 ${'b8c6 b1c3 c6b8 c3b1 '.repeat(4).trim()}`);
    expect([await state('chess.win'), await star()]).toEqual(['done', 'won']);
  });
  it('is none before the tenth move, however good the board is (T904 recheck)', async () => {
    await gaveUp('e2e4 e7e5 g1f3 d8g5 f3g5');
    later(MIN);
    await gaveUp(`e2e4 e7e5 g1f3 d8g5 f3g5 ${'b8c6 b1c3 c6b8 c3b1 '.repeat(3).trim()}`);
    expect([await state('chess.win'), await state('chess.end'), await star()]).toEqual(['open', 'open', 'open']);
  });
  it('lets the app go on between one game and the next (T904 recheck)', async () => {
    const moves = uci('g1f3 g8f6 f3g1 f6g8 '.repeat(10).trim());
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, role: 'system', text: '', ts: T0 + i * HOUR, event: { kind: 'play', game: 'Chess', durationMs: 9 * MIN, chess: { moves, playerColor: 'w', result: { winner: 'w', reason: 'forfeit' }, aiElo: 2200 } } }) as unknown as ChatMessage);
    let turns = 0, on = true;
    const tick = (): void => void (on && (turns++, setImmediate(tick)));
    setImmediate(tick);
    const f = await questFacts('sui', rows, () => '2026-12-07');
    on = false;
    expect(f.sits).toHaveLength(60);
    expect(turns).toBeGreaterThanOrEqual(60);
  });
});

describe('a row that is not what it should be (T904 review)', () => {
  it('is left out, the others count, and it is reported once', async () => {
    await play('sui', 'Draw!', 5, { draw: 5 });
    await play('sui', 'Draw!', 5, { draw: { shown: 7, guess: null, done: true } });
    await play('sui', 'Chess', 5, { chess: 'x' });
    await play('sui', 'Chess', 5, { chess: { moves: { length: 3 }, playerColor: 'w', result: { winner: 'w', reason: 'forfeit' } } });
    await play('sui', 'Chess', 5, { chess: { moves: [null, 4], playerColor: 'w', result: { winner: 'w', reason: 'forfeit' } } });
    await row('sui', { event: { kind: 'play', game: 7, durationMs: 9 * MIN } as never });
    await row('sui', { event: { kind: 'play', game: 'minecraft', durationMs: 1e300 } });
    await row('sui', { event: 'x' as never });
    await row('sui', { ts: 1e20, role: 'user' });
    await row('sui', { ts: 'soon' as never });
    await play('marv', 'dontstarve', 30);
    await play('sui', 'Draw!', 5, { draw: { done: true, won: true, shown: '1', guess: '1' } });
    expect(await state('draw.win')).toBe('done');
    expect(await state('dst.wild')).toBe('done');
    expect(reports.filter(([e]) => e === 'quest_proof_ignored')).toEqual([['quest_proof_ignored', { game: 'transcript', reason: 'bad_row' }]]);
    expect(reports.some(([e]) => e === 'quest_book_error')).toBe(false);
  });
  it('a count that fails is reported, and the next one works', async () => {
    const all = people;
    people = null as never;
    await play('sui', 'dontstarve', 30);
    await q.look();
    await q.look();
    expect(reports).toEqual([['quest_book_error', { op: 'count', error_class: 'TypeError' }]]);
    people = all;
    expect(await state('dst.wild')).toBe('done');
  });
});

describe('the only person in the world is another one than before (T904 review)', () => {
  it('asks', async () => {
    await deed('sleep', 'Kai', ['Kai']);
    await deed('diamond', 'Tom', ['Tom']);
    expect([await state('minecraft.sleep'), await state('minecraft.diamond')]).toEqual(['done', 'open']);
    expect((await q.look())!.ask).toEqual({ game: 'minecraft', names: ['Tom'] });
    await q.iAm(null);
    expect(await state('minecraft.diamond')).toBe('open');
  });
  it('asks again after a no, once in every sitting in a world (T904 recheck)', async () => {
    const ask = async (): Promise<string[] | undefined> => (await q.look())!.ask?.names;
    const does = (who: string, what: string, since: number, more = {}): Promise<void> => q.deed(who, { game: 'minecraft', deed: what, by: 'Tom', people: ['Tom'], since, ...more });
    await deed('sleep', 'Kai', ['Kai']);
    const first = now;
    await does('sui', 'diamond', first);
    later(MIN);
    await q.iAm(null);
    later(MIN);
    await does('sui', 'diamond', first);
    // Another companion comes into the same world.
    await does('marv', 'diamond', now, { joined: true });
    expect(await ask()).toBeUndefined();
    later(HOUR);
    await does('sui', 'diamond', now);
    expect(await ask()).toEqual(['Tom']);
    later(MIN);
    await does('sui', 'nether', now - MIN);
    await q.iAm('Tom');
    expect([await state('minecraft.diamond'), await state('minecraft.nether'), await ask()]).toEqual(['done', 'done', undefined]);
  });
  it('can be told that the no was wrong, without a question (T904 recheck)', async () => {
    await deed('sleep', 'Kai', ['Kai']);
    await deed('diamond', 'Tom', ['Tom']);
    await q.iAm(null);
    expect(await q.iAm('Tom')).not.toBeNull();
    await deed('tame', 'Tom', ['Tom', 'Ben']);
    expect(await state('minecraft.tame')).toBe('done');
  });
});

describe('a deed that cannot be written down now (T904 review)', () => {
  const at = async (id: string): Promise<number | undefined> => (await q.look())!.quests.find((x) => x.id === id)!.at;
  beforeEach(async () => {
    await q.look();
    reports.length = 0;
  });
  it('waits while the account is being opened, and keeps its time', async () => {
    switching = true;
    await deed('diamond', 'Kai', ['Kai']);
    await deed('nether', 'Kai', ['Kai']);
    turn++;
    switching = false;
    later(MIN);
    expect([await at('minecraft.diamond'), await at('minecraft.nether')]).toEqual([T0, T0]);
    expect(reports.filter(([e]) => e === 'quest_completed').map(([, p]) => p.quest).sort()).toEqual(['minecraft_diamond', 'minecraft_nether']);
  });
  it('waits when the disk is full, in its order, and says so once', async () => {
    const full = vi.spyOn(account, 'quests').mockRejectedValue(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
    await days(range(20, 36));
    expect(reports).toEqual([['quest_book_error', { op: 'save', error_class: 'ENOSPC' }]]);
    full.mockRestore();
    later(MIN);
    expect([await state('dst.winter'), await state('dst.whole_winter')]).toEqual(['done', 'done']);
  });
  it('is never given to another account, and is there when its own comes back', async () => {
    const to = (s: string): void => {
      scope = s;
      turn++;
      switching = false;
      q.switched();
    };
    switching = true;
    await deed('diamond', 'Kai', ['Kai']);
    to('other');
    expect(await state('minecraft.diamond')).toBe('open');
    to('local');
    expect(await state('minecraft.diamond')).toBe('done');
    // Signed out, then signed in with the local profile taken along: it is the same player.
    switching = true;
    await deed('tame', 'Kai', ['Kai']);
    to('mine');
    q.brought('mine');
    expect(await state('minecraft.tame')).toBe('done');
    to('local');
    expect(await state('minecraft.tame')).toBe('open');
  });
  it('does not fill the memory, and is given up after a while', async () => {
    switching = true;
    for (let i = 0; i < 60; i++) await deed(i ? 'alone' : 'diamond', 'Kai', ['Kai']);
    expect(reports).toEqual([['quest_book_error', { op: 'lost', error_class: 'too_many' }]]);
    switching = false;
    later(MIN);
    expect(await state('minecraft.diamond')).toBe('open');
    const full = vi.spyOn(account, 'quests').mockRejectedValue(new Error('x'));
    await deed('tame', 'Kai', ['Kai']);
    for (let i = 0; i < 31; i++) {
      later(MIN);
      await q.beforeWipe();
    }
    full.mockRestore();
    later(MIN);
    expect(await state('minecraft.tame')).toBe('open');
    expect(reports.filter(([, p]) => p.op === 'lost').map(([, p]) => p.error_class)).toEqual(['too_many', 'Error']);
  });
});

describe('a history that came later (T904 review)', () => {
  it('is read from its beginning, and told as the past', async () => {
    await play('marv', 'Chess', 9);
    await q.look();
    later(24 * HOUR);
    // Older than what is read again, and more of it than is read at once.
    await row('marv', { ts: T0 - 60 * 24 * HOUR, event: { kind: 'play', game: 'dontstarve', durationMs: 30 * MIN } });
    for (let i = 0; i < 30; i++) await row('marv', { ts: T0 - 59 * 24 * HOUR + i, role: 'companion', text: 'x'.repeat(20_000) });
    await play('marv', 'Roblox', 30);
    await q.look();
    later(24 * HOUR);
    expect(await state('dst.wild')).toBe('open');
    told.length = 0;
    await q.imported('local', ['marv']);
    later(MIN);
    expect(await state('dst.wild')).toBe('done');
    expect(told.map((d) => d.past)).toEqual([true]);
  });
  it('makes no island for a profile without one', async () => {
    await q.imported('local', ['marv']);
    await expect(readFile(path.join(root, 'local', 'island', 'account.json'))).rejects.toThrow();
  });
});
