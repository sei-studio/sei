/**
 * The island on a real desktop (T904), run by .github/workflows/island-desktop-check.yml
 * on Windows and macOS: the unpackaged app with SEI_ISLAND_SELFTEST=<folder>.
 * Never in a packaged build's way (index.ts). Each step is a named check in
 * result.json, with screenshots beside it:
 *   attach    switched on: behind the icons, and it draws
 *   hidden    no taskbar entry and no window of its own in the window list (Windows)
 *   still     a click on it opens nothing and is not noticed by it
 *   cover     a window over it stops the pictures, and they come back
 *   rest      held (a game, Backseat) stops them too
 *   restart   its process is killed: a new one takes its place
 *   together  a companion's room (WorldLink) on the same screen: neither pushes the other away
 *   off       switched off: the process is gone
 */
import { app, BrowserWindow, screen } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bundleRequire } from '../bundleRequire';
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';
import { updateConfig } from '../configStore';
import { fakeDesktopEnabled } from '../seilink/host/native';
import { killHostProcess } from '../seilink/host/hostProcess';
import type { FromHost } from '../seilink/host/protocol';
import { seilinkHostEvents, startSeilinkHost, stopSeilinkHost } from '../seilink/host/seilinkHost';
import { coverWithTextEdit, run, sleep, waitFor, type TestAddon } from '../seilink/host/selfTest';
import { townShown } from '../town/town';
import { islandDesktop } from './current';
import { DesktopSession, hostMessages } from './session';

const FAKE = fakeDesktopEnabled(app.isPackaged);
const IS_WIN = !FAKE && process.platform === 'win32';
const IS_MAC = !FAKE && process.platform === 'darwin';

