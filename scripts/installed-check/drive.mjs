/**
 * Drives the INSTALLED app (island test build) over its debugging port as a new player without an account; see
 * .github/workflows/island-installed-check.yml. Needs Node 22 and nothing else. Own-key path, with a stand-in for Ollama on its usual
 * port. Result: $OUT/result.json, numbered pictures, and the app's own output.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const MAC = process.platform === 'darwin', OUT = process.env.OUT, PORT = 9333;
const DATA = MAC ? path.join(os.homedir(), 'Library/Application Support/Sei') : path.join(process.env.APPDATA, 'Sei');
const APP = '/Applications/Sei.app';
// Windows Server has animations off; without a graphics card the town needs the software one.
const HELP = [...(MAC ? ['--use-gl=angle', '--use-angle=swiftshader'] : []), '--force-prefers-no-reduced-motion', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms, gap = 250) => { for (const end = Date.now() + ms; ; await sleep(gap)) { const v = await f(); if (v) return v; if (Date.now() + gap > end) return null; } };
const result = { checks: {}, times: {}, notes: [] };
const save = () => fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 1));
const check = (name, ok, detail = '') => { result.checks[name] = { ok: !!ok, detail }; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${String(detail).slice(0, 300)})` : ''}`); save(); };
const note = (s) => { result.notes.push(s); console.log('     ' + s); save(); };
const run = (cmd, args, ms = 20_000) => { try { return execFileSync(cmd, args, { timeout: ms, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return null; } };
const ps = (script, ms) => run('powershell', ['-NoProfile', '-Command', script], ms);

// ---- stand-ins

/** Who asks for an analytics host ends here: the name in the TLS hello (or a part of what came) and the program are written down. */
const sink = [];
const owner = (port) => {
  if (MAC) return (run('lsof', ['-nP', '-Fc', `-iTCP:${port}`]) ?? '').split('\n').filter((l) => l[0] === 'c').map((l) => l.slice(1)).filter((c) => c !== 'node').join() || '?';
  return ps(`$p = (Get-NetTCPConnection -LocalPort ${port} -RemotePort 443 -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if ($p) { (Get-Process -Id $p).ProcessName }`)?.trim() || '?';
};
const KNOWN = process.env.SINK_NAMES.split(' ');
net.createServer((s) => {
  let got = '';
  s.on('error', () => {});
  s.on('data', (d) => { got += d.toString('latin1'); });
  setTimeout(() => {
    const name = KNOWN.find((h) => got.includes(h)) ?? `no analytics name: ${got.length} bytes, ${(got.match(/[a-zA-Z0-9.-]{8,}/g) ?? []).filter((w) => w.includes('.')).slice(0, 3).join(' ')}`;
    const known = sink.find((x) => x.name === name);
    if (known) known.times += 1; else sink.push({ name, times: 1, by: s.remotePort && sink.length < 6 ? owner(s.remotePort) : '?' });
    s.destroy();
  }, 700);
}).listen(443, '::');
const REPLY = 'I was just watching the clouds go by. Want to build something?';
let turns = 0;
http.createServer((req, res) => {
  req.resume().on('end', () => {
    res.setHeader('content-type', 'application/json');
    const say = (o) => res.end(JSON.stringify(o));
    if (req.url === '/api/chat') { turns += 1; say({ message: { role: 'assistant', content: `${REPLY} (${turns})` }, done: true, done_reason: 'stop' }); }
    else if (req.url === '/api/tags') say({ models: [{ name: 'stand-in' }] });
    else if (req.url === '/api/ps') say({ models: [] });
    else if (req.url === '/api/version') say({ version: '0.30.0' });
    else say({ capabilities: ['completion', 'tools', 'vision'] });
  });
}).listen(11434, '127.0.0.1');

// ---- the app

const hosts = new Set();
let n = 0, page = null, starts = 0;

