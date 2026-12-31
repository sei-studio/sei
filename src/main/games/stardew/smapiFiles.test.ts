/**
 * T873 review: Sei or the PC may stop, or a file may be refused, at ANY step
 * of an install, an update or an undo. After each, one more setup has to end
 * with a whole SMAPI and the player's settings and mods. Every step is tried
 * here with a small package; scripts/stardew-ci/check.mjs does it on Windows
 * with the real SMAPI and a really terminated process.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, promises as fs, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { detectStardew, installStardew, type StardewInstallEnv } from './install';
import { programIsWhole, readSmapiPackage, safeZipPath, smapiUpdateBlockedBy } from './smapiFiles';

/** A program file with a real PE header, one section holding `text`, and a version resource. */
function program(text: string, version = [4, 5, 2]): Buffer {
  const info = Buffer.alloc(52);
  info.writeUInt32LE(0xfeef04bd, 0);
  info.writeUInt32LE(0x10000, 4);
  info.writeUInt32LE(((version[0] << 16) | version[1]) >>> 0, 8);
  info.writeUInt32LE((version[2] << 16) >>> 0, 12);
  const body = Buffer.concat([Buffer.from(text.padEnd(200, '.')), info]);
  const head = Buffer.alloc(0x200);
  head.write('MZ', 0);
  head.writeUInt32LE(0x80, 0x3c);
  head.write('PE', 0x80);
  head.writeUInt16LE(1, 0x86); // sections
  head.writeUInt16LE(0xf0, 0x94); // optional header size
  head.writeUInt16LE(0x20b, 0x98); // PE32+
  const section = 0x98 + 0xf0;
  head.writeUInt32LE(body.length, section + 8);
  head.writeUInt32LE(body.length, section + 16);
  head.writeUInt32LE(0x200, section + 20);
  return Buffer.concat([head, body]);
}

const NEW: Record<string, string | Buffer> = {
  'StardewModdingAPI.dll': program('new api', [4, 5, 2]),
  'StardewModdingAPI.exe': program('new launcher'),
  'StardewModdingAPI.runtimeconfig.json': '{ "new": 1 }',
  'smapi-internal/SMAPI.Toolkit.dll': program('new toolkit'),
  'smapi-internal/config.json': '{ "new": 1 }',
  'Mods/ConsoleCommands/manifest.json': '{ "UniqueID": "SMAPI.ConsoleCommands" }',
  'Mods/ConsoleCommands/ConsoleCommands.dll': program('new commands'),
};
const OLD: Record<string, string | Buffer> = {
  'StardewModdingAPI.dll': program('old api', [4, 4, 0]),
  'StardewModdingAPI.exe': program('old launcher'),
  'StardewModdingAPI.runtimeconfig.json': '{ "old": 1 }',
  'StardewModdingAPI.deps.json': 'old deps',
  'smapi-internal/SMAPI.Toolkit.dll': program('old toolkit'),
  'smapi-internal/config.json': '{ "old": 1 }',
  'smapi-internal/gone.dll': program('only in the old one'),
  'Mods/Tools/Commands/manifest.json': '{ "UniqueID": "SMAPI.ConsoleCommands" }',
  'Mods/Tools/Commands/ConsoleCommands.dll': program('old commands'),
  'smapi-internal/config.user.json': 'MY SETTINGS',
};
const PLAYER: Record<string, string | Buffer> = {
  'Stardew Valley.dll': program('game', [1, 6, 15]),
  'Stardew Valley.deps.json': 'game deps',
  'Mods/Mine/manifest.json': '{ "Dependencies": [{ "UniqueID": "SMAPI.ConsoleCommands" }], "UniqueID": "me.mine" }',
  'Mods/Mine/config.json': 'mine',
};

/** The folder a finished setup leaves, without Sei's own mod. */
function finished(old: boolean): Record<string, string> {
  const want: Record<string, string | Buffer> = { ...PLAYER, 'StardewModdingAPI.deps.json': 'game deps' };
  for (const [k, v] of Object.entries(NEW)) want[old ? k.replace('Mods/ConsoleCommands', 'Mods/Tools/Commands') : k] = v;
  if (old) want['smapi-internal/config.user.json'] = 'MY SETTINGS';
  return text(want);
}
const text = (files: Record<string, string | Buffer>): Record<string, string> => Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v as Buffer).toString('latin1')]));

