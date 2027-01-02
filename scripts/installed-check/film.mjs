/**
 * Films the INSTALLED island test build on a Mac, segment by segment; see .github/workflows/island-installed-check.yml.
 * SEGMENTS: which ones. Result: $OUT/*.mov or *.mp4, and $OUT/result.json with what happened at which second.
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
// These machines have "reduce motion" on: water, fire and the camera would stand still.
const FLAGS = ['--force-prefers-no-reduced-motion'];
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

/** What a mouse position has to be multiplied with (see sharp). */
let kf = 1;
async function connect(url) {
  const ws = new WebSocket(url), waiting = new Map();
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = () => x(new Error('no debugging socket')); });
  let id = 0;
  const p = { open: true, crashed: false, errors: [], on: {} };
  p.send = (method, params = {}, ms = 60_000) => new Promise((r, x) => {
    const i = ++id, t = setTimeout(() => { waiting.delete(i); x(new Error(`${method}: no answer`)); }, ms);
    waiting.set(i, (m) => { clearTimeout(t); m.error ? x(new Error(`${method}: ${m.error.message}`)) : r(m.result); });
    if (kf !== 1 && method === 'Input.dispatchMouseEvent') params = { ...params, x: params.x * kf, y: params.y * kf };
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  ws.onclose = () => { p.open = false; };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
    else if (p.on[m.method]) p.on[m.method](m.params);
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


// ---- the pointer: drawn in the page, since the real one does not move with the debugging port

const POINTER = `(() => {
  if (window.__ptr || !document.documentElement) return;
  const e = document.createElement('div');
  const S = { position: 'fixed', left: '0', top: '0', width: '30px', height: '36px', zIndex: '2147483647', pointerEvents: 'none', willChange: 'transform', display: 'none' };
  for (const k in S) e.style[k] = S[k];
  e.innerHTML = '<svg width="30" height="36" viewBox="0 0 20 24" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))"><path d="M2 1.5v17l4.1-3.9 2.7 6.3 3.1-1.3-2.7-6.2h5.7z" fill="#000" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  document.documentElement.appendChild(e);
  const p = (window.__ptr = { x: innerWidth * 0.55, y: innerHeight * 0.8, s: 1, e });
  p.draw = () => { e.style.transform = 'translate(' + (p.x - 3) + 'px,' + (p.y - 2) + 'px) scale(' + p.s + ')'; e.style.transformOrigin = '3px 2px'; };
  p.show = (on) => { e.style.display = on ? 'block' : 'none'; p.draw(); };
  p.to = (x, y, ms) => { const x0 = p.x, y0 = p.y, t0 = performance.now(); const f = (t) => { const k = Math.min(1, Math.max(0, (t - t0) / ms)), q = k * k * k * (k * (6 * k - 15) + 10); p.x = x0 + (x - x0) * q; p.y = y0 + (y - y0) * q; p.draw(); if (k < 1) requestAnimationFrame(f); }; requestAnimationFrame(f); };
  p.tap = () => { p.s = 0.82; p.draw(); setTimeout(() => { p.s = 1; p.draw(); }, 130); };
})()`;
const pointer = async (on) => { await page.eval(POINTER); await page.eval(`window.__ptr.show(${on})`); };
let px = 600, py = 500;
async function glide(x, y, ms) {
  ({ 0: px, 1: py } = await page.eval(`[__ptr.x, __ptr.y]`));
  const far = Math.hypot(x - px, y - py), took = ms ?? Math.min(1300, 420 + far * 0.9), t0 = Date.now(), x0 = px, y0 = py;
  await page.eval(`__ptr.to(${x}, ${y}, ${took})`);
  for (;;) {
    const k = Math.min(1, (Date.now() - t0) / took), e = k * k * k * (k * (6 * k - 15) + 10);
    void page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x - x0) * e, y: y0 + (y - y0) * e }).catch(() => {});
    if (k >= 1) break;
    await sleep(33);
  }
  await sleep(180);
}
async function clickAt([x, y]) {
  await glide(x, y);
  await page.eval(`__ptr.tap()`);
  for (const type of ['mousePressed', 'mouseReleased']) { await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(60); }
}
async function clickOn(find, ms = 8000) {
  const at = await until(() => spot(find).catch(() => null), ms);
  if (!at) { mark(`NOT FOUND: ${find.slice(0, 80)}`); return false; }
  await clickAt(at);
  return true;
}

