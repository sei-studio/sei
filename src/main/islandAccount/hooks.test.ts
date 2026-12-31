/** Where the rest of the app meets the island's account: signing out, deleting the account, and the classic home. */
import { beforeEach, expect, it, vi } from 'vitest';

const order = vi.hoisted((): string[] => []);
const cloud = vi.hoisted(() => ({ ok: true }));
vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] }, app: { isPackaged: false, getPath: () => '/tmp' } }));
vi.mock('../auth/supabaseClient', () => ({
  getClient: () => ({ auth: { signOut: async () => (order.push('signOut'), { error: null }), getSession: async () => ({ data: { session: { access_token: 't', user: { id: 'acc' } } }, error: null }) } }),
  dropSessionLocally: async () => {},
}));
vi.mock('../auth/edgeFunctionClient', () => ({ callEdgeFunction: async () => (order.push('delete'), cloud.ok ? { ok: true, status: 204 } : { ok: false, status: 500, message: 'no' }) }));

import { deleteAccount, signOut } from '../auth/authHandlers';
import { islandAccount, islandAccountShowing, islandAccountShown, setIslandAccount } from './current';

const fake = { show: (on: boolean) => void order.push(`show ${on}`), flush: async () => void order.push('flush'), forget: async (id: string) => void order.push(`forget ${id}`) };
type Account = Parameters<typeof setIslandAccount>[0];
beforeEach(() => {
  setIslandAccount(null);
  islandAccountShown(false);
  order.length = 0;
  cloud.ok = true;
});

it('sends the rest while the session still works, and a failure does not stop the sign-out', async () => {
  setIslandAccount(fake as unknown as Account);
  await signOut();
  expect(order).toEqual(['flush', 'signOut']);
  setIslandAccount({ ...fake, flush: async () => { throw new Error('disk'); } } as unknown as Account);
  await signOut();
  expect(order).toEqual(['flush', 'signOut', 'signOut']);
});
it('forgets a deleted account here, and only a deleted one', async () => {
  setIslandAccount(fake as unknown as Account);
  await deleteAccount();
  expect(order).toEqual(['delete', 'forget acc', 'signOut']);
  order.length = 0;
  cloud.ok = false;
  await deleteAccount();
  expect(order).toEqual(['delete']);
});
it('is not there in a build without the island, and answers nothing on the classic home', async () => {
  await signOut();
  await deleteAccount();
  expect(order).toEqual(['signOut', 'delete', 'signOut']);
  expect(islandAccount()).toBeNull();
  setIslandAccount(fake as unknown as Account);
  expect(islandAccountShowing()).toBeNull();
  islandAccountShown(true);
  expect(islandAccountShowing()).not.toBeNull();
});
it('starts also when the window was faster than the loading', () => {
  islandAccountShown(true);
  setIslandAccount(fake as unknown as Account);
  expect(order).toEqual(['show true']);
});