let root: string;
let game: string;
let zip: Buffer;
let settle: () => number;
const unflushed = new Set<string>();

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'sei-smapi-'));
  game = path.join(root, 'game');
  settle = () => 0;
  const mod = path.join(root, 'pack', 'assets', 'stardew-mod', 'SeiCompanion');
  await fs.mkdir(mod, { recursive: true });
  await fs.writeFile(path.join(mod, 'SeiCompanion.dll'), 'dll');
  await fs.writeFile(path.join(mod, 'manifest.json'), '{ "Version": "0.1.0" }');
  const dat = new JSZip();
  for (const [k, v] of Object.entries(NEW)) dat.file(k, v);
  const outer = new JSZip();
  outer.file('SMAPI installer/internal/windows/install.dat', await dat.generateAsync({ type: 'nodebuffer' }));
  zip = await outer.generateAsync({ type: 'nodebuffer' });
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

const env = (): StardewInstallEnv => ({
  platform: 'win32',
  home: path.join(root, 'home'),
  readRegistry: async () => null,
  readCustomPath: async () => game,
  getPackRoot: async () => path.join(root, 'pack'),
  tmpDir: () => root,
  fetch: async () => new Response(new Uint8Array(zip)),
  smapiSources: () => [{ url: 'http://x/' }],
  smapiSha256: null,
  runInstaller: async () => {
    throw new Error('not on Windows');
  },
  now: () => Date.now(),
  smapiRetryWaitsMs: [],
  get postInstallSettleMs() {
    return settle();
  },
});

async function reset(old: boolean): Promise<void> {
  await fs.rm(game, { recursive: true, force: true });
  for (const [k, v] of Object.entries({ ...PLAYER, ...(old ? OLD : {}) })) {
    await fs.mkdir(path.dirname(path.join(game, k)), { recursive: true });
    await fs.writeFile(path.join(game, k), v);
  }
}
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of readdirSync(game, { recursive: true }) as string[]) {
    const key = rel.split(path.sep).join('/');
    if (!key.startsWith('Mods/SeiCompanion') && statSync(path.join(game, rel)).isFile()) out[key] = readFileSync(path.join(game, rel)).toString('latin1');
  }
  return out;
}

const OPS = ['writeFile', 'rename', 'rm', 'mkdir', 'unlink', 'rmdir'] as const;
type Verdict = 'stop' | Error | undefined;
/**
 * One setup with every change to the game folder passing `rule` first. 'stop'
 * = the process is gone at that step (a write gets half its bytes down).
 */
async function setup(rule: (op: string, rel: string) => Verdict = () => undefined): Promise<{ ready?: boolean; error?: string; stopped?: boolean }> {
  const real = Object.fromEntries(OPS.map((op) => [op, fs[op]])) as Record<string, (...a: unknown[]) => Promise<unknown>>;
  let gone = false;
  let stop: () => void;
  const stopped = new Promise<{ stopped: true }>((r) => (stop = () => r({ stopped: true })));
  const never = new Promise<never>(() => {});
  const patched = fs as unknown as Record<string, unknown>;
  for (const op of OPS) {
    patched[op] = (...a: unknown[]): Promise<unknown> => {
      if (gone) return never;
      const rel = path.relative(game, String(a[op === 'rename' ? 1 : 0])).split(path.sep).join('/');
      if (rel.startsWith('..') || rel.includes('SeiCompanion')) return real[op](...a);
      // Really flushing hundreds of setups takes minutes; that it is asked for is what counts.
      if (op === 'writeFile' && rel !== '.sei-write-test' && (a[2] as { flush?: boolean } | undefined)?.flush !== true) unflushed.add(rel);
      const run = (): Promise<unknown> => (op === 'writeFile' ? real[op](a[0], a[1]) : real[op](...a));
      const verdict = rule(op, rel);
      if (verdict instanceof Error) return Promise.reject(verdict);
      if (verdict !== 'stop') return run();
      gone = true;
      if (op === 'writeFile') writeFileSync(String(a[0]), Buffer.from(a[1] as Buffer).subarray(0, Buffer.from(a[1] as Buffer).length >> 1));
      stop();
      return never;
    };
  }
  try {
    return await Promise.race([
      installStardew({ env: env(), track: () => {} }).then((s) => ({ ready: s.ready }), (e: Error) => ({ error: e.message })),
      stopped,
    ]);
  } finally {
    Object.assign(fs, real);
  }
}
const refused = (code = 'EPERM'): Error => Object.assign(new Error(`${code}: test`), { code });

