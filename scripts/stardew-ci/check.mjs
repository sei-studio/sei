/**
 * The Stardew Valley setup on a real Windows machine (T873), run by
 * .github/workflows/stardew-install-windows.yml. Loads the app's own
 * installStardew() in plain Node, points it at stand-in game folders (no
 * game files) and downloads the real pinned SMAPI. Until this existed the
 * setup could fail for every Windows player with all tests green.
 *
 *   node scripts/stardew-ci/check.mjs            every case
 *   node scripts/stardew-ci/check.mjs <text>     cases whose name contains <text>
 *
 * The parity cases run SMAPI's OWN installer in a real console window and
 * compare the game folders byte for byte, so a SMAPI_VERSION bump that
 * changes what the installer does fails here.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeAssembly, loadInstallCode, makeGame, REPO, tree } from './lib.mjs';

/** An SMAPI too old for Sei's helper, for the update cases. */
const OLD = {
  version: '4.4.0',
  url: 'https://github.com/Pathoschild/SMAPI/releases/download/4.4.0/SMAPI-4.4.0-installer.zip',
  sha256: 'dba6d7e4e3d1ce5821f4d7902f931d80793ac46bae4c8aadd39fec8da204573a',
};

if (process.platform !== 'win32') throw new Error('Windows only');
const app = await loadInstallCode();
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sei-stardew-'));
const only = process.argv[2] ?? '';
const results = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => fs.access(p).then(() => true, () => false);

/* ── The two SMAPI zips ──────────────────────────────────────────────── */

const base = app.defaultEnv();
/** The pinned zip, through the app's own sources and checksum. */
const pinned = await app.downloadSmapiInstaller(base, () => {});
assert.equal(app.sha256(pinned), base.smapiSha256);
const pinnedFile = path.join(root, 'pinned.zip');
await fs.writeFile(pinnedFile, pinned);
const oldFile = process.env.SMAPI_OLD_ZIP || path.join(root, 'old.zip');
if (!(await exists(oldFile))) {
  await fs.mkdir(path.dirname(oldFile), { recursive: true });
  await fs.writeFile(oldFile, Buffer.from(await (await fetch(OLD.url)).arrayBuffer()));
}
const oldZip = await fs.readFile(oldFile);
assert.equal(app.sha256(oldZip), OLD.sha256);
console.log(`SMAPI pinned zip ${pinned.length} bytes, SMAPI ${OLD.version} zip ${oldZip.length} bytes, both match their checksum`);

/* ── Running the app's setup ─────────────────────────────────────────── */

function envFor(gamePath, over = {}) {
  return {
    ...base,
    readRegistry: async () => null,
    readCustomPath: async () => gamePath,
    home: root,
    tmpDir: () => path.join(root, 'tmp'),
    getPackRoot: async () => REPO,
    fetch: async () => new Response(pinned, { headers: { 'content-length': String(pinned.length) } }),
    ...over,
  };
}

/** installStardew() on `gamePath`: the state, or the error the player's copy is picked from; plus what is recorded. */
async function setup(gamePath, over) {
  const track = [];
  const stages = [];
  const opts = { env: envFor(gamePath, over), track: (i) => track.push(i), onProgress: (e) => stages.push(e.stage) };
  try {
    return { state: await app.installStardew(opts), track, stages };
  } catch (err) {
    const last = track.at(-1);
    return { error: err.message, code: /^[A-Z_]+/.exec(err.message)?.[0], reason: last?.reason, step: last?.step, track, stages };
  }
}

function assertReady(r, gamePath) {
  assert.equal(r.error, undefined);
  assert.equal(r.state.gamePath, gamePath);
  assert.equal(r.state.smapiVersion, '4.5.2');
  assert.equal(r.state.ready, true);
  assert.deepEqual(r.track.filter((t) => t.outcome === 'fail'), []);
}

