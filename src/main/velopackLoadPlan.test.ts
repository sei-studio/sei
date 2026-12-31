/**
 * T870: which launches leave Velopack's native addon for after the window.
 * Every condition is flipped alone and must fall back to the early load.
 */
import { describe, expect, it } from 'vitest';
import { emptyRepairState, noteApplyLaunched, noteFailure } from './velopackRepairPolicy';
import { ADDON, EXE, healthyInstall, LOCAL, manifest, NSIS_EXE, ROOT, USER_DATA, WinTree } from './__fixtures__/velopackInstall';
import { repairStateQuiet, velopackLoadPlan, type LoadPlanFs, type LoadPlanInput } from './velopackLoadPlan';

const V = '0.7.6-beta.2';
const REPAIR = `${USER_DATA}\\velopack-repair.json`;

const base: LoadPlanInput = {
  execPath: EXE,
  argv: [EXE],
  env: { LOCALAPPDATA: LOCAL },
  appVersion: V,
  userData: USER_DATA,
  addonFile: ADDON,
};

function fsOf(t: WinTree): LoadPlanFs {
  const read = <T>(fn: () => T): T | 'missing' | null => {
    try {
      return fn();
    } catch (err) {
      return (err as { code?: string }).code === 'ENOENT' ? 'missing' : null;
    }
  };
  return {
    list: (d) => read(() => t.list(d)),
    text: (f) => read(() => t.read(f).text),
    size: (f) => {
      const n = read(() => t.read(f).text.length);
      return typeof n === 'number' ? n : null;
    },
  };
}

function plan(input: Partial<LoadPlanInput> = {}, change: (t: WinTree) => void = () => {}): string {
  const t = healthyInstall(V);
  change(t);
  const p = velopackLoadPlan({ ...base, ...input }, fsOf(t));
  return p.load === 'early' ? `early:${p.why}` : p.load;
}

describe('velopackLoadPlan: a healthy install with nothing to do', () => {
  it('defers and gives the same paths Velopack would', () => {
    const p = velopackLoadPlan(base, fsOf(healthyInstall(V)));
    expect(p).toEqual({
      load: 'deferred',
      paths: {
        root: ROOT,
        packagesDir: `${ROOT}\\packages`,
        updateExe: `${ROOT}\\Update.exe`,
        stageDir: `${ROOT}\\packages\\SeiStaged`,
        overlayDir: `${ROOT}\\packages\\SeiOverlay`,
      },
    });
  });

  it('defers on the ordinary variations', () => {
    // Setup's own package name, no stage folder yet, no repair state yet, a stable
    expect(plan({}, (t) => t.del(`${ROOT}\\packages\\Sei-${V}-beta-full.nupkg`).put(`${ROOT}\\packages\\Sei-${V}-full.nupkg`))).toBe('deferred');
    expect(plan({}, (t) => t.del(`${ROOT}\\packages\\SeiStaged\\last-result.txt`))).toBe('deferred');
    expect(plan({}, (t) => t.del(REPAIR))).toBe('deferred');
    // leftovers of the running or an older version, a login launch, a drive letter in another case
    expect(plan({}, (t) => t.put(`${ROOT}\\packages\\SeiStaged\\v${V}.ok`).put(`${ROOT}\\packages\\SeiStaged\\v0.7.5.sig`))).toBe('deferred');
    expect(plan({ argv: [EXE, '--login'] })).toBe('deferred');
    expect(plan({ env: { LOCALAPPDATA: LOCAL.replace('C:', 'c:') } })).toBe('deferred');
    const stable = new WinTree();
    for (const [, f] of healthyInstall('0.7.5').files) stable.put(f.name, f.text);
    stable.put(`${ROOT}\\current\\sq.version`, manifest('0.7.5', 'win'));
    stable.del(`${ROOT}\\packages\\Sei-0.7.5-beta-full.nupkg`).put(`${ROOT}\\packages\\Sei-0.7.5-full.nupkg`);
    expect(velopackLoadPlan({ ...base, appVersion: '0.7.5' }, fsOf(stable)).load).toBe('deferred');
  });
});

