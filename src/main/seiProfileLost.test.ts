/**
 * T821: a player finished the setup, pressed Start Minecraft and got "No Sei
 * profile found". Real files in a temp folder, the real scan, the real setup
 * writer and the real Start; only the launcher process list and the open are
 * faked. How the official launcher itself treats its file is an assumption
 * here (see launcherProcess.ts): `launcherSavesItsOwnList` plays that part.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let userData = '';
vi.mock('electron', () => ({ app: { isPackaged: false }, shell: { openPath: vi.fn(async () => '') } }));
vi.mock('./paths', () => ({
  paths: { userData: () => userData, wizardStatePath: () => path.join(userData, 'wizard-state.json') },
}));
vi.mock('./wizardStateStore', () => ({
  loadWizardState: async () => ({ version: 1, hasRunOnce: false, enabledInstallIds: [], lastRunAt: null, lastSkinServerPort: null }),
}));

import * as mcSetup from '../shared/mcSetup';
import { writeSeiLauncherProfile } from './fabricInstaller';
import { resetLauncherProcessState, tasklistLauncherPids } from './launcherProcess';
import { scanMcInstalls } from './mcInstallScan';
import { startMinecraft } from './mcLauncher';

const SUPPORTED = ['1.21.1', '1.21.4', '26.1'];
const MINE = {
  name: 'Mine',
  type: 'custom',
  lastVersionId: '1.21.4',
  lastUsed: '2026-12-01T00:00:00.000Z',
  javaArgs: '-Xmx4G',
  futureField: { nested: [1, 2, 3] },
};
const STD = 'launcher_profiles.json';
const STORE = 'launcher_profiles_microsoft_store.json';

let home: string;
let mcDir: string;
let opened: string[];

const file = (name: string): string => path.join(mcDir, name);
const readRaw = (name: string): Promise<string> => fs.readFile(file(name), 'utf8');
const readDoc = async (name = STD): Promise<Record<string, any>> => JSON.parse(await readRaw(name));
const writeDoc = (doc: unknown, name = STD): Promise<void> => fs.writeFile(file(name), JSON.stringify(doc, null, 2));
const gameDir = (v: string): string => path.join(mcDir, 'sei', v);

/** What the setup leaves on disk for a version, minus the launcher entry. */
async function seiFiles(v: string, loader = '0.19.5'): Promise<string> {
  await fs.mkdir(path.join(gameDir(v), 'mods'), { recursive: true });
  await fs.writeFile(path.join(gameDir(v), 'mods', 'CustomSkinLoader_Fabric-14.28.jar'), 'jar');
  const id = `fabric-loader-${loader}-${v}`;
  await fs.mkdir(path.join(mcDir, 'versions', id), { recursive: true });
  await fs.writeFile(path.join(mcDir, 'versions', id, `${id}.json`), JSON.stringify({ id, inheritsFrom: v }));
  return id;
}

/** The setup, launcher entry included, with these launcher processes running. */
async function setUp(v: string, pids: number[] = []): Promise<void> {
  const versionId = await seiFiles(v);
  await writeSeiLauncherProfile({
    mcDir, mcVersion: v, versionId, profileName: `Sei ${v}`, gameDir: gameDir(v), launcherPids: async () => pids,
  });
}

const start = (mcVersion?: string, pids: number[] = []) =>
  startMinecraft(mcVersion ? { mcVersion } : {}, {
    env: {
      platform: 'darwin',
      home,
      env: {},
      exists: async (p) => p === '/Applications/Minecraft.app',
      mtimeMs: async () => null,
    },
    mcDir,
    supported: SUPPORTED,
    launcherPids: async () => pids,
    open: async (c) => {
      opened.push(c.target);
    },
  });

/** What the scan offers to start: the button's own rule. */
async function offered(): Promise<string | null> {
  const installs = await scanMcInstalls({ homedirOverride: home, platformOverride: 'linux' });
  return mcSetup.startableMcVersion(installs, SUPPORTED);
}

beforeEach(async () => {
  resetLauncherProcessState();
  opened = [];
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'sei-lost-'));
  userData = path.join(home, 'userData');
  mcDir = path.join(home, '.minecraft');
  await fs.mkdir(mcDir);
  await writeDoc({ profiles: { mine: MINE }, settings: { keepLauncherOpen: true }, version: 3 });
});

afterEach(async () => {
  await fs.chmod(file(STD), 0o644).catch(() => {});
  await fs.rm(home, { recursive: true, force: true });
});