async function connect(url) {
  const ws = new WebSocket(url), waiting = new Map();
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = () => x(new Error('no debugging socket')); });
  let id = 0;
  const p = { open: true, crashed: false, errors: [] };
  p.send = (method, params = {}, ms = 60_000) => new Promise((r, x) => {
    const i = ++id, t = setTimeout(() => { waiting.delete(i); x(new Error(`${method}: no answer`)); }, ms);
    waiting.set(i, (m) => { clearTimeout(t); m.error ? x(new Error(`${method}: ${m.error.message}`)) : r(m.result); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  ws.onclose = () => { p.open = false; };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
    else if (m.method === 'Inspector.targetCrashed') p.crashed = true;
    else if (m.method === 'Network.requestWillBeSent') { try { const u = new URL(m.params.request.url); if (/^https?:$/.test(u.protocol)) hosts.add(u.hostname); } catch { /* data: */ } }
    else if (m.method === 'Runtime.exceptionThrown') p.errors.push(String(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
  };
  p.eval = async (js) => {
    const r = await p.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 300));
    return r.result.value;
  };
  for (const d of ['Page', 'Runtime', 'Network', 'Inspector']) await p.send(`${d}.enable`);
  return p;
}
async function start(name, flags = []) {
  const t0 = Date.now(), log = path.join(OUT, `app-${++starts}.log`), args = [`--remote-debugging-port=${PORT}`, ...flags];
  if (MAC) execFileSync('open', ['-a', APP, '--stdout', log, '--stderr', log, '--args', ...args], { timeout: 60_000 });
  else { const f = fs.openSync(log, 'a'); spawn(process.env.SEI_EXE, args, { detached: true, stdio: ['ignore', f, f] }).unref(); }
  const target = await until(async () => {
    try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && /renderer\/index\.html/.test(t.url)); } catch { return null; }
  }, 120_000, 150);
  if (!target) { desktop(`${name}-no-window`); throw new Error('the app has no window after 120 s'); }
  page = await connect(target.webSocketDebuggerUrl);
  await until(() => page.eval(`!!document.querySelector('#root')?.innerText.trim() || !!document.querySelector('main, canvas, img')`).catch(() => false), 60_000, 100);
  result.times[name] = { window_s: (Date.now() - t0) / 1000 };
  note(`${name}: something to see after ${result.times[name].window_s} s`);
  return t0;
}
const pid = () => MAC
  ? Number((run('lsof', ['-nP', '-ti', `tcp:${PORT}`, '-sTCP:LISTEN']) ?? '').split('\n')[0]) || null
  : Number(ps(`(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`)) || null;
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
/** The way a player ends it: Quit in the menu, or the window's X. */
async function quit(name) {
  const p = pid(), t = Date.now();
  let how = 'quit event';
  if (MAC) { if (run('osascript', ['-e', `tell application "${APP}" to quit`], 15_000) === null && p) { how = 'SIGTERM'; process.kill(p, 'SIGTERM'); } }
  else { how = 'window closed'; ps(`$null = (Get-Process -Id ${p}).CloseMainWindow()`); }
  const gone = await until(() => !alive(p), 30_000);
  check(`${name}: ends by itself`, gone, `${how}, ${((Date.now() - t) / 1000).toFixed(1)} s`);
  if (!gone) { desktop(`${name}-still-there`); process.kill(p, 'SIGKILL'); await sleep(3000); }
  await sleep(2000);
}
async function shot(name) {
  try {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, `${String(++n).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
  } catch (err) { note(`no picture ${name}: ${err.message}`); }
}
/** The whole screen of the machine. */
function desktop(name) {
  const file = path.join(OUT, `${String(++n).padStart(2, '0')}-screen-${name}.png`);
  if (MAC) run('screencapture', ['-x', file]);
  else ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`, 40_000);
}
/** The middle of what a page script finds, if it can be seen and pressed. */
const spot = (find) => page.eval(`(() => { const e = (${find})(); if (!e || e.disabled) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
const q = (sel) => `() => document.querySelector(${JSON.stringify(sel)})`;
const byText = (words, sel = 'button, a, [role="button"], [role="radio"], [role="menuitem"]') => `() => [...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.getClientRects().length && ${JSON.stringify(words)}.includes((b.innerText.trim() || b.getAttribute('aria-label') || b.title || '').replace(/^> /, '')))`;
async function press(find, ms = 15_000) {
  const at = await until(() => spot(find).catch(() => null), ms);
  if (!at) return false;
  const [x, y] = at;
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  return true;
}
const KEYS = { Enter: 13, Escape: 27 };
async function key(k) { for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: KEYS[k], ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); }
const text = () => page.eval(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400)`);
const has = (sel) => page.eval(`!!document.querySelector(${JSON.stringify(sel)})`);

// ---- the way through the app