describe('velopackLoadPlan: each condition flipped alone loads early', () => {
  const sq = `${ROOT}\\current\\sq.version`;
  const own = `${ROOT}\\packages\\Sei-${V}-beta-full.nupkg`;
  const edit = (from: string, to: string) => (t: WinTree) => void t.put(sq, manifest(V).replace(from, to));
  const cases: Array<[string, string, Partial<LoadPlanInput>, ((t: WinTree) => void)?]> = [
    ...['--veloapp-install', '--veloapp-updated', '--veloapp-obsolete', '--veloapp-uninstall', '--VELOAPP-Uninstall', '--veloapp-new'].map(
      (a): [string, string, Partial<LoadPlanInput>] => [`hook ${a}`, 'hook_args', { argv: [EXE, a, V] }],
    ),
    ['a hook argument that is not the first', 'hook_args', { argv: [EXE, '--x', '--veloapp-updated', V] }],
    ['restarted by Update.exe', 'env_marker', { env: { ...base.env, VELOPACK_RESTART: 'true' } }],
    ['first run after Setup', 'env_marker', { env: { ...base.env, VELOPACK_FIRSTRUN: 'true' } }],
    ['a marker set to nothing (Velopack only asks if it is set)', 'env_marker', { env: { ...base.env, VELOPACK_RESTART: '' } }],
    ['Velopack debug', 'env_marker', { env: { ...base.env, VELOPACK_DEBUG: '1' } }],
    ['no LOCALAPPDATA', 'layout', { env: {} }],
    ['installed somewhere else', 'layout', { env: { LOCALAPPDATA: 'D:\\Local' } }],
    ['Current\\ in another case (Velopack matches \\current\\ exactly)', 'layout', { execPath: EXE.replace('current', 'Current') }],
    ['nested deeper than current\\', 'layout', { execPath: `${ROOT}\\current\\bin\\Sei.exe` }, (t) => t.put(`${ROOT}\\current\\bin\\Sei.exe`)],
    ['Update.exe next to Sei.exe', 'layout', {}, (t) => t.put(`${ROOT}\\current\\Update.exe`)],
    ['Update.exe gone', 'layout', {}, (t) => t.del(`${ROOT}\\Update.exe`)],
    ['a portable copy', 'layout', {}, (t) => t.put(`${ROOT}\\.portable`)],
    ['an MSI install', 'layout', {}, (t) => t.put(`${ROOT}\\.msi-installed`)],
    ['the exe folder unreadable', 'unreadable', {}, (t) => t.breakPath(`${ROOT}\\current`)],
    ['a listing without this exe', 'unreadable', {}, (t) => t.del(EXE)],
    ['sq.version gone', 'manifest', {}, (t) => t.del(sq)],
    ['sq.version unreadable', 'manifest', {}, (t) => t.breakPath(sq)],
    ['sq.version empty', 'manifest', {}, (t) => t.put(sq, '')],
    ['sq.version cut short', 'manifest', {}, (t) => t.put(sq, manifest(V).slice(0, -20))],
    ['another app id', 'manifest', {}, edit('<id>Sei</id>', '<id>Other</id>')],
    ['no id', 'manifest', {}, edit('<id>Sei</id>', '')],
    ['no mainExe', 'manifest', {}, edit('<mainExe>Sei.exe</mainExe>', '')],
    ['another mainExe', 'manifest', {}, edit('<mainExe>Sei.exe', '<mainExe>Other.exe')],
    ['no AppUserModelID', 'manifest', {}, edit('<shortcutAumid>com.sei.app</shortcutAumid>', '')],
    ['another AppUserModelID', 'manifest', {}, edit('com.sei.app', 'velopack.Sei')],
    ['the old spelling of the AppUserModelID', 'manifest', {}, edit('</metadata>', '<shortcutAmuid>x</shortcutAmuid></metadata>')],
    ['another version in sq.version', 'version', {}, edit(`<version>${V}`, '<version>0.7.6-beta.1')],
    ['another running version', 'version', { appVersion: '0.7.6' }],
    ['the root unreadable', 'unreadable', {}, (t) => t.breakPath(ROOT)],
    ['packages\\ unreadable', 'unreadable', {}, (t) => t.breakPath(`${ROOT}\\packages`)],
    ['no full package', 'packages', {}, (t) => t.del(own)],
    ['a pending newer package', 'packages', {}, (t) => t.put(`${ROOT}\\packages\\Sei-0.7.6-beta.3-beta-full.nupkg`)],
    ['an old package to delete', 'packages', {}, (t) => t.put(`${ROOT}\\packages\\Sei-0.7.5-full.nupkg`)],
    ['a full package in the root', 'packages', {}, (t) => t.put(`${ROOT}\\Sei-0.7.5-full.nupkg`)],
    ['the stage folder unreadable', 'unreadable', {}, (t) => t.breakPath(`${ROOT}\\packages\\SeiStaged`)],
    ['a staged newer version', 'staged', {}, (t) => t.put(`${ROOT}\\packages\\SeiStaged\\v0.7.6-beta.3.ok`)],
    ['a stage cut short', 'staged', {}, (t) => t.put(`${ROOT}\\packages\\SeiStaged\\v0.7.6\\Sei.exe`)],
    ['Update.exe applying (or dead mid-apply)', 'applying', {}, (t) => t.put(`${ROOT}\\packages\\SeiStaged\\applying.pid`, '4242')],
    ['repair state unreadable', 'unreadable', {}, (t) => t.breakPath(REPAIR)],
    ['repair state corrupt', 'repair_state', {}, (t) => t.put(REPAIR, '{"streak":')],
    ['an earlier later load that never ended', 'late_load_unfinished', {}, (t) => t.put(`${USER_DATA}\\velopack-late-load.json`, '{}')],
    ['its marker unreadable', 'late_load_unfinished', {}, (t) => t.breakPath(`${USER_DATA}\\velopack-late-load.json`)],
    ['the addon gone', 'addon_missing', {}, (t) => t.del(ADDON)],
    ['the addon empty', 'addon_missing', {}, (t) => t.put(ADDON, '')],
  ];
  it.each(cases)('%s -> %s', (_name, why, input, change) => {
    expect(plan(input, change)).toBe(`early:${why}`);
  });
});