async function assertNoLeftovers(gamePath) {
  assert.deepEqual([...(await tree(gamePath)).keys()].filter((k) => k.includes('.sei-')), []);
}

/** SMAPI's own installer, in a console window of its own (the only way it runs on Windows). */
async function officialInstall(zip, gamePath) {
  const dir = path.join(root, `official-${app.sha256(zip).slice(0, 6)}`);
  const exe = (await exists(dir)) ? path.join(dir, (await fs.readdir(dir))[0], 'internal', 'windows', 'SMAPI.Installer.exe') : await app.extractSmapiInstaller(zip, dir, 'win32');
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', '$p = Start-Process -FilePath $env:T_EXE -ArgumentList $env:T_ARGS -PassThru; if (-not $p.WaitForExit(90000)) { $p.Kill(); exit 99 }; exit $p.ExitCode'],
    { env: { ...process.env, T_EXE: exe, T_ARGS: `--install --no-prompt --game-path "${gamePath}"` }, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(r.status, 0, `the official installer ended with ${r.status}: ${r.stdout}${r.stderr}`);
  assert.ok(await exists(path.join(gamePath, 'StardewModdingAPI.exe')), 'the official installer left no SMAPI');
}

/** What a player adds: a mod with settings, a mod that names SMAPI's own mods as dependencies, SMAPI settings. */
async function addPlayerFiles(gamePath) {
  const put = async (rel, text) => {
    const p = path.join(gamePath, ...rel.split('/'));
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, text);
  };
  await put('Mods/UI Info Suite/manifest.json', '{ "Name": "UI", "UniqueID": "Cdaragorn.UiInfoSuite", "Version": "2.0.0" }');
  await put('Mods/UI Info Suite/config.json', '{ "ShowLuckIcon": false }');
  await put('Mods/Farm stuff/Helper/manifest.json', '{ /* note */ "Dependencies": [{ "UniqueID": "SMAPI.ConsoleCommands" }], "UniqueID": "Someone.Helper", }');
  await put('Mods/Farm stuff/Helper/data.txt', 'mine');
  await put('smapi-internal/config.user.json', '{ "ConsoleColorScheme": "DarkBackground" }');
}
const PLAYER_FILES = ['Mods/UI Info Suite/manifest.json', 'Mods/UI Info Suite/config.json', 'Mods/Farm stuff/Helper/manifest.json', 'Mods/Farm stuff/Helper/data.txt', 'smapi-internal/config.user.json'];

async function snapshot(gamePath) {
  return new Map([...(await tree(gamePath))].map(([k, v]) => [k, app.sha256(v)]));
}

/** Names and bytes, without Sei's own mod. */
function assertSameTree(ours, theirs) {
  const strip = (m) => Object.fromEntries([...m].filter(([k]) => !k.startsWith('Mods/SeiCompanion/')).sort(([a], [b]) => (a < b ? -1 : 1)));
  assert.deepEqual(strip(ours), strip(theirs));
}

async function test(name, fn) {
  if (!name.toLowerCase().includes(only.toLowerCase())) return;
  const started = Date.now();
  try {
    const note = await fn();
    results.push([name, 'pass', note ?? '']);
  } catch (err) {
    results.push([name, 'FAIL', String(err?.stack ?? err)]);
  }
  const [, verdict, note] = results.at(-1);
  console.log(`${verdict === 'pass' ? 'ok  ' : 'FAIL'}  ${name} (${Date.now() - started} ms)${note ? `\n      ${note}` : ''}`);
}

/** Open a file without sharing, the way a loaded game file is, until release(). */
function hold(file) {
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:T_FILE, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); Start-Sleep 60"], {
    env: { ...process.env, T_FILE: file },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = new Promise((r) => holder.once('exit', r));
  const h = {
    held: false,
    ready: new Promise((r) => holder.stdout.once('data', () => ((h.held = true), r()))),
    release: () => (holder.kill(), exited),
  };
  return h;
}

