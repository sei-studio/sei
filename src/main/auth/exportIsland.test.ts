/** The island in the account export (T845): only in a build with the island, and only this player's own. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '@supabase/supabase-js';

const db = vi.hoisted(() => ({ asked: [] as string[], fail: {} as Record<string, { code?: string; message: string }> }));
vi.mock('./supabaseClient', () => ({
  getClient: () => ({
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: (whose: string, id: string) => ({
          abortSignal: async () => (db.asked.push(`${table} ${whose}=${id}`), { data: db.fail[table] ? null : [{ table, columns }], error: db.fail[table] ?? null }),
        }),
      }),
    }),
  }),
}));
import { setIslandAccount } from '../islandAccount/current';
import { buildExport } from './exportBuilder';

const session = { user: { id: 'me', email: 'a@b.c', created_at: '2027-01-01' } } as unknown as Session;
const island = { show: () => {} } as unknown as Parameters<typeof setIslandAccount>[0];
beforeEach(() => {
  setIslandAccount(null);
  db.asked = [];
  db.fail = {};
});

it('stays as it was in a build without the island', async () => {
  expect(await buildExport(session)).toMatchObject({ schemaVersion: 1 });
  expect(db.asked).toEqual(['characters owner=me']);
});
it('has what is saved, the letters to this player and what they answered', async () => {
  setIslandAccount(island);
  const out = await buildExport(session);
  expect(out).toMatchObject({ schemaVersion: 2, account: { email: 'a@b.c' }, characters: [{ table: 'characters' }], sharing: [], island: { saves: [{ table: 'island_saves' }], letters: [{ table: 'island_letters' }], answers: [{ table: 'island_letter_replies' }] } });
  expect(db.asked.sort()).toEqual(['characters owner=me', 'island_letter_replies user_id=me', 'island_letters to_user=me', 'island_saves user_id=me']);
});
it('works before the tables are there', async () => {
  setIslandAccount(island);
  db.fail = { island_saves: { code: 'PGRST205', message: 'no table' } };
  expect(await buildExport(session)).toMatchObject({ schemaVersion: 2, island: null });
});
it('an island that cannot be read does not take the rest of the export with it, and the file says what is missing', async () => {
  setIslandAccount(island);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db.fail = { island_letters: { code: '57014', message: 'too slow' } };
  expect(await buildExport(session)).toMatchObject({
    characters: [{ table: 'characters' }],
    island: { saves: [{ table: 'island_saves' }], letters: [], answers: [{ table: 'island_letter_replies' }], missing: ['letters'] },
  });
  db.fail = Object.fromEntries(['island_saves', 'island_letters', 'island_letter_replies'].map((t) => [t, { message: 'offline' }]));
  expect(await buildExport(session)).toMatchObject({ characters: [{ table: 'characters' }], island: { saves: [], letters: [], answers: [], missing: ['saves', 'letters', 'answers'] } });
  // The characters are still the export: without them there is none.
  db.fail = { characters: { message: 'offline' } };
  await expect(buildExport(session)).rejects.toThrow('CLOUD_LIST_FAILED: offline');
});
it('says nothing is missing when nothing is', async () => {
  setIslandAccount(island);
  expect((await buildExport(session) as { island: object }).island).not.toHaveProperty('missing');
});