/** A new player who wants no account: own key (Ollama), nothing made for them, no tour of the old home. */
async function onboard() {
  let named = false, last = '', same = 0;
  const end = Date.now() + 240_000;
  while (Date.now() < end) {
    await sleep(900);
    const now = await text();
    same = now === last ? same + 1 : 0;
    last = now;
    if (same === 25) await shot('onboarding-stands-still');
    if (await has('main') && !(await spot(byText(['Skip tutorial'])))) return true;
    if (!named && (await spot(q('input[aria-label="Your name"]')))) { await press(q('input[aria-label="Your name"]')); await page.send('Input.insertText', { text: 'Mika' }); await key('Enter'); named = true; continue; }
    if (await has('select[aria-label="Model provider"]') && (await page.eval(`document.querySelector('select[aria-label="Model provider"]').value`)) !== 'ollama') {
      await shot('own-key');
      await page.eval(`(() => { const s = document.querySelector('select[aria-label="Model provider"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'ollama'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      continue;
    }
    let did = false;
    for (const w of ["Yes, I'm new", 'Not interested', 'Use my own API key', 'Decide later', 'Skip tutorial', 'Skip', 'Continue anyway', 'Continue', 'Sounds fun']) {
      if (await press(byText([w]), 1)) { did = true; break; }
    }
    if (!did && !(await has('input[aria-label="Your name"]'))) await page.eval(`document.querySelector('[class*="card"]')?.click()`);
  }
  return false;
}
/** Small windows that may lie over a page: closed the way they offer. */
async function clear() {
  for (let i = 0; i < 6; i++) {
    if (!(await has('[role="dialog"]'))) return;
    note(`a window over the page: ${await page.eval(`document.querySelector('[role="dialog"]').innerText.replace(/\\s+/g, ' ').slice(0, 160)`)}`);
    await shot('dialog');
    if (!(await press(byText(['Close', 'Got it', 'Not now', 'OK', 'Later', 'Continue']), 1500))) await key('Escape');
    await sleep(900);
  }
}
const town = (ms) => until(() => has('[data-island-paused] canvas[data-seen]').catch(() => false), ms, 150);
const graphics = () => page.eval(`(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g?.getExtension('WEBGL_debug_renderer_info'); return g ? String(g.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : 'no webgl2'; })()`);
const desk = () => page.eval(`window.sei.islandDesktop.status()`);
const closePage = async () => { if (!(await press(q('[data-island-close]'), 2500))) await key('Escape'); await sleep(1200); };
const stays = () => page.eval(`(() => { const p = document.querySelector('[data-island-panel]'); return p ? p.getAttribute('data-island-panel') : null; })()`);

async function toIsland() {
  if (!(await press(byText(['Settings'])))) return false;
  await sleep(3000);
  desktop('settings-opened'); // does the system ask something here?
  if (!(await press(`() => [...document.querySelectorAll('[data-home-view-group] button, [data-home-view-group] [role="radio"]')].find((b) => b.innerText.trim() === 'Island')`))) { await shot('no-home-view'); return false; }
  return true;
}

async function main() {
  await sleep(500);
  // The sink catches a request that is made: one of our own first.
  run('curl', ['-sk', '-m', '8', 'https://us.i.posthog.com/']);
  check('the sink catches analytics requests (our own one)', await until(() => sink.some((x) => /posthog/.test(x.name)), 9000), JSON.stringify(sink));
  sink.length = 0;
  check('fresh: no data of an earlier Sei', !fs.existsSync(DATA));

  let flags = [];
  await start('first start');
  await sleep(2500);
  await shot('first-screen');
  desktop('first-start');
  if (MAC) {
    await sleep(8000);
    desktop('first-start-later'); // does the system ask something before anything was pressed?
    note(`sound devices: ${(run('system_profiler', ['SPAudioDataType']) ?? '').split('\n').map((l) => l.trim()).filter((l) => /:$|Default|Channels/.test(l)).join(' ')}`);
    if (process.env.FIRST_SCREEN_ONLY) return void (await quit('first screen'));
  }
  note(`graphics: ${await graphics()}`);
  check('gets through the first start without an account', await onboard(), (await text()).slice(0, 120));
  await sleep(2500);
  await clear();
  await shot('classic-home');

  let t = Date.now();
  check('Settings > Home view > Island', await toIsland());
  let seen = await town(60_000);
  if (!seen) {
    await shot('no-town');
    note(`no town as installed: ${(await text()).slice(0, 200)}`);
    await quit('without the town');
    flags = HELP;
    note('started again with software graphics allowed');
    await start('with software graphics', flags);
    await sleep(3000);
    await onboard();
    t = Date.now();
    seen = await town(120_000); // Island was chosen before, so it is the home already
    await sleep(8000);
  }
  check('the town is drawn', seen, flags.length ? 'only with software graphics allowed' : 'as installed');
  result.times.town_after_choosing_s = (Date.now() - t) / 1000;
  await sleep(4000);
  await shot('town-and-tour');
  check('the tour begins at step 1', (await page.eval(`document.querySelector('[data-island-tour]')?.getAttribute('data-island-tour') ?? null`)) === 'hello');
  await press(q('[data-tour-next]'), 5000);
  await sleep(2500);
  await shot('tour-step-2');
  await press(q('[data-tour-skip]'), 5000);
  await sleep(2000);
  await shot('town');
  note(`people: ${JSON.stringify(await page.eval(`[...document.querySelectorAll('[data-key^="face:"]')].map((b) => b.innerText.trim())`))}`);
  note(`frames: ${JSON.stringify(await page.eval(`(() => { const s = document.querySelector('[data-island-paused]').islandScene; return s ? { frames: s.stats.frames, size: s.stats.engine.cw + 'x' + s.stats.engine.ch } : null; })()`))}`);

  // Pages
  await press(q('[data-key="chat"]'));
  await sleep(1500);
  await shot('chat-box');
  if (!(await stays())) { await press(`() => document.querySelector('[data-island-quick-chat] button[aria-label="Chat"]')`, 4000); await sleep(2500); }
  check('the chat page opens', (await stays()) === 'chat', await stays());
  if (await press(q('[data-chat-composer] textarea'), 4000)) {
    const before = turns;
    await page.send('Input.insertText', { text: 'Hi! How is the island?' });
    await key('Enter');
    check('a companion answers', await until(async () => { const b = await page.eval(`document.body.innerText`); return [before + 1, before + 2].some((i) => b.includes(`(${i})`)); }, 60_000), `${turns} turns`);
  }
  await sleep(1000);
  await shot('chat');
  await closePage();
  for (const [name, find, kind] of [['arcade', q('[data-key="place:arcade"]'), 'arcade'], ['portal', q('[data-key="place:portal"]'), 'portal'], ['playtime', q('[data-key="star"]'), 'credits'], ['settings', q('[data-key="settings"]'), 'settings']]) {
    // A place in the town has a button for the keyboard; the corners are pressed with the mouse.
    if (name === 'arcade' || name === 'portal') { await page.eval(`(${find})()?.focus()`); await sleep(600); await shot(`${name}-label`); await key('Enter'); } else await press(find, 6000);
    await sleep(4000);
    check(`${name} opens`, (await stays()) === kind, await stays());
    await clear();
    await shot(name);
    if (name === 'settings') desktop('settings');
    if (name !== 'settings') await closePage();
  }

  // On the desktop
  const sw = '[data-island-desktop] [role="switch"]';
  check('the desktop switch is offered', await has(sw), JSON.stringify(await desk()));
  await press(q(sw), 5000);
  const on = await until(async () => { const d = await desk(); return d.state !== 'starting' && d.state !== 'off' ? d : null; }, 90_000);
  check('the island goes on the desktop', on?.state === 'on', JSON.stringify(on ?? (await desk())));
  await shot('settings-desktop-on');
  // The window is put away, so that the desktop can be seen.
  if (MAC) { if (run('osascript', ['-e', 'tell application "System Events" to set visible of process "Sei" to false'], 15_000) === null) note('the window could not be hidden here'); }
  else ps('(New-Object -ComObject Shell.Application).MinimizeAll()');
  await sleep(25_000);
  desktop('island-on-desktop');
  note(`on the desktop: ${JSON.stringify(await desk())}`);
  if (MAC) run('open', ['-a', APP]); else ps('(New-Object -ComObject Shell.Application).UndoMinimizeALL()');
  await sleep(2500);
  await press(q(sw), 8000);
  check('and off again', await until(async () => (await desk()).state === 'off', 20_000), JSON.stringify(await desk()));
  await sleep(1500);
  desktop('desktop-off');
  await closePage();

  // Game packs, with no account
  for (const game of ['stardew', 'minecraft']) {
    const r = await Promise.race([page.eval(`window.sei.gamePackEnsure('${game}').then((s) => s.kind + (s.message ? ': ' + s.message : ''), (e) => 'threw: ' + e.message)`).catch((e) => e.message), sleep(55_000).then(() => 'still downloading')]);
    check(`the ${game} pack downloads`, r === 'ready', r);
  }
  try { note(`packs on disk: ${fs.readdirSync(DATA, { recursive: true }).filter((f) => /pack\.json$/.test(f)).join(', ')}`); } catch { /* busy */ }
  check('no crash and no page error so far', page.open && !page.crashed && page.errors.length === 0, page.errors.join(' | '));
  await quit('first run');

  // Once more
  const t1 = await start('second start', flags);
  await sleep(1500);
  await shot('second-start');
  await press(byText(['Use my own API key']));
  // From the first picture on, small: does the sky change its colour?
  const film = [], back = await until(() => has('[data-island-paused] canvas[data-seen]').catch(() => false), 90_000, 30), shownAt = back && Date.now();
  for (const from = Date.now(); Date.now() - from < 10_000; ) {
    const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 60, clip: { x: 0, y: 0, width: 1000, height: 660, scale: 0.25 } });
    film.push((Date.now() - from) / 1000);
    fs.writeFileSync(path.join(OUT, `film-${String(film.length).padStart(2, '0')}.jpg`), Buffer.from(data, 'base64'));
    await sleep(film.length < 15 ? 20 : 600);
  }
  note(`film at ${film.join(' ')}`);
  result.times.second_start_town_s = (shownAt ?? Date.now()) / 1000 - t1 / 1000;
  check('the island is still the home after a restart', back, `${result.times.second_start_town_s} s from the start`);
  await sleep(4000);
  await shot('second-start-town');
  desktop('second-start');
  check('the tour does not come again', !(await has('[data-island-tour]')));
  check('no page error after the restart', page.open && !page.crashed && page.errors.length === 0, page.errors.join(' | '));
  await quit('second run');
}

try { await main(); } catch (err) { check('the run', false, String(err.stack ?? err).slice(0, 700)); if (page?.open) await shot('at-the-end'); desktop('at-the-end'); const p = pid(); if (p) process.kill(p, 'SIGKILL'); }
await sleep(1000);

// ---- what was sent, what broke
// A published version does send: there its requests have to arrive here, which shows that the sink works for the app too.
const asked = sink.some((x) => /posthog/.test(x.name));
if (process.env.FIRST_SCREEN_ONLY) check('a published version does reach the sink', asked, JSON.stringify(sink));
else check('no request to an analytics host (main process and page)', !sink.some((x) => /posthog/.test(x.name)) && ![...hosts].some((h) => /posthog/.test(h)), JSON.stringify(sink));
note(`hosts the page asked for: ${[...hosts].filter((h) => !/^(127\.|localhost)/.test(h)).join(', ') || 'none'}`);
const logs = fs.readdirSync(OUT).filter((f) => /^app-\d+\.log$/.test(f)).map((f) => fs.readFileSync(path.join(OUT, f), 'utf8')).join('\n');
const said = logs.split('\n').filter((l) => /analytics:/.test(l));
if (!process.env.FIRST_SCREEN_ONLY) check('the app says that it sends nothing', said.some((l) => /nothing is sent|analytics disabled/.test(l)), [...new Set(said)].join(' | '));
const asar = MAC ? path.join(APP, 'Contents/Resources/app.asar') : path.join(path.dirname(process.env.SEI_EXE), 'resources/app.asar');
try { note(`analytics hosts in the app: ${[...new Set([...fs.readFileSync(asar).toString('latin1').matchAll(/POSTHOG_HOST\s*=[^;\n]{0,90}/g)].map((m) => m[0]))].join(' | ')}`); } catch (err) { note(`asar: ${err.message}`); }
const dumps = [path.join(DATA, 'Crashpad'), ...(MAC ? [path.join(os.homedir(), 'Library/Logs/DiagnosticReports')] : [])]
  .flatMap((d) => { try { return fs.readdirSync(d, { recursive: true }).filter((f) => /\.dmp$|^Sei.*\.ips$/.test(f)); } catch { return []; } });
check('no crash reports', dumps.length === 0, dumps.join());
note('errors in the app output:\n' + [...new Set(logs.split('\n').filter((l) => /error|failed|exception/i.test(l)).map((l) => l.slice(0, 220)))].slice(0, 25).join('\n'));
const bad = Object.values(result.checks).filter((c) => !c.ok).length;
console.log(JSON.stringify(result.times), `${bad} failed`);
process.exit(bad ? 1 : 0);
