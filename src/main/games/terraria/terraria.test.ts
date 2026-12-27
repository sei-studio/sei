import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  anyLink,
  compareVersions,
  detectTerraria,
  installTerrariaMod,
  parseEnabledMods,
  parseLink,
  paths,
  readTmodHeader,
  removeTerrariaMod,
  steamAppsInLibraries,
  tmlSaveDir,
  type TerrariaInstallEnv,
} from './install';
import { hostSaveEnv, linkExists } from './savePath';
import { stateFromHellos, createTerrariaWatcher } from './watcher';
import { terrariaAppearanceFrom } from './appearance';
import { launchTerraria, TML_STEAM_URL } from './launch';
import { createTerrariaGameModule, effectiveTerrariaName } from './index';
import { createTerrariaStatsReporter, flattenTerrariaStats } from './sessionStats';
import { FAIL_CLASSES, REFLEX_KINDS, ALERT_KINDS } from '../../../bot/adapter/terraria/stats.js';
import { botUsernameFor } from '../../../bot/adapter/terraria/runtime.js';
import { createFakeTerrariaMod } from '../../../../scripts/fake-terraria-mod.mjs';
import type { SetupStepInput } from '../../../shared/setupTelemetry';
import { terrariaFound, type TerrariaHello } from '../../../shared/terrariaIpc';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const VDF = (apps: number[]) =>
  `"libraryfolders" { "0" { "path" "/games" "apps" { ${apps.map((a) => `"${a}" "1"`).join(' ')} } } }`;

const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c().catch(() => undefined);
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function env(opts: { apps?: number[] | null } = {}): Promise<TerrariaInstallEnv> {
  const home = await mkdtemp(path.join(tmpdir(), 'sei-trr-'));
  dirs.push(home);
  if (opts.apps !== null) {
    const steam = path.join(home, '.steam', 'steam', 'steamapps');
    await mkdir(steam, { recursive: true });
    await writeFile(path.join(steam, 'libraryfolders.vdf'), VDF(opts.apps ?? [105600, 1281930]));
  }
  return { platform: 'linux', home, xdgDataHome: path.join(home, 'xdg'), getPackRoot: async () => REPO };
}