describe('only the launcher entry is gone', () => {
  it('Start writes it again, opens the launcher and leaves every other profile as it was', async () => {
    const before = await readDoc();
    await setUp('26.1');
    expect(await offered()).toBe('26.1');
    await writeDoc(before); // the launcher saves its older list

    const res = await start('26.1');
    expect(res).toMatchObject({
      ok: true, profileName: 'Sei 26.1', mcVersion: '26.1', alreadyOpen: false,
      missing: ['profile_entry'], restored: true, launcherAtSetup: false,
    });
    expect(opened).toEqual(['/Applications/Minecraft.app']);
    const after = await readDoc();
    expect(after.profiles['sei-26.1']).toMatchObject({
      name: 'Sei 26.1', lastVersionId: 'fabric-loader-0.19.5-26.1', gameDir: gameDir('26.1'),
    });
    delete after.profiles['sei-26.1'];
    expect(after).toEqual(before);
    expect((await fs.readdir(mcDir)).filter((n) => n.includes('.tmp.'))).toEqual([]);
  });

  it('uses the newest Fabric build that is really there', async () => {
    await seiFiles('26.1', '0.19.5');
    await seiFiles('26.1', '0.19.10');
    await fs.mkdir(path.join(mcDir, 'versions', 'fabric-loader-0.20.0-26.1')); // no version file
    expect(await start('26.1')).toMatchObject({ ok: true });
    expect((await readDoc()).profiles['sei-26.1'].lastVersionId).toBe('fabric-loader-0.19.10-26.1');
  });

  it('the whole file is gone: written the way the setup does', async () => {
    await seiFiles('26.1');
    await fs.unlink(file(STD));
    expect(await start('26.1')).toMatchObject({ ok: true, missing: ['profile_file'], restored: true });
    expect(Object.keys((await readDoc()).profiles)).toEqual(['sei-26.1']);
  });

  it('a file the launcher is halfway through writing is read again', async () => {
    await setUp('26.1');
    const full = await readRaw(STD);
    await fs.writeFile(file(STD), full.slice(0, 40));
    setTimeout(() => void fs.writeFile(file(STD), full), 50);
    const res = await start('26.1');
    expect(res).toMatchObject({ ok: true });
    expect(res.missing).toBeUndefined();
  });
});

describe('the launcher was open during the setup', () => {
  const launcherSavesItsOwnList = async (list: Record<string, any>) => writeDoc(list);

  it('asks to close it, and works on the press after that even when closing dropped the entry', async () => {
    const list = await readDoc();
    await setUp('26.1', [100]);
    // Entry still in the file, but this launcher does not list it.
    expect(await start('26.1', [100])).toMatchObject({ ok: false, reason: 'launcher_open', profileName: 'Sei 26.1', launcherAtSetup: true });
    expect(opened).toEqual([]);

    await launcherSavesItsOwnList(list);
    expect(await start('26.1')).toMatchObject({ ok: true, restored: true, alreadyOpen: false });
    expect(opened).toHaveLength(1);
  });

  it('the entry was dropped and the launcher is still open: written, but the player is asked to close it', async () => {
    const list = await readDoc();
    await setUp('26.1', [100]);
    await launcherSavesItsOwnList(list);
    const res = await start('26.1', [100]);
    expect(res).toMatchObject({ ok: false, reason: 'launcher_open', missing: ['profile_entry'], restored: true });
    expect((await readDoc()).profiles['sei-26.1']).toBeTruthy();
    expect((await readDoc()).profiles.mine).toEqual(MINE);
  });

  it('asks once per launcher: the next press goes on even if it still runs', async () => {
    await setUp('26.1', [100]);
    await start('26.1', [100]);
    expect(await start('26.1', [100])).toMatchObject({ ok: true, alreadyOpen: true, profileName: 'Sei 26.1' });
    expect(opened).toEqual(['/Applications/Minecraft.app']);
  });

  it('a launcher started after the setup is not asked to close', async () => {
    await setUp('26.1', [100]);
    expect(await start('26.1', [200])).toMatchObject({ ok: true, alreadyOpen: true });
  });

  it('setting up again with the entry in place does not ask either', async () => {
    await setUp('26.1');
    await setUp('26.1', [200]); // 200 read the entry when it started
    expect(await start('26.1', [200])).toMatchObject({ ok: true, alreadyOpen: true });
  });

  it('reads the process ids out of tasklist', () => {
    expect(
      tasklistLauncherPids('"explorer.exe","1","Console","1","10 K"\r\n"MinecraftLauncher.exe","22","Console","1","9 K"\r\n"Minecraft.exe","33","Console","1","9 K"\r\n"Minecraft.Windows.exe","44","Console","1","9 K"'),
    ).toEqual([22, 33]);
  });
});

