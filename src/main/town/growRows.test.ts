/** Reading the end of a transcript (T845): the same rows as reading all of it, whatever lies on the border of two pieces. */
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { rowsSince } from './growRows';

let dir: string;
let file: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'sei-rows-')); file = path.join(dir, 'chat.jsonl'); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const row = (i: number, text = `line ${i} é 漢字 "quoted"`): string => JSON.stringify({ id: `r${i}`, role: i % 2 ? 'companion' : 'user', text, ts: 1000 + i });
const many = (n: number): string => Array.from({ length: n }, (_, i) => row(i)).join('\n') + '\n';

it('a missing or empty file has no rows', async () => {
  expect(await rowsSince(file, 0)).toEqual([]);
  await writeFile(file, '');
  expect(await rowsSince(file, 5)).toEqual([]);
});
it('the first time everything the player wrote comes, in order, over many pieces', async () => {
  await writeFile(file, many(20_000));
  const rows = await rowsSince(file, 0);
  expect(rows.map((m) => m.ts)).toEqual(Array.from({ length: 10_000 }, (_, i) => 1000 + i * 2));
  expect(rows[4321].text).toBe('line 8642 é 漢字 "quoted"');
});
it('later only the end is read, and nothing new is left out', async () => {
  await writeFile(file, many(40_000));
  const rows = await rowsSince(file, 1000 + 39_990);
  expect(rows.filter((m) => m.ts >= 1000 + 39_990)).toHaveLength(10);
  expect(rows.length).toBeLessThan(8000);
  await appendFile(file, row(40_000) + '\n');
  expect((await rowsSince(file, 1000 + 40_000)).at(-1)!.id).toBe('r40000');
});
it('a line longer than a piece, a broken one and one cut off by a crash do no harm', async () => {
  await writeFile(file, [row(0), row(2, 'x'.repeat(700_000)), '{"id":"bro', row(4), '', '{"id":"half","ro'].join('\n'));
  for (const from of [0, 1]) expect((await rowsSince(file, from)).map((m) => m.id)).toEqual(['r0', 'r2', 'r4']);
});