describe('terraria install helpers', () => {
  it('finds the save folder per OS', () => {
    expect(tmlSaveDir({ platform: 'win32', home: 'C:\\Users\\you' })).toBe('C:\\Users\\you\\Documents\\My Games\\Terraria\\tModLoader');
    expect(tmlSaveDir({ platform: 'darwin', home: '/Users/you' })).toBe('/Users/you/Library/Application Support/Terraria/tModLoader');
    expect(tmlSaveDir({ platform: 'linux', home: '/home/you', xdgDataHome: null })).toBe('/home/you/.local/share/Terraria/tModLoader');
  });

  it('reads Steam libraries, versions, enabled.json and link.json', () => {
    expect([...steamAppsInLibraries(VDF([1281930]), [105600, 1281930])]).toEqual([1281930]);
    expect(steamAppsInLibraries('garbage {', [105600]).size).toBe(0);
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1')).toBe(0);
    expect(parseEnabledMods('["CalamityMod"]')).toEqual(['CalamityMod']);
    expect(parseEnabledMods('\uFEFF["CalamityMod"]\r\n')).toEqual(['CalamityMod']);
    // tModLoader reads no file, an empty one and "null" as no mods; so does Sei.
    for (const none of [null, '', ' \n', 'null', '[]']) expect(parseEnabledMods(none)).toEqual([]);
    for (const bad of ['not json', '["Calam', '{"a":1}', '["CalamityMod", 3]']) expect(parseEnabledMods(bad)).toBeNull();
    expect(parseLink('{"port":27460,"token":"0123456789abcdef0123"}')).toEqual({ port: 27460, token: '0123456789abcdef0123' });
    expect(parseLink('{"port":27460,"token":"short"}')).toBeNull();
  });

  it('asks Windows for the Documents folder, which OneDrive moves (261227)', async () => {
    const moved = async (): Promise<string> => 'C:\\Users\\you\\OneDrive\\Documents';
    expect(tmlSaveDir(await hostSaveEnv('win32', moved))).toBe('C:\\Users\\you\\OneDrive\\Documents\\My Games\\Terraria\\tModLoader');
    // Windows did not answer: the usual place.
    const e = await hostSaveEnv('win32', async () => { throw new Error('no'); });
    expect(tmlSaveDir({ ...e, home: 'C:\\Users\\you' })).toBe('C:\\Users\\you\\Documents\\My Games\\Terraria\\tModLoader');
    // tModLoader does not use Documents on the other two, and asking a Mac for it is a privacy prompt.
    let asked = 0;
    for (const os of ['darwin', 'linux'] as const) {
      expect((await hostSaveEnv(os, async () => { asked++; return '/elsewhere'; })).documents).toBeUndefined();
    }
    expect(asked).toBe(0);
  });

  it('reads the checked-in .tmod header', async () => {
    const buf = await readFile(path.join(REPO, 'assets', 'terraria-mod', 'SeiCompanion.tmod'));
    const h = readTmodHeader(buf);
    expect(h?.name).toBe('SeiCompanion');
    expect(h?.version).toMatch(/^\d+\.\d+/);
    expect(readTmodHeader(Buffer.from('nope'))).toBeNull();
  });

  it('installs the mod, enables it, writes a link and keeps the token on reinstall', async () => {
    const e = await env();
    const before = await detectTerraria(e);
    expect(before).toMatchObject({ terrariaInstalled: true, tmlInstalled: true, saveDirFound: false, modInstalled: false, linked: false });
    const saveDir = tmlSaveDir(e);
    await mkdir(paths.mods(saveDir), { recursive: true });
    await writeFile(paths.enabled(saveDir), '["CalamityMod"]');
    const r = await installTerrariaMod(e);
    expect(r.upgraded).toBe(true);
    const after = await detectTerraria(e);
    expect(after).toMatchObject({ modInstalled: true, modEnabled: true, linked: true, modVersion: r.to });
    expect(JSON.parse(await readFile(paths.enabled(saveDir), 'utf8'))).toEqual(['CalamityMod', 'SeiCompanion']);
    const again = await installTerrariaMod(e);
    expect(again.upgraded).toBe(false);
    expect(again.link.token).toBe(r.link.token);
  });

  it("replaces a build with the same version and other bytes, and keeps a newer one (261227)", async () => {
    const e = await env();
    await installTerrariaMod(e);
    const file = paths.tmod(tmlSaveDir(e));
    const good = await readFile(file);
    const v = readTmodHeader(good)!.version;
    const other = Buffer.from(good);
    other[other.length - 1] ^= 0xff;
    await writeFile(file, other);
    expect(await installTerrariaMod(e)).toMatchObject({ upgraded: true, from: v, to: v });
    expect((await readFile(file)).equals(good)).toBe(true);
    // Same length version string, higher: from a newer Sei. Not downgraded.
    const newer = Buffer.from(good);
    const at = newer.indexOf(Buffer.from(v, 'latin1'));
    newer.write(`9${v.slice(1)}`, at, 'latin1');
    await writeFile(file, newer);
    expect(await installTerrariaMod(e)).toMatchObject({ upgraded: false, to: `9${v.slice(1)}` });
    expect((await readFile(file)).equals(newer)).toBe(true);
    // A cut-off file has no version to read and is replaced.
    await writeFile(file, good.subarray(0, 100));
    expect((await installTerrariaMod(e)).upgraded).toBe(true);
  });

  it("leaves a mod list it cannot read alone and copies nothing (261227)", async () => {
    const e = await env();
    const saveDir = tmlSaveDir(e);
    await mkdir(paths.mods(saveDir), { recursive: true });
    await writeFile(paths.enabled(saveDir), '["CalamityMod", "Magic');
    await expect(installTerrariaMod(e)).rejects.toThrow(/enabled\.json.*Manage Mods/);
    expect(await readFile(paths.enabled(saveDir), 'utf8')).toBe('["CalamityMod", "Magic');
    expect(await readdir(paths.mods(saveDir))).toEqual(['enabled.json']);
  });

  it('keeps the list from before its change beside it, and no temp file (261227)', async () => {
    const e = await env();
    const saveDir = tmlSaveDir(e);
    await mkdir(paths.mods(saveDir), { recursive: true });
    const theirs = '[\r\n  "CalamityMod",\r\n  "MagicStorage"\r\n]';
    await writeFile(paths.enabled(saveDir), theirs);
    await installTerrariaMod(e);
    expect(await readFile(paths.enabledBackup(saveDir), 'utf8')).toBe(theirs);
    await installTerrariaMod(e); // nothing to change: the backup is still the player's own
    expect(await readFile(paths.enabledBackup(saveDir), 'utf8')).toBe(theirs);
    expect((await readdir(paths.mods(saveDir))).sort()).toEqual(['SeiCompanion.tmod', 'enabled.json', 'enabled.json.sei-backup']);
  });

  it('takes all three files out again and leaves the other mods (261227)', async () => {
    const e = await env();
    const saveDir = tmlSaveDir(e);
    await mkdir(paths.mods(saveDir), { recursive: true });
    await writeFile(paths.enabled(saveDir), '["CalamityMod"]');
    await writeFile(path.join(paths.mods(saveDir), 'CalamityMod.tmod'), 'x');
    await installTerrariaMod(e);
    await removeTerrariaMod(e);
    expect(await detectTerraria(e)).toMatchObject({ modInstalled: false, modEnabled: false, linked: false });
    expect(JSON.parse(await readFile(paths.enabled(saveDir), 'utf8'))).toEqual(['CalamityMod']);
    expect((await readdir(paths.mods(saveDir))).sort()).toEqual(['CalamityMod.tmod', 'enabled.json', 'enabled.json.sei-backup']);
    expect(await readdir(saveDir)).toEqual(['Mods']);
    await removeTerrariaMod(e); // again: nothing to do, no error
    // A damaged list is left as it is; the mod still goes.
    await installTerrariaMod(e);
    await writeFile(paths.enabled(saveDir), '["Calam');
    await removeTerrariaMod(e);
    expect(await readFile(paths.enabled(saveDir), 'utf8')).toBe('["Calam');
    expect((await detectTerraria(e)).modInstalled).toBe(false);
  });

  it('says when Steam has no tModLoader, and when it cannot tell', async () => {
    expect((await detectTerraria(await env({ apps: [105600] }))).tmlInstalled).toBe(false);
    expect((await detectTerraria(await env({ apps: null }))).tmlInstalled).toBeNull();
  });
});

