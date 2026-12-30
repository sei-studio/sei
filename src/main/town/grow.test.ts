/** The growth in the running app (T845): one thing after the other, per account, and out of real transcript rows. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';

const at = vi.hoisted(() => ({ root: '' }));
vi.mock('../paths', () => ({ paths: { growthPath: () => `${at.root}/town/growth.json`, memoryDir: (id: string) => `${at.root}/memory/${id}` } }));
import { growAct, growLook, initGrow, lookFor } from './grow';

const T = Date.UTC(2026, 9, 5, 17);
let dir: string;
let now: number;
let rows: Record<string, ChatMessage[]>;
let gate: Promise<void> | null;
const line = (ts: number): ChatMessage => ({ id: `r${ts}`, role: 'user', text: 'private words', ts });
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-grow-'));
  at.root = path.join(dir, 'one');
  now = T;
  rows = { a: [], b: [] };
  gate = null;
  initGrow({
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
  const { readFile } = await import('node:fs/promises');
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