describe('more is gone than the entry: nothing is written, and the event says what', () => {
  const untouched = async (v: string | undefined, missing: string[]): Promise<void> => {
    const raw = await readRaw(STD);
    expect(await start(v)).toMatchObject({ ok: false, reason: 'no_profile', missing });
    expect(await readRaw(STD)).toBe(raw);
    expect(opened).toEqual([]);
  };

  it('the skin mod (antivirus)', async () => {
    await setUp('26.1');
    await fs.unlink(path.join(gameDir('26.1'), 'mods', 'CustomSkinLoader_Fabric-14.28.jar'));
    await untouched('26.1', ['skin_mod']);
  });

  it('the entry and the skin mod', async () => {
    await seiFiles('26.1');
    await fs.unlink(path.join(gameDir('26.1'), 'mods', 'CustomSkinLoader_Fabric-14.28.jar'));
    await untouched('26.1', ['profile_entry', 'skin_mod']);
  });

  it('the Fabric version folder', async () => {
    const id = await seiFiles('26.1');
    await fs.rm(path.join(mcDir, 'versions', id), { recursive: true });
    await untouched('26.1', ['profile_entry', 'version_folder']);
  });

  it('everything', async () => untouched(undefined, ['profile_entry', 'version_folder', 'game_folder']));

  it('no .minecraft at all', async () => {
    expect(await startMinecraft({}, { mcDir: null })).toEqual({ ok: false, reason: 'no_profile', missing: ['mc_folder'] });
  });
});

describe('a profile the player deleted or changed', () => {
  it('deleted: neither the scan nor another version\'s Start brings it back', async () => {
    await setUp('1.21.4');
    await setUp('26.1');
    const doc = await readDoc();
    delete doc.profiles['sei-26.1'];
    await writeDoc(doc);
    expect(await offered()).toBe('1.21.4'); // so the button now starts 1.21.4
    expect(await start('1.21.4')).toMatchObject({ ok: true, mcVersion: '1.21.4' });
    expect(Object.keys((await readDoc()).profiles)).toEqual(['mine', 'sei-1.21.4']);
  });

  it('deleted with its folder: stays gone', async () => {
    await setUp('26.1');
    await writeDoc({ profiles: { mine: MINE } });
    await fs.rm(path.join(mcDir, 'sei'), { recursive: true });
    expect(await offered()).toBeNull();
    expect(await start('26.1')).toMatchObject({ ok: false, reason: 'no_profile' });
    expect(Object.keys((await readDoc()).profiles)).toEqual(['mine']);
  });

  it('changed to another version by the player: left alone', async () => {
    await setUp('26.1');
    const doc = await readDoc();
    doc.profiles['sei-26.1'].lastVersionId = 'latest-release';
    await writeDoc(doc);
    const raw = await readRaw(STD);
    expect(await start('26.1')).toMatchObject({ ok: false, reason: 'no_profile', missing: ['profile_edited'] });
    expect(await readRaw(STD)).toBe(raw);
  });
});

describe('unusual profile files', () => {
  it.each([
    ['not JSON', '{ "profiles": { "mine": '],
    ['empty', ''],
    ['a JSON array', '[]'],
    ['profiles as a list', '{"profiles":[{"name":"Mine"}],"version":3}'],
  ])('%s: byte for byte the same after Start', async (_name, text) => {
    await seiFiles('26.1');
    await fs.writeFile(file(STD), text);
    expect(await start('26.1')).toMatchObject({ ok: false, reason: 'no_profile', missing: ['profile_file_unreadable'] });
    expect(await readRaw(STD)).toBe(text);
  });

  it('broken entries, unknown fields, a BOM and non-Latin names survive', async () => {
    await seiFiles('26.1');
    const doc = { profiles: { a: null, b: 'x', мой: { name: '私の「世界」', gameDir: 'D:\\Игры' }, mine: MINE }, clientToken: 'keep', selectedUser: { account: 'k' } };
    await fs.writeFile(file(STD), `\uFEFF${JSON.stringify(doc)}`);
    expect(await start('26.1')).toMatchObject({ ok: true });
    const after = await readDoc();
    delete after.profiles['sei-26.1'];
    expect(after).toEqual(doc);
  });

  it('read-only: not replaced, not rewritten', async () => {
    await seiFiles('26.1');
    const raw = await readRaw(STD);
    await fs.chmod(file(STD), 0o444);
    expect(await start('26.1')).toMatchObject({ ok: false, reason: 'no_profile', missing: ['profile_entry', 'profile_file_read_only'], restored: false });
    expect(await readRaw(STD)).toBe(raw);
    expect((await fs.stat(file(STD))).mode & 0o777).toBe(0o444);
  });

  it('read-only with the entry in it: the launcher still opens and the file keeps its flag', async () => {
    await setUp('26.1');
    const raw = await readRaw(STD);
    await fs.chmod(file(STD), 0o444);
    expect(await start('26.1')).toMatchObject({ ok: true });
    expect(await readRaw(STD)).toBe(raw);
    expect((await fs.stat(file(STD))).mode & 0o777).toBe(0o444);
  });
});