describe('terraria outside Steam (261227)', () => {
  const closed: typeof fetch = () => Promise.reject(new Error('closed'));
  /** What tModLoader leaves behind once it has run. */
  const ran = async (dir: string, at = 1000): Promise<string> => {
    await mkdir(path.join(dir, 'Worlds'), { recursive: true });
    await writeFile(path.join(dir, 'config.json'), '{}');
    await utimes(path.join(dir, 'config.json'), at, at);
    return dir;
  };
  const module = (e: TerrariaInstallEnv, opened: string[], events: SetupStepInput[] = []) =>
    createTerrariaGameModule({ env: e, fetch: closed, openExternal: async (u) => void opened.push(u), track: (i) => void events.push(i), packStateRoot: async () => null });

  for (const [what, apps] of [['Steam without Terraria', []], ['Steam with Terraria only', [105600]], ['no Steam', null]] as const) {
    it(`takes a copy that has run here (${what}): adds the mod and never opens Steam`, async () => {
      const e = await env({ apps: apps ? [...apps] : null });
      await ran(tmlSaveDir(e));
      const opened: string[] = [];
      const events: SetupStepInput[] = [];
      const m = module(e, opened, events);
      const s = await m.getSetupState();
      expect(s).toMatchObject({ saveDirFound: true, steamLaunch: false });
      expect(terrariaFound(s)).toBe(true);
      expect(await m.runInstall()).toMatchObject({ ok: true, state: { modInstalled: true, modEnabled: true, linked: true } });
      expect(await m.runLaunch()).toMatchObject({ ok: true });
      expect(opened).toEqual([]);
      expect(events.find((x) => x.step === 'find_game')).toMatchObject({ outcome: 'ok', store: 'manual' });
    });
  }

  it('still says no when Steam has none and tModLoader never ran, also after Sei wrote its own files', async () => {
    const e = await env({ apps: [105600] });
    const m = module(e, []);
    expect(await m.runInstall()).toMatchObject({ ok: false, reason: 'no_tml', message: expect.stringMatching(/start it once/) });
    await installTerrariaMod(e);
    const s = await detectTerraria(e);
    expect(s).toMatchObject({ modInstalled: true, saveDirFound: false });
    expect(terrariaFound(s)).toBe(false);
  });

  it('still tries Steam when Steam is there but its library file cannot be read', async () => {
    const e = await env({ apps: null });
    await mkdir(path.join(e.home, '.local', 'share', 'Steam'), { recursive: true });
    await ran(tmlSaveDir(e));
    expect(await detectTerraria(e)).toMatchObject({ tmlInstalled: null, steamLaunch: true });
  });

  it('starts the Steam copy through Steam as before', async () => {
    const e = await env();
    await ran(tmlSaveDir(e));
    const opened: string[] = [];
    expect(await module(e, opened).runLaunch()).toMatchObject({ ok: true, state: { steamLaunch: true } });
    expect(opened).toEqual([TML_STEAM_URL]);
  });

  it('brings an older mod up to date for a copy the player starts, and says when there is something to update', async () => {
    const e = await env({ apps: null });
    const dir = await ran(tmlSaveDir(e));
    await installTerrariaMod(e);
    const good = await readFile(paths.tmod(dir));
    const v = readTmodHeader(good)!.version;
    const old = Buffer.from(good);
    old.write(`0.0${v.slice(3)}`, old.indexOf(Buffer.from(v, 'latin1')), 'latin1');
    await writeFile(paths.tmod(dir), old);
    expect(await detectTerraria(e, { packVersion: v })).toMatchObject({ modOutdated: true });
    expect(await launchTerraria({ env: e, openExternal: async () => { throw new Error('Steam'); }, fetch: closed })).toEqual({ launched: false, startItYourself: true });
    expect(await detectTerraria(e, { packVersion: v })).toMatchObject({ modOutdated: false, modVersion: v });
  });

  it('uses the preview folder when that is the one in use, with one token for both', async () => {
    const e = await env();
    const stable = await ran(tmlSaveDir(e), 1000);
    await installTerrariaMod(e);
    const token = parseLink(await readFile(paths.link(stable), 'utf8'))!.token;
    const preview = await ran(path.join(path.dirname(stable), 'tModLoader-preview'), 2000);
    expect(await detectTerraria(e)).toMatchObject({ saveDir: preview, modInstalled: false, linked: false });
    // The stable one can still be running: its link is found all the same.
    expect((await anyLink(e))?.token).toBe(token);
    await installTerrariaMod(e);
    expect(parseLink(await readFile(paths.link(preview), 'utf8'))!.token).toBe(token);
    expect(await detectTerraria(e)).toMatchObject({ saveDir: preview, modInstalled: true, linked: true });
    await removeTerrariaMod(e);
    expect(await anyLink(e)).toBeNull();
    for (const d of [stable, preview]) expect(await readdir(paths.mods(d))).not.toContain('SeiCompanion.tmod');
  });

  it("finds Flatpak Steam's folder, before and after the first run", async () => {
    const e = await env({ apps: null });
    const box = path.join(e.home, '.var', 'app', 'com.valvesoftware.Steam', 'data');
    await mkdir(path.join(box, 'Steam', 'steamapps'), { recursive: true });
    await writeFile(path.join(box, 'Steam', 'steamapps', 'libraryfolders.vdf'), VDF([105600, 1281930]));
    const dir = path.join(box, 'Terraria', 'tModLoader');
    expect(await detectTerraria(e)).toMatchObject({ saveDir: dir, tmlInstalled: true, steamLaunch: true, saveDirFound: false });
    await ran(dir);
    await installTerrariaMod(e);
    expect(await detectTerraria(e)).toMatchObject({ saveDir: dir, modInstalled: true, saveDirFound: true });
    expect(await linkExists(e)).toBe(true);
    // Both kinds of Steam: the folder tModLoader used last.
    const own = await ran(tmlSaveDir(e), 5000);
    expect((await detectTerraria(e)).saveDir).toBe(own);
  });
});