/** Stops (or refuses) every step after `trigger` in turn; each time one more setup must finish the job. */
async function everyStep(old: boolean, verdict: Verdict, trigger?: (op: string, rel: string) => Verdict, before?: () => Promise<void>): Promise<number> {
  for (let step = 0; ; step++) {
    await reset(old);
    await before?.();
    let armed = !trigger;
    let n = 0;
    let hit = '';
    await setup((op, rel) => {
      if (!armed) {
        const v = trigger!(op, rel);
        armed = v !== undefined;
        return v;
      }
      if (n++ !== step) return undefined;
      hit = `step ${step}, ${op} ${rel}`;
      return verdict;
    });
    if (!hit) return step;
    // Whatever counts as installed right now is one whole SMAPI, not a mix.
    const now = snapshot();
    if ((await detectStardew(env())).smapiInstalled) {
      const have = now['smapi-internal/SMAPI.Toolkit.dll'];
      expect(now['StardewModdingAPI.exe'].includes('new'), hit).toBe(have.includes('new'));
      expect(now['smapi-internal/config.user.json'], hit).toBe(old ? 'MY SETTINGS' : undefined);
    }
    expect(await setup(), hit).toEqual({ ready: true });
    expect(snapshot(), hit).toEqual(finished(old));
  }
}

