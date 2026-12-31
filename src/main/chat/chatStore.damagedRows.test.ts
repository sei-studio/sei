/**
 * T855: damaged and old rows of a chat.jsonl. Every row the store returns has
 * what the chat view reads without asking (id, text, a real time), the rest of
 * the chat is there, and the player's file stays byte for byte the same.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride, paths } from '../paths';
import * as chatStore from './chatStore';
import { toMessages } from './transcript';

const CHAR = '77777777-7777-4777-8777-777777777777';
const T = Date.parse('2026-12-01T10:00:00.000Z');
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-rows-'));
  _setUserDataOverride(dir);
});
afterEach(async () => {
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

const file = (): string => path.join(paths.memoryDir(CHAR), 'chat.jsonl');
async function store(...lines: unknown[]): Promise<string> {
  const raw = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n';
  await mkdir(path.dirname(file()), { recursive: true });
  await writeFile(file(), raw, 'utf8');
  return raw;
}
const good = (id: string, n: number) => ({ id, role: 'user', text: `line ${id}`, ts: T + n * 1000 });

describe('chatStore with damaged rows (T855)', () => {
  it('gives a row without an id a stable one, also after more rows are added', async () => {
    const raw = await store({ role: 'user', text: 'hey', ts: T }, { role: 'companion', text: 'hi', ts: T + 1 }, good('a', 2));
    const first = await chatStore.readAll(CHAR);
    expect(first.map((m) => m.text)).toEqual(['hey', 'hi', 'line a']);
    for (const m of first) expect(m.id).toMatch(/\S/);
    expect(await readFile(file(), 'utf8')).toBe(raw);

    await chatStore.appendMessage(CHAR, { id: 'b', role: 'user', text: 'later', ts: T + 5000 });
    expect((await chatStore.readAll(CHAR)).map((m) => m.id)).toEqual([...first.map((m) => m.id), 'b']);
  });

  it('gives identical rows without an id different ids, and pages back over them', async () => {
    await store(...Array.from({ length: 6 }, () => ({ role: 'user', text: 'same', ts: T })), good('z', 1));
    const all = await chatStore.readAll(CHAR);
    expect(new Set(all.map((m) => m.id)).size).toBe(7);
    const page = await chatStore.readBefore(CHAR, all[4].id, 3);
    expect(page.map((m) => m.id)).toEqual(all.slice(1, 4).map((m) => m.id));
  });

  it('keeps a line whose role is missing or unknown', async () => {
    await store(
      { id: 'none', text: 'who said this', ts: T },
      { id: 'other', role: 'npc', text: 'hm', ts: T + 1 },
      { id: 'hers', role: 'assistant', text: 'oh. it is you.', ts: T + 2 },
    );
    const all = await chatStore.readAll(CHAR);
    expect(all.map((m) => m.text)).toEqual(['who said this', 'hm', 'oh. it is you.']);
    expect(all[2].role).toBe('companion');
  });

  it('skips only what has nothing to show', async () => {
    const raw = await store(
      good('a', 0), 'null', '42', '"text"', '[1,2]', '{"id":"torn","role":"us', {},
      { id: 'no-text', role: 'user', ts: T },
      { id: 'text-number', role: 'companion', text: 5, ts: T },
      { id: 'file', role: 'user', ts: T, attachments: [null, { id: 'f', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 3 }] },
      good('b', 1),
    );
    const all = await chatStore.readAll(CHAR);
    expect(all.map((m) => m.id)).toEqual(['a', 'file', 'b']);
    expect(all[1]).toMatchObject({ text: '', attachments: [{ name: 'notes.txt' }] });
    expect(await readFile(file(), 'utf8')).toBe(raw);
  });

  it('gives a row without a usable time the time of the row before it', async () => {
    await store(
      { id: 'first', role: 'user', text: 'x' }, good('a', 1),
      { id: 'none', role: 'user', text: 'x' }, { id: 'huge', role: 'user', text: 'x', ts: 9e18 }, { id: 'null', role: 'user', text: 'x', ts: null },
      { id: 'iso', role: 'user', text: 'x', ts: '2026-12-01T11:00:00.000Z' },
    );
    expect((await chatStore.readAll(CHAR)).map((m) => m.ts)).toEqual([T + 1000, T + 1000, T + 1000, T + 1000, T + 1000, T + 3600_000]);
  });

  it('drops extras that cannot be read and keeps the words', async () => {
    await store(
      { ...good('a', 0), replyTo: null, clip: {}, attachments: 'x' },
      { ...good('b', 1), replyTo: { role: 'user' } },
      { id: 'p', role: 'system', text: 'You played chess', ts: T, event: { kind: 'play', game: 'chess', durationMs: 1, chess: {} } },
      { id: 'q', role: 'system', text: 'x', ts: T, event: null },
    );
    const all = await chatStore.readAll(CHAR);
    expect(all.map((m) => m.id)).toEqual(['a', 'b', 'p']);
    for (const m of all.slice(0, 2)) expect([m.replyTo, m.clip, m.attachments]).toEqual([undefined, undefined, undefined]);
    expect(all[2].event).toEqual({ kind: 'play', game: 'chess', durationMs: 1 });
    expect(() => toMessages(all)).not.toThrow();
  });

  it('previews the last row that can be shown', async () => {
    await store(good('a', 1), { role: 'companion', text: 'last one' }, { role: 'companion', ts: T + 9000 }, 'null');
    expect(await chatStore.readLast(CHAR)).toMatchObject({ role: 'companion', text: 'last one', ts: T + 1000 });
  });

  it('returns good rows exactly as they are stored', async () => {
    const rows = [
      { ...good('a', 0), voice: true, typed: true, replyTo: { role: 'companion', text: 'q' } },
      { id: 'c', role: 'system', text: 'You called', ts: T + 1, event: { kind: 'call', durationMs: 5 } },
      { id: 'd', role: 'companion', text: '', ts: T + 2, clip: { path: '/x.webm', reason: 'r' } },
    ];
    await store(...rows);
    expect(await chatStore.readAll(CHAR)).toEqual(rows);
  });
});