describe('terraria watcher', () => {
  const hello = (over: Partial<TerrariaHello> & { world?: Partial<TerrariaHello['world']> } = {}): TerrariaHello =>
    ({
      mod: 'SeiCompanion',
      version: '0.1.0',
      protocol: 1,
      game: 'terraria',
      port: 27460,
      role: 'single',
      ...over,
      world: { loaded: true, name: 'SeiSpike', uniqueId: 'u1', players: ['Ouen'], ...(over.world ?? {}) },
    }) as TerrariaHello;

  it('ranks a hosted server over its own client and reads the menu and foreign servers', () => {
    const s = stateFromHellos([hello({ role: 'client', port: 27460 }), hello({ role: 'server', port: 27461 })], 5);
    expect(s).toMatchObject({ kind: 'open', port: 27461, role: 'server', worldName: 'SeiSpike' });
    expect(stateFromHellos([hello({ world: { loaded: false } as TerrariaHello['world'] })], 5)).toEqual({ kind: 'no_world', port: 27460 });
    expect(stateFromHellos([hello({ role: 'client' })], 5)).toEqual({ kind: 'joined_other', port: 27460 });
    expect(stateFromHellos([hello({ protocol: 9 })], 5)).toEqual({ kind: 'closed' });
    expect(stateFromHellos([], 5)).toEqual({ kind: 'closed' });
  });

  it('polls a live mod, tolerates one missed poll, then reports closed', async () => {
    const mod = createFakeTerrariaMod({ obsHz: 0 });
    const port = await mod.ready;
    let up = true;
    const realFetch: typeof fetch = (i, o) => fetch(i, o);
    const w = createTerrariaWatcher({ getPort: async () => port, fetch: (i, o) => (up ? realFetch(i, o) : Promise.reject(new Error('down'))), helloTimeoutMs: 500 });
    expect((await w.checkNow()).kind).toBe('open');
    up = false;
    expect((await w.checkNow()).kind).toBe('open');
    expect((await w.checkNow()).kind).toBe('closed');
    await mod.close();
    const none = createTerrariaWatcher({ getPort: async () => null });
    expect((await none.checkNow()).kind).toBe('not_installed');
  });
});

