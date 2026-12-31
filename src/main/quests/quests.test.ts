/** The quest book with real files: transcripts as the app writes them, the island's own account file, and a new start in between. */
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import type { Growth } from '../../shared/grow';
import type { QuestsDone } from '../../shared/quests';
import { IslandAccount, type AccountWorld } from '../islandAccount/account';
import { rowsSince } from '../town/growRows';
import { Quests, type QuestPerson } from './quests';

vi.setConfig({ testTimeout: 60_000 });
vi.mock('../paths', () => ({ getActiveScope: () => 'local', paths: {} }));

const MIN = 60_000, HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 7, 18);
let root = '', now = T0, scope = 'local', turn = 0;
let people: QuestPerson[], growth: Growth | null, reports: [string, Record<string, unknown>][], told: QuestsDone[];
let account: IslandAccount, q: Quests;

function start(): void {
  account = new IslandAccount({
    scope: () => scope, turn: () => turn, switching: () => false, dir: (s: string) => path.join(root, s, 'island'), session: async () => null, now: () => now, random: () => 0,
    changed: () => {}, report: () => {}, lang: async () => 'en', atLeast: () => true,
  } as unknown as AccountWorld);
  const memoryDir = (id: string): string => path.join(root, scope, 'memory', id);
  q = new Quests({
    account: () => account, begun: () => readFile(path.join(root, scope, 'island', 'account.json')).then(() => true, () => false), people: async () => people, mcNames: (n) => [n], hasLook: async () => false, growth: async () => growth,
    memoryDir, rows: (id, from) => rowsSince(path.join(memoryDir(id), 'chat.jsonl'), from), done: (d) => told.push(d), report: (e, p) => reports.push([e, p]), now: () => now, tz: () => 0,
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
  [now, scope, turn, growth, reports, told] = [T0, 'local', 0, null, [], []];
  people = [{ id: 'sui', name: 'Sui', own: false, created: 0, housed: true }, { id: 'marv', name: 'Marv', own: true, created: T0 - 90 * 24 * HOUR, housed: true }];
  start();
});
afterEach(async () => {
  q.show(false);
  await rm(root, { recursive: true, force: true });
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
  it('is read again only from two days ago', async () => {
    await play('sui', 'minecraft', 30);
    await q.look();
    later(24 * HOUR);
    await play('marv', 'Draw!', 5, { draw: { done: true, won: true, shown: '1', guess: '1' } });
    expect(await state('draw.win')).toBe('done');
    expect(told.at(-1)!.past).toBe(false);
    expect(reports.filter(([e]) => e === 'quest_completed').map(([, p]) => p.quest)).toContain('draw.end');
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
    await wild('winter', 21);
    later(HOUR);
    start();
    await wild('spring', 36);
    const done = (await q.look())!.quests.filter((x) => x.state === 'done').map((x) => x.id);
    expect(done).toEqual(expect.arrayContaining(['stardew.season', 'dst.fire', 'dst.winter', 'dst.whole_winter']));
    expect(done).not.toContain('dst.back');
  });
  it('does not when the player died in it', async () => {
    await wild('winter', 21);
    await wild('died', 25);
    await wild('back', 25);
    await wild('spring', 36);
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
    expect(reports.filter(([e]) => e === 'quest_reset' || e === 'title_worn')).toEqual([['title_worn', { title: 'minecraft.bronze' }], ['quest_reset', { quest: 'minecraft.diamond', chapter: 'minecraft' }]]);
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
