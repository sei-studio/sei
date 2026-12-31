/** What the island's account does with the real files of the app. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const slow = vi.hoisted(() => ({ go: null as (() => void) | null, wrote: false }));
vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0', getPath: () => '/tmp' }, nativeImage: {} }));
vi.mock('../auth/supabaseClient', () => ({ getClient: () => ({}), getAuthedClient: () => ({}) }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({}), updateConfig: async (fn: (c: object) => object) => fn({ preferred_name: 'Mika' }) }));
vi.mock('../userProfile', () => ({ applyUserProfilePicture: async () => { await new Promise<void>((r) => (slow.go = r)); slow.wrote = true; }, removeUserProfilePicture: async () => {} }));
import { emptyGrowth } from '../../shared/grow/state';
import { drainScopedWrites } from '../profile/scopeBarrier';
import { accountWorld, townOf } from './host';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'island-host-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

it('takes the growth out of a profile, and everything of the town with the account', async () => {
  const dir = path.join(root, 'town'), town = townOf(root);
  expect([await town.read(), await town.remove('all')]).toEqual([null, true]);
  await mkdir(dir);
  const names = ['growth', 'growth.bak', 'growth.broken', 'growth.bak.broken', 'town', 'town.broken'];
  for (const n of names) await writeFile(path.join(dir, `${n}.json`), JSON.stringify(emptyGrowth('s', Date.now(), 0)));
  expect((await town.read())?.seed).toBe('s');
  expect(await town.remove('growth')).toBe(true);
  expect((await readdir(dir)).sort()).toEqual(['growth.bak.broken.json', 'growth.broken.json', 'town.broken.json', 'town.json']);
  expect(await town.remove('all')).toBe(true);
  expect(await readdir(dir)).toEqual([]);
});
it('puts the growth aside, where nothing reads it', async () => {
  const dir = path.join(root, 'town'), town = townOf(root);
  expect(await town.aside()).toBe(true);
  await mkdir(dir);
  for (const n of ['growth', 'growth.bak', 'town']) await writeFile(path.join(dir, `${n}.json`), JSON.stringify(emptyGrowth(n, Date.now(), 0)));
  expect(await town.aside()).toBe(true);
  expect((await readdir(dir)).sort()).toEqual(['growth.bak.broken.json', 'growth.broken.json', 'town.json']);
  expect(await town.read()).toBeNull();
  // Not a second time over it, when there is nothing.
  expect(await town.aside()).toBe(true);
  expect(await readFile(path.join(dir, 'growth.broken.json'), 'utf8')).toContain('"growth"');
});
it('does not take a file for none that it cannot read, and says when one is still there', async () => {
  // A folder in its place: neither can be read nor deleted as a file, also not by root.
  await mkdir(path.join(root, 'town', 'growth.json'), { recursive: true });
  await expect(townOf(root).read()).rejects.toMatchObject({ code: 'UNREADABLE' });
  expect(await townOf(root).remove('growth')).toBe(false);
});
it('is waited for by an account switch while it writes the card', async () => {
  const world = accountWorld(() => {});
  const done = world.setCard({ name: 'Mika', look: null, picture: null }, { picture: Buffer.from('x') });
  await vi.waitFor(() => expect(slow.go).not.toBeNull());
  expect(await drainScopedWrites(50)).toBe(false);
  slow.go!();
  expect(await drainScopedWrites()).toBe(true);
  expect([await done, slow.wrote]).toEqual([true, true]);
});
