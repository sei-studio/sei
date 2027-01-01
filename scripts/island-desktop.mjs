/**
 * The island on the desktop (T904) in the built app on a made-up screen: the switch in Settings, the town behind the windows without
 * anything on it, rest, restart and the way out, and what it costs. Here the desktop is a plain window (SEI_SEILINK_FAKE_DESKTOP); the
 * real ones are checked by .github/workflows/island-desktop-check.yml. No key, no network, analytics off.
 *
 *   VITE_SEI_ISLAND=1 npx electron-vite build
 *   xvfb-run -a -s '-screen 0 1920x1080x24' node scripts/island-desktop.mjs --out <folder> [--hour 12] [--season winter] [--only look | screens | close]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launch, localModel, running, SOFT_GL, startModel, townReady } from './island-app.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const OUT = path.resolve(arg('out', 'island-desktop'));
const HOUR = Number(arg('hour', 12));
const SEASON = arg('season', '');
const LOOK = arg('only', '') === 'look', SCREENS = arg('only', '') === 'screens', CLOSE = arg('only', '') === 'close';
if (SCREENS) process.env.SEI_FAKE_DISPLAYS = '2';
process.env.SEI_SEILINK_FAKE_DESKTOP = '1';
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await f()) return true;
  return false;
};
const root = (name) => execFileSync('import', ['-window', 'root', path.join(OUT, `${name}.png`)]);

/** The island's process and its helpers, by what they were started with. Only looked at, never ended from here. */
function host() {
  const all = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((pid) => {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'), rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return [{ pid: Number(pid), parent: Number(rest[1]), cpu: Number(rest[11]) + Number(rest[12]), cmd: fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8') }];
    } catch { return []; }
  });
  const top = all.find((p) => p.cmd.includes('--seilink-page=island') && !p.cmd.includes('--type='));
  if (!top) return null;
  const set = [top];
  for (let i = 0; i < set.length; i++) set.push(...all.filter((p) => p.parent === set[i].pid));
  return { pid: top.pid, set };
}
/** Part of one processor core over `s` seconds, and memory (shared pages counted in parts). */
async function measure(s) {
  const a = host();
  await sleep(s * 1000);
  const b = host();
  if (!a || !b) return null;
  const was = new Map(a.set.map((p) => [p.pid, p.cpu])), by = {};
  let mb = 0;
  for (const p of b.set) {
    const kind = /--type=([\w-]+)/.exec(p.cmd)?.[1] ?? 'main';
    by[kind] = Math.round(((by[kind] ?? 0) + (p.cpu - (was.get(p.pid) ?? 0)) / s) * 10) / 10;
    try { mb += Number(/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p.pid}/smaps_rollup`, 'utf8'))[1]) / 1024; } catch { /* gone */ }
  }
  return { cpu: Math.round(Object.values(by).reduce((x, y) => x + y, 0) * 10) / 10, by, mb: Math.round(mb) };
}
const log = (a) => fs.readFileSync(path.join(path.dirname(path.dirname(path.dirname(a.configFile))), 'IslandDesktopHost/host.log'), 'utf8');
const firstPicture = (a, n = 1) => until(() => { try { return (log(a).match(/first picture/g) ?? []).length >= n; } catch { return false; } }, 120_000);

const model = await startModel();
const config = { home_view: 'island', preferred_name: 'Mika', ...localModel(model) };
try {
  let a = await launch({ size: [1200, 760], hour: HOUR, args: SOFT_GL, config, onPageError: (e) => check('no page error', false, e) });
  await townReady(a.page);
  const api = (c) => a.page.evaluate((x) => window.sei.islandDesktop[x ? 'set' : 'status'](x ?? undefined), c);
  check('offered here, and off', (await api())?.supported === true && (await api()).on === false, JSON.stringify(await api()));
  check('nothing runs before it is switched on', host() === null);
  if (SEASON) await api({ season: SEASON });

  if (CLOSE) {
    // The button on the town, a game, and then the window is closed.
    const toast = () => a.page.locator('[role="status"]').filter({ hasText: 'desktop' }).allTextContents();
    await a.page.locator('[data-key="desktop"]').click();
    const early = await toast();
    check('the button says nothing before it is there', (await api()).state === 'on' || early.length === 0, early.join());
    check('and then that it is', await until(async () => (await toast()).some((x) => x.includes('on your desktop now')), 90_000), JSON.stringify(await api()));
    check('only once it is', (await api()).state === 'on');
    await a.page.screenshot({ path: path.join(OUT, 'town-says.png'), timeout: 120_000 });
    // One game of each kind, each with somebody else.
    const ids = await a.page.evaluate(async () => (await window.sei.charsListMerged()).characters.slice(0, 3).map((c) => c.id));
    const KINDS = ['chess', 'CONNECT4', 'BATTLESHIP'];
    const games = (page) => page.evaluate(([k, who]) => Promise.all(k.map(async (x, i) => (await window.sei[`${x}GetState`](who[i]))?.status ?? 'none')), [KINDS, ids]);
    for (const [i, kind] of KINDS.entries()) {
      await a.page.evaluate(([k, id]) => window.sei[`${k}Start`](id, {}), [kind, ids[i]]).catch((err) => check(`${kind} starts`, false, String(err).slice(0, 300)));
    }
    const before = await games(a.page);
    check('three games run', before.every((x) => x !== 'none' && x !== 'ended'), before.join());
    const sei = a.app.process().pid, alive = () => { try { process.kill(sei, 0); return a.app.process().exitCode === null; } catch { return false; } };
    await a.window('close');
    await sleep(8000);
    check('the closed window leaves Sei and the island', alive() && host() !== null);
    await a.app.evaluate(({ app }) => void app.emit('activate'));
    await until(() => { a.page = a.app.windows().find((w) => /renderer\/index\.html$/.test(w.url().split('?')[0])) ?? null; return !!a.page; }, 30_000);
    await a.page.waitForLoadState();
    const after = await games(a.page);
    check('the games ended with the window', after.every((x) => x === 'none' || x === 'ended'), after.join());
    await a.window('close');
    await sleep(3000);
    check('closed again, still there', alive() && host() !== null);
    // Another home while no window is open: nothing is left to stay for.
    fs.writeFileSync(a.configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(a.configFile, 'utf8')), home_view: 'classic' }));
    check('without the island Sei ends by itself', await until(() => !alive() && host() === null, 60_000));
    await a.close();
    process.exit(failed ? 1 : 0);
  }
  await a.page.locator('[data-key="settings"]').click();
  const row = a.page.locator('[data-island-desktop]');
  await row.scrollIntoViewIfNeeded();
  await row.getByRole('switch').click();
  check('Settings switches it on', await until(async () => (await api()).state === 'on', 90_000), JSON.stringify(await api()));
  await a.page.waitForTimeout(600);
  if (SCREENS) {
    const pick = a.page.getByRole('combobox', { name: 'Screen for the island' });
    await pick.scrollIntoViewIfNeeded();
    const was = host()?.pid, keys = await pick.locator('option').evaluateAll((o) => o.map((x) => [x.value, x.textContent]));
    console.log('     screens:', JSON.stringify(keys));
    await pick.selectOption(keys.at(-1)[0]);
    check('another screen: it starts there', await until(async () => { const h = host(); return h && h.pid !== was && (await api()).state === 'on'; }, 60_000), JSON.stringify((await api()).displays.selected));
    await a.page.screenshot({ path: path.join(OUT, 'screens.png'), timeout: 120_000 });
    await a.close();
    process.exit(failed ? 1 : 0);
  }
  await a.page.screenshot({ path: path.join(OUT, 'settings.png'), timeout: 120_000 });
  check('it draws', await firstPicture(a));
  await a.page.keyboard.press('Escape');
  await sleep(1000);
  await a.page.screenshot({ path: path.join(OUT, 'town-button.png'), timeout: 120_000 });
  await a.window('hide');
  await sleep(40_000);
  root('desktop-1');
  if (LOOK) {
    for (const n of [2, 3, 4]) { await sleep(20_000); root(`desktop-${n}`); }
  } else {
    console.log('     while it is seen:', JSON.stringify(await measure(40)));
    root('desktop-2');
    const pid = host().pid;
    await api({ season: 'green' });
    await sleep(25_000);
    root('desktop-green');
    console.log('     and later:', JSON.stringify(await measure(30)));
    check('the season follows without a new start', host()?.pid === pid);

    const where = await a.close({ keep: true });
    check('it goes with Sei', await until(() => host() === null, 10_000));
    a = await launch({ again: where, size: [1200, 760], hour: HOUR, args: SOFT_GL });
    check('it comes back after a restart', await until(async () => (await a.page.evaluate(() => window.sei.islandDesktop.status())).state === 'on', 90_000));
    await a.page.evaluate(() => window.sei.islandDesktop.set({ on: false, via: 'settings' }));
    check('and is gone when it is switched off', await until(() => host() === null, 10_000) && !(await a.page.evaluate(() => window.sei.islandDesktop.status())).on);
  }
  fs.copyFileSync(path.join(path.dirname(path.dirname(path.dirname(a.configFile))), 'IslandDesktopHost/host.log'), path.join(OUT, 'host.log'));
  await a.close();
} catch (err) {
  check('the run', false, String(err).slice(0, 600));
} finally {
  for (const r of running) await r.close();
  model.close();
}
process.exit(failed ? 1 : 0);