// Hundreds of setups; slow machines need more than the default 5 s per test.
describe('a setup that stops half way (T873)', { timeout: 120_000 }, () => {
  const fullDisk = (op: string, rel: string): Verdict => (op === 'writeFile' && rel === 'smapi-internal/config.json' ? refused('ENOSPC') : undefined);
  const heldMod = (op: string, rel: string): Verdict => (op === 'rename' && rel === 'Mods/Tools/.sei-old-Commands' ? refused() : undefined);

  it.each([
    ['an install', false, undefined],
    ['an update', true, undefined],
    ['the undo of an install', false, fullDisk],
    ['the undo of an update', true, fullDisk],
    ['the undo while clearing', true, heldMod],
  ] as const)('stopped at every step of %s', async (_name, old, trigger) => {
    expect(await everyStep(old, 'stop', trigger)).toBeGreaterThan(5);
  });

  it.each([
    ['the undo of an update', fullDisk],
    ['the undo while clearing', heldMod],
  ] as const)('refused at every step of %s', async (_name, trigger) => {
    expect(await everyStep(true, refused(), trigger)).toBeGreaterThan(5);
  });

  it('stopped in the undo and again in the next recovery', async () => {
    let both = 0;
    for (let first = 0; first < 60; first++) {
      await reset(true);
      let armed = false;
      let n = 0;
      const r = await setup((op, rel) => (armed ? (n++ === first ? 'stop' : undefined) : ((armed = !!fullDisk(op, rel)), fullDisk(op, rel))));
      if (!r.stopped) break;
      // A different step of the recovery each time.
      let m = 0;
      both += (await setup(() => (m++ === first % 9 ? 'stop' : undefined))).stopped ? 1 : 0;
      expect(await setup(), `stopped at ${first}`).toEqual({ ready: true });
      expect(snapshot(), `stopped at ${first}`).toEqual(finished(true));
    }
    expect(both).toBeGreaterThan(5);
  });

  it('asks for every file to be on the disk before the launcher gets its name', async () => {
    unflushed.clear();
    await reset(true);
    expect(await setup()).toEqual({ ready: true });
    expect([...unflushed]).toEqual([]);
  });

  it('an undo that works leaves the folder exactly as it was, and a full disk is named', async () => {
    await reset(true);
    const before = snapshot();
    expect((await setup(fullDisk)).error).toMatch(/^STARDEW_DISK_FULL/);
    expect(snapshot()).toEqual(before);
  });

  it('tries a held file again before giving up on putting it back', async () => {
    await reset(true);
    const before = snapshot();
    const waits = env();
    let failed = false;
    let refusals = 2;
    const e = Object.create(waits, { smapiRetryWaitsMs: { value: [1, 1, 1] } }) as StardewInstallEnv;
    const realRename = fs.rename;
    const realWrite = fs.writeFile;
    fs.writeFile = (async (p: string, ...rest: [Buffer]) => {
      if (String(p).endsWith(path.join('smapi-internal', 'config.json'))) {
        failed = true;
        throw refused('ENOSPC');
      }
      return realWrite(p, ...rest);
    }) as typeof fs.writeFile;
    fs.rename = async (from, to) => {
      if (failed && String(to) === path.join(game, 'smapi-internal') && refusals-- > 0) throw refused('EBUSY');
      return realRename(from, to);
    };
    try {
      await expect(installStardew({ env: e, track: () => {} })).rejects.toThrow(/^STARDEW_DISK_FULL/);
    } finally {
      Object.assign(fs, { rename: realRename, writeFile: realWrite });
    }
    expect(refusals).toBeLessThan(0);
    expect(snapshot()).toEqual(before);
  });

  it('keeps settings changed after a stop, even when the old copies are used', async () => {
    await reset(true);
    let copies = 0;
    // Stopped at the first clean-up step: the new SMAPI is in place, all old copies too.
    await setup((op, rel) => (op === 'rm' && rel.includes('.sei-old-') && existsSync(path.join(game, rel)) && copies++ === 0 ? 'stop' : undefined));
    expect(existsSync(path.join(game, '.sei-old-smapi-internal'))).toBe(true);
    writeFileSync(path.join(game, 'smapi-internal', 'config.user.json'), 'NEWER');
    // An antivirus takes the launcher later, so the old copies go back first.
    await fs.rm(path.join(game, 'StardewModdingAPI.exe'));
    expect((await detectStardew(env())).smapiRemoved).toBe(false);
    expect(await setup()).toEqual({ ready: true });
    expect(snapshot()).toEqual({ ...finished(true), 'smapi-internal/config.user.json': 'NEWER' });
  });

  it('what a clean-up could not delete never goes back over a good SMAPI', async () => {
    await reset(true);
    // The update works, but one old file is held: part of the old folder stays.
    await setup((op, rel) => {
      if (op !== 'rm' || rel !== '.sei-old-smapi-internal' || !existsSync(path.join(game, rel))) return undefined;
      rmSync(path.join(game, rel, 'SMAPI.Toolkit.dll'), { force: true });
      return refused();
    });
    expect(existsSync(path.join(game, '.sei-old-smapi-internal'))).toBe(true);
    expect(existsSync(path.join(game, '.sei-old-StardewModdingAPI.exe'))).toBe(false);
    // An antivirus takes the launcher, and takes it again in the next setup.
    const exe = path.join(game, 'StardewModdingAPI.exe');
    const mine = readFileSync(exe);
    await fs.rm(exe);
    expect((await setup((op, rel) => (op === 'rename' && rel === 'StardewModdingAPI.exe' ? refused() : undefined))).error).toBeTruthy();
    // The player allows it: with the launcher back, all of it is the new SMAPI.
    writeFileSync(exe, mine);
    expect(await detectStardew(env())).toMatchObject({ smapiInstalled: true });
    expect(snapshot()).toMatchObject(finished(true));
    expect(await setup()).toEqual({ ready: true });
    expect(snapshot()).toEqual(finished(true));
  });

  it('stopped or refused anywhere with the launcher already gone, the settings stay', async () => {
    const noLauncher = (): Promise<void> => fs.rm(path.join(game, 'StardewModdingAPI.exe'));
    expect(await everyStep(true, 'stop', undefined, noLauncher)).toBeGreaterThan(10);
    expect(await everyStep(true, refused(), undefined, noLauncher)).toBeGreaterThan(10);
  });

  it('does not take locked settings for no settings', async () => {
    await reset(true);
    const before = snapshot();
    const real = fs.readFile;
    fs.readFile = (async (p: string, ...rest: []) => (String(p).endsWith('config.user.json') ? Promise.reject(refused('EBUSY')) : real(p, ...rest))) as typeof fs.readFile;
    const r = await setup().finally(() => (fs.readFile = real));
    expect(r.error).toMatch(/^SMAPI_PERMISSION_DENIED/);
    expect(snapshot()).toEqual(before);
  });

  it.each([
    ['StardewModdingAPI.exe', 0],
    ['StardewModdingAPI.exe', 100],
    ['StardewModdingAPI.exe', 600],
    ['StardewModdingAPI.dll', 0],
    ['StardewModdingAPI.dll', 600],
  ])('repairs %s cut short at %i bytes', async (file, size) => {
    await reset(false);
    await setup();
    await fs.writeFile(path.join(game, file), (NEW[file] as Buffer).subarray(0, size));
    expect(await detectStardew(env())).toMatchObject({ smapiInstalled: false, ready: false });
    expect(await setup()).toEqual({ ready: true });
    expect(snapshot()).toEqual(finished(false));
  });
});