/** A setup in a process of its own (child.mjs). `killAfterMs`: ended from outside, that long after its first change. */
async function childSetup(args, killAfterMs = null) {
  const child = spawn(process.execPath, [path.join(REPO, 'scripts', 'stardew-ci', 'child.mjs'), JSON.stringify({ zip: pinnedFile, home: root, ...args })], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => {
    if (!out && killAfterMs != null) setTimeout(() => child.kill('SIGKILL'), killAfterMs);
    out += d;
  });
  await new Promise((r) => child.once('close', r));
  const last = out.trim().split('\n').at(-1);
  return last.startsWith('{') ? JSON.parse(last) : { stopped: true };
}

const told = (r) => `${r.code}, recorded ${r.step} / ${r.reason}: ${r.error}`;

/* ── Cases ───────────────────────────────────────────────────────────── */

for (const [name, folder] of [
  ['a plain path', 'Stardew'],
  ['spaces and brackets', 'Program Files (x86)\\Steam [main]\\steamapps\\common\\Stardew Valley'],
  ['a non-ASCII user folder', 'Users\\Zoë Müller 田中 Дмитрий\\Games\\Stardew Valley'],
  ['& and % in a folder name', "R&D 100% %TEMP% ^caret 'quote' ;semi\\Stardew Valley"],
  ['the Xbox app layout', 'XboxGames\\Stardew Valley\\Content'],
  ['a path longer than 260 characters', `${'deep folder name '.repeat(6).trim()}\\${'another long name '.repeat(6).trim()}\\Stardew Valley`],
]) {
  await test(`installs into ${name}`, async () => {
    const game = await makeGame(path.join(root, folder));
    const r = await setup(game);
    assertReady(r, game);
    await assertNoLeftovers(game);
    assert.deepEqual(r.track.map((t) => `${t.step}:${t.outcome}`), ['smapi_download:start', 'smapi_download:ok', 'smapi_run:start', 'smapi_run:ok', 'mod_copy:start', 'mod_copy:ok']);
    return game.length > 260 ? `${game.length} characters` : game;
  });
}

