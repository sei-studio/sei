/**
 * The scene in a headless browser with software drawing. Usage: node browser.mjs <mode> [out folder] [args]
 *   shots     all eight sides by day, two by night, with people
 *   compare   same pixels as the approved page? needs its folder: ISLAND_SOURCE=/path/to/page
 *   walk      a walk behind a building as single pictures
 *   life      open and close 20 times, lost graphics, pause, clicks
 *   cost      times and memory
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../../../../../..'), [mode, OUT = path.join(os.tmpdir(), 'island-shots'), ...args] = process.argv.slice(2);
const BUILD = path.join(os.tmpdir(), 'sei-island-scene-build'), need = createRequire(path.join(REPO, 'package.json')), { chromium } = need('playwright-core');
fs.mkdirSync(OUT, { recursive: true });
if (!process.env.ISLAND_BUILT) execFileSync(path.join(REPO, 'node_modules/.bin/vite'), ['build', HERE, '--logLevel', 'error'], { stdio: 'inherit' });

const TYPE = { html: 'text/html', js: 'text/javascript', json: 'application/json', png: 'image/png', css: 'text/css' };
const serve = async (root) => {
  const s = http.createServer((q, r) => {
    const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'content-type': TYPE[f.split('.').pop()] ?? 'application/octet-stream' });
    r.end(fs.readFileSync(f));
  }).listen(0, '127.0.0.1');
  await new Promise((ok) => s.once('listening', ok));
  return { url: `http://127.0.0.1:${s.address().port}/`, close: () => s.close() };
};
const shell = fs.globSync(path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell')).sort().pop();
const browser = await chromium.launch({ headless: true, executablePath: shell, args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const site = await serve(BUILD), servers = [site];
const open = async (query = '', w = 1440, h = 900, d = 1, url = site.url, ready = () => document.body.dataset.ready === '1') => {
  const p = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: d })).newPage();
  p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console', m.type(), m.text().slice(0, 600)); });
  p.on('pageerror', (e) => { console.log('PAGE ERROR', e.message.slice(0, 600)); process.exitCode = 1; });
  await p.goto(url + query);
  await p.waitForFunction(ready, null, { timeout: 240000 });
  return p;
};
const say = (name, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, more); if (!ok) process.exitCode = 1; };
const png = (p, name) => p.screenshot({ path: path.join(OUT, `${name}.png`), timeout: 90000 }).then(() => console.log('wrote', name));

const modes = {
  async shots() {
    const p = await open('?bare');
    const shot = async (v, night) => {
      await p.evaluate(async ([v, n]) => {
        const { scene, stats, pose } = window.__island;
        scene.setPaused(false); scene.setTime(n ? 'night' : 'day');
        await new Promise((r) => setTimeout(r, 300));
        while (stats.engine.night !== n) await new Promise((r) => setTimeout(r, 100));
        while (![...stats.crowd.all.values()].every(() => stats.engine.actors.length === stats.crowd.all.size)) await new Promise((r) => setTimeout(r, 100));
        scene.setPaused(true);
        const e = stats.engine; e.yaw = v * 45; // facing depends on the side: let the scene work it out
        scene.setPaused(false); e.dirty = true;
        await new Promise((r) => setTimeout(r, 1500));
        scene.setPaused(true); pose(v * 45, 3.2, 1);
      }, [v, night ? 1 : 0]);
      await png(p, `${night ? 'night' : 'day'}-${v}`);
    };
    for (const v of args[0] ? args[0].split(',').filter(Boolean).map(Number) : [0, 1, 2, 3, 4, 5, 6, 7]) await shot(v, false);
    for (const v of args[1] ? args[1].split(',').filter(Boolean).map(Number) : [0, 1]) await shot(v, true);
  },

  async compare() {
    const src = await serve(path.resolve(process.env.ISLAND_SOURCE)); servers.push(src);
    const b = await open('?source'); // one after the other: each would starve the other of time
    await b.evaluate(() => window.__island.scene.setPaused(true));
    const a = await open('', 1440, 900, 1, src.url, () => window.__ui && document.body.classList.contains('ready'));
    await a.evaluate(() => { window.__ui.hold = true; window.__isle.folk.clear(); });
    for (let v = 0; v < 8; v++) for (const [t, g] of [[3.2, 0], [7.9, 1]]) {
      const [x, y] = await Promise.all([
        a.evaluate(([v, t, g]) => { window.__ui.pose(v * 45, t, g); return document.querySelector('canvas').toDataURL(); }, [v, t, g]),
        b.evaluate(([v, t, g]) => { window.__island.pose(v * 45, t, g); return document.querySelector('canvas').toDataURL(); }, [v, t, g]),
      ]);
      const n = await b.evaluate(async ([x, y]) => {
        const px = async (u) => { const i = await createImageBitmap(await (await fetch(u)).blob()), c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
        const [p, q] = [await px(x), await px(y)]; const w = innerWidth, box = [w, 9999, 0, 0]; let n = 0, most = 0;
        for (let i = 0; i < p.length; i += 4) { const d = Math.max(...[0, 1, 2].map((c) => Math.abs(p[i + c] - q[i + c]))); if (d) { n++; most = Math.max(most, d); const x = (i / 4) % w, y = Math.floor(i / 4 / w); box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); } }
        return p.length === q.length ? [n, most, box] : [-1];
      }, [x, y]);
      say(`side ${v} time ${t} faded ${g}`, n[0] === 0, `${n[0]} pixels differ${n[0] ? `, by ${n[1]} at most, inside ${n[2]}` : ''}`);
    }
  },

  async walk() {
    const [from = '6.6,6.1', to = '7.2,8.8', view = '0', n = '12'] = args, p = await open(`?bare&view=${view}`);
    await p.waitForTimeout(3000);
    const time = await p.evaluate(async ([from, to]) => {
      const { scene, stats } = window.__island, at = (s) => { const [x, y] = s.split(',').map(Number); return Number.isNaN(x) ? s : { x, y }; };
      await scene.walk('me', at(from));
      scene.setPaused(true);
      void scene.walk('me', at(to));
      const w = stats.crowd.all.get('me'); let d = 0, a = w;
      for (const r of w.route) { d += Math.hypot(r.x - a.x, r.y - a.y); a = r; }
      return d / 2.6;
    }, [from, to]);
    for (let i = 0; i <= +n; i++) {
      await p.evaluate(async (dt) => {
        const { scene, stats } = window.__island; for (let i = 0; i < 8; i++) stats.crowd.tick(dt / 8);
        scene.setPaused(false); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); scene.setPaused(true); stats.engine.draw();
      }, i ? Math.max(0, time / +n - 0.03) : 0);
      const c = await p.evaluate(() => { const { stats } = window.__island, w = stats.crowd.all.get('me'); return stats.engine.screen([w.x, w.y, w.z]); });
      await p.screenshot({ path: path.join(OUT, `walk-${String(i).padStart(2, '0')}.png`), clip: { x: Math.max(0, Math.min(1140, c[0] - 150)), y: Math.max(0, Math.min(660, c[1] - 140)), width: 300, height: 240 } });
    }
    console.log('wrote walk');
  },
};
try { await modes[mode](); } finally { await browser.close(); for (const s of servers) s.close(); }
