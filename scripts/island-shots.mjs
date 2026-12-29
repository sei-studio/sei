#!/usr/bin/env node
/**
 * The island home (T845) in the real app, headless: checks plus screenshots.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 1700x1000x24' node scripts/island-shots.mjs \
 *     [--out island-shots] [--saved island] [--only classic,island,fallback] [--size 1440x900] [--repo <other checkout>]
 *
 * Launches the built Electron app on a synthetic profile (startup-bench's
 * makeFixture) with a local stand-in for Ollama, so the quick chat goes
 * through the real chat path with no key and no network. Analytics are off.
 * Clicks land on the stand-in scene's known positions; with the real scene
 * in, `spot()` below has to follow it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const REPO = path.resolve(arg('repo', HERE));
const OUT = path.resolve(arg('out', 'island-shots'));
const ONLY = arg('only', 'classic,island,fallback').split(',');
const [W, H] = arg('size', '1440x900').split('x').map(Number);
const PROFILE = 'Sei Island';
const REPLY = 'I was just watching the clouds go by. Want to build something?';

fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

/** Answers /api/chat like Ollama, after a moment, and counts the turns. */
function startModel() {
  const seen = { chats: 0, lastUser: '' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const send = (o) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(o));
      };
      if (req.url === '/api/chat') {
        const p = JSON.parse(body);
        seen.chats += 1;
        seen.lastUser = JSON.stringify(p.messages?.filter((m) => m.role === 'user').at(-1)?.content ?? '');
        setTimeout(() => send({ message: { role: 'assistant', content: REPLY }, done: true, done_reason: 'stop' }), 1500);
      } else if (req.url === '/api/tags') send({ models: [{ name: 'stand-in' }] });
      else if (req.url === '/api/ps') send({ models: [] });
      else send({ capabilities: ['completion', 'tools', 'vision'] });
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, seen, port: server.address().port })));
}