describe('several versions, launchers and folders', () => {
  it('the version just set up was dropped next to an older one: starts the one that was asked for', async () => {
    await setUp('1.21.4');
    const list = await readDoc();
    await setUp('26.1');
    await writeDoc(list);
    expect(await start('26.1')).toMatchObject({ ok: true, mcVersion: '26.1', restored: true });
    expect((await readDoc()).profiles['sei-1.21.4']).toEqual(list.profiles['sei-1.21.4']);
  });

  it('the older version was dropped next to a newer one', async () => {
    await setUp('26.1');
    const list = await readDoc();
    await setUp('1.21.4');
    await writeDoc(list);
    expect(await start('1.21.4')).toMatchObject({ ok: true, mcVersion: '1.21.4', restored: true });
  });

  it('a version that was never set up falls back to the one that is', async () => {
    await setUp('1.21.4');
    expect(await start('26.1')).toMatchObject({ ok: true, mcVersion: '1.21.4', restored: false });
    expect(Object.keys((await readDoc()).profiles)).toEqual(['mine', 'sei-1.21.4']);
  });

  it('the Store launcher dropped it and the standalone file still has it', async () => {
    const store = { profiles: { other: { name: 'Store one', lastVersionId: 'latest-release' } }, version: 3 };
    await writeDoc(store, STORE);
    await setUp('26.1');
    await writeDoc(store, STORE);
    expect(await start('26.1')).toMatchObject({ ok: true, missing: ['profile_entry_one_file'], restored: true });
    const after = await readDoc(STORE);
    expect(after.profiles['sei-26.1']).toMatchObject({ name: 'Sei 26.1' });
    expect(after.profiles.other).toEqual(store.profiles.other);
  });

  it('one file is broken: the other gets the entry, the broken one stays as it is', async () => {
    await seiFiles('26.1');
    await fs.writeFile(file(STORE), '{ broken');
    expect(await start('26.1')).toMatchObject({ ok: true, missing: ['profile_file_unreadable', 'profile_entry'], restored: true });
    expect(await readRaw(STORE)).toBe('{ broken');
  });

  it('the player\'s own Fabric profile with the skin mod is started as before, nothing is added', async () => {
    const own = path.join(home, 'own');
    await fs.mkdir(path.join(own, 'mods'), { recursive: true });
    await fs.writeFile(path.join(own, 'mods', 'CustomSkinLoader_Fabric-14.28.jar'), 'jar');
    await writeDoc({ profiles: { own: { name: 'Own', lastVersionId: 'fabric-loader-0.19.5-26.1', gameDir: own } } });
    expect(await start('26.1')).toMatchObject({ ok: true, profileName: 'Own' });
    expect(Object.keys((await readDoc()).profiles)).toEqual(['own']);
  });

  it('a CurseForge pack with the skin mod is ready but never offers Start', async () => {
    const pack = path.join(home, 'curseforge', 'minecraft', 'Instances', 'Pack');
    await fs.mkdir(path.join(pack, 'mods'), { recursive: true });
    await fs.writeFile(path.join(pack, 'mods', 'CustomSkinLoader_Fabric-14.28.jar'), 'jar');
    await fs.writeFile(path.join(pack, 'minecraftinstance.json'), JSON.stringify({ gameVersion: '1.21.1', baseModLoader: { name: 'fabric-loader-0.16.5-1.21.1' } }));
    vi.stubEnv('APPDATA', home);
    try {
      const scan = () => scanMcInstalls({ homedirOverride: home, platformOverride: 'win32' });
      const only = await scan();
      expect(only.map((i) => i.kind)).toEqual(['vanilla', 'curseforge']);
      expect(mcSetup.anyMcInstallReady(only, SUPPORTED)).not.toBeNull(); // Launch stays available
      expect(mcSetup.startableMcVersion(only, SUPPORTED)).toBeNull();
      await setUp('1.21.4');
      expect(mcSetup.startableMcVersion(await scan(), SUPPORTED)).toBe('1.21.4');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('no readable launcher file: "ready" by the old whole-folder rule, but no Start', async () => {
    await seiFiles('26.1');
    await fs.mkdir(path.join(mcDir, 'mods'));
    await fs.writeFile(path.join(mcDir, 'mods', 'CustomSkinLoader_Fabric-14.28.jar'), 'jar');
    await fs.writeFile(file(STD), '{ broken');
    const installs = await scanMcInstalls({ homedirOverride: home, platformOverride: 'linux' });
    expect(mcSetup.anyMcInstallReady(installs, SUPPORTED)).toBe('26.1');
    expect(await offered()).toBeNull();
  });
});