// ---- the recorder: three ways, the one with the most different pictures in the trial is used

const sh = (cmd, args, ms = 120_000) => { try { return execFileSync(cmd, args, { timeout: ms, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 }); } catch (e) { return `ERR ${String(e.stderr ?? e.message).slice(-600)}`; } };
const ff = (args, ms = 180_000) => { const log = path.join(OUT, 'ff.txt'); try { execFileSync('sh', ['-c', 'exec ffmpeg -hide_banner -nostdin "$@" > "$LOG" 2>&1', 'sh', ...args], { timeout: ms, env: { ...process.env, LOG: log } }); } catch { /* read below */ } const s = fs.readFileSync(log, 'utf8'); fs.rmSync(log); return s; };
const WAYS = {
  screencapture: {
    ext: 'mov',
    start: (file) => spawn('screencapture', ['-v', '-x', file], { stdio: ['pipe', 'ignore', 'ignore'] }),
    stop: (p) => p.kill('SIGINT'),
  },
  avfoundation: {
    ext: 'mkv',
    start: (file) => spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'avfoundation', '-framerate', '60', '-capture_cursor', '0', '-pixel_format', 'nv12', '-i', 'Capture screen 0:none', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '15', '-g', '60', '-pix_fmt', 'yuv420p', file], { stdio: ['pipe', 'ignore', fs.openSync(path.join(OUT, 'avf.log'), 'a')] }),
    stop: (p) => p.stdin.write('q'),
  },
};
/** The page itself over the debugging port: no desktop, but it needs no permission. */
const cast = { on: false, dir: '', shots: [] };
function castStart(file) {
  cast.dir = file.replace(/\.\w+$/, '-frames'); cast.shots = []; cast.on = true; fs.mkdirSync(cast.dir);
  page.on['Page.screencastFrame'] = (m) => {
    void page.send('Page.screencastFrameAck', { sessionId: m.sessionId }).catch(() => {});
    if (!cast.on) return;
    const f = `${String(cast.shots.length).padStart(5, '0')}.jpg`; cast.shots.push([f, m.metadata.timestamp]); fs.writeFile(path.join(cast.dir, f), Buffer.from(m.data, 'base64'), () => {});
  };
  return page.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
}
async function castStop(file) {
  cast.on = false; await page.send('Page.stopScreencast'); await sleep(300);
  const list = cast.shots.map(([f, t], i) => `file '${path.join(cast.dir, f)}'\nduration ${Math.max(0.001, (cast.shots[i + 1]?.[1] ?? t + 0.05) - t).toFixed(4)}`).join('\n');
  fs.writeFileSync(path.join(cast.dir, 'list.txt'), list);
  ff(['-y', '-f', 'concat', '-safe', '0', '-i', path.join(cast.dir, 'list.txt'), '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-r', '60', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', file]);
  const n = cast.shots.length, s = cast.shots.at(-1)[1] - cast.shots[0][1];
  fs.rmSync(cast.dir, { recursive: true });
  note(`screencast: ${n} pictures in ${s.toFixed(1)} s`);
}
let way = 'screencapture', now = null, startedAt = 0;
const mark = (s) => { const t = (Date.now() - startedAt) / 1000; if (now) now.marks.push([+t.toFixed(1), s]); console.log(`     ${now?.name ?? ''} ${t.toFixed(1)} ${s}`); save(); };
async function record(name, f, again = false) {
  const file = path.join(OUT, `${name}.${way === 'cast' ? 'mp4' : WAYS[way].ext}`);
  let p = null, gone = null;
  if (way === 'cast') await castStart(file);
  else { p = WAYS[way].start(file); gone = new Promise((r) => p.on('exit', r)); await sleep(way === 'avfoundation' ? 1600 : 1200); }
  startedAt = Date.now(); now = { name, way, marks: [] }; (result.segments ??= []).push(now);
  await sleep(700);
  try { await f(); } catch (err) { mark(`FAULT ${String(err.message).slice(0, 200)}`); }
  await sleep(500);
  mark('end');
  if (p) { WAYS[way].stop(p); let done = false, last = -1, since = 0;
    void gone.then(() => { done = true; });
    // It writes the file and then does not always go: ended when the file has not grown for a while.
    await until(() => { const b = fs.existsSync(file) ? fs.statSync(file).size : 0; if (b !== last) { last = b; since = Date.now(); } return done || (b > 0 && Date.now() - since > 4000); }, 40_000);
    if (!done) p.kill('SIGKILL'); } else await castStop(file);
  now.bytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (p && now.bytes) {
    const s = ff(['-i', file, '-vf', 'mpdecimate=hi=64:lo=64:frac=0', '-an', '-fps_mode', 'passthrough', '-f', 'null', '-']);
    now.info = s.match(/Stream #0.*Video.*/)?.[0]?.slice(0, 220); now.seconds = s.match(/Duration: ([\d:.]+)/)?.[1]; now.different = Number([...s.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
    const [h, m, sec] = (now.seconds ?? '0:0:1').split(':').map(Number); now.fps = +(now.different / Math.max(0.1, h * 3600 + m * 60 + sec)).toFixed(1);
  }
  const done = now; now = null;
  if (p && !done.bytes && !again) { note(`${name}: no file, once more`); return record(name, f, true); }
  note(`${name}: ${JSON.stringify({ ...done, marks: undefined })}`);
  return done;
}

// ---- the window

/**
 * The page at 1280x720 with two pixels for each, like on a Mac's own screen, over the whole 1920x1080 screen. Mouse positions stay in
 * page pixels; whether they do is looked at, and if not the plain picture is used.
 */
let sharpOn = false, sharpWay = 0;
async function sharp(on) {
  if (on === sharpOn) return true;
  if (!on) { await page.send('Emulation.clearDeviceMetricsOverride'); kf = 1; sharpOn = false; await sleep(1500); return true; }
  if (sharpWay === 3) return false;
  const s = await page.eval(`({ w: innerWidth, h: innerHeight })`);
  for (sharpWay ||= 1; sharpWay < 3; sharpWay++) {
    kf = 1;
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 2, mobile: false, scale: s.w / 1280, screenWidth: 1280, screenHeight: 720, dontSetVisibleSize: sharpWay === 1 });
    if (sharpWay === 2) await page.send('Emulation.setVisibleSize', { width: s.w, height: s.h }).catch((e) => note(e.message));
    sharpOn = true; await sleep(2500);
    const probe = async () => {
      await page.eval(`(window.__at = null, addEventListener('mousemove', (e) => { window.__at = [e.clientX, e.clientY]; }, { once: true, capture: true }))`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300 + Math.random() * 20, y: 90 }); await sleep(400);
      const x = 600; await page.eval(`(window.__at = null, addEventListener('mousemove', (e) => { window.__at = [e.clientX, e.clientY]; }, { once: true, capture: true }))`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 120 }); await sleep(400);
      return page.eval(`window.__at`);
    };
    const first = await probe();
    if (first?.[0] > 50) kf = 600 / first[0];
    const at = await probe(), now = await size();
    desktop(`sharp-${sharpWay}`);
    // Is there a picture down to the last corner? An empty one has a single colour.
    const shot = path.join(OUT, `${String(n).padStart(2, '0')}-screen-sharp-${sharpWay}.png`), raw = path.join(OUT, 'corner.raw');
    ff(['-y', '-i', shot, '-vf', `crop=300:120:${s.w - 700}:${s.h - 130}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
    const px = fs.existsSync(raw) ? fs.readFileSync(raw) : Buffer.alloc(3); fs.rmSync(raw, { force: true });
    let other = 0; for (let i = 3; i < px.length; i += 3) if (px[i] !== px[0] || px[i + 1] !== px[1]) other += 1;
    note(`sharp ${sharpWay}: ${JSON.stringify(now)}, factor ${kf}, 600,120 arrives at ${JSON.stringify(at)}, corner has ${other} other pixels`);
    if (now.w === 1280 && at && Math.abs(at[0] - 600) < 2 && Math.abs(at[1] - 120) < 2 && other > 500) return true;
    await page.send('Emulation.clearDeviceMetricsOverride'); kf = 1; sharpOn = false; await sleep(1200);
  }
  note('sharp does not work here: a smaller screen instead');
  await full(false); display('1280x720'); await sleep(2500); await full(true);
  return false;
}
const display = (...a) => { const o = run(path.join(process.cwd(), 'display'), a, 20_000) ?? 'no answer'; note(o.split('\n').slice(1).join(' ')); return o; };
/** The machine's own pointer, out of the picture at the right edge. */
const park = () => display('park');
const ui = (script) => run('osascript', ['-e', `tell application "System Events" to tell process "Sei" to ${script}`], 15_000);
const size = () => page.eval(`({ w: innerWidth, h: innerHeight, sw: screen.width, sh: screen.height, d: devicePixelRatio, x: screenX, y: screenY })`);
async function full(on) {
  const r = ui(`set value of attribute "AXFullScreen" of window 1 to ${on}`);
  await sleep(2500);
  note(`full screen ${on}: ${r === null ? 'not allowed' : 'asked'}, ${JSON.stringify(await size())}`);
}
async function place(x, y, w, h) {
  await page.eval(`(moveTo(${x}, ${y}), resizeTo(${w}, ${h}))`); await sleep(900);
  let s = await size();
  if (Math.abs(s.w - w) > 40) { ui(`set position of window 1 to {${x}, ${y}}`); ui(`set size of window 1 to {${w}, ${h}}`); await sleep(900); s = await size(); }
  note(`window ${x},${y} ${w}x${h}: ${JSON.stringify(s)}`);
}
/** The picture: as large as the screen. */
async function fill() {
  const s = await size();
  if (s.h >= s.sh - 2) { if (process.env.SHARP) await sharp(true); park(); return; }
  await full(true);
  const a = await size();
  if (a.h < a.sh - 2) await place(0, 0, a.sw, a.sh);
  if (process.env.SHARP) await sharp(true);
  park();
}
const windowed = async () => { await sharp(false); const s = await size(); if (s.h >= s.sh - 2) await full(false); };

// ---- the town

const SUI = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586', LYRA = 'e4511df2-fd20-470b-9131-f8f9968e1c01', MARV = '25770cd6-a50b-409d-a7e2-6cc2026dd673';
const STAGE = `document.querySelector('[data-island-paused]')`;
const buildings = () => page.eval(`(() => {
  const host = ${STAGE}, canvas = host.querySelector('canvas'), e = host.islandScene.stats.engine, r = canvas.getBoundingClientRect(), d = canvas.width / r.width;
  const look = e.look(...e.pixel(canvas.width / 2, canvas.height / 2), 4000), folk = e.drawn(), seen = new Map();
  for (let y = 4; y < r.height; y += 4) for (let x = 4; x < r.width; x += 4) {
    const [px, py] = e.pixel(x * d, y * d), b = e.items[(look(px, py)?.id ?? 255) - 1]?.building;
    if (!b || folk.some((f) => px >= f.x - 3 && px <= f.x + f.w + 3 && py >= f.y - 3 && py <= f.y + f.h + 3) || document.elementFromPoint(r.x + x, r.y + y) !== canvas) continue;
    if (!seen.has(b)) seen.set(b, []);
    seen.get(b).push([r.x + x, r.y + y]);
  }
  return Object.fromEntries([...seen].map(([b, l]) => { const all = new Set(l.map(String)), i = l.filter(([x, y]) => [[x - 4, y], [x + 4, y], [x, y - 4], [x, y + 4]].every((q) => all.has(String(q)))), m = i.length ? i : l, cx = m.reduce((a, q) => a + q[0], 0) / m.length, cy = m.reduce((a, q) => a + q[1], 0) / m.length; return [b, m.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy))[0]]; }));
})()`);
const me = () => page.eval(`(() => { const w = ${STAGE}.islandScene.crowd.all.get('player'); return w ? { x: w.x, y: w.y, pose: w.pose } : {}; })()`);
/** Free ground that can be seen, far from the player's figure: [page x, page y, tile x, tile y]. */
const ground = () => page.eval(`(() => {
  const host = ${STAGE}, s = host.islandScene, c = host.querySelector('canvas'), r = c.getBoundingClientRect(), d = c.width / r.width, e = s.stats.engine, m = s.crowd.map, folk = e.drawn(), out = [];
  for (let gx = -40; gx < 60; gx += 0.5) for (let gy = -40; gy < 60; gy += 0.5) {
    try {
      const z = m.heightAt(gx, gy), n = m.nearest(gx, gy, z, 0.3); if (!Number.isFinite(z) || !n) continue;
      const [px, py] = e.screen([gx, gy, z]), [ix, iy] = e.pixel(px, py), x = r.x + px / d, y = r.y + py / d;
      if (x < 60 || y < 90 || x > innerWidth - 60 || y > innerHeight - 60 || document.elementFromPoint(x, y) !== c) continue;
      const look = e.look(ix, iy, 6); let ok = true;
      for (const [a, b] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]]) if (look(ix + a, iy + b)?.id !== 0) ok = false;
      if (!ok || folk.some((f) => ix >= f.x - 8 && ix <= f.x + f.w + 8 && iy >= f.y - 8 && iy <= f.y + f.h + 8)) continue;
      out.push([x, y, gx, gy]);
    } catch {}
  }
  return out;
})()`);
async function walkSomewhere(from) {
  const g = await ground(), w = await me(), at = from ?? w;
  const far = g.map((p) => [Math.hypot(p[2] - at.x, p[3] - at.y), p]).filter(([d]) => d > 5 && d < 11).sort((a, b) => b[0] - a[0]);
  note(`free ground: ${g.length} spots, ${far.length} at the right distance; the figure: ${JSON.stringify(w)}`);
  const to = (far[far.length >> 2] ?? g.map((p) => [0, p])[0])?.[1];
  if (!to) return mark('NO free ground found');
  await clickAt(to);
  mark(`clicked free ground ${to.slice(2)}; the figure sets off`);
  await sleep(1200);
  await until(async () => (await me()).pose !== 'walk', 15_000, 200);
  const e = await me();
  mark(`the figure stands at ${e.x?.toFixed(1)}, ${e.y?.toFixed(1)}`);
}
const rest = async () => { const s = await size(); await glide(s.w * 0.24, s.h * 0.9, 300); };
const still = async () => { await until(() => page.eval(`(() => { const s = ${STAGE}?.islandScene, e = s?.stats.engine; return !!s && !s.glide && [...s.figures.values()].every(Boolean); })()`).catch(() => false), 20_000); };
async function home() {
  for (let i = 0; i < 4; i++) {
    const open = await page.eval(`!!document.querySelector('[data-island-panel], [role="dialog"], [data-island-box]')`);
    if (!open) break;
    await key('Escape'); await sleep(900);
    if (i > 1) await press(q('[data-island-close]'), 500);
  }
}
/** What the idle camera does, with the second it begins. */
async function moves(ms) {
  for (let had = '', end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const m = await page.eval(`(() => { const p = ${STAGE}.islandScene.idle?.pose; return p ? p.move + (p.turning ? ', turning' : '') : 'no camera'; })()`).catch(() => had);
    if (m !== had) mark(`camera: ${(had = m)}`);
  }
}
const fpsOfPage = () => page.eval(`new Promise((r) => { let n = 0; const s = ${STAGE}?.islandScene, f0 = s?.stats.frames, t0 = performance.now(); const f = (t) => { n += 1; t - t0 < 3000 ? requestAnimationFrame(f) : r({ page: Math.round(n / 3), town: Math.round((s?.stats.frames - f0) / 3) }); }; requestAnimationFrame(f); })`);
const openNow = () => page.eval(`(() => { const p = document.querySelector('[data-island-panel]'); const b = document.querySelector('[data-island-box]'); return p ? 'page ' + p.getAttribute('data-island-panel') : b ? 'box ' + b.getAttribute('data-island-box') : document.querySelector('[role="dialog"]') ? 'a box: ' + document.querySelector('[role="dialog"]').innerText.replace(/\\s+/g, ' ').slice(0, 80) : null; })()`);

async function visit(name, label, hold) {
  const at = (await buildings())[name];
  const before = await openNow();
  if (at) await clickAt(at);
  let open = at && (await until(async () => { const o = await openNow(); return o && o !== before ? o : null; }, 2500, 100));
  if (!open) { await page.eval(`document.querySelector('[data-key="place:${name}"]')?.focus()`); await sleep(300); await key('Enter'); await sleep(600); open = await openNow(); if (now) mark(`${label}: ${at ? 'the click did nothing' : 'not in sight'}, opened by keyboard`); }
  if (now) mark(`${label} open (${open})`);
  await sleep(hold);
  await home();
  if (now) mark(`${label} closed: back in the town`);
  await sleep(hold > 1500 ? 900 : 300);
}
const season = (s) => page.eval(`(localStorage.setItem('sei.islandSeason', '${s}'), window.sei.islandDesktop.set({ season: '${s}' }))`);
const snow = (on) => page.eval(`${STAGE}.islandScene.setWinter(${on})`);

const SEGMENTS = {
  async 'm1-town'() {
    await fill(); await home(); await still(); await pointer(true); await rest();
    await record(nameOf('m1-town'), async () => {
      mark('the town at rest');
      await sleep(1200);
      for (const [who, name, to] of [[SUI, 'Sui', 'bridge'], [MARV, 'Marv', 'campfire'], [LYRA, 'Lyra', 'jetty']]) {
        await page.eval(`void ${STAGE}.islandScene.walk('${who}', '${to}')`).catch((e) => mark(`${name} did not go: ${e.message}`)); mark(`${name} walks to the ${to} (sent by the script)`); await sleep(1900);
      }
      await sleep(1800);
      await walkSomewhere(); await sleep(700);
      await walkSomewhere(); await sleep(900);
      await clickOn(q('[data-key="view"]')); mark('view angle: flat'); await sleep(3200);
      await clickOn(q('[data-key="view"]')); mark('view angle: diagonal again'); await sleep(2800);
      await clickOn(q('[data-key="help"]')); mark('labels on'); await sleep(3500);
      await clickOn(q('[data-key="help"]')); mark('labels off'); await sleep(2500);
    });
  },
  async 'm2-places'() {
    await fill(); await home(); await still(); await pointer(true);
    const list = [['portal', 'Portal'], ['arcade', 'Arcade'], ['guild', 'Guild'], ['terminal', 'Terminal'], ['campfire', 'Campfire (call)'], ['yourHouse', 'Home']];
    note(`buildings in sight: ${JSON.stringify(await buildings())}`);
    for (const [n, l] of list) { await visit(n, l, 1400); await clear(); } // once before, so that every picture is there
    for (const n of ['house1', 'house2', 'house3', 'house4', 'house5']) {
      const at = (await buildings())[n]; if (!at) continue;
      await clickAt(at); await sleep(1500);
      const o = await openNow(); note(`${n}: ${o}`); await home(); await clear();
      if (/^page/.test(o ?? '')) { list.push([n, "a companion's house"]); break; }
    }
    await rest(); await sleep(1200);
    await record(nameOf('m2-places'), async () => { mark('the town'); await sleep(1500); for (const [n, l] of list) await visit(n, l, 2700); await sleep(1200); });
  },
  async 'm3-desktop'() {
    await windowed(); await home();
    const s = await size(); const w = Math.min(1180, s.sw - 120), h = Math.min(720, s.sh - 130);
    await place(Math.round((s.sw - w) / 2), Math.round((s.sh - h) / 2) - 10, w, h);
    await still(); await pointer(true); await rest(); park();
    await record(nameOf('m3-desktop'), async () => {
      mark('the app window on the plain desktop'); await sleep(2500);
      await clickOn(q('[data-key="desktop"]')); mark('pressed: island on the desktop');
      await until(async () => (await desk()).state === 'on', 40_000, 100); mark(`state ${(await desk()).state}`);
      await sleep(3500);
      if (ui('set value of attribute "AXMinimized" of window 1 to true') === null) { ui('set visible to false'); mark('hidden (could not be minimized)'); } else mark('window minimized: the island lies behind the icons');
      await sleep(19_000);
      if (ui('set value of attribute "AXMinimized" of window 1 to false') === null) run('open', ['-a', APP]); mark('the window is back'); await sleep(2500);
      await clickOn(q('[data-key="desktop"]')); mark('pressed: off');
      await until(async () => (await desk()).state === 'off', 20_000, 100); mark(`state ${(await desk()).state}`); await sleep(2000);
      if (ui('set value of attribute "AXMinimized" of window 1 to true') === null) ui('set visible to false'); mark('minimized: the plain desktop again'); await sleep(2500);
    });
    ui('set value of attribute "AXMinimized" of window 1 to false'); run('open', ['-a', APP]); await sleep(2000);
  },
  async 'm4-daynight'() {
    await fill(); await home(); await still(); await pointer(false);
    const time = (t) => page.eval(`${STAGE}.islandScene.setTime('${t}')`);
    await snow(false); await sleep(4000); await snow(true); await sleep(4000); await snow(false); await sleep(4000); await time('day'); await sleep(1500);
    await record(nameOf('m4-daynight'), async () => {
      mark('green season, day'); await sleep(5000);
      await time('night'); mark('evening falls: green, night'); await sleep(6000);
      await time('day'); mark('morning'); await sleep(3000);
      await snow(true); mark('snow'); await sleep(5000);
      await time('night'); mark('winter night'); await sleep(6000);
      await time('day'); mark('winter day'); await sleep(2500);
    });
    await snow(process.env.SEASON === 'winter');
  },
  async 'm5-idle'() {
    await fill(); await home(); await still(); await pointer(false);
    run('open', ['-a', APP]); await sleep(1500);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500, y: 300 });
    note(`focus: ${await page.eval(`document.hasFocus()`)}`);
    await sleep(5 * 60_000 - 6000);
    await record(nameOf('m5-idle'), async () => {
      mark('nobody has touched it for almost five minutes');
      const on = await until(() => page.eval(`/idle/i.test(document.querySelector('[data-island-paused]').className.replace(/stage/gi, '').replace(/_?Idle_stage/gi, '')) || !!${STAGE}.islandScene.idle`).catch(() => null), 15_000, 200);
      mark(`idle camera ${on ? 'on' : 'not seen by the script'}`);
      await moves(45_000);
    });
    // The same camera with shorter moves, so that one short film shows several of them.
    note(`shorter moves: ${await page.eval(`(() => { const r = ${STAGE}.islandScene.idle?.round; if (!r) return 'no'; r.seconds = 9; return 'yes'; })()`)}`);
    await record(nameOf('m5b-idle-short'), async () => { mark('moves of nine seconds instead of thirty'); await moves(60_000); });
  },
  async 'm6-sizes'() {
    await windowed(); await home();
    const s = await size(), W = s.sw - 60, H = s.sh - 90;
    await place(30, 50, W, H); await still(); await pointer(true);
    const before = await size();
    park();
    await page.eval(`window.__size = (w1, h1, ms) => new Promise((r) => { const w0 = outerWidth, h0 = outerHeight, t0 = performance.now(); const f = (t) => { const k = Math.min(1, (t - t0) / ms), q = k * k * (3 - 2 * k); resizeTo(Math.round(w0 + (w1 - w0) * q), Math.round(h0 + (h1 - h0) * q)); __ptr.x = innerWidth - 9; __ptr.y = innerHeight - 9; __ptr.draw(); k < 1 ? requestAnimationFrame(f) : r([outerWidth, outerHeight]); }; requestAnimationFrame(f); })`);
    await glide(before.w - 9, before.h - 9, 300);
    await record(nameOf('m6-sizes'), async () => {
      mark('large window'); await sleep(2500);
      mark(`made small: ${await page.eval(`__size(1000, 560, 2600)`)}`); await sleep(3000);
      mark(`narrow and tall: ${await page.eval(`__size(1000, ${H}, 1800)`)}`); await sleep(2500);
      mark(`large again: ${await page.eval(`__size(${W}, ${H}, 2600)`)}`); await sleep(3000);
    });
  },
};
const PART = process.env.PART, nameOf = (s) => `${s}-${PART}`;

async function main() {
  await start('first start', FLAGS);
  await sleep(2500);
  check('first start', await onboard());
  await sleep(2000); await clear();
  for (const id of [LYRA, MARV])
    note(`a companion moves in: ${await page.eval(`window.sei.charsAddToLibrary('${id}').then(() => 'yes', (e) => 'no: ' + e.message)`)}`);
  check('island', await toIsland());
  check('town', await town(60_000));
  await sleep(2500);
  await press(q('[data-tour-skip]'), 6000);
  await sleep(1000);
  await season(process.env.SEASON);
  await quit('set up');
  // "Moved in" was seen: the signs over their houses would be in every picture.
  const cfgFile = path.join(DATA, 'profiles/local/config.json'), cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  cfg.island_seen = { ...cfg.island_seen, tour: 'done', homes: [...new Set([...(cfg.island_seen?.homes ?? []), SUI, LYRA, MARV])] };
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));

  page = null;
  await start('second start', FLAGS); await sleep(1500);
  page.on = page.on ?? {};
  await press(byText(['Use my own API key']), 6000);
  check('town again', await town(60_000));
  await sleep(6000); await clear();
  note(`reduced motion: ${await page.eval(`matchMedia('(prefers-reduced-motion: reduce)').matches`)}`);
  note(`people: ${JSON.stringify(await page.eval(`[...document.querySelectorAll('[data-key^="face:"]')].map((b) => b.innerText.trim())`))} ${JSON.stringify(await me())}`);
  note(`desktop: ${JSON.stringify(await size())}`);
  await fill(); await still(); await pointer(true);
  const f0 = fpsOfPage(); await glide(500, 600, 1400); await glide(700, 600, 1200); note(`pictures a second with the pointer on the move: ${JSON.stringify(await f0)}`);

  for (const s of process.env.SEGMENTS.split(' ')) {
    if (s.startsWith('mode:')) { await windowed(); display(s.slice(5)); await sleep(3000); continue; }
    try { await SEGMENTS[s](); } catch (err) { now = null; note(`${s}: ${String(err.stack ?? err).slice(0, 400)}`); desktop(`${s}-fault`); }
  }
  desktop('last');
  check('no page error', page.open && !page.crashed && page.errors.length === 0, page.errors.join(' | '));
  await quit('the end');
}
try { await main(); } catch (err) { check('the run', false, String(err.stack ?? err).slice(0, 700)); if (page?.open) await shot('at-the-end'); desktop('at-the-end'); const p = pid(); if (p) process.kill(p, 'SIGKILL'); }
check('no request to an analytics host', !sink.some((x) => /posthog/.test(x.name)) && ![...hosts].some((h) => /posthog/.test(h)), JSON.stringify(sink));
save();
process.exit(0);