function makeProfile(configHome, patch, chars = 3) {
  const root = path.join(configHome, PROFILE);
  execFileSync(path.join(HERE, 'node_modules/.bin/tsx'), [path.join(HERE, 'scripts/startup-bench/makeFixture.ts'), root, 'current', String(chars)], { stdio: 'ignore' });
  const profile = path.join(root, 'profiles/local');
  const file = path.join(profile, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const added = Object.fromEntries(['e4511df2-fd20-470b-9131-f8f9968e1c01', '25770cd6-a50b-409d-a7e2-6cc2026dd673'].map((id) => [id, true]));
  fs.writeFileSync(
    file,
    JSON.stringify({ ...cfg, added_world_ids: [...cfg.added_world_ids, ...Object.keys(added)], realistic_typing: false, ...patch }),
  );
  // Real pictures and a short history instead of the bench's filler bytes.
  for (const f of fs.readdirSync(path.join(profile, 'portraits'))) fs.rmSync(path.join(profile, 'portraits', f));
  for (const id of fs.readdirSync(path.join(profile, 'memory'))) {
    const rows = [
      { id: 'seed-1', role: 'user', text: 'hey, what are you up to?', ts: Date.now() - 7200_000 },
      { id: 'seed-2', role: 'companion', text: 'Counting boats. Three so far, one of them might be a log.', ts: Date.now() - 7190_000 },
    ];
    fs.writeFileSync(path.join(profile, 'memory', id, 'chat.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  return file;
}

let running = null;
async function launch(patch, extraArgs = [], chars) {
  const configHome = fs.mkdtempSync(path.join(tmpdir(), 'sei-island-'));
  const configFile = makeProfile(configHome, patch, chars);
  const app = await electron.launch({
    executablePath: path.join(HERE, 'node_modules/electron/dist/electron'),
    args: ['--no-sandbox', ...extraArgs, REPO],
    env: { ...process.env, POSTHOG_KEY: '', POSTHOG_HOST: '', XDG_CONFIG_HOME: configHome, SEI_DEV_USERDATA: PROFILE },
    timeout: 60_000,
  });
  let page = null;
  for (let i = 0; i < 200 && !page; i++) {
    for (const w of app.windows()) {
      if (/renderer\/index\.html$/.test(w.url().split('?')[0])) page = w;
    }
    if (!page) await new Promise((r) => setTimeout(r, 200));
  }
  if (!page) throw new Error('no app window');
  if (process.env.ISLAND_LOG) page.on('console', (m) => console.log(`  [${m.type()}] ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => check('no page error', false, String(e).slice(0, 200)));
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    for (const win of BrowserWindow.getAllWindows()) if (win.webContents.getURL().includes('renderer/index.html')) win.setContentSize(w, h);
  }, [W, H]);
  try {
    // A signed-out profile that is set up starts at the sign-in card; its
    // own-key line goes straight home.
    await page.getByRole('button', { name: /use my own API key/i }).click({ timeout: 60_000 });
    await page.waitForSelector('main', { timeout: 60_000 });
  } catch (err) {
    await page.screenshot({ path: path.join(OUT, 'did-not-start.png') }).catch(() => {});
    try { process.kill(app.process().pid, 'SIGKILL'); } catch { /* gone */ }
    throw err;
  }
  await page.waitForTimeout(2500);
  return (running = {
    app,
    page,
    configFile,
    async close() {
      await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))]).catch(() => {});
      try { process.kill(app.process().pid, 'SIGKILL'); } catch { /* gone */ }
      fs.rmSync(configHome, { recursive: true, force: true });
      running = null;
    },
  });
}

const shot = async (page, name) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};
const islandCode = (page) =>
  page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /IslandRoot/.test(n)).length);
const count = (page, sel) => page.locator(sel).count();
const PANEL = '[data-island-panel]';
const panelKind = async (page) => ((await count(page, PANEL)) ? page.locator(PANEL).getAttribute('data-island-panel') : null);
const paused = (page) => page.locator('[data-island-paused]').getAttribute('data-island-paused');

/** Where the stand-in scene draws a place (island/fakeScene/index.ts), unturned and unfocused. */
const SPOTS = {
  portal: [0, -34, 15], guild: [-24, -22, 12], campfire: [0, 4, 6], tower: [30, -20, 19], terminal: [-36, 4, 11],
  workshop: [36, 6, 9], yourHouse: [0, 30, 11], house1: [-26, 24, 10], house2: [-14, -8, 10], house3: [26, 24, 10],
  house4: [16, -8, 10], ground: [12, 14, 0],
};
async function clickTown(page, name) {
  const box = await page.locator('[data-island-paused] canvas').boundingBox();
  const s = Math.min(box.width / 130, box.height / 88);
  const [x, y, h] = SPOTS[name];
  await page.mouse.click(box.x + box.width / 2 + x * s, box.y + box.height / 2 + 12 + y * s * 0.72 - h * 0.75 * s);
  await page.waitForTimeout(500);
}

async function classic() {
  // --saved island: a build without the flag has to ignore the saved choice.
  const saved = arg('saved', '');
  const a = await launch(saved ? { home_view: saved } : {});
  check('classic: no island on screen', (await count(a.page, '[data-island-paused]')) === 0);
  check('classic: no island code fetched', (await islandCode(a.page)) === 0);
  check('classic: rail and party shown', (await count(a.page, 'nav[aria-label="Primary"]')) === 1);
  await a.page.waitForTimeout(6000);
  await shot(a.page, 'classic-home');
  await a.page.getByRole('button', { name: 'Settings' }).first().click();
  await a.page.waitForTimeout(1500);
  console.log(`     home view offered in Settings: ${(await count(a.page, '[data-home-view-group]')) === 1}`);
  await a.close();
}

async function island(model) {
  const local = { provider: 'ollama', provider_config: { ollama: { model: 'stand-in', base_url: `http://127.0.0.1:${model.port}` } } };
  const a = await launch({ home_view: 'island', ...local }, ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']);
  const { app, page } = a;
  await page.waitForSelector('[data-island-paused] canvas');
  check('island: on, drawing', (await paused(page)) === 'false');
  await shot(page, 'island-home');

  // Each building opens the right thing; Escape and Close bring the town back.
  for (const [spot, kind] of [['house1', 'character'], ['terminal', 'awaken'], ['yourHouse', 'settings']]) {
    await clickTown(page, spot);
    check(`${spot} opens ${kind}`, (await panelKind(page)) === kind, String(await panelKind(page)));
    check(`${kind}: town paused behind it`, (await paused(page)) === 'true');
    if (kind !== 'character') await shot(page, `panel-${kind}`);
    if (kind === 'awaken') await page.locator('[data-island-close]').click();
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check(`${kind}: closed`, (await panelKind(page)) === null && (await paused(page)) === 'false');
  }
  for (const [spot, action] of [['portal', 'play'], ['campfire', 'call'], ['tower', 'share']]) {
    await clickTown(page, spot);
    check(`${spot} asks who`, (await count(page, `[data-island-who="${action}"]`)) === 1);
    if (action === 'play') await shot(page, 'who-play');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    check(`${spot}: Escape closes the picker`, (await count(page, '[data-island-who]')) === 0);
  }
  await clickTown(page, 'ground');
  await page.waitForTimeout(1500);
  check('ground: no panel, no box', (await panelKind(page)) === null);
  await shot(page, 'walked');

  // Menu.
  await page.getByRole('button', { name: 'Menu' }).click();
  await shot(page, 'menu');
  await page.keyboard.press('Escape');

  // Quick chat: a click on her figure, send, the reply over her head.
  await page.locator('[aria-label="Party"] button').first().click();
  await page.waitForSelector('[data-island-quick-chat]');
  await shot(page, 'quick-chat');
  await page.locator('[data-island-quick-chat] input').fill('hello from the town');
  const before = model.seen.chats;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  await shot(page, 'quick-chat-typing');
  await page.getByText(REPLY).first().waitFor({ timeout: 20_000 }).catch(() => {});
  check('quick chat: reply shown', (await page.locator('[data-island-quick-chat]').innerText()).includes(REPLY));
  check('quick chat: went through the chat path', model.seen.chats > before && model.seen.lastUser.includes('hello from the town'));
  await shot(page, 'quick-chat-reply');

  // The full chat has the same lines; at this width it stands beside the town.
  await page.locator('[data-island-quick-chat]').getByRole('button', { name: 'Chat' }).click();
  await page.waitForSelector('[data-chat-composer]');
  check('chat panel: quick-chat lines are in the transcript', (await page.locator(PANEL).innerText()).includes('hello from the town'));
  const layout = await page.locator(PANEL).getAttribute('data-layout');
  check('chat panel: town drawing only beside it', (await paused(page)) === String(layout !== 'side'), layout);
  await shot(page, 'panel-chat');

  // Escape: a dialog first, typed text second, then the panel.
  await page.locator('[data-chat-composer] textarea').fill('half a sentence');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Escape with typed text keeps the chat', (await panelKind(page)) === 'chat');
  await page.locator('[data-chat-composer] textarea').fill('');
  await page.getByRole('button', { name: /games|play/i }).first().click().catch(() => {});
  await page.waitForTimeout(400);
  const modal = await count(page, '[aria-modal="true"]');
  if (modal) {
    await shot(page, 'dialog-over-panel');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    check('Escape closes the dialog, not the panel', (await count(page, '[aria-modal="true"]')) === 0 && (await panelKind(page)) === 'chat');
  } else check('games dialog opened over the chat panel', false);

  // One place back: chat, her page, Back to the chat, Back to the town.
  await page.locator(PANEL).getByRole('button', { name: 'Profile' }).last().click();
  await page.waitForTimeout(600);
  check('chat to her page', (await panelKind(page)) === 'character');
  await shot(page, 'panel-character');
  await page.locator('[data-island-back]').click();
  await page.waitForTimeout(400);
  check('Back returns to the chat', (await panelKind(page)) === 'chat');
  check('no second Back', (await count(page, '[data-island-back]')) === 0);

  // Account switch: what main sends, through the real handlers.
  const send = (channel, payload) =>
    app.evaluate(({ BrowserWindow }, [c, p]) => {
      for (const win of BrowserWindow.getAllWindows()) if (win.webContents.getURL().includes('renderer/index.html')) win.webContents.send(c, p);
    }, [channel, payload]);
  await shot(page, 'account-switch-before');
  await send('app:scope-ending');
  await page.waitForTimeout(100);
  await send('app:scope-changed', { scope: 'local', reason: 'switch' });
  await page.waitForTimeout(1500);
  check('account switch closes the chat panel', (await panelKind(page)) === null);
  await shot(page, 'account-switch-after');
  await clickTown(page, 'yourHouse');
  await send('app:scope-ending');
  await send('app:scope-changed', { scope: 'local', reason: 'switch' });
  await page.waitForTimeout(1500);
  check('account switch closes Settings', (await panelKind(page)) === null);

  // Window hidden and shown again.
  const win = (fn) =>
    app.evaluate(({ BrowserWindow }, f) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('renderer/index.html')) w[f]();
    }, fn);
  await win('hide');
  await page.waitForTimeout(300);
  check('window hidden: paused', (await paused(page)) === 'true');
  await win('show');
  await page.waitForTimeout(300);
  check('window shown: drawing', (await paused(page)) === 'false');

  // Side rail, then back to classic from the menu; both are saved.
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('menuitemcheckbox').click();
  await page.waitForTimeout(500);
  check('side rail shows', (await count(page, 'nav[aria-label="Primary"]')) === 1);
  await shot(page, 'island-with-rail');
  await page.getByRole('menuitem', { name: 'Classic home' }).click();
  await page.waitForTimeout(800);
  check('back to classic', (await count(page, '[data-island-paused]')) === 0);
  const saved = JSON.parse(fs.readFileSync(a.configFile, 'utf8'));
  check('choices saved', saved.home_view === 'classic' && saved.island_rail === true, `${saved.home_view}/${saved.island_rail}`);
  // And forward again from Settings.
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.locator('[data-home-view-group]').scrollIntoViewIfNeeded();
  await shot(page, 'settings-classic');
  await page.locator('[data-home-view-group]').getByText('Island', { exact: true }).click();
  await page.waitForTimeout(1000);
  check('Settings switches to the island and stays open', (await panelKind(page)) === 'settings');
  await a.close();
}

async function fallback() {
  const a = await launch({ home_view: 'island' }, ['--disable-3d-apis']);
  check('no WebGL: classic home', (await count(a.page, '[data-island-paused]')) === 0 && (await count(a.page, 'nav[aria-label="Primary"]')) === 1);
  check('no WebGL: the choice stays saved', JSON.parse(fs.readFileSync(a.configFile, 'utf8')).home_view === 'island');
  await shot(a.page, 'fallback-classic');
  await a.close();
}

const model = await startModel();
try {
  if (ONLY.includes('classic')) await classic();
  if (ONLY.includes('island')) await island(model);
  if (ONLY.includes('fallback')) await fallback();
} catch (err) {
  failed += 1;
  console.error(err);
  await running?.page.screenshot({ path: path.join(OUT, 'stopped-here.png') }).catch(() => {});
  await running?.close();
} finally {
  model.server.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
