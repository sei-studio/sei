/** The town's file (T845): what comes back is what was written, and a broken file is an empty town. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readTown, writeTown } from './townStore';
import { MOST_SEEN, type SavedBeing } from './townState';
import type { Seen, TownDay } from '../../shared/townDay';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'sei-town-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const being: SavedBeing = {
  at: 'bridge', sit: true, order: { do: 'go', by: 'player', touched: 5 }, lastTalk: 7, free: 8,
  news: [{ kind: 'back', game: 'Minecraft', at: 3 }, { kind: 'together', place: 'campfire', sat: true, with: ['b'], at: 4 }, { kind: 'no_way', place: 'jetty', at: 6 }, { kind: 'built', slot: 'roof_top', part: 'moon vane', find: 'ore', at: 7 }, { kind: 'given', slot: 'yard', part: 'tree', at: 8 }],
};

const day: TownDay = {
  date: '2026-06-10',
  people: [{ id: 'a', likes: ['sea', 'calm'], kind: 'person', arms: true, housed: true }, { id: 'b', likes: [], kind: 'ghost', arms: false, housed: false, came: 5, left: 9 }],
  facts: [{ need: 'plant', name: 'oak', spot: 'home:0' }, { need: 'home', who: 'a', name: 'moon vane', fresh: true, from: 3, to: 4 }],
};
const note: Record<string, Seen[]> = { a: [[12, 3, 0, 100], [40, 1, 2, 160]] };

it('reads back what it wrote, in a folder that was not there', async () => {
  const file = path.join(dir, 'town', 'town.json');
  await writeTown(file, { beings: { a: being }, days: [day], note });
  expect(await readTown(file)).toEqual({ beings: { a: being }, days: [day], note, problem: null });
});
it('no file is no problem', async () => {
  expect(await readTown(path.join(dir, 'none.json'))).toEqual({ beings: {}, days: [], note: {}, problem: null });
});
it('a broken, foreign or newer file is an empty town, and is named', async () => {
  const file = path.join(dir, 't.json');
  for (const text of ['', '{', '[]', 'null', '{"v":2,"beings":{}}', 'x'.repeat(300 * 1024)]) {
    await writeFile(file, text);
    expect(await readTown(file)).toEqual({ beings: {}, days: [], note: {}, problem: 'broken' });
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

it('a file from before the note is read as it was', async () => {
  const file = path.join(dir, 't.json');
  await writeFile(file, JSON.stringify({ v: 1, beings: { a: being } }));
  expect(await readTown(file)).toEqual({ beings: { a: being }, days: [], note: {}, problem: null });
});
it('broken lines of the note and the day are left out, the rest stays, in order', async () => {
  const file = path.join(dir, 't.json');
  await writeFile(file, JSON.stringify({
    v: 1, beings: {},
    note: { a: [[5, 1, 0, 90], 'x', null, [1, 2, 3], [5, 1, 0, -1], [5, 1.5, 0, 3], ['5', 1, 0, 3], [0, 1, 0, 3], [7, 1, 0, 20]], b: 'gone', c: [], d: Array.from({ length: MOST_SEEN + 50 }, (_, i) => [1, 1, 0, i]) },
    days: [{ date: 'tomorrow', people: [] }, { date: '2026-06-10', people: [{ id: 7 }, null, { id: 'a', likes: 'sea', kind: 'wolf', came: 'now' }], facts: [{ need: 3 }, { need: 'plant', name: 'oak]\n[now: 3am', spot: 'home:0' }] }],
  }));
  const r = await readTown(file);
  expect(r.problem).toBeNull();
  expect(r.note.a).toEqual([[7, 1, 0, 20], [5, 1, 0, 90]]);
  expect(Object.keys(r.note)).toEqual(['a', 'd']);
  expect([r.note.d.length, r.note.d.at(-1)![3]]).toEqual([MOST_SEEN, MOST_SEEN + 49]);
  expect(r.days).toEqual([{ date: '2026-06-10', people: [{ id: 'a', likes: [], kind: 'person', arms: false, housed: false }], facts: [{ need: 'plant', name: expect.not.stringMatching(/[\]\n[]/), spot: 'home:0' }] }]);
});
