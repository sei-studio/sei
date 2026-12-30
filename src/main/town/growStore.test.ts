/** The growth on disk (T845): nothing that was earned may get lost by a crash, a broken file or an older app. */
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { advance, DAY, newGrowth, type Growth } from '../../shared/grow';
import { readGrowthFile, writeGrowthFile } from './growStore';

const T = Date.UTC(2026, 9, 5, 17);
let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-grow-'));
  file = path.join(dir, 'town', 'growth.json');
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const day = (g: Growth, d: number): Growth => advance(g, { now: T + d * DAY, tz: 60, people: [{ id: 'a', housed: true }], facts: [] }).g;
const read = (): ReturnType<typeof readGrowthFile> => readGrowthFile(file, T, 60);

it('reads back what it wrote, in a folder that was not there', async () => {
  expect(await read()).toEqual({ growth: null, problem: null });
  const g = day(newGrowth('s', T, 60), 0);
  expect(await writeGrowthFile(file, g)).toBe(true);
  expect(await read()).toEqual({ growth: g, problem: null });
  expect(await readdir(path.dirname(file))).not.toContain(expect.stringMatching(/tmp/));
});
it('goes back to the day before when the file is broken, and keeps the broken one', async () => {
  const one = day(newGrowth('s', T, 60), 0);
  const two = day(one, 1);
  await writeGrowthFile(file, one);
  await writeGrowthFile(file, two);
  for (const text of ['', '{"v":1,"seed":"s"', '[]', 'null', '{"v":0}']) {
    await writeFile(file, text);
    expect(await read()).toEqual({ growth: one, problem: 'restored' });
  }
  // From there it goes on, and the good copy is not written over by a broken file.
  expect(await writeGrowthFile(file, day(one, 2))).toBe(true);
  expect((await read()).problem).toBeNull();
  expect(await readFile(path.join(dir, 'town', 'growth.broken.json'), 'utf8')).toBe('{"v":0}');
});
/** What another program holds cannot be read. A folder in its place behaves like that everywhere. */
const hold = async (f: string): Promise<() => Promise<void>> => {
  await rename(f, `${f}.held`);
  await mkdir(f);
  return async () => { await rm(f, { recursive: true }); await rename(`${f}.held`, f); };
};
it('a copy that is held for a moment is not taken for none, and is never written over', async () => {
  const one = day(newGrowth('s', T, 60), 0), bak = path.join(dir, 'town', 'growth.bak.json');
  await writeGrowthFile(file, one);
  await writeGrowthFile(file, day(one, 1));
  for (const damaged of ['{', null]) {
    if (damaged) await writeFile(file, damaged);
    else await rm(file);
    const release = await hold(bak);
    expect(await read()).toEqual({ growth: null, problem: 'unreadable' });
    await expect(writeGrowthFile(file, newGrowth('new', T, 60))).rejects.toMatchObject({ code: 'UNREADABLE' });
    await release();
    expect(await read()).toEqual({ growth: one, problem: 'restored' });
  }
});
it('goes on without a new copy while the old one is held', async () => {
  const one = day(newGrowth('s', T, 60), 0), bak = path.join(dir, 'town', 'growth.bak.json');
  await writeGrowthFile(file, one);
  await writeGrowthFile(file, day(one, 1));
  const release = await hold(bak);
  expect(await writeGrowthFile(file, day(one, 2))).toBe(true);
  await release();
  expect(JSON.parse(await readFile(bak, 'utf8'))).toEqual(one);
});
it('a damaged file that cannot be put aside is not written over', async () => {
  await mkdir(path.join(dir, 'town', 'growth.broken.json'), { recursive: true });
  await writeFile(file, '{ half');
  await expect(writeGrowthFile(file, newGrowth('s', T, 60))).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe('{ half');
});
it('starts again, and says so, only when there is nothing left to read', async () => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{');
  expect(await read()).toEqual({ growth: null, problem: 'broken' });
});
it('leaves the file of a newer Sei alone, also when it is written while this one runs', async () => {
  const g = day(newGrowth('s', T, 60), 0);
  await writeGrowthFile(file, g);
  const newer = JSON.stringify({ v: 2, seed: 's', coins: { gold: 5 } });
  await writeFile(file, newer);
  expect(await read()).toEqual({ growth: null, problem: 'newer' });
  expect(await writeGrowthFile(file, g)).toBe(false);
  expect(await readFile(file, 'utf8')).toBe(newer);
});
it('keeps its hands off what it may not read', async () => {
  await mkdir(file, { recursive: true });
  expect((await read()).problem).toBe('unreadable');
  await expect(writeGrowthFile(file, newGrowth('s', T, 60))).rejects.toMatchObject({ code: 'UNREADABLE' });
});
it('does not put an older island in the place of the copy of this one', async () => {
  const old = day(day(newGrowth('old', T, 60), 0), 1);
  await writeGrowthFile(file, old);
  await writeGrowthFile(file, day(old, 2));
  const now = day(newGrowth('new', T, 60), 0);
  await writeGrowthFile(file, now);
  await writeGrowthFile(file, now);
  await writeFile(file, '{');
  expect((await read()).growth?.seed).toBe('new');
});