describe('terraria appearance', () => {
  it('maps the stored farmer look to player colours', () => {
    const out = terrariaAppearanceFrom({ skin: 3, hairColor: '#AABBCC', eyeColor: 'blue', pantsColor: '#112233' } as never);
    expect(out).toEqual({ skinColor: '#f2cdb0', hairColor: '#aabbcc', pantsColor: '#112233' });
  });
});

describe('terraria launch', () => {
  it('installs then opens Steam, and never starts a second copy', async () => {
    const e = await env();
    const opened: string[] = [];
    const r = await launchTerraria({ env: e, openExternal: async (u) => void opened.push(u), fetch: () => Promise.reject(new Error('closed')) });
    expect(r).toEqual({ launched: true });
    expect(opened).toEqual([TML_STEAM_URL]);
    expect((await detectTerraria(e)).modInstalled).toBe(true);
    const r2 = await launchTerraria({ env: e, openExternal: async (u) => void opened.push(u), fetch: async () => new Response(JSON.stringify({ mod: 'SeiCompanion', version: '0.1.0', protocol: 1, game: 'terraria', port: 27460, role: 'single', world: { loaded: false } })) });
    expect(r2).toEqual({ launched: false, alreadyRunning: true });
    expect(opened).toHaveLength(1);
  });
});