await test('installs onto another drive', async () => {
  const drive = path.parse(REPO).root;
  if (drive.toLowerCase() === path.parse(root).root.toLowerCase()) return `skipped, this runner has one drive (${drive})`;
  const dir = await fs.mkdtemp(path.join(drive, 'SteamLibrary '));
  try {
    const game = await makeGame(path.join(dir, 'steamapps', 'common', 'Stardew Valley'));
    assertReady(await setup(game), game);
    return game;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

await test('leaves the same files as the official installer', async () => {
  const ours = await makeGame(path.join(root, 'parity ours'));
  const theirs = await makeGame(path.join(root, 'parity theirs'));
  await officialInstall(pinned, theirs);
  assertReady(await setup(ours), ours);
  const a = await snapshot(ours);
  assertSameTree(a, await snapshot(theirs));
  return `${a.size} files compared`;
});

await test('SMAPI installed already: kept, nothing downloaded, mods untouched', async () => {
  const game = await makeGame(path.join(root, 'has smapi'));
  await officialInstall(pinned, game);
  await addPlayerFiles(game);
  const before = await snapshot(game);
  const r = await setup(game);
  assertReady(r, game);
  assert.ok(!r.stages.includes('smapi-downloading'));
  assertSameTree(await snapshot(game), before);
});

await test('SMAPI 4.4.0 is updated like the official installer does it, mods and settings kept', async () => {
  const ours = await makeGame(path.join(root, 'update ours'));
  const theirs = await makeGame(path.join(root, 'update theirs'));
  for (const g of [ours, theirs]) {
    await officialInstall(oldZip, g);
    await addPlayerFiles(g);
    // One of SMAPI's own mods, sorted into a folder of the player's.
    await fs.mkdir(path.join(g, 'Mods', 'Tools'));
    await fs.rename(path.join(g, 'Mods', 'ConsoleCommands'), path.join(g, 'Mods', 'Tools', 'Commands'));
  }
  execFileSync('attrib', ['+R', path.join(ours, 'StardewModdingAPI.dll')]);
  const seen = await app.detectStardew(envFor(ours));
  assert.equal(seen.smapiVersion, '4.4.0');
  assert.equal(seen.smapiVersionOk, false);
  assert.equal(seen.ready, false);
  const before = await snapshot(ours);
  await officialInstall(pinned, theirs);
  assertReady(await setup(ours), ours);
  await assertNoLeftovers(ours);
  const after = await snapshot(ours);
  for (const f of PLAYER_FILES) assert.equal(after.get(f), before.get(f), f);
  assertSameTree(after, await snapshot(theirs));
});

await test('SMAPI 4.4.0 on a game too old for the new one: left alone', async () => {
  const game = await makeGame(path.join(root, 'old game'));
  await officialInstall(oldZip, game);
  await fs.writeFile(path.join(game, 'Stardew Valley.dll'), fakeAssembly(1, 6, 8, 1));
  const before = await snapshot(game);
  const r = await setup(game);
  assert.equal(r.code, 'STARDEW_GAME_TOO_OLD');
  assertSameTree(await snapshot(game), before);
  return told(r);
});

/** Deny this user changing anything below `dir` (administrators included); with `reading`, opening files too. */
const deny = (dir, reading = false) => execFileSync('icacls', [dir, '/deny', `${os.userInfo().username}:(OI)(CI)(${reading ? 'W,D,DC' : 'WD,AD,WA,WEA,DE,DC'})`]);
const allow = (dir) => execFileSync('icacls', [dir, '/remove:d', os.userInfo().username]);

for (const reading of [false, true]) {
  await test(`a folder without ${reading ? 'any' : 'write'} permission: says so, changes nothing`, async () => {
    const game = await makeGame(path.join(root, `closed ${reading}`));
    const before = await snapshot(game);
    deny(game, reading);
    let r;
    try {
      r = await setup(game);
    } finally {
      allow(game);
    }
    assert.equal(r.code, 'SMAPI_PERMISSION_DENIED');
    assert.equal(r.reason, 'permission');
    assertSameTree(await snapshot(game), before);
    return told(r);
  });
}

await test('no write permission with SMAPI there already: the same message', async () => {
  const game = await makeGame(path.join(root, 'no write smapi'));
  await officialInstall(pinned, game);
  deny(game);
  try {
    const r = await setup(game);
    assert.equal(r.code, 'SMAPI_PERMISSION_DENIED');
    assert.equal(r.step, 'mod_copy');
    return told(r);
  } finally {
    allow(game);
  }
});

for (const exe of ['Stardew Valley.exe', 'StardewModdingAPI.exe']) {
  await test(`the game is running (${exe}): says so before the download`, async () => {
    const game = await makeGame(path.join(root, `running ${exe}`));
    const dir = path.join(root, `proc ${exe}`);
    await fs.mkdir(dir);
    await fs.copyFile(process.execPath, path.join(dir, exe));
    const child = spawn(path.join(dir, exe), ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
    try {
      await wait(1500);
      const r = await setup(game);
      assert.equal(r.code, 'SMAPI_GAME_RUNNING');
      assert.equal(r.reason, 'game_running');
      assert.ok(!r.stages.includes('smapi-downloading'));
      return told(r);
    } finally {
      child.kill();
      await new Promise((r) => child.once('exit', r));
    }
  });
}

await test('a held file during an update: the old SMAPI comes back whole', async () => {
  const game = await makeGame(path.join(root, 'held'));
  await officialInstall(oldZip, game);
  await addPlayerFiles(game);
  const before = await snapshot(game);
  const lock = hold(path.join(game, 'smapi-internal', 'SMAPI.Toolkit.dll'));
  let r;
  try {
    await lock.ready;
    r = await setup(game);
  } finally {
    await lock.release();
  }
  assert.equal(r.code, 'SMAPI_PERMISSION_DENIED');
  assertSameTree(await snapshot(game), before);
  // And the next try, with the file free, works.
  assertReady(await setup(game), game);
  await assertNoLeftovers(game);
  return told(r);
});

await test('an antivirus takes StardewModdingAPI.exe away: named, and an update puts the old SMAPI back', async () => {
  const take = (game) => ({
    // The settle wait is when a scanner acts; stand in for it.
    get postInstallSettleMs() {
      void (async () => {
        await wait(50);
        await fs.unlink(path.join(game, 'StardewModdingAPI.exe'));
      })();
      return 1000;
    },
  });
  const fresh = await makeGame(path.join(root, 'av fresh'));
  const env = envFor(fresh);
  Object.defineProperties(env, Object.getOwnPropertyDescriptors(take(fresh)));
  await assert.rejects(app.installStardew({ env, track: () => {} }), /^Error: SMAPI_ANTIVIRUS_SUSPECTED/);
  assert.equal((await app.detectStardew(envFor(fresh))).smapiRemoved, true);
  const upd = await makeGame(path.join(root, 'av update'));
  await officialInstall(oldZip, upd);
  const before = await snapshot(upd);
  const env2 = envFor(upd);
  Object.defineProperties(env2, Object.getOwnPropertyDescriptors(take(upd)));
  await assert.rejects(app.installStardew({ env: env2, track: () => {} }), /^Error: SMAPI_ANTIVIRUS_SUSPECTED/);
  assertSameTree(await snapshot(upd), before);
});

for (const [what, rel] of [
  ['one of the new files', ['smapi-internal', 'SMAPI.Toolkit.dll']],
  ['one of the old copies', ['.sei-old-smapi-internal', 'SMAPI.Toolkit.dll']],
]) {
  await test(`a file locked during the undo (${what}): nothing is lost, the next setup finishes`, async () => {
    const game = await makeGame(path.join(root, `undo locked ${rel[0]}`));
    await officialInstall(oldZip, game);
    await addPlayerFiles(game);
    const before = await snapshot(game);
    const env = envFor(game);
    let lock = null;
    // Everything is written; now the launcher is lost, which starts the undo, with a file held.
    Object.defineProperty(env, 'postInstallSettleMs', {
      get() {
        rmSync(path.join(game, 'StardewModdingAPI.exe'));
        lock = hold(path.join(game, ...rel));
        return 8000;
      },
    });
    try {
      await assert.rejects(app.installStardew({ env, track: () => {} }), /^Error: SMAPI_ANTIVIRUS_SUSPECTED/);
      assert.equal(lock.held, true, 'the file was not held in time');
      const seen = await app.detectStardew(envFor(game));
      // Not a mix of two versions that passes for installed.
      assert.equal(seen.smapiInstalled, false);
      assert.equal(seen.smapiRemoved, false);
      assert.ok(await exists(path.join(game, '.sei-old-smapi-internal', 'config.user.json')), 'the settings are gone');
    } finally {
      await lock?.release();
    }
    assertReady(await setup(game), game);
    await assertNoLeftovers(game);
    const after = await snapshot(game);
    for (const f of PLAYER_FILES) assert.equal(after.get(f), before.get(f), f);
  });
}

{
  // One 4.4.0 with a player's files, copied for every stop, and what a finished update makes of it.
  const from = path.join(root, 'stop from');
  const expected = path.join(root, 'stop expected');
  const prepare = async () => {
    if (await exists(from)) return;
    await makeGame(from);
    await officialInstall(oldZip, from);
    await addPlayerFiles(from);
    await fs.cp(from, expected, { recursive: true });
    assertReady(await setup(expected), expected);
  };
  const game = path.join(root, 'stop');
  const fresh = async () => {
    await fs.rm(game, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await fs.cp(from, game, { recursive: true });
  };
  /** After a stop: what counts as installed is one whole version, and one more setup finishes the job. */
  const finishes = async (where) => {
    const now = await snapshot(game);
    const whole = await snapshot((await app.detectStardew(envFor(game))).smapiVersion === '4.5.2' ? expected : from);
    if ((await app.detectStardew(envFor(game))).smapiInstalled) {
      for (const [k, v] of whole) if (!k.startsWith('Mods/')) assert.equal(now.get(k), v, `${where}: ${k} right after the stop`);
    }
    assertReady(await setup(game), game);
    await assertNoLeftovers(game);
    assertSameTree(await snapshot(game), await snapshot(expected));
  };
  for (const [what, failOn, every] of [
    ['an update', null, 6],
    ['the undo of an update', 'metadata.json', 3],
  ]) {
    await test(`Sei is terminated in the middle of ${what}: the next setup finishes`, async () => {
      await prepare();
      await fresh();
      const { steps, outcome } = await childSetup({ game, failOn });
      assert.match(outcome, failOn ? /^STARDEW_DISK_FULL/ : /^ready$/);
      if (failOn) assertSameTree(await snapshot(game), await snapshot(from));
      let stops = 0;
      for (let at = 0; at < steps; at += every) {
        await fresh();
        assert.deepEqual(await childSetup({ game, failOn, stopAt: at }), { stopped: true }, `step ${at} of ${steps}`);
        await finishes(`step ${at} of ${steps}`);
        stops++;
      }
      return `terminated at ${stops} of ${steps} steps`;
    });
  }

  await test('Sei is terminated from outside during an update: the next setup finishes', async () => {
    await prepare();
    let stops = 0;
    for (const ms of [0, 15, 40, 80, 150, 250, 400]) {
      await fresh();
      if ((await childSetup({ game }, ms)).stopped) stops++;
      await finishes(`${ms} ms after the first change`);
    }
    assert.ok(stops > 2, `only ${stops} came in time`);
    return `${stops} of 7 kills came before the end`;
  });
}

await test('a StardewModdingAPI.exe or .dll that is empty or cut short is repaired', async () => {
  const game = await makeGame(path.join(root, 'cut short'));
  assertReady(await setup(game), game);
  const good = await snapshot(game);
  for (const f of ['StardewModdingAPI.exe', 'StardewModdingAPI.dll']) {
    const { size } = await fs.stat(path.join(game, f));
    for (const cut of [0, 4096, size >> 1]) {
      await fs.truncate(path.join(game, f), cut);
      assert.equal((await app.detectStardew(envFor(game))).smapiInstalled, false, `${f} at ${cut} of ${size}`);
      assertReady(await setup(game), game);
      assertSameTree(await snapshot(game), good);
    }
  }
});

await test('a changed download is refused', async () => {
  const game = await makeGame(path.join(root, 'tampered'));
  const bad = Buffer.from(pinned);
  bad[bad.length >> 1] ^= 1;
  const r = await setup(game, { fetch: async () => new Response(bad) });
  assert.equal(r.code, 'SMAPI_NETWORK_FAILED');
  assert.match(r.error, /checksum mismatch/);
  assert.equal((await tree(game)).size, 2);
});

/* ── Result ──────────────────────────────────────────────────────────── */

if (process.env.GITHUB_STEP_SUMMARY) {
  const cell = (s) => s.split('\n')[0].replaceAll('|', '\\|').replaceAll('`', "'");
  await fs.appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    ['| Case | Result | Detail |', '|---|---|---|', ...results.map(([n, v, d]) => `| ${cell(n)} | ${v} | ${cell(d)} |`), ''].join('\n'),
  );
}
await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
const failed = results.filter(([, v]) => v !== 'pass').length;
console.log(`${results.length - failed} of ${results.length} passed`);
process.exit(failed || !results.length ? 1 : 0);