describe('velopackLoadPlan: the self-repair', () => {
  const ctx = { launch: 'l1', version: V, now: 1 };
  it('loads early while it counts failures or has something unresolved', () => {
    const s = emptyRepairState();
    expect(repairStateQuiet(JSON.stringify(s))).toBe(true);
    expect(repairStateQuiet(JSON.stringify({ ...s, attempts: 2, epoch: 1, betaId: 'x', lastVersion: V }))).toBe(true);
    // a later load that failed is one of these: the next launch then loads early, as before T870
    expect(repairStateQuiet(JSON.stringify(noteFailure(s, 'not-installed', ctx).state))).toBe(false);
    expect(repairStateQuiet(JSON.stringify(noteApplyLaunched(s, V, '0.7.6', 1)))).toBe(false);
    expect(repairStateQuiet(JSON.stringify({ ...s, handoff: { from: V } }))).toBe(false);
    expect(repairStateQuiet(JSON.stringify({ ...s, ready: { file: 'x' } }))).toBe(false);
    for (const junk of ['', 'null', '[]', '1', '"x"']) expect(repairStateQuiet(junk)).toBe(false);
  });
});

describe('velopackLoadPlan: NSIS', () => {
  const nsis = (extra: Partial<LoadPlanInput> = {}, change: (t: WinTree) => void = () => {}): string => {
    const t = new WinTree().put(NSIS_EXE).put(`${LOCAL}\\Programs\\sei\\Uninstall Sei.exe`);
    change(t);
    const p = velopackLoadPlan({ ...base, execPath: NSIS_EXE, argv: [NSIS_EXE], ...extra }, fsOf(t));
    return p.load === 'early' ? `early:${p.why}` : p.load;
  };
  it('never needs the addon, from one folder listing', () => {
    const t = new WinTree().put(NSIS_EXE);
    expect(velopackLoadPlan({ ...base, execPath: NSIS_EXE, argv: [NSIS_EXE] }, fsOf(t))).toEqual({ load: 'not_velopack' });
    expect(t.reads).toHaveLength(1);
    // also with a Velopack copy installed beside it
    expect(nsis({}, (x) => healthyInstall(V).files.forEach((f) => x.put(f.name, f.text)))).toBe('not_velopack');
    expect(nsis({ execPath: 'D:\\Games\\Sei 测试\\Sei.exe' }, (x) => x.put('D:\\Games\\Sei 测试\\Sei.exe'))).toBe('not_velopack');
  });
  it('loads early on anything Velopack could still locate, and on a hook or a marker', () => {
    expect(nsis({}, (t) => t.put(`${LOCAL}\\Programs\\sei\\Update.exe`))).toBe('early:layout');
    expect(nsis({}, (t) => t.put(`${LOCAL}\\Programs\\sei\\sq.version`))).toBe('early:layout');
    expect(nsis({ execPath: 'D:\\current\\Sei\\Sei.exe' }, (t) => t.put('D:\\current\\Sei\\Sei.exe'))).toBe('early:layout');
    expect(nsis({}, (t) => t.breakPath(`${LOCAL}\\Programs\\sei`))).toBe('early:unreadable');
    expect(nsis({ argv: [NSIS_EXE, '--veloapp-uninstall', V] })).toBe('early:hook_args');
    expect(nsis({ env: { ...base.env, VELOPACK_RESTART: 'true' } })).toBe('early:env_marker');
  });
});