describe('terraria launch and the player\'s own choices (261227)', () => {
  const closed: typeof fetch = () => Promise.reject(new Error('closed'));

  it('does not switch a mod back on that the player switched off, or bring back one they deleted', async () => {
    const e = await env();
    const saveDir = tmlSaveDir(e);
    const opened: string[] = [];
    const go = () => launchTerraria({ env: e, openExternal: async (u) => void opened.push(u), fetch: closed });
    await installTerrariaMod(e);
    await writeFile(paths.enabled(saveDir), '["CalamityMod"]');
    expect(await go()).toEqual({ launched: false, modOff: true });
    expect(await readFile(paths.enabled(saveDir), 'utf8')).toBe('["CalamityMod"]');
    await writeFile(paths.enabled(saveDir), '["CalamityMod","SeiCompanion"]');
    await rm(paths.tmod(saveDir));
    expect(await go()).toEqual({ launched: false, modOff: true });
    expect((await detectTerraria(e)).modInstalled).toBe(false);
    expect(opened).toEqual([]);
    // Asked for with the button, it is on again and starts.
    await installTerrariaMod(e);
    expect(await go()).toEqual({ launched: true });
  });

  it('starts with the mod that is in when the update fails, and says so; with none in it does not start', async () => {
    const e = await env();
    await installTerrariaMod(e);
    const events: SetupStepInput[] = [];
    const opened: string[] = [];
    const broken = { ...e, getPackRoot: async () => path.join(e.home, 'no-pack') };
    const m = createTerrariaGameModule({ env: broken, fetch: closed, openExternal: async (u) => void opened.push(u), track: (i) => void events.push(i), packStateRoot: async () => null });
    expect(await m.runLaunch()).toMatchObject({ ok: true, modNotUpdated: true });
    expect(events.map((x) => `${x.step}:${x.outcome}`)).toEqual(expect.arrayContaining(['mod_copy:fail', 'launch:ok']));
    expect(await m.runRemove()).toMatchObject({ ok: true, state: { modInstalled: false, modEnabled: false, linked: false } });
    expect(await m.runLaunch()).toMatchObject({ ok: false, reason: 'failed' });
    expect(opened).toHaveLength(1);
  });

  it('does not take the mod out from under a running game', async () => {
    const e = await env();
    await installTerrariaMod(e);
    const up: typeof fetch = async () => new Response(JSON.stringify({ mod: 'SeiCompanion', version: '0.1.0', protocol: 1, game: 'terraria', port: 27460, role: 'single', world: { loaded: false } }));
    const m = createTerrariaGameModule({ env: e, fetch: up, openExternal: async () => {}, track: () => {}, packStateRoot: async () => null });
    expect(await m.runRemove()).toMatchObject({ ok: false, reason: 'running' });
    expect((await detectTerraria(e)).modInstalled).toBe(true);
  });
});

describe('terraria watcher at app start (261227)', () => {
  it('polls only where the mod was set up, and from the moment it is', async () => {
    const e = await env();
    let probes = 0;
    const seen: string[] = [];
    const m = createTerrariaGameModule({
      env: e, intervalMs: 20, openExternal: async () => {}, track: () => {}, packStateRoot: async () => null,
      fetch: () => { probes++; return Promise.reject(new Error('closed')); },
    });
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    m.watcher.start({ onUpdate: (s) => void seen.push(s.kind) });
    closers.push(async () => m.watcher.stop());
    await wait(150);
    expect([probes, seen]).toEqual([0, []]); // not even a state is pushed
    await m.runInstall();
    await wait(150);
    expect(probes).toBeGreaterThan(5);
    await m.runRemove();
    expect(seen.at(-1)).toBe('not_installed');
    await wait(60);
    const after = probes;
    await wait(150);
    expect(probes).toBe(after);
  });
});

