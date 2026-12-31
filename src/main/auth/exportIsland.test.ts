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
it('works before the tables are there, and says so when a part of it is missing for another reason', async () => {
  setIslandAccount(island);
  db.fail = { island_saves: { code: 'PGRST205', message: 'no table' } };
  expect(await buildExport(session)).toMatchObject({ schemaVersion: 2, island: null });
  db.fail = { island_letters: { code: '57014', message: 'too slow' } };
  await expect(buildExport(session)).rejects.toThrow('CLOUD_LIST_FAILED: too slow');
});
