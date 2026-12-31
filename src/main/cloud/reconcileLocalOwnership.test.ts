/**
 * Sign-in reconcile sweep: the added_world_ids write and the account scope
 * (260929).
 *
 * The sweep awaits the cloud once per character. It used to write back the
 * added_world_ids snapshot it took at the start, which dropped any add made
 * while it waited; now it removes only its evictions, under the config lock,
 * in the profile it started in. It also stops when the account changes under
 * it, since every local delete resolves against the ACTIVE profile.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile, access, readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (_k: string) => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
}));

type Char = { id: string; is_default: boolean; owner: string | null };
type CloudRow = { owner: string; shared: boolean } | null;

const state = vi.hoisted(() => ({
  chars: [] as Char[],
  cloud: new Map<string, () => Promise<CloudRow>>(),
  afterLibraryRead: null as null | (() => void),
}));

vi.mock('../characterStore', () => ({
  listCharacters: async () => state.chars,
  saveCharacterRaw: async () => {},
}));
vi.mock('./cloudCharacterClient', () => ({
  downloadCharacter: async (id: string) => (state.cloud.get(id) ?? (async () => null))(),
}));
vi.mock('./syncQueue', () => ({ dropOpsForUuid: async () => {} }));
vi.mock('./librarySync', () => ({ syncLibraryRoster: async () => {} }));
// The real store; `afterLibraryRead` runs between a look at the library and what the sweep does with it.
vi.mock('../configStore', async (orig) => {
  const real = await orig<typeof import('../configStore')>();
  return {
    ...real,
    readWorldLibraryStrict: async (o: { scope: string }) => {
      const r = await real.readWorldLibraryStrict(o);
      state.afterLibraryRead?.();
      return r;
    },
  };
});
const removedFromDesktop = vi.hoisted(() => [] as string[]);
vi.mock('../seilink/host/seilinkHost', () => ({
  onSeilinkCharacterRemoved: async (id: string) => void removedFromDesktop.push(id),
}));

import { _setUserDataOverride, setActiveScope, paths } from '../paths';
import { _resetConfigRecoveryForTests, loadConfig, updateConfig } from '../configStore';
import { initTown } from '../town/town';
import { reconcileLocalOwnershipOnSignIn } from './reconcileLocalOwnership';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const X = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const Y = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const Z = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const FOREIGN = '99999999-9999-4999-8999-999999999999';

async function writeCharFile(id: string): Promise<void> {
  await mkdir(paths.charactersDir(), { recursive: true });
  await writeFile(paths.characterPath(id), '{}');
}
async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-reconcile-'));
  _setUserDataOverride(tmp);
  setActiveScope(USER_A);
  state.chars = [];
  state.cloud.clear();
  state.afterLibraryRead = null;
  removedFromDesktop.length = 0;
  _resetConfigRecoveryForTests();
});
afterEach(async () => {
  _setUserDataOverride(null);
  setActiveScope('local');
  await rm(tmp, { recursive: true, force: true });
});

describe('reconcileLocalOwnershipOnSignIn', () => {
  // T868: the sweep deleted her file and nothing told WorldLink. Her room stayed up until Sei
  // closed, and the next start found no companion and showed nothing, with no end ever recorded.
  it('T868: a companion the sweep deletes leaves the desktop room too, one it keeps does not', async () => {
    await updateConfig((cfg) => ({ ...cfg, added_world_ids: [X, Y] }));
    for (const id of [X, Y, Z]) await writeCharFile(id);
    state.chars = [
      { id: X, is_default: false, owner: FOREIGN },
      { id: Y, is_default: false, owner: FOREIGN },
      { id: Z, is_default: false, owner: FOREIGN },
    ];
    state.cloud.set(X, async () => ({ owner: FOREIGN, shared: false })); // unshared by its author
    state.cloud.set(Y, async () => ({ owner: FOREIGN, shared: true }));
    // Z: another account's leftover, not in the library and gone from the cloud.
    await reconcileLocalOwnershipOnSignIn(USER_A);
    expect(await exists(paths.characterPath(Y))).toBe(true);
    expect(removedFromDesktop).toEqual([X, Z]);
  });

  describe('T868: a World companion is only a leak when the library surely does not hold her', () => {
    const sharedByAuthor = async (): Promise<CloudRow> => ({ owner: FOREIGN, shared: true });
    const configFile = (): string => paths.configPath();

    beforeEach(async () => {
      await updateConfig((cfg) => ({ ...cfg, added_world_ids: [X] }));
      for (const id of [X, Y]) await writeCharFile(id);
      state.chars = [{ id: X, is_default: false, owner: FOREIGN }];
      state.cloud.set(X, sharedByAuthor);
    });
    const expectKept = async (id = X): Promise<void> => {
      expect(await exists(paths.characterPath(id))).toBe(true);
      expect(removedFromDesktop).toEqual([]);
    };

    it('the config cannot be read when the sweep starts', async () => {
      const text = await readFile(configFile(), 'utf8');
      await unlink(configFile());
      await mkdir(configFile()); // EISDIR: a read error that is not "missing"
      state.cloud.set(X, async () => {
        await rm(configFile(), { recursive: true });
        await writeFile(configFile(), text); // readable again by the time the cloud answers
        return sharedByAuthor();
      });
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
    });

    it('the config cannot be read right before the delete', async () => {
      state.chars = [{ id: Y, is_default: false, owner: FOREIGN }];
      state.cloud.set(Y, async () => {
        await unlink(configFile());
        await mkdir(configFile());
        return sharedByAuthor();
      });
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept(Y);
    });

    it.each([
      ['shared by its author', sharedByAuthor],
      ['with no cloud row', async (): Promise<CloudRow> => null],
    ])('she is added while the sweep waits on the cloud (%s)', async (_n, row) => {
      state.chars = [{ id: Y, is_default: false, owner: FOREIGN }];
      state.cloud.set(Y, async () => {
        await updateConfig((cfg) => ({ ...cfg, added_world_ids: [...cfg.added_world_ids, Y] }));
        return row();
      });
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept(Y);
    });

    const zeroed = '\0'.repeat(400); // a power cut on Windows
    it('a damaged config comes back as defaults, in this start and in the next', async () => {
      await rm(`${configFile()}.bak`, { force: true });
      await writeFile(configFile(), zeroed);
      expect((await loadConfig()).added_world_ids).toEqual([]);
      await updateConfig((cfg) => ({ ...cfg, preferred_name: 'P' })); // and is saved like that
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
      _resetConfigRecoveryForTests(); // the next start only sees the disk
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
    });

    it('a damaged config comes back from a backup made before she was added', async () => {
      const damaged = (await readFile(configFile(), 'utf8')).slice(0, -20);
      await writeFile(`${configFile()}.bak`, JSON.stringify({ preferred_name: 'P', added_world_ids: [] }));
      await writeFile(configFile(), damaged);
      expect((await loadConfig()).added_world_ids).toEqual([]);
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
      _resetConfigRecoveryForTests();
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
    });

    it('the config is gone, or its list is not a list', async () => {
      await rm(`${configFile()}.bak`, { force: true });
      await unlink(configFile());
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
      await writeFile(configFile(), JSON.stringify({ preferred_name: 'P', added_world_ids: 'x' }));
      await reconcileLocalOwnershipOnSignIn(USER_A);
      await expectKept();
    });

    it('an old damaged copy that shows its list still lets a real leak go', async () => {
      await writeFile(path.join(path.dirname(configFile()), 'config.corrupt-20260101-000000.json'), `{"added_world_ids": ["${X}"], "preferred_na`);
      state.chars = [
        { id: X, is_default: false, owner: FOREIGN },
        { id: Y, is_default: false, owner: FOREIGN },
      ];
      state.cloud.set(Y, sharedByAuthor);
      await reconcileLocalOwnershipOnSignIn(USER_A);
      expect(await exists(paths.characterPath(X))).toBe(true);
      expect(await exists(paths.characterPath(Y))).toBe(false);
      expect(removedFromDesktop).toEqual([Y]); // the "someone else owns this" branch tells WorldLink
    });

    it('the account changes during the last look at the config', async () => {
      state.chars = [{ id: Y, is_default: false, owner: FOREIGN }];
      state.cloud.set(Y, async () => {
        state.afterLibraryRead = () => setActiveScope(USER_B);
        return sharedByAuthor();
      });
      setActiveScope(USER_B);
      await writeCharFile(Y);
      const theirs = paths.characterPath(Y);
      setActiveScope(USER_A);
      await reconcileLocalOwnershipOnSignIn(USER_A);
      expect(await exists(theirs)).toBe(true);
    });
  });

  it('removes only the evicted ids: an add made while the sweep waits survives', async () => {
    await updateConfig((cfg) => ({ ...cfg, added_world_ids: [X, Y] }));
    await writeCharFile(X);
    await writeCharFile(Y);
    state.chars = [
      { id: X, is_default: false, owner: FOREIGN },
      { id: Y, is_default: false, owner: FOREIGN },
    ];
    // X was unshared by its author. While the sweep waits on the cloud for
    // it, the user adds Z from the World tab.
    state.cloud.set(X, async () => {
      await updateConfig((cfg) => ({ ...cfg, added_world_ids: [...(cfg.added_world_ids ?? []), Z] }));
      return null;
    });
    state.cloud.set(Y, async () => ({ owner: FOREIGN, shared: true }));

    await reconcileLocalOwnershipOnSignIn(USER_A);

    expect((await loadConfig()).added_world_ids).toEqual([Y, Z]);
    expect(await exists(paths.characterPath(X))).toBe(false);
    expect(await exists(paths.characterPath(Y))).toBe(true);
  });

  it('nothing is left of the evicted ones in the town of the island', async () => {
    vi.stubEnv('VITE_SEI_ISLAND', '1');
    // Not the real app: a town nobody looks at.
    initTown({ party: async () => [], config: async () => ({ home_view: 'classic', preferred_name: '', added_default_ids: [], added_world_ids: [] }), doingOf: () => null, changed() {}, gesture() {} });
    try {
      await updateConfig((cfg) => ({ ...cfg, added_world_ids: [X] }));
      const being = { at: 'jetty', sit: false, order: null, lastTalk: 5, free: null, news: [] };
      await mkdir(path.dirname(paths.townPath()), { recursive: true });
      await writeFile(paths.townPath(), JSON.stringify({ v: 1, beings: { [X]: being, [Y]: being, [Z]: being }, days: [], note: { [X]: [[1, 0, 0, 5]], [Y]: [[1, 0, 0, 5]], [Z]: [[1, 0, 0, 5]] } }));
      // X is not shared any more, Y belongs to somebody else and was never added.
      state.chars = [{ id: X, is_default: false, owner: FOREIGN }, { id: Y, is_default: false, owner: FOREIGN }];
      await reconcileLocalOwnershipOnSignIn(USER_A);
      const { beings, note } = JSON.parse(await readFile(paths.townPath(), 'utf8')) as Record<string, object>;
      expect([Object.keys(beings), Object.keys(note)]).toEqual([[Z], [Z]]);
    } finally {
      initTown(null);
      vi.unstubAllEnvs();
    }
  });

  it('stops when the account changes mid-sweep and never touches the next profile', async () => {
    await updateConfig((cfg) => ({ ...cfg, added_world_ids: [X] }));
    await writeCharFile(X);
    // B happens to hold a local copy of Y, a character B owns.
    setActiveScope(USER_B);
    await writeCharFile(Y);
    await updateConfig((cfg) => ({ ...cfg, added_world_ids: [X] }));
    setActiveScope(USER_A);

    state.chars = [
      { id: X, is_default: false, owner: FOREIGN },
      { id: Y, is_default: false, owner: USER_B },
    ];
    // The switch to B lands while the sweep waits on X's row.
    state.cloud.set(X, async () => {
      setActiveScope(USER_B);
      return null;
    });
    // Were the sweep to carry on in B, Y (not owned by A) would be deleted.
    state.cloud.set(Y, async () => ({ owner: USER_B, shared: false }));

    await reconcileLocalOwnershipOnSignIn(USER_A);

    // B: its file and its library are untouched.
    expect(await exists(paths.characterPath(Y))).toBe(true);
    expect((await loadConfig()).added_world_ids).toEqual([X]);
    // A: nothing was evicted before the switch, so A's list stands too.
    setActiveScope(USER_A);
    expect((await loadConfig()).added_world_ids).toEqual([X]);
    expect(await exists(paths.characterPath(X))).toBe(true);
  });
});