describe('terraria game module', () => {
  it('names the companion like the bot does', () => {
    for (const c of [{ name: 'Sui' }, { name: '  [Lyra]  <x> ' }, { name: '', username: '' }, { name: 'A very long companion name here' }, { name: 'X', username: ' Marv ' }]) {
      expect(effectiveTerrariaName(c as never)).toBe(botUsernameFor(c));
    }
  });

  it('goes from not installed to open, and hands the bot a join target with the token', async () => {
    const e = await env();
    const events: SetupStepInput[] = [];
    const opened: string[] = [];
    // Only the fake mod's port answers, so a real tModLoader on this machine
    // (the default link port) cannot leak into the test.
    let fakePort = -1;
    const onlyFake: typeof fetch = (input, init) =>
      String(input).includes(`:${fakePort}/`) ? fetch(input, init) : Promise.reject(new Error('refused'));
    const mod = createTerrariaGameModule({
      env: e,
      fetch: onlyFake,
      openExternal: async (u) => void opened.push(u),
      track: (i) => void events.push(i),
      logger: { info: () => {}, warn: () => {} },
      packStateRoot: async () => REPO,
      appearanceFor: async () => ({ appearance: { skin: 0, hairColor: '#ffffff', eyeColor: '#000000', pantsColor: '#333333' } as never, source: 'stored' }),
    });
    expect((await mod.watcher.checkNow()).kind).toBe('not_installed');
    expect(mod.getJoinTarget({} as never)).toBeNull();
    const ins = await mod.runInstall();
    expect(ins.ok).toBe(true);
    expect(ins.ok && ins.state).toMatchObject({ modInstalled: true, modEnabled: true, linked: true, packVersion: expect.any(String) });

    const link = parseLink(await readFile(paths.link(tmlSaveDir(e)), 'utf8'))!;
    const fake = createFakeTerrariaMod({ obsHz: 0, token: link.token });
    const port = await fake.ready;
    fakePort = port;
    closers.push(() => fake.close());
    await writeFile(paths.link(tmlSaveDir(e)), JSON.stringify({ port, token: link.token }));
    expect((await mod.watcher.checkNow()).kind).toBe('open');
    expect(mod.getJoinTarget({} as never)).toEqual({ port, token: link.token, label: 'SeiSpike', uniqueId: 'd8967c12-0000-4121-bda2-207c9a551c95', owner: 'Ouen' });
    expect(await mod.prepareJoin!({ characterId: 'c1', character: {} as never })).toEqual({
      characterId: 'c1',
      appearance: { skinColor: '#f5c8a8', hairColor: '#ffffff', eyeColor: '#000000', pantsColor: '#333333' },
    });
    const launched = await mod.runLaunch();
    expect(launched.ok).toBe(true);
    expect(opened).toEqual([]); // already running: not started twice
    expect(events.map((x) => `${x.step}:${x.outcome}`)).toEqual(expect.arrayContaining(['find_game:ok', 'mod_copy:start', 'mod_copy:ok', 'launch:ok', 'world_seen:ok']));
    for (const ev of events) expect(JSON.stringify(ev)).not.toContain(e.home);
  });

  it('refuses install and launch without tModLoader', async () => {
    const mod = createTerrariaGameModule({ env: await env({ apps: [105600] }), openExternal: async () => {}, track: () => {}, packStateRoot: async () => null });
    const r = await mod.runLaunch();
    expect(r).toMatchObject({ ok: false, reason: 'no_tml' });
    expect((await mod.runInstall()).ok).toBe(false);
  });

  it('skips the default look', async () => {
    const mod = createTerrariaGameModule({ env: await env(), openExternal: async () => {}, appearanceFor: async () => ({ appearance: {} as never, source: 'default' }) });
    expect(await mod.prepareJoin!({ characterId: 'c1', character: {} as never })).toEqual({ characterId: 'c1' });
  });
});

describe('terraria session stats', () => {
  it('flattens a snapshot into flat trr_* props with closed enums', () => {
    const props = flattenTerrariaStats({
      verbs: { goTo: { n: 3, ok: 2, fail: { no_path: 1 } }, craft: { n: 2, ok: 0, fail: { missing_materials: 2, made_up: 5 } } },
      reflex: { fight: 2, bogus: 9 },
      alerts: { boss_spawn: 1, nope: 3 },
      pausedMs: 61_000,
      pauses: 2,
    });
    expect(props).toMatchObject({ paused_ms: 61_000, pauses: 2, trr_verbs_n: 5, trr_verbs_ok: 2, trr_v_goto_n: 3, trr_v_goto_ok: 2, trr_fail_no_path: 1, trr_fail_missing_materials: 2, trr_reflex_fight: 2, trr_alert_boss_spawn: 1 });
    expect(props.trr_fail_made_up).toBeUndefined();
    expect(props.trr_reflex_bogus).toBeUndefined();
    expect(props.trr_alert_nope).toBeUndefined();
    for (const c of FAIL_CLASSES) expect(props[`trr_fail_${c}`]).toBeTypeOf('number');
    for (const k of REFLEX_KINDS) expect(props[`trr_reflex_${k}`]).toBeTypeOf('number');
    for (const k of ALERT_KINDS) expect(props[`trr_alert_${k}`]).toBeTypeOf('number');
    for (const k of Object.keys(props)) expect(k).toMatch(/^[a-z0-9_]+$/);
  });

  it('keeps the newest valid message per character and forgets it on take', () => {
    const rep = createTerrariaStatsReporter();
    rep.note('c1', { type: 'terraria-stats', stats: { verbs: { say: { n: 1, ok: 1, fail: {} } }, reflex: {}, alerts: {} } });
    rep.note('c1', { type: 'terraria-stats', stats: 'garbage' });
    expect(rep.take('c1').trr_v_say_n).toBe(1);
    expect(rep.take('c1')).toEqual({});
  });
});