export async function runIslandSelfTest(o: { getMainWindow(): BrowserWindow | null }): Promise<void> {
  const out = path.resolve(process.env.SEI_ISLAND_SELFTEST ?? 'island-selftest');
  mkdirSync(out, { recursive: true });
  const t0 = Date.now(),
    lines: string[] = [],
    checks: Record<string, { ok: boolean; detail?: string }> = {},
    beats: { t: number; fps: number; covered: boolean; paused: boolean; cpu: number; ramMB: number }[] = [],
    said: { t: number; m: FromHost }[] = [],
    use: Record<string, unknown> = {};
  const log = (s: string): void => {
    lines.push(`[island +${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
    console.log(lines.at(-1));
    writeFileSync(path.join(out, 'selftest.log'), `${lines.join('\n')}\n`);
  };
  let session: DesktopSession | null = null;
  hostMessages.on('message', (m: FromHost, s: DesktopSession) => {
    session = s;
    if (m.type === 'heartbeat') return void beats.push({ t: Date.now(), fps: m.effectiveFps, covered: m.covered, paused: m.paused, cpu: m.cpu, ramMB: m.ramMB });
    said.push({ t: Date.now(), m });
    log(`island: ${JSON.stringify(m).slice(0, 240)}`);
  });
  const rooms: { t: number; type: string }[] = [];
  seilinkHostEvents.on('message', (m: FromHost) => {
    if (m.type !== 'heartbeat') rooms.push({ t: Date.now(), type: m.type });
  });
  const heard = (t: number, type: string, ok: (m: never) => boolean = () => true) => () => said.find((e) => e.t >= t && e.m.type === type && ok(e.m as never));
  /** A picture (drawn in software, as here, the next one can take many seconds), or three seconds in a row at rest without one. */
  const draws = (t: number, want: boolean, ms = want ? 60_000 : 20_000): Promise<unknown> =>
    waitFor(() => {
      const since = beats.filter((b) => b.t > t),
        last = since.slice(-3);
      return want ? since.some((b) => b.fps > 0) : last.length === 3 && last.every((b) => b.fps === 0 && (b.covered || b.paused));
    }, ms);
  const shot = async (name: string): Promise<void> => {
    const file = path.join(out, `${name}.png`);
    if (IS_WIN) await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(app.getAppPath(), 'scripts', 'seilink', 'shot-win.ps1'), file]);
    else if (IS_MAC) await run('screencapture', ['-x', '-C', '-m', file]);
    else await run('import', ['-window', 'root', file]);
  };
  const hide = (): void => o.getMainWindow()?.hide();
  let addon: TestAddon | null = null;
  try {
    addon = bundleRequire()(path.join(app.getAppPath(), 'native', 'seilink', 'out', 'seilink_test.node')) as TestAddon;
  } catch {
    log('no test addon, no clicks');
  }

  try {
    await waitFor(() => o.getMainWindow() && islandDesktop(), 60_000);
    await updateConfig((c) => ({ ...c, home_view: 'island', added_default_ids: [DEFAULT_CHARACTER_UUIDS.sui, DEFAULT_CHARACTER_UUIDS.lyra] }));
    await sleep(4000);
    hide();
    // The first-run scene is in the window, so nobody else says that the island is the home.
    await townShown(false);
    await sleep(1000);
    await shot('0-before');
    const d = islandDesktop()!;

    let t = Date.now();
    await d.set({ on: true, via: 'settings' });
    const at = await waitFor(heard(t, 'attached'), 60_000);
    const first = at && (await waitFor(heard(t, 'first-frame'), 120_000));
    checks.attach = { ok: !!at && !!first && !!(await draws(t, true, 60_000)) && d.status().state === 'on', detail: `${JSON.stringify(at?.m)} first picture after ${first ? first.t - t : -1} ms` };
    await sleep(7000);
    hide(); // a slow start shows the window later than the first time
    await sleep(1000);
    await shot('1-island');
    if (!checks.attach.ok) throw new Error(`it never came: ${JSON.stringify(d.status())}`);

    t = Date.now();
    await sleep(40_000);
    const seen = beats.filter((b) => b.t > t),
      mean = (k: 'fps' | 'cpu' | 'ramMB'): number => Math.round((seen.reduce((n, b) => n + b[k], 0) / Math.max(1, seen.length)) * 10) / 10;
    use.drawing = { seconds: seen.length, fps: mean('fps'), cpu: mean('cpu'), ramMB: mean('ramMB'), facts: session!.facts };
    log(`in use: ${JSON.stringify(use.drawing)}`);

    if (IS_WIN) {
      const list = await run('powershell', ['-NoProfile', '-Command', "(Get-Process | Where-Object { $_.MainWindowTitle -like '*Sei island*' } | Measure-Object).Count"]);
      checks.hidden = { ok: list.trim() === '0', detail: list.trim() };
    }

    if (!FAKE && addon) {
      const wa = screen.getPrimaryDisplay(),
        k = IS_WIN ? wa.scaleFactor : 1;
      t = Date.now();
      addon.testClick(Math.round((wa.workArea.x + wa.workArea.width * 0.6) * k), Math.round((wa.workArea.y + wa.workArea.height * 0.5) * k), 2);
      await sleep(2500);
      checks.still = { ok: !o.getMainWindow()?.isVisible() && !said.some((e) => e.t >= t && e.m.type === 'click') && BrowserWindow.getFocusedWindow() === null };
    }

    if (!FAKE) {
      const b = screen.getPrimaryDisplay();
      t = Date.now();
      const text = IS_MAC ? await coverWithTextEdit(out, b.workArea, addon, log) : false;
      const cover = text ? null : new BrowserWindow({ x: b.workArea.x + 40, y: b.workArea.y + 40, width: 800, height: 600, show: false, backgroundColor: '#2d6a4f' });
      if (cover) {
        cover.maximize();
        cover.show();
      }
      const hid = await draws(t, false);
      await shot('2-covered');
      const quiet = beats.slice(-3);
      use.covered = { cpu: quiet.map((q) => q.cpu) };
      t = Date.now();
      if (cover) cover.destroy();
      else await run('/usr/bin/killall', ['TextEdit'], 8000);
      const back = await draws(t, true);
      checks.cover = { ok: !!hid && !!back, detail: `stopped ${!!hid}, came back ${!!back}, cpu while covered ${JSON.stringify(use.covered)}` };
    }

    t = Date.now();
    const s = session!;
    // desktop.ts says every two seconds what it should be: it hears nothing else for a while.
    const hold = s.setHeld.bind(s);
    s.setHeld = () => hold(true);
    s.setHeld(true);
    const rested = await draws(t, false);
    s.setHeld = hold;
    s.setHeld(false);
    checks.rest = { ok: !!rested && !!(await draws(Date.now(), true)) };

    t = Date.now();
    const was = s.hostPid;
    if (was) killHostProcess(was);
    checks.restart = { ok: !!was && !!(await waitFor(heard(t, 'attached'), 60_000)) && !!(await draws(t, true, 60_000)) && s.hostPid !== was, detail: `${was} -> ${s.hostPid}` };

    // On one screen the app never shows both. Two of them on it is the hardest case for the windows.
    const hers = Date.now();
    await startSeilinkHost('5e11a1c0-0000-4000-8000-00000000c1a0');
    await waitFor(() => rooms.find((r) => r.t >= hers && r.type === 'attached'), 60_000);
    await waitFor(() => d.status().state === 'waiting', 10_000);
    const waited = d.status().state === 'waiting' || screen.getAllDisplays().length > 1;
    const mine = new DesktopSession(screen.getPrimaryDisplay().id, { attached() {}, failed() {}, over() {} });
    mine.setFps(30);
    t = Date.now();
    await mine.open();
    const both = await waitFor(heard(t, 'attached'), 60_000);
    await sleep(12_000);
    await shot('3-together');
    const moved = said.filter((e) => both && e.t > both.t + 500 && e.m.type === 'attached').length,
      hersMoved = rooms.filter((r) => both && r.t > both.t + 500 && r.type === 'attached').length;
    checks.together = { ok: waited && !!both && moved === 0 && hersMoved === 0, detail: `the app's own island waited: ${waited}; attached again: island ${moved}, room ${hersMoved}` };
    await mine.close();
    t = Date.now();
    await stopSeilinkHost('user_stop');
    checks.back = { ok: !!(await waitFor(heard(t, 'attached'), 60_000)), detail: d.status().state };

    const last = (session as DesktopSession | null)?.hostPid ?? null;
    await d.set({ on: false, via: 'settings' });
    const gone = await waitFor(() => {
      try {
        if (last) process.kill(last, 0);
        return !last;
      } catch {
        return true;
      }
    }, 8000);
    checks.off = { ok: !!last && !!gone && d.status().state === 'off' };
    await sleep(1500);
    await shot('4-off');
  } catch (err) {
    log(`threw: ${(err as Error).stack ?? String(err)}`);
    checks.threw = { ok: false, detail: (err as Error).message };
  }
  const ok = Object.values(checks).every((c) => c.ok);
  writeFileSync(path.join(out, 'result.json'), JSON.stringify({ ok, platform: process.platform, checks, use, beats: beats.length }, null, 2));
  log(`${ok ? 'PASS' : 'FAIL'} ${JSON.stringify(checks)}`);
  app.exit(ok ? 0 : 1);
}
