/** The growth in the running app (T845): one thing after the other, per account, and out of real transcript rows. */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';

const at = vi.hoisted(() => ({ root: '' }));
vi.mock('../paths', () => ({ paths: { growthPath: () => `${at.root}/town/growth.json`, memoryDir: (id: string) => `${at.root}/memory/${id}` } }));
import { growAct, growBeforeWipe, growJoin, growLook, initGrow, lookFor } from './grow';
import { growActionSchema } from './growAction';
import { rowsSince } from './growRows';

const T = Date.UTC(2026, 9, 5, 17);
let dir: string;
let now: number;
let rows: Record<string, ChatMessage[]>;
let gate: Promise<void> | null;
let events: [string, Record<string, unknown>][];
let told: [string, string, string | undefined][];
const line = (ts: number): ChatMessage => ({ id: `r${ts}`, role: 'user', text: 'private words', ts });
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-grow-'));
  at.root = path.join(dir, 'one');
  now = T;
  rows = { a: [], b: [] };
  gate = null;
  events = [];
  told = [];
  initGrow({
    told: (news, by) => { for (const n of news) if (n.kind === 'home') told.push([n.who, by, n.part]); }, report: (e, p) => { events.push([e, p]); },
    people: async () => { await gate; return [{ id: 'a', housed: true, about: 'secret persona text' }, { id: 'b', housed: true }]; },
    rows: async (id) => rows[id] ?? [], now: () => now, tz: () => 60,
  });
});
afterEach(async () => { initGrow(null); await rm(dir, { recursive: true, force: true }); });