describe('programIsWhole', () => {
  it('turns away only what is plainly cut short', async () => {
    const f = path.join(root, 'x.dll');
    const at = async (b: Buffer | string): Promise<boolean> => (await fs.writeFile(f, b), programIsWhole(f));
    expect(await programIsWhole(f)).toBe(false);
    const whole = program('x');
    expect(await at(whole)).toBe(true);
    expect(await at(Buffer.concat([whole, Buffer.alloc(10)]))).toBe(true);
    for (const n of [1, 63, 0x90, 0x150, 0x200, whole.length - 1]) expect(await at(whole.subarray(0, n)), String(n)).toBe(n === 1);
    expect(await at(Buffer.alloc(5000))).toBe(false);
    // Nothing we can judge: as before, being there is enough.
    expect(await at('some other launcher')).toBe(true);
  });
});

describe('safeZipPath', () => {
  it.each(['../x', 'a/../../x', '/abs', 'C:/x', '..\\x', 'a//b', './x'])('refuses %s', (name) => {
    expect(safeZipPath({ name: 'x', unsafeOriginalName: name })).toBeNull();
    expect(safeZipPath({ name })).toBeNull();
  });
  it('refuses links, takes normal files and folders', () => {
    expect(safeZipPath({ name: 'x', unixPermissions: 0o120777 })).toBeNull();
    expect(safeZipPath({ name: 'a\\b.dll', unixPermissions: 0o100644 })).toBe('a/b.dll');
    expect(safeZipPath({ name: 'a/b/', unixPermissions: 0o40755 })).toBe('a/b');
  });
  it.each(['../evil.txt', '/abs.txt', 'C:/x.dll', 'a/../../evil.txt', '..\\evil.txt'])('the whole package is refused for %s', async (name) => {
    const dat = new JSZip();
    for (const [k, v] of Object.entries(NEW)) dat.file(k, v);
    dat.file(name, 'x', { createFolders: false });
    const outer = new JSZip();
    outer.file('i/internal/windows/install.dat', await dat.generateAsync({ type: 'nodebuffer' }));
    await expect(readSmapiPackage(await outer.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow(/unsafe file name/);
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('smapiUpdateBlockedBy (macOS / Linux)', () => {
  it('finds the one thing the installer could not delete, and changes nothing', async () => {
    await reset(true);
    const before = snapshot();
    expect(await smapiUpdateBlockedBy(game)).toBeNull();
    const deep = path.join(game, 'smapi-internal', 'i18n');
    for (const dir of [deep, path.join(game, 'Mods', 'Tools', 'Commands'), path.join(game, 'Mods', 'Tools'), path.join(game, 'Mods'), game]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.chmod(dir, 0o555);
      expect(await smapiUpdateBlockedBy(game)).toBe(dir);
      await fs.chmod(dir, 0o755);
    }
    // A read-only file of the player's own is no obstacle, and neither is a closed folder it leaves alone.
    await fs.chmod(path.join(game, 'StardewModdingAPI.dll'), 0o444);
    await fs.chmod(path.join(game, 'Mods', 'Mine'), 0o555);
    expect(await smapiUpdateBlockedBy(game)).toBeNull();
    await fs.chmod(path.join(game, 'Mods', 'Mine'), 0o755);
    expect(snapshot()).toEqual(before);
  });
});
