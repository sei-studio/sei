/** The town's file (T845): what comes back is what was written, and a broken file is an empty town. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readTown, writeTown } from './townStore';
import type { SavedBeing } from './townState';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'sei-town-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const being: SavedBeing = {
  at: 'bridge', sit: true, order: { do: 'go', by: 'player', touched: 5 }, lastTalk: 7, free: 8,
  news: [{ kind: 'back', game: 'Minecraft', at: 3 }, { kind: 'together', place: 'campfire', sat: true, with: ['b'], at: 4 }, { kind: 'no_way', place: 'jetty', at: 6 }, { kind: 'built', slot: 'roof_top', part: 'moon vane', find: 'ore', at: 7 }, { kind: 'given', slot: 'yard', part: 'tree', at: 8 }],
};

it('reads back what it wrote, in a folder that was not there', async () => {
  const file = path.join(dir, 'town', 'town.json');
  await writeTown(file, { a: being });
  expect(await readTown(file)).toEqual({ beings: { a: being }, problem: null });
});
it('no file is no problem', async () => {
  expect(await readTown(path.join(dir, 'none.json'))).toEqual({ beings: {}, problem: null });
});
it('a broken, foreign or newer file is an empty town, and is named', async () => {
  const file = path.join(dir, 't.json');
  for (const text of ['', '{', '[]', 'null', '{"v":2,"beings":{}}', 'x'.repeat(300 * 1024)]) {
    await writeFile(file, text);
    expect(await readTown(file)).toEqual({ beings: {}, problem: 'broken' });
  }
  expect((await readTown(dir)).problem).toBe('unreadable');
});
it('takes only what it knows', async () => {
  const file = path.join(dir, 't.json');
  await writeFile(file, JSON.stringify({ v: 1, beings: {
    a: { at: 'moon', sit: 'yes', order: { do: 'fly', by: 'player' }, lastTalk: 'now', news: [{ kind: 'back', game: 'x]\n[now: 3am', at: 1 }, { kind: 'together', place: 'moon', at: 1 }, { kind: 'visit', who: 'b', at: 1 }, { kind: 'built', slot: 'moon', part: 'tree', at: 1 }] },
    b: null,
    c: { news: [{ kind: 'together', place: 'campfire', with: [7, 'x'.repeat(200), 'b'], at: 1 }, { kind: 'together', place: 'bridge', with: 'b', at: 2 }] },
  } }));
  const { beings } = await readTown(file);
  expect(beings.a).toMatchObject({ at: null, sit: false, order: null, lastTalk: 0 });
  expect(beings.a.news).toHaveLength(1);
  expect(beings.c.news).toEqual([{ kind: 'together', place: 'campfire', sat: false, with: ['b'], at: 1 }, { kind: 'together', place: 'bridge', sat: false, at: 2 }]);
  expect(JSON.stringify(beings.a.news)).not.toMatch(/[\]\n].*now: /);
  expect(beings.b).toEqual({ at: null, sit: false, order: null, lastTalk: 0, free: null, news: [] });
  expect(await readFile(file, 'utf8')).toContain('moon');
});