it('starts, counts what was said, and pays a request once', async () => {
  const first = await growLook();
  expect(first.problem).toBeNull();
  const who = first.growth!.board[0]!.who!;
  rows[who] = [1, 2, 3].map((m) => line(T + m * 60_000));
  now = T + 10 * 60_000;
  const g = (await growLook()).growth!;
  const quest = g.board[0]!;
  expect(quest.have).toBe(quest.need);
  const both = await Promise.all([growAct({ do: 'claim', quest: quest.id }), growAct({ do: 'claim', quest: quest.id })]);
  expect(both.map((r) => r.code)).toEqual(['ok', 'not_there']);
  expect(both[1].growth!.coins - g.coins).toBe(quest.coins);
  expect((await growLook()).growth!.coins).toBe(both[1].growth!.coins);
});
it('keeps no words of anybody in the file', async () => {
  rows.a = [line(T - 60_000)];
  await growLook();
  const text = await readFile(path.join(at.root, 'town', 'growth.json'), 'utf8');
  expect(text).not.toMatch(/private|secret/);
});
it('every account has its own, and a switch in the middle writes nothing into the other one', async () => {
  const one = (await growLook()).growth!;
  let open = (): void => {};
  gate = new Promise((r) => { open = r; });
  const late = growLook();
  await new Promise((r) => setTimeout(r, 20));
  at.root = path.join(dir, 'two');
  open();
  expect((await late).growth).toBeNull();
  gate = null;
  const two = (await growLook()).growth!;
  expect(two.seed).not.toBe(one.seed);
  at.root = path.join(dir, 'one');
  expect((await growLook()).growth!.seed).toBe(one.seed);
});
it('reads a transcript only when somebody wrote to it', async () => {
  await growLook();
  await mkdir(path.join(at.root, 'memory', 'a'), { recursive: true });
  await writeFile(path.join(at.root, 'memory', 'a', 'chat.jsonl'), '');
  const asked: string[] = [];
  now = Date.now() + 30 * 86_400_000;
  await growLook();
  now += 5 * 86_400_000;
  initGrow({ people: async () => [{ id: 'a', housed: true }], rows: async (id) => { asked.push(id); return []; }, now: () => now, tz: () => 60 });
  await growLook();
  expect(asked).toEqual([]);
});
it('does nothing with the island of a newer Sei', async () => {
  await growLook();
  await writeFile(path.join(at.root, 'town', 'growth.json'), '{"v":9}');
  expect(await growLook()).toMatchObject({ growth: null, problem: 'newer' });
  expect(await growAct({ do: 'land', coins: 1 })).toMatchObject({ code: 'closed', problem: 'newer' });
});
it('the two painted ones have a look to go by', () => {
  expect(lookFor(DEFAULT_CHARACTER_UUIDS.sui, null)).not.toBeNull();
  expect(lookFor('x', { top: 'Robe' })).toEqual({ top: 'Robe' });
  expect(lookFor('x', undefined)).toBeNull();
});
it('says what happened in numbers, without names or words', async () => {
  const g = (await growLook()).growth!;
  expect(events.map(([e]) => e)).toEqual(['growth_started']);
  const cheap = g.shelf.map((id) => growAct({ do: 'learn', id }));
  const done = await Promise.all(cheap);
  expect(done.some((r) => r.code === 'ok')).toBe(true);
  expect(events.filter(([e]) => e === 'growth_first_purchase')).toHaveLength(1);
  rows.a = [1, 2, 3].map((m) => line(T + m * 60_000));
  rows.b = rows.a;
  now = T + 9 * 86_400_000;
  await growLook();
  expect(events.some(([e]) => e === 'growth_decorated')).toBe(true);
  expect(events.some(([e]) => e === 'growth_request_done')).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/private|secret|"who"/);
});
it('land is paid through the same door, and is there after a restart', async () => {
  let g = (await growLook()).growth!;
  for (let i = 0; g.lands === 0 && i < 400; i++) {
    now += 86_400_000;
    g = (await growLook()).growth!;
    if (g.coins > 0) g = (await growAct({ do: 'land', coins: g.coins })).growth!;
  }
  expect(g.lands).toBe(1);
  expect(events.filter(([e]) => e === 'growth_land').map(([, p]) => [p.land, p.number, p.stage, p.finished])).toEqual([['meadow', 1, 1, false], ['meadow', 1, 2, false], ['meadow', 1, 3, true]]);
  expect((await growLook()).growth!.lands).toBe(1);
});
it('they know what they put up and what they were given, only when it was kept', async () => {
  const g = (await growLook()).growth!;
  told = [];
  const part = Object.keys(g.owned).find((id) => !Object.values(g.homes.a.slots).some((q) => q.part === id))!;
  expect((await growAct({ do: 'give', who: 'a', id: part })).code).toBe('ok');
  expect(told).toEqual([['a', 'player', part]]);
  told = [];
  // The folder cannot be written to: a file stands where it should be.
  at.root = path.join(dir, 'three');
  await writeFile(at.root, 'x');
  expect(await growLook()).toMatchObject({ growth: null, news: [] });
  expect(told).toEqual([]);
  expect(events.filter(([e, p]) => e === 'town_error' && p.op !== 'x')).toHaveLength(1);
});
it('a broken file, a newer one and a clock that is behind are reported once each', async () => {
  await growLook();
  const file = path.join(at.root, 'town', 'growth.json');
  await writeFile(file, '{');
  expect((await growLook()).problem).toBe('broken');
  now += 3 * 86_400_000;
  await growLook();
  now -= 2 * 86_400_000;
  expect((await growLook()).held).toBe(true);
  await growLook();
  await writeFile(file, '{"v":9}');
  await growLook(); await growLook();
  expect(events.filter(([e]) => e === 'town_error').map(([, p]) => `${p.op} ${p.error_class}`)).toEqual(['growth_load broken', 'growth_clock behind', 'growth_load newer']);
});
it('a transcript is counted before it is wiped, but only for who has an island', async () => {
  const file = path.join(at.root, 'memory', 'a', 'chat.jsonl');
  initGrow({ people: async () => [{ id: 'a', housed: true }], rows: (_, from) => rowsSince(file, from), now: () => now, tz: () => 60 });
  await growBeforeWipe();
  await expect(stat(path.join(at.root, 'town', 'growth.json'))).rejects.toThrow();
  await growLook();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, [1, 2, 3].map((m) => JSON.stringify(line(T + m * 60_000))).join('\n') + '\n');
  now = T + 86_400_000;
  await growBeforeWipe();
  await rm(file);
  expect((await growLook()).growth!.bonds.a.days).toBe(1);
});
const held = (code = 'EBUSY'): Error => Object.assign(new Error('held'), { code });
it('while nobody can say who is here nothing is written, and the island stays as it was', async () => {
  const g = (await growLook()).growth!;
  const file = path.join(at.root, 'town', 'growth.json');
  const before = await readFile(file, 'utf8');
  now += 5 * 86_400_000;
  initGrow({ people: async () => { throw held(); }, rows: async () => [], report: (e, p) => { events.push([e, p]); }, now: () => now, tz: () => 60 });
  expect(await growLook()).toMatchObject({ growth: { seed: g.seed, coins: g.coins }, problem: null, news: [] });
  expect(await growAct({ do: 'seen' })).toMatchObject({ growth: { seed: g.seed }, code: 'closed' });
  expect(await readFile(file, 'utf8')).toBe(before);
  expect(events.at(-1)).toEqual(['town_error', { op: 'growth_people', error_class: 'EBUSY' }]);
});
it('a transcript that is held is counted when it can be read again, however late', async () => {
  let locked = true;
  const people = async (): Promise<{ id: string; housed: boolean }[]> => [{ id: 'a', housed: true }, { id: 'b', housed: true }];
  rows.a = [1, 2, 3].map((m) => line(T + m * 60_000));
  initGrow({ people, rows: async (id) => { if (locked && id === 'a') throw held(); return rows[id] ?? []; }, now: () => now, tz: () => 60 });
  await growLook();
  for (let d = 1; d <= 8; d++) { now = T + d * 86_400_000; await growLook(); }
  expect((await growLook()).growth!.bonds.a).toBeUndefined();
  locked = false;
  expect((await growLook()).growth!.bonds.a.days).toBe(1);
  expect((await growLook()).growth!.late).toEqual({});
});
it('an island that came back from its copy says so once, also when nobody was looking', async () => {
  await growLook();
  now += 86_400_000;
  await growLook();
  await writeFile(path.join(at.root, 'town', 'growth.json'), '{');
  await growBeforeWipe();
  expect((await growLook()).problem).toBe('restored');
  expect((await growLook()).problem).toBeNull();
});
it('the window can only ask for what there is', () => {
  for (const a of [{ do: 'land', coins: 5 }, { do: 'home', slot: 'roof_top', id: null }, { do: 'seen' }, { do: 'give', who: 'a', id: 'ladder', colour: 'red' }]) expect(growActionSchema.parse(a)).toEqual(a);
  for (const a of [{ do: 'land', coins: -5 }, { do: 'land', coins: 1.5 }, { do: 'coins', n: 9 }, { do: 'learn', id: 'constructor' }, { do: 'home', slot: 'moon', id: null }, null]) expect(growActionSchema.safeParse(a).success).toBe(false);
});
it('comes together with the island of the account in turn, and leaves a newer file alone', async () => {
  const file = path.join(at.root, 'town', 'growth.json');
  // A new computer: what the account has is the island.
  expect(await growJoin((mine) => mine)).toEqual({ growth: null });
  const { growth } = await growLook();
  const [looked, joined] = await Promise.all([growLook(), growJoin((mine) => ({ ...mine!, coins: mine!.coins + 100 }))]);
  expect(joined!.growth!.coins).toBe(looked.growth!.coins + 100);
  expect((JSON.parse(await readFile(file, 'utf8')) as { coins: number }).coins).toBe(growth!.coins + 100);
  const before = (await stat(file)).mtimeMs;
  await growJoin((mine) => mine);
  expect((await stat(file)).mtimeMs).toBe(before);
  await writeFile(file, '{"v":99}');
  let asked = false;
  expect(await growJoin((mine) => ((asked = true), mine))).toBeNull();
  expect([asked, await readFile(file, 'utf8')]).toEqual([false, '{"v":99}']);
});
