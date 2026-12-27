import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execOut = { stdout: '' };
vi.mock('node:child_process', () => ({
  execFile: (_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => cb(null, execOut.stdout, ''),
}));

const { LAUNCHER_IDS, LOOKBACK_MS, launcherFor, launcherSeen, noteProcessNames, resetLauncherSeen, worldWaitCauseProps } =
  await import('./launcherSeen');
const { setLanDiagnosis } = await import('./lanSources');
const { winJavaPids } = await import('./listeningPorts');

const T = 1_000_000;

beforeEach(() => {
  resetLauncherSeen();
  setLanDiagnosis(null);
});
afterEach(() => vi.useRealTimers());

describe('launcherFor', () => {
  it('names the launchers it lists, in any case', () => {
    const cases: Record<string, string> = {
      'MinecraftLauncher.exe': 'official',
      'Minecraft.exe': 'official',
      'CurseForge.exe': 'curseforge',
      'Lunar Client.exe': 'lunar',
      'prismlauncher.exe': 'prism',
      'MultiMC.exe': 'multimc',
      'Modrinth App.exe': 'modrinth',
      'ATLauncher.exe': 'atlauncher',
      'Dawn.exe': 'dawn',
      'Feather Launcher.exe': 'dawn',
      'Badlion Client.exe': 'badlion',
      'GDLauncher.exe': 'gdlauncher',
      'FTB Electron App.exe': 'ftb',
      'TechnicLauncher.exe': 'technic',
      'LabyMod Launcher.exe': 'labymod',
      'TLauncher.exe': 'tlauncher',
      'SKlauncher-3.2.exe': 'sklauncher',
    };
    for (const [name, id] of Object.entries(cases)) expect(launcherFor(name), name).toBe(id);
    expect(new Set(Object.values(cases))).toEqual(new Set(LAUNCHER_IDS));
  });

  it('does not take Bedrock, Java, or an unrelated process for one', () => {
    for (const name of ['Minecraft.Windows.exe', 'javaw.exe', 'chrome.exe', 'Dawnbreaker.exe', 'EpicGamesLauncher.exe', '']) {
      expect(launcherFor(name), name).toBeNull();
    }
  });
});

describe('launcherSeen', () => {
  it('is null without a reading, none / unrecognised / the ids with one', () => {
    expect(launcherSeen(T)).toBeNull();
    noteProcessNames([], T + 1); // tasklist printed nothing: not a reading
    expect(launcherSeen(T)).toBeNull();
    noteProcessNames(['explorer.exe', 'Sei.exe'], T + 2);
    expect(launcherSeen(T)).toBe('none');
    noteProcessNames(['explorer.exe', 'SomeNewLauncher.exe', 'javaw.exe'], T + 3);
    expect(launcherSeen(T)).toBe('unrecognised');
    noteProcessNames(['prismlauncher.exe', 'javaw.exe', 'CurseForge.exe'], T + 4);
    expect(launcherSeen(T)).toBe('curseforge,prism');
    // A launcher that closed once the game was up still counts for this wait,
    // not for one that began later.
    noteProcessNames(['javaw.exe'], T + 5);
    expect(launcherSeen(T)).toBe('curseforge,prism');
    expect(launcherSeen(T + 5)).toBe('unrecognised');
    expect(launcherSeen(T + 6)).toBeNull();
  });

  it('never returns a raw process name', () => {
    noteProcessNames(['C:\\Users\\someone\\SecretLauncher.exe', 'java.exe'], T);
    expect(launcherSeen(T)).toBe('unrecognised');
  });
});

describe('worldWaitCauseProps', () => {
  const wait = { game: 'minecraft', worldOpened: false, waitMs: 60_000 };

  it('carries the launcher and the watcher reason for a wait with no world', () => {
    noteProcessNames(['Dawn.exe'], T - 50_000);
    setLanDiagnosis({ discovery: 'no_java', brokenStateSeen: false });
    expect(worldWaitCauseProps(wait, T)).toEqual({ launcher_seen: 'dawn', discovery: 'no_java' });
    expect(worldWaitCauseProps({ ...wait, worldOpened: true }, T)).toEqual({ launcher_seen: 'dawn' });
    expect(worldWaitCauseProps({ ...wait, game: 'stardew' }, T)).toEqual({});
  });

  it('leaves out what it does not know, and an old reading', () => {
    expect(worldWaitCauseProps(wait, T)).toEqual({});
    noteProcessNames(['Dawn.exe'], T - wait.waitMs - LOOKBACK_MS - 1);
    expect(worldWaitCauseProps(wait, T)).toEqual({});
  });
});

it('is fed by the process list the LAN watcher already reads', async () => {
  execOut.stdout = '"Lunar Client.exe","11","Console","1","90,000 K"\r\n"javaw.exe","42","Console","1","1,204,556 K"\r\n';
  expect(await winJavaPids()).toEqual([42]);
  expect(launcherSeen(Date.now() - 5_000)).toBe('lunar');
});
