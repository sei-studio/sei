#!/usr/bin/env node
/**
 * The island home (T845) in the real app, headless: checks plus screenshots.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 1700x1000x24' node scripts/island-shots.mjs \
 *     [--out island-shots] [--saved island] [--only classic,buildings,look,ways,sides,views,chat,roofs,life,rest,forms,words,memory,crowd,restart,small,fallback] [--size 1440x900] [--repo <other checkout>] [--faces <folder>] [--cast people.json with --only crowd]
 *
 * Launches the built Electron app on a synthetic profile with a local stand-in
 * for Ollama (island-app.mjs), so the quick chat goes through the real chat
 * path with no key and no network. A real mouse clicks on what is drawn: the
 * places are read from the picture. Every part starts its own app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  buildingSpots, frames, groundSpot, HERE, launch, localModel, LYRA, MARV, personAt, personSpot, REPLY, running, side, SOFT_GL, startModel, SUI, townReady,
} from './island-app.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const OUT = path.resolve(arg('out', 'island-shots'));
const ONLY = arg('only', 'classic,buildings,look,ways,sides,views,chat,roofs,life,rest,forms,words,memory,crowd,restart,small,fallback').split(',');
const SIZE = arg('size', '1440x900').split('x').map(Number);

fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}
// --faces <folder with face-sui.png, face-lyra.png, face-marv.png>. Without it nobody has a portrait file, and the
// app fetches them from the public library while the pictures are taken.
const FACES = arg('faces', '');
const faces = FACES ? { [SUI]: path.join(FACES, 'face-sui.png'), [LYRA]: path.join(FACES, 'face-lyra.png'), [MARV]: path.join(FACES, 'face-marv.png') } : {};
const start = (o) =>
  launch({ faces, size: SIZE, hour: 12, repo: path.resolve(arg('repo', HERE)), onPageError: (e) => check('no page error', false, e), ...o });
const startIsland = (o = {}) => start({ ...o, args: SOFT_GL, config: { home_view: 'island', ...localModel(model), ...o.config } });

const shot = async (page, name) => {
  await page.waitForTimeout(500);
  // Without a graphics card, on a busy machine, one picture can take very long.
  const t0 = Date.now();
  await page.screenshot({ path: path.join(OUT, `${name}.png`), timeout: 120_000 });
  if (Date.now() - t0 > 10_000) console.log(`     ${name}: the picture took ${Math.round((Date.now() - t0) / 1000)} s`);
};
const islandCode = (page) =>
  page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /IslandRoot/.test(n)).length);
const count = (page, sel) => page.locator(sel).count();
const PANEL = '[data-island-panel]';
const PICKER = '[aria-labelledby="games-picker-title"]';
const panelKind = async (page) => ((await count(page, PANEL)) ? page.locator(PANEL).getAttribute('data-island-panel') : null);
const paused = (page) => page.locator('[data-island-paused]').getAttribute('data-island-paused');

async function clickBuilding(page, name) {
  await townReady(page);
  const at = (await buildingSpots(page))[name];
  if (!at) throw new Error(`${name} is not in sight`);
  await page.mouse.click(...at);
  await page.waitForTimeout(500);
}

/** The player's house has two things in it. */
async function fromHouse(page, item) {
  await clickBuilding(page, 'yourHouse');
  await page.locator('[data-island-box="your-house"]').getByRole('menuitem', { name: item }).click();
  await page.waitForTimeout(500);
}

async function classic() {
  // --saved island: a build without the flag has to ignore the saved choice.
  const saved = arg('saved', '');
  const { page, close } = await start({ config: saved ? { home_view: saved } : {} });
  check('classic: no island on screen', (await count(page, '[data-island-paused]')) === 0);
  check('classic: no island code fetched', (await islandCode(page)) === 0);
  check('classic: rail and party shown', (await count(page, 'nav[aria-label="Primary"]')) === 1);
  await page.waitForTimeout(6000);
  await shot(page, 'classic-home');
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.waitForTimeout(1500);
  console.log(`     home view offered in Settings: ${(await count(page, '[data-home-view-group]')) === 1}`);
  await close();
}

const PLAN = `# Memory\n\n- [${new Date(Date.now() - 3 * 3600_000).toISOString()}] Plan for next time in Minecraft: finish the roof of the lake house\n`;

/** Every building, from the side the island starts on. */
async function buildings() {
  const { page, close } = await startIsland();
  await townReady(page);
  check('island: on, drawing', (await paused(page)) === 'false');
  await shot(page, 'island-home');

  for (const [spot, kind] of [['house1', 'character'], ['terminal', 'awaken'], ['yourHouse', 'settings']]) {
    if (spot === 'yourHouse') await fromHouse(page, 'Settings');
    else await clickBuilding(page, spot);
    check(`${spot} opens ${kind}`, (await panelKind(page)) === kind, String(await panelKind(page)));
    check(`${kind}: town paused behind it`, (await paused(page)) === 'true');
    await shot(page, `panel-${kind}`);
    if (kind === 'character') check('house 1 is Sui’s', (await page.locator(PANEL).innerText()).includes('Sui'));
    if (kind === 'awaken') await page.locator('[data-island-close]').click();
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check(`${kind}: closed`, (await panelKind(page)) === null && (await paused(page)) === 'false');
  }
  for (const [spot, sel] of [
    ['portal', '[data-portal="all"]'], ['arcade', '[data-arcade]'], ['campfire', '[data-island-box="call"]'], ['tower', '[data-companion-switch]'],
    ['guild', '[data-island-box="guild"]'], ['workshop', '[data-island-box="workshop"]'], ['house4', '[data-island-box="empty-house"]'],
  ]) {
    const before = await personAt(page, 'player');
    await clickBuilding(page, spot);
    check(`${spot} opens at once, and asks nothing`, (await count(page, sel)) === 1);
    const now = await personAt(page, 'player');
    check(`${spot}: nobody had to walk`, before.x === now.x && before.y === now.y);
    await shot(page, `box-${spot}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    check(`${spot}: Escape closes it`, (await count(page, sel)) === 0);
  }

  // The portal has another companion one click away.
  await clickBuilding(page, 'portal');
  await page.locator('[data-portal-game="minecraft"]').first().click();
  await page.waitForTimeout(800);
  await page.locator('[data-companions]').getByRole('button', { name: 'Lyra' }).click();
  check('portal, Lyra: the game is open with her', (await page.locator('[data-companions] [aria-pressed="true"]').getAttribute('aria-label')) === 'Lyra');
  await shot(page, 'games');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  check('portal: Escape shows all games again', (await count(page, '[data-portal="all"]')) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  await close();
}

/** Walking, and what the controls in the corners open. */
async function ways() {
  const { page, close } = await startIsland();
  // Anywhere else than a building: walk there.
  await townReady(page);
  const a = await personAt(page, 'player');
  await page.mouse.click(...(await groundSpot(page, 5.7, 7.2)));
  await page.waitForTimeout(1200);
  await shot(page, 'walking');
  await page.waitForFunction(() => !document.querySelector('[data-island-paused]').islandScene.crowd.moving, null, { timeout: 60_000 });
  const b = await personAt(page, 'player');
  check('ground: the player walked there', Math.hypot(b.x - 5.7, b.y - 7.2) < 0.7 && Math.hypot(a.x - b.x, a.y - b.y) > 1, `${b.x.toFixed(1)},${b.y.toFixed(1)}`);
  check('ground: no panel, no box', (await panelKind(page)) === null && (await count(page, '[data-island-box]')) === 0);
  await shot(page, 'walked');

  const press = async (key) => { await page.locator(`[data-key="${key}"]`).click(); await page.waitForTimeout(800); };
  await press('settings');
  check('gear: opens Settings', (await panelKind(page)) === 'settings');
  await page.keyboard.press('Escape');
  await townReady(page);
  await press('you');
  check('the player, top left: opens their card', (await count(page, '[data-island-box="card"]')) === 1);
  await shot(page, 'card');
  await page.locator('[data-card-look]').click();
  await page.waitForTimeout(800);
  check('the card: leads to Your look', (await panelKind(page)) === 'look');
  await page.keyboard.press('Escape');
  await townReady(page);
  await press('chat');
  check('Chat: opens a chat', (await panelKind(page)) === 'chat');
  await shot(page, 'chat-rail');
  await page.locator('[data-island-rail]').getByRole('button', { name: 'Lyra' }).click();
  await page.waitForTimeout(800);
  check('Chat: one click changes to Lyra', /Lyra/.test(await page.locator(`${PANEL} header`).textContent()) && (await count(page, '[data-island-back]')) === 0);
  await page.keyboard.press('Escape');
  await townReady(page);
  await press('call');
  const callBox = page.locator('[data-island-box="call"]');
  check('Call: opens a small box with one button', (await callBox.count()) === 1 && (await count(page, '[data-island-call]')) === 1 && (await panelKind(page)) === null);
  check('Call: explains Backseat the first time', (await count(page, '[data-first-help]')) === 1);
  await callBox.getByRole('button', { name: 'Lyra', exact: true }).click();
  await page.waitForTimeout(500);
  check('Call: changing to Lyra calls nobody', (await panelKind(page)) === null && /Lyra/.test(await callBox.textContent()));
  await shot(page, 'call-box');
  await page.locator('[data-call-backseat]').click();
  await page.locator('[data-island-call]').click();
  await page.waitForTimeout(800);
  check('Backseat: opens the choice of a window', (await count(page, '[data-companion-switch]')) === 1);
  await shot(page, 'backseat');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Playtime' }).click();
  await page.waitForTimeout(800);
  check('star: opens Playtime', (await panelKind(page)) === 'credits');
  await shot(page, 'panel-credits');
  await page.keyboard.press('Escape');

  await close();
}

/** Your look: every way in and out, what each control does, and who walks in the town afterwards. */
async function look() {
  const { page, close, configFile, window } = await startIsland({ config: { preferred_name: 'Ann' } });
  const cfg = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const me = async () => (await personAt(page, 'player')).figure;
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  const pick = (name) => page.locator('#look-choices').getByRole('radio', { name, exact: true });
  const big = () => page.evaluate(() => document.querySelector('[data-crop="whole"]').toDataURL());
  await townReady(page);
  check('look: a new player has the plain figure', (await me()) === 'kai');

  await fromHouse(page, 'Your look');
  check('look: opens from the house', (await panelKind(page)) === 'look' && (await paused(page)) === 'true');
  await page.waitForTimeout(1500);
  await shot(page, 'look-open');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('look: Escape closes, nothing was made, nothing is saved', (await panelKind(page)) === null && cfg().island_look === undefined);

  await page.locator('[data-key="you"]').click();
  await page.locator('[data-card-look]').click();
  await page.waitForTimeout(500);
  check('look: opens from the card in the corner', (await panelKind(page)) === 'look');
  await page.locator(PANEL).getByRole('button', { name: 'Back' }).click();
  await townReady(page);
  await page.mouse.click(...(await personSpot(page, 'player')));
  await page.locator('[data-card-look]').click();
  await page.waitForTimeout(500);
  check('look: opens with a click on yourself', (await panelKind(page)) === 'look');

  // How long the window stands still while a tab draws its pictures.
  await page.evaluate(() => {
    window.__gap = 0;
    let last = performance.now();
    const tick = () => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; window.__on = requestAnimationFrame(tick); };
    tick();
  });
  await page.waitForTimeout(1500);
  const times = [`(at rest ${Math.round(await page.evaluate(() => window.__gap))})`];
  for (const name of ['Body', 'Face', 'Hair', 'Top', 'Bottom', 'Shoes', 'Hat', 'Extras']) {
    await page.evaluate(() => { window.__gap = 0; });
    const t0 = Date.now();
    await tab(name).click();
    const drawn = () => page.waitForFunction(() => [...document.querySelectorAll('#look-choices canvas')].every((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean)), null, { timeout: 60_000, polling: 50 });
    await drawn();
    times.push(`${name} ${Date.now() - t0}/${Math.round(await page.evaluate(() => window.__gap))}`);
    const cut = await page.evaluate(() => [...document.querySelectorAll('[data-island-panel] button, [data-island-panel] h1')].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent));
    check(`look: ${name} fits`, cut.length === 0, cut.join(', '));
    await page.mouse.move(700, 880);
    await shot(page, `look-${name.toLowerCase()}`);
  }
  await page.evaluate(() => cancelAnimationFrame(window.__on));
  console.log(`     ms until a tab is drawn / longest standstill: ${times.join(', ')}`);

  await tab('Hair').click();
  const before = await big();
  await pick('Long, wavy').click();
  await page.waitForTimeout(400);
  check('look: a choice shows on the figure and is marked', (await big()) !== before && (await pick('Long, wavy').getAttribute('aria-checked')) === 'true');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(400);
  check('look: Ctrl+Z takes it back', (await big()) === before);
  await pick('Afro').focus();
  await page.keyboard.press('ArrowRight');
  const next = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check('look: the arrow keys and Enter choose', (await pick(next).getAttribute('aria-checked')) === 'true' && next !== 'Afro', next);
  await pick('Hair color 5').click();
  await tab('Top').click();
  await pick('Kimono').click();
  await tab('Bottom').click();
  await page.waitForTimeout(300);
  check('look: a kimono offers no trousers and says so', (await page.locator('#look-choices').innerText()).startsWith('Your outfit already covers'));
  await shot(page, 'look-no-bottom');
  for (const s of ['right', 'back', 'left']) {
    await page.getByRole('button', { name: 'Turn left' }).click();
    await page.waitForTimeout(300);
    await shot(page, `look-side-${s}`);
  }
  await page.locator('[data-look-surprise]').click();
  await page.waitForTimeout(500);
  await shot(page, 'look-surprise');
  await page.getByRole('textbox', { name: 'Your name' }).fill('Anna');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('look: Escape in the name leaves the field, not the screen', (await panelKind(page)) === 'look');
  // A change just before Done, so that nothing is drawn ahead; then who is there in every picture from the first on.
  await tab('Hat').click();
  await pick('Beanie').click();
  await page.evaluate(() => {
    const s = document.querySelector('[data-island-paused]').islandScene;
    window.__drawn = [];
    s.on('drawn', () => { const f = s.crowd.all.get('player').person.figure; window.__drawn.push(s.figures.get(f) ? f : 'nobody'); });
  });
  await page.locator('[data-look-done]').click();
  await page.waitForTimeout(800);
  await townReady(page);
  const worn = await me();
  const drawn = await page.evaluate(() => window.__drawn);
  check('look: the new figure is in the first picture after Done', drawn.length > 0 && drawn.every((f) => f === worn) && worn.includes('Beanie'), `${drawn.length} pictures, ${new Set(drawn).size} figure`);
  check('look: Done, and that figure stands in the town', worn.startsWith('{') && isDeepStrictEqual(cfg().island_look, JSON.parse(worn)), worn.slice(0, 80));
  check('look: the name is the one the app uses', cfg().preferred_name === 'Anna');
  await shot(page, 'look-town');

  // The arrow keys: every key moves the figure that way on the screen.
  const way = {};
  for (const [key, dx, dy] of [['ArrowDown', 0, 1], ['ArrowLeft', -1, 0], ['ArrowUp', 0, -1], ['ArrowRight', 1, 0]]) {
    const a = await personSpot(page, 'player');
    await page.keyboard.down(key);
    // Held for a number of pictures, not for a time: a busy machine without a graphics card draws less than one a second.
    const from = await frames(page);
    for (let i = 0; i < 150 && (await frames(page)) < from + 6; i++) await page.waitForTimeout(100);
    await page.keyboard.up(key);
    await page.waitForFunction(() => !document.querySelector('[data-island-paused]').islandScene.crowd.moving, null, { timeout: 60_000 });
    const b = await personSpot(page, 'player');
    way[key] = Math.round((b[0] - a[0]) * dx + (b[1] - a[1]) * dy);
  }
  check('look: the arrow keys walk', Object.values(way).filter((v) => v > 8).length >= 3 && Object.values(way).every((v) => v > -8), JSON.stringify(way));

  await window('setContentSize', 1000, 560);
  await page.waitForTimeout(800);
  await fromHouse(page, 'Your look');
  await page.waitForTimeout(1200);
  await shot(page, 'look-small');
  const out = await page.evaluate(() => [...document.querySelectorAll('[data-island-panel] button, [data-island-panel] input')].filter((b) => { const r = b.getBoundingClientRect(); return !b.closest('#look-choices') && (r.right > innerWidth || r.bottom > innerHeight || r.x < 0 || r.y < 0); }).map((b) => b.textContent || b.getAttribute('aria-label')));
  check('look: at the smallest window every control is in sight', out.length === 0, out.join(', '));
  await close();
}

/** The island from its two sides: what is in sight, a click on each of it, and no way to its back. */
async function sides() {
  const { page, close } = await startIsland();
  await townReady(page);
  await page.evaluate(() => {
    window.__hits = [];
    document.querySelector('[data-island-paused]').islandScene.on('hit', (h) => window.__hits.push(h.id ?? h.kind));
  });
  const all = ['portal', 'guild', 'campfire', 'tower', 'terminal', 'workshop', 'yourHouse', 'house1', 'house2', 'house3', 'house4', 'house5'];
  const view = page.getByRole('button', { name: 'Flat or diagonal view' });
  for (let v = 0; v < 2; v++) {
    await townReady(page);
    const spots = await buildingSpots(page);
    const now = await side(page);
    console.log(`     side ${now}: hidden ${all.filter((b) => !spots[b]).join(', ') || 'none'}`);
    await shot(page, `side-${now}`);
    check(`side ${now}: the one it should be`, now === [0, 7][v]);
    const wrong = [];
    for (const b of Object.keys(spots)) {
      const at = (await buildingSpots(page))[b];
      if (!at) { wrong.push(`${b}: gone behind somebody`); continue; }
      await page.evaluate(() => { window.__hits.length = 0; });
      await page.mouse.click(...at);
      await page.waitForTimeout(400);
      const [hit] = await page.evaluate(() => window.__hits);
      const opened = (await panelKind(page)) ?? ((await count(page, '[data-island-box],[data-companion-switch],[data-island-quick-chat]')) ? 'box' : null);
      if (hit !== b || !opened) wrong.push(`${b}: hit ${hit}, opened ${opened}`);
      for (let k = 0; k < 3 && ((await panelKind(page)) || (await count(page, '[data-island-box],[data-companion-switch],[data-island-quick-chat]'))); k++) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(250);
      }
      await townReady(page);
    }
    check(`side ${now}: each of ${Object.keys(spots).length} buildings in sight opens at once`, wrong.length === 0, wrong.join('; '));
    // By keyboard, as somebody without a mouse would.
    if (v === 0) { await view.focus(); await page.keyboard.press('Enter'); }
  }
  // Long drags both ways, on the sky between the name and the buttons: it stops at the two sides, on the way there and at rest.
  await page.evaluate(() => { const s = document.querySelector('[data-island-paused]').islandScene; window.__yaw = [0, -45]; s.on('drawn', () => { const y = s.stats.engine.yaw; window.__yaw = [Math.min(window.__yaw[0], y), Math.max(window.__yaw[1], y)]; }); });
  for (const [from, to, want] of [[1300, 60, 0], [1300, 60, 0], [60, 1300, 7], [60, 1300, 7]]) {
    await page.mouse.move(from, SIZE[1] * 0.3);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(from + ((to - from) * i) / 12, SIZE[1] * 0.3);
    await page.mouse.up();
    await townReady(page);
    check(`dragged ${to < from ? 'left' : 'right'}: side ${want}`, (await side(page)) === want, `side ${await side(page)}`);
  }
  const range = await page.evaluate(() => window.__yaw);
  check('no picture past the two sides', range[0] >= -45 && range[1] <= 0, range.join(' to '));
  await close();
}

/** Quick chat on a turned island, the chat beside the town, Back, Escape, account switch, classic and back. */
async function chat() {
  const a = await startIsland({ memory: { [SUI]: PLAN } });
  const { page, configFile, close, push } = a;
  await townReady(page);

  // A real plan in the guild.
  await clickBuilding(page, 'guild');
  check('guild: shows the saved plan', (await page.locator('[data-island-box="guild"]').innerText()).includes('roof of the lake house'));
  await shot(page, 'box-guild-plan');
  await page.keyboard.press('Escape');

  // To the flat side with the one button for it.
  await page.getByRole('button', { name: 'Flat or diagonal view' }).click();
  await townReady(page);
  check('view button: the flat side', (await side(page)) === 7, `side ${await side(page)}`);
  await shot(page, 'turned');

  await page.mouse.click(...(await personSpot(page, SUI)));
  await page.waitForSelector('[data-island-quick-chat]');
  await townReady(page);
  await shot(page, 'quick-chat');
  await page.locator('[data-island-quick-chat] input').fill('hello from the town');
  const before = model.chats;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  await shot(page, 'quick-chat-typing');
  await page.getByText(REPLY).first().waitFor({ timeout: 20_000 }).catch(() => {});
  check('quick chat: reply shown', (await page.locator('[data-island-quick-chat]').innerText()).includes(REPLY));
  check('quick chat: went through the chat path', model.chats > before && model.lastUser.includes('hello from the town'));
  await page.waitForTimeout(800);
  await shot(page, 'quick-chat-reply');

  // The bubble and the field stay with her: on her way, and while the island turns under her.
  const gap = () =>
    page.evaluate((id) => {
      const host = document.querySelector('[data-island-paused]');
      const r = host.getBoundingClientRect();
      const head = host.islandScene.screenPos(id, 'over');
      const say = document.querySelector('[data-island-quick-chat] [aria-live]').getBoundingClientRect();
      const box = document.querySelector('[data-island-quick-chat] input').parentElement.parentElement.getBoundingClientRect();
      const foot = host.islandScene.screenPos(id, 'foot');
      const x = r.x + head.x;
      const side = document.querySelector('[data-island-quick-chat] [aria-live]').dataset.side;
      const mid = r.y + (head.y + foot.y) / 2;
      return {
        // Over her head, or beside the building with the point at her height.
        x, side, off: side === 'over' ? Math.round(r.y + head.y - 16 - say.bottom) : mid < say.top || mid > say.bottom ? 99 : 0, covers: x > box.left && x < box.right && r.y + foot.y > box.top + 2 && r.y + head.y < box.bottom,
        tail: side === 'over' ? x >= say.left && x <= say.right : side === 'right' ? x < say.left : x > say.right, inside: say.top >= r.top && box.bottom <= r.bottom && box.left >= r.left && box.right <= r.right,
      };
    }, SUI);
  const follow = async (name, ms) => {
    const seen = [];
    for (const t0 = Date.now(); Date.now() - t0 < ms; ) seen.push(await gap());
    const bad = seen.filter((g) => Math.abs(g.off) > 6 || g.covers || !g.tail || !g.inside);
    check(`${name}: bubble at her head, field off her`, bad.length === 0, bad.length ? JSON.stringify(bad[0]) : `${seen.length} looks`);
  };
  await page.evaluate((id) => void document.querySelector('[data-island-paused]').islandScene.walk(id, 'portal'), SUI);
  await follow('walking', 3500);
  await shot(page, 'quick-chat-walking');
  await follow('walking on', 3000);
  await page.evaluate(() => document.querySelector('[data-island-paused]').islandScene.turn(1));
  await follow('turning', 2500);
  await shot(page, 'quick-chat-turning');
  await townReady(page);
  // The field goes with her, so a click on it waits until she is there.
  await page.waitForFunction(() => !document.querySelector('[data-island-paused]').islandScene.crowd.moving, null, { timeout: 180_000 });

  // The full chat has the same lines; at this width it stands beside the town.
  await page.locator('[data-island-quick-chat]').getByRole('button', { name: 'Chat' }).click();
  await page.waitForSelector('[data-chat-composer]');
  check('chat panel: quick-chat lines are in the transcript', (await page.locator(PANEL).innerText()).includes('hello from the town'));
  const layout = await page.locator(PANEL).getAttribute('data-layout');
  check('chat panel: town drawing only beside it', (await paused(page)) === String(layout !== 'side'), layout);
  await page.waitForTimeout(1500);
  if (layout === 'side') {
    const left = (await page.locator(PANEL).boundingBox()).x;
    // Drawn without a graphics card, the way there takes a while.
    let x = 0;
    for (let i = 0; i < 40; i++) {
      [x] = await personSpot(page, SUI);
      if (Math.abs(x - left / 2) < 6) break;
      await page.waitForTimeout(250);
    }
    check('chat panel: she stands in the middle of what is left of the town', Math.abs(x - left / 2) < 6, `${Math.round(x)} of ${Math.round(left)}`);
  }
  await shot(page, 'panel-chat');

  // Escape: a dialog first, typed text second, then the panel.
  await page.locator('[data-chat-composer] textarea').fill('half a sentence');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Escape with typed text keeps the chat', (await panelKind(page)) === 'chat');
  await page.locator('[data-chat-composer] textarea').fill('');
  await page.locator(PANEL).getByRole('button', { name: /games|play/i }).first().click().catch(() => {});
  await page.waitForTimeout(400);
  if (await count(page, '[aria-modal="true"]')) {
    await shot(page, 'dialog-over-panel');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    check('Escape closes the dialog, not the panel', (await count(page, '[aria-modal="true"]')) === 0 && (await panelKind(page)) === 'chat');
  } else check('games dialog opened over the chat panel', false);

  // One place back: chat, her page, Back to the chat, Back to the town.
  await page.locator(PANEL).getByRole('button', { name: 'Profile' }).last().click();
  await page.waitForTimeout(600);
  check('chat to her page', (await panelKind(page)) === 'character');
  await page.locator('[data-island-back]').click();
  await page.waitForTimeout(400);
  check('Back returns to the chat', (await panelKind(page)) === 'chat');
  check('no second Back', (await count(page, '[data-island-back]')) === 0);

  // Account switch: what main sends, through the real handlers.
  await push('app:scope-ending');
  await page.waitForTimeout(100);
  await push('app:scope-changed', { scope: 'local', reason: 'switch' });
  await page.waitForTimeout(1500);
  check('account switch closes the chat panel', (await panelKind(page)) === null);
  await shot(page, 'account-switch-after');

  // Side rail, then back to classic, both in Settings; both are saved.
  await page.locator('[data-key="settings"]').click();
  await page.getByRole('switch', { name: 'Show the side rail' }).click();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  check('side rail shows, with the only star', (await count(page, 'nav[aria-label="Primary"]')) === 1 && (await page.locator('[data-island-paused] ~ div').getByRole('button', { name: 'Playtime' }).count()) === 0);
  await shot(page, 'island-with-rail');
  await page.locator('[data-key="settings"]').click();
  await page.locator('[data-home-view-group]').getByText('Classic', { exact: true }).click();
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  check('back to classic', (await count(page, '[data-island-paused]')) === 0);
  await shot(page, 'classic-from-island');
  const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  check('choices saved', saved.home_view === 'classic' && saved.island_rail === true, `${saved.home_view}/${saved.island_rail}`);
  // And forward again from Settings.
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.locator('[data-home-view-group]').scrollIntoViewIfNeeded();
  await shot(page, 'settings-classic');
  await page.locator('[data-home-view-group]').getByText('Island', { exact: true }).click();
  await page.waitForTimeout(1000);
  check('Settings switches to the island and stays open', (await panelKind(page)) === 'settings');
  await page.keyboard.press('Escape');
  await townReady(page);
  await shot(page, 'island-again');
  await close();
}

/** When the town draws and when it does not, counted in pictures; night; a game and a share next to the town. */
async function life() {
  const { page, close, push, window } = await startIsland({ hour: 22 });
  await townReady(page);
  await page.waitForTimeout(1500);
  check('ten in the evening: night', (await page.evaluate(() => document.querySelector('[data-island-paused]').islandScene.stats.engine.night)) === 1);
  await shot(page, 'night');
  const WAIT = 20_000;
  const drawn = async (ms = WAIT) => {
    const n = await frames(page);
    await page.waitForTimeout(ms);
    return (await frames(page)) - n;
  };
  const rest = await drawn();
  check('town in sight: draws', rest > 0, `${rest} pictures in ${WAIT / 1000} s`);

  await window('hide');
  await page.waitForTimeout(400);
  const hidden = await drawn();
  check('window hidden: draws nothing', (await paused(page)) === 'true' && hidden === 0, `${hidden} pictures in ${WAIT / 1000} s`);
  await window('show');
  await page.waitForTimeout(400);
  const back = await drawn();
  check('window shown: draws again', (await paused(page)) === 'false' && back > 0, `${back} pictures in ${WAIT / 1000} s`);
  await window('minimize');
  await page.waitForTimeout(400);
  const small = await drawn();
  // Without a window manager (Xvfb) minimize does nothing, so this one only reports.
  console.log(`     window minimized: paused ${await paused(page)}, ${small} pictures in ${WAIT / 1000} s`);
  await window('restore');
  await window('show');
  await page.waitForTimeout(400);

  await townReady(page);
  await fromHouse(page, 'Settings');
  const covered = await drawn();
  check('a panel over the town: draws nothing', covered === 0, `${covered} pictures in ${WAIT / 1000} s`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  // A running game, as main reports it.
  await push('bot:status', { kind: 'online', uptimeMs: 1000, startedAtMs: Date.now(), characterId: LYRA });
  // It draws until the picture is the right one, then stops.
  await page.waitForFunction(() => document.querySelector('[data-island-paused]').islandScene.paused, null, { timeout: 120_000, polling: 200 });
  await page.waitForTimeout(1000);
  const game = await drawn();
  check('a game runs: draws nothing', (await paused(page)) === 'true' && game === 0, `${game} pictures in ${WAIT / 1000} s`);
  check('a game runs: she is at the portal', (await personAt(page, LYRA)).building === 'portal');
  await shot(page, 'game-running');
  await page.mouse.click(...(await groundSpot(page, 5.7, 7.2)));
  await page.waitForTimeout(300);
  check('a game runs: a click on the ground says why nobody walks', (await count(page, '[role="status"]')) > 0);
  await shot(page, 'game-running-ground');
  await page.mouse.click(...(await buildingSpots(page)).guild);
  await page.waitForTimeout(400);
  check('a game runs: buildings still open', (await count(page, '[data-island-box="guild"]')) === 1);
  check('a game runs: still nothing drawn', (await drawn(2000)) === 0);
  await push('bot:status', { kind: 'idle', characterId: LYRA });
  await page.waitForTimeout(600);
  check('game over: draws again', (await drawn(2000)) > 0 && (await personAt(page, LYRA)).building !== 'portal');
  await close();
}

/** How bright the town is on the screen, 0 to 255, in its darkest quarter: an empty canvas is black. */
async function brightness(page) {
  const b = await page.locator('[data-island-paused]').boundingBox();
  const png = await page.screenshot({ clip: b, timeout: 120_000 });
  return page.evaluate(async (data) => {
    const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const x = new OffscreenCanvas(4, 4).getContext('2d');
    x.drawImage(i, 0, 0, 4, 4);
    const d = x.getImageData(0, 0, 4, 4).data;
    return Math.min(...[0, 1, 2, 3].map((q) => { let s = 0; for (let n = q; n < 16; n += 4) s += d[n * 4] + d[n * 4 + 1] + d[n * 4 + 2]; return Math.round(s / 12); }));
  }, png.toString('base64'));
}

/** Her words and the small boxes, from both sides, for everybody: not on a roof when there is sky beside it. */
async function roofs() {
  const { page, close } = await startIsland({ extra: 1 });
  await townReady(page);
  for (let v = 0; v < 2; v++) {
    const now = await side(page);
    for (let n = 0; n < 4; n++) {
      await page.locator('[data-key^="face:"]').nth(n).focus();
      await page.keyboard.press('Enter');
      await page.locator('[data-island-quick-chat] [aria-live]').waitFor({ timeout: 15_000 });
      await townReady(page);
      await page.waitForTimeout(400);
      const seen = await page.evaluate(() => {
        const host = document.querySelector('[data-island-paused]').getBoundingClientRect();
        const el = document.querySelector('[data-island-quick-chat] [aria-live]');
        const s = el.getBoundingClientRect();
        const on = document.querySelector('[data-island-paused]').islandScene.buildingRects().map((b) => {
          const w = Math.min(s.right, host.x + b.right) - Math.max(s.left, host.x + b.left);
          const h = Math.min(s.bottom, host.y + b.bottom) - Math.max(s.top, host.y + b.top);
          return w > 0 && h > 0 ? [b.id, Math.round((100 * w * h) / (s.width * s.height))] : null;
        }).filter(Boolean);
        return { side: el.dataset.side, on, inside: s.left >= 0 && s.right <= innerWidth && s.top >= host.y && s.bottom <= innerHeight };
      });
      check(`side ${now}, companion ${n + 1}: her words are in the window`, seen.inside);
      console.log(`     words ${seen.side}, over: ${seen.on.map(([b, p]) => `${b} ${p}%`).join(', ') || 'nothing'}`);
      if (n < 2) await shot(page, `roofs-${now}-${n + 1}`);
      await page.keyboard.press('Escape');
      await page.locator('[data-island-quick-chat]').waitFor({ state: 'detached' });
    }
    await page.getByRole('button', { name: 'Flat or diagonal view' }).click();
    await townReady(page);
  }
  await close();
}

/** The bare town as pictures: day and night, both views, a usual window and a narrow one. */
async function views() {
  for (const [when, hour] of [['day', 12], ['night', 22]])
    for (const size of [[1440, 900], [1000, 700]]) {
      const { page, close } = await startIsland({ hour, size });
      await townReady(page);
      await page.mouse.move(size[0] / 2, size[1] * 0.12);
      await shot(page, `${when}-diagonal-${size[0]}`);
      await page.locator('[data-key="view"]').click();
      await page.mouse.move(size[0] / 2, size[1] * 0.12);
      await townReady(page);
      await shot(page, `${when}-flat-${size[0]}`);
      await close();
    }
}

const FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const chessGame = (characterId) => ({
  gameId: 'g1', characterId, status: 'active', fen: FEN, history: [], playerColor: 'w', turn: 'w', aiThinking: false, pendingAiMove: null, drawOffer: null, result: null, aiElo: 900,
});

/** A game runs beside the town: a new window size, the rail, and the lists next to the game's tile. */
async function rest() {
  const { page, close, push, window } = await startIsland();
  await townReady(page);
  await push('chess:state', chessGame(LYRA));
  await page.waitForFunction(() => document.querySelector('[data-island-paused]').islandScene.paused, null, { timeout: 120_000, polling: 200 });
  await page.waitForTimeout(500);
  const tile = page.getByRole('button', { name: 'Chess', exact: true });
  check('a game runs: its tile is on the town', (await tile.count()) === 1);
  check('a game runs: the town shows', (await brightness(page)) > 40, String(await brightness(page)));
  for (const [w, h] of [[1180, 760], [1440, 900]]) {
    const n = await frames(page);
    await window('setContentSize', w, h);
    await page.waitForTimeout(3000);
    const light = await brightness(page);
    const drawn = (await frames(page)) - n;
    check(`a game runs, window now ${w}x${h}: the town still shows`, light > 40, `brightness ${light}, ${drawn} pictures`);
    check('and it rests again', drawn >= 1 && drawn < 6 && (await page.evaluate(() => document.querySelector('[data-island-paused]').islandScene.paused)), `${drawn} pictures`);
    await shot(page, `rest-${w}`);
  }
  await page.locator('[data-key="play"]').click();
  await page.waitForTimeout(400);
  check('a game runs: Play still opens the games', (await count(page, PICKER)) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('a game runs: the tile is back', (await tile.count()) === 1);
  await close();
}

/** Escape where something is typed, in the real screens, and where the focus goes. */
async function forms() {
  const { page, close } = await startIsland({ party: [SUI, LYRA], extra: 1 });
  await townReady(page);
  const escape3 = async () => { for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); } };
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-key') ?? document.activeElement?.getAttribute('role') ?? document.activeElement?.tagName);

  // Every place has a name for the Tab key; it shows only then.
  const nameOf = (key) => page.evaluate((k) => { const e = document.querySelector(`[data-key="${k}"]`), r = e.getBoundingClientRect(); return { text: e.textContent, shown: getComputedStyle(e).opacity === '1', x: r.x, y: r.y }; }, key);
  await page.locator('[data-key="play"]').focus();
  await page.keyboard.press('Tab');
  check('keyboard: after the corner come the companions', (await focused())?.startsWith('face:'), String(await focused()));
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  const at = await focused();
  await page.waitForTimeout(300);
  const named = await nameOf(at);
  check('keyboard: a building shows its name when Tab is on it', at.startsWith('place:') && named.shown && named.x > 20, JSON.stringify([at, named]));
  check('keyboard: only that one', (await page.evaluate(() => [...document.querySelectorAll('[data-place]')].filter((e) => getComputedStyle(e).opacity === '1').length)) === 1);
  await shot(page, 'keyboard-place');
  await page.locator('[data-key="place:terminal"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  check('keyboard: Enter opens the terminal', (await panelKind(page)) === 'awaken');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('keyboard: closed, the focus is back on it', (await panelKind(page)) === null && (await focused()) === 'place:terminal', String(await focused()));
  await shot(page, 'keyboard-back');

  await clickBuilding(page, 'terminal');
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /create/i }).first().click();
  await page.waitForTimeout(1200);
  check('create a companion is open', (await panelKind(page)) === 'add-character', String(await panelKind(page)));
  const field = page.locator(`${PANEL} textarea, ${PANEL} input[type="text"]`).first();
  await field.fill('A pirate who hates the sea');
  await escape3();
  check('create a companion: Escape keeps the text', (await panelKind(page)) === 'add-character' && (await field.inputValue()) === 'A pirate who hates the sea');
  await shot(page, 'forms-create');
  await page.locator('[data-island-close]').click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Leave' }).click(); // it asks first, there is something typed
  await page.waitForTimeout(400);

  // The page of a made-up companion (the built-in ones cannot be edited), from her house.
  await page.evaluate(() => document.activeElement?.blur());
  await townReady(page);
  // She may be out, so her house is the one whose page has her name.
  const own = await page.evaluate((known) => [...document.querySelector('[data-island-paused]').islandScene.crowd.all.entries()].find(([id]) => !known.includes(id))[1].person.name, [SUI, LYRA, MARV, 'player']);
  const houses = Object.keys(await buildingSpots(page)).filter((b) => /^house\d/.test(b)).sort();
  for (const house of houses) {
    await clickBuilding(page, house);
    await page.waitForTimeout(800);
    if ((await panelKind(page)) === 'character' && (await page.locator(`${PANEL} header h1`).first().innerText()) === own) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  const tabs = page.locator(`${PANEL} [role="tab"]`);
  let edited = false;
  for (let i = 0; i < (await tabs.count()) && !edited; i++) {
    await tabs.nth(i).click();
    await page.waitForTimeout(600);
    const area = page.locator(`${PANEL} textarea:not([readonly]):not([disabled]):visible`).first();
    if (!(await area.count())) continue;
    await area.fill('She likes rain.');
    await page.waitForTimeout(300);
    edited = (await count(page, '[data-save-bar]')) > 0;
    if (!edited) continue;
    await escape3();
    check('her page: Escape keeps an unsaved change', (await panelKind(page)) === 'character' && (await area.inputValue()) === 'She likes rain.');
    await shot(page, 'forms-page');
    await page.locator('[data-save-bar]').getByRole('button', { name: 'Save' }).click();
    await page.locator('[data-save-bar]').waitFor({ state: 'detached', timeout: 15_000 });
    await escape3();
    check('her page: Escape closes it once the change is saved', (await panelKind(page)) === null);
    await fromHouse(page, 'Settings'); // for the Close below
  }
  if (!edited) check('her page: a field to edit', false);
  await page.locator('[data-island-close]').click();
  await page.waitForTimeout(400);

  // The name in Settings saves on its own.
  await fromHouse(page, 'Settings');
  await page.waitForTimeout(800);
  const name = page.locator('[data-saves-itself] input[type="text"]');
  await name.fill('Robin');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('Settings: the first Escape leaves the name', (await panelKind(page)) === 'settings');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('Settings: the second closes, the name is saved', (await panelKind(page)) === null);
  await fromHouse(page, 'Settings');
  await page.waitForTimeout(800);
  check('Settings: and it is there again', (await name.inputValue()) === 'Robin');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  // An own key that is typed and not saved.
  await page.locator('[data-key="star"]').click();
  await page.waitForTimeout(800);
  await page.locator('[data-testid="playtime-tab-mykeys"]').click();
  await page.waitForTimeout(800);
  const key = page.locator(`${PANEL} input[type="password"]:visible`).first();
  if (!(await key.count())) await page.locator('[data-testid="eleven-key-row"]').getByRole('button').last().click();
  await page.waitForTimeout(400);
  await shot(page, 'forms-key');
  await key.fill('not-a-key');
  await escape3();
  check('own key: Escape keeps a key that is not saved', (await panelKind(page)) === 'credits' && (await key.inputValue()) === 'not-a-key');
  await close();
}

/** The words under the icons in every language, in the normal and the smallest window. */
async function words() {
  for (const lang of ['en', 'ru', 'pt-BR', 'es', 'it', 'ja', 'zh']) {
    const { page, close, window } = await startIsland({ config: { ui_language: lang } });
    await townReady(page);
    for (const [w, h] of [[1440, 900], [1000, 560]]) {
      await window('setContentSize', w, h);
      await page.waitForTimeout(700);
      const near = await page.evaluate(() => {
        const r = [...document.querySelectorAll('[data-key="star"] span,[data-key="chat"] span,[data-key="call"] span,[data-key="play"] span')].map((e) => [e.textContent || '<', e.getBoundingClientRect()]).sort((a, b) => a[1].left - b[1].left);
        return r.slice(1).map(([t, b], i) => [`${r[i][0]} | ${t}`, Math.round(b.left - r[i][1].right)]).filter((x) => x[1] < 4);
      });
      check(`${lang} at ${w}: no two labels touch`, near.length === 0, JSON.stringify(near));
      await shot(page, `words-${lang}-${w}`);
    }
    await close();
  }
}

/** Memory after opening and closing panels 20 times. */
async function memory() {
  const { app, page, close } = await startIsland();
  await townReady(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const look = async () => {
    for (let i = 0; i < 3; i++) { await cdp.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(300); }
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((q) => [q.name, q.value]));
    const p = await app.evaluate(({ app: x }) => x.getAppMetrics().map((q) => [q.type, Math.round(q.memory.workingSetSize / 1024)]));
    const of = (type) => p.filter((q) => q[0] === type).reduce((n, q) => n + q[1], 0);
    return { heap: Math.round(m.JSHeapUsedSize / 1e5) / 10, nodes: m.Nodes, listeners: m.JSEventListeners, page: of('Tab'), gpu: of('GPU') };
  };
  const round = async () => {
    for (const b of ['house1', 'yourHouse']) {
      const at = (await buildingSpots(page))[b];
      await page.mouse.click(...at);
      if (b === 'yourHouse') await page.locator('[data-island-box="your-house"]').getByRole('menuitem', { name: 'Your look' }).click();
      // Not waitForSelector: its handle would keep every closed panel in memory.
      await page.locator(PANEL).waitFor();
      await page.waitForTimeout(250);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
      if (await count(page, PANEL)) await page.keyboard.press('Escape');
      await townReady(page);
    }
  };
  console.log('     before', JSON.stringify(await look()));
  await round();
  await round();
  const warm = await look();
  console.log('     after 4 panels', JSON.stringify(warm));
  for (let i = 0; i < 8; i++) await round();
  const mid = await look();
  console.log('     after 20 panels', JSON.stringify(mid));
  for (let i = 0; i < 10; i++) await round();
  const end = await look();
  console.log('     after 40 panels', JSON.stringify(end));
  check('20 more panels keep nothing', end.heap - mid.heap < 5 && end.nodes - mid.nodes < 1500 && end.listeners - mid.listeners < 100, 'heap and processes in MB');
  // Leaving for classic and coming back builds the town anew each time.
  for (let i = 0; i < 5; i++) {
    await page.locator('[data-key="settings"]').click();
    await page.locator('[data-home-view-group]').getByText('Classic', { exact: true }).click();
    await page.waitForTimeout(500);
    await page.locator('[data-home-view-group]').getByText('Island', { exact: true }).click();
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await townReady(page);
  }
  const again = await look();
  console.log('     after 5 times classic and back', JSON.stringify(again));
  check('leaving and coming back keeps nothing', again.heap - end.heap < 12, `${end.heap} to ${again.heap} MB`);
  await close();
}

/** More companions than houses, and a smaller window. */
async function crowd() {
  if (arg('cast', '')) return cast();
  const { page, close } = await startIsland({ extra: 4, size: [1040, 620] });
  await townReady(page);
  const ids = await page.evaluate(() => [...document.querySelector('[data-island-paused]').islandScene.crowd.all.keys()]);
  check('seven companions: all on the island', ids.length === 8, `${ids.length} figures`);
  const where = await Promise.all(ids.map((id) => personAt(page, id)));
  check('seven companions: nobody looks like another', new Set(where.map((w) => w.figure)).size === 8);
  check('Marv is not left out', ids.includes(MARV));
  await shot(page, 'crowd-small-window');
  const last = ids.at(-1);
  await page.mouse.click(...(await personSpot(page, last)));
  await page.waitForTimeout(800);
  check('one without a house still answers', (await count(page, '[data-island-quick-chat]')) === 1);
  await shot(page, 'crowd-quick-chat');
  await close();
}

/**
 * --cast people.json: the town with these companions, each one's portrait cut
 * out next to their figure as it stands there. The file: { cast, faces, skins } of island-app.mjs.
 */
async function cast() {
  const o = JSON.parse(fs.readFileSync(arg('cast', ''), 'utf8'));
  const { page, close } = await startIsland({ size: [1600, 940], ...o });
  await page.waitForFunction((n) => document.querySelector('[data-island-paused]')?.islandScene?.crowd.all.size === n, 4 + o.cast.length, { timeout: 120_000 });
  await townReady(page);
  await shot(page, 'cast');
  const people = await page.evaluate(() => [...document.querySelector('[data-island-paused]').islandScene.crowd.all.values()].map((w) => ({ id: w.person.id, name: w.person.name, figure: w.person.figure })));
  fs.writeFileSync(path.join(OUT, 'cast.json'), JSON.stringify(people, null, 1));
  check('cast: everybody is here and nobody looks like another', new Set(people.map((p) => p.figure)).size === people.length, `${people.length} figures`);
  await close();
}

/** What is still there after the app was ended from outside: everybody's figure, and what was being made in Your look. */
async function restart() {
  const portrait = path.join(HERE, 'src/renderer/src/lib/seilink/__fixtures__/sui-portrait.png');
  const cast = ['One', 'Two', 'Three'].map((name) => ({ name, source: 'A baker.', expanded: 'A baker.', description: 'A baker.', portrait: name === 'Three' ? undefined : portrait }));
  const people = (page) => page.evaluate(() => Object.fromEntries([...document.querySelector('[data-island-paused]').islandScene.crowd.all.values()].map((w) => [w.person.name, w.person.figure])));
  const drawn = (page) => page.waitForFunction(() => { const all = [...(document.querySelector('[data-island-paused]')?.islandScene?.crowd.all.values() ?? [])]; return all.length === 7 && all.filter((w) => w.person.figure.startsWith('{')).length >= 4; }, null, { timeout: 120_000 });
  const first = await startIsland({ cast });
  await drawn(first.page);
  await townReady(first.page);
  const before = await people(first.page);
  check('restart: two with one portrait do not look alike', before.One !== before.Two);
  const cfg = () => JSON.parse(fs.readFileSync(first.configFile, 'utf8'));
  check('restart: the two with a portrait are saved, the one without is not', Object.keys(cfg().island_looks ?? {}).length === 2);
  await fromHouse(first.page, 'Your look');
  await first.page.locator('#look-choices').getByRole('radio', { name: 'Afro', exact: true }).click();
  await first.page.waitForTimeout(2500);
  check('restart: a change in Your look is saved while it is open', cfg().island_look?.hair === 'Afro', JSON.stringify(cfg().island_look?.hair));
  const again = await first.close({ keep: true, now: true });
  // The second one turns out to be the older one, as a companion from World can be.
  const cards = path.join(path.dirname(first.configFile), 'characters');
  for (const f of fs.readdirSync(cards)) {
    const card = f === 'index.json' ? {} : JSON.parse(fs.readFileSync(path.join(cards, f), 'utf8'));
    if (card.name === 'Two') fs.writeFileSync(path.join(cards, f), JSON.stringify({ ...card, created: '2020-01-01T00:00:00.000Z' }));
  }
  const second = await startIsland({ again });
  await drawn(second.page);
  await townReady(second.page);
  const after = await people(second.page);
  check('restart: One and Two look the way they did', after.One === before.One && after.Two === before.Two);
  await shot(second.page, 'restart');
  await second.close();
}

/** The smallest window with a full party: nothing on top of the player's name. */
async function small() {
  const { page, close, window } = await startIsland({ extra: 1, size: [1000, 560] });
  await townReady(page);
  const box = (q) => page.evaluate((sel) => { const r = [...document.querySelectorAll(sel)].map((e) => e.getBoundingClientRect()); return r.length ? { l: Math.min(...r.map((b) => b.left)), t: Math.min(...r.map((b) => b.top)), r: Math.max(...r.map((b) => b.right)), b: Math.max(...r.map((b) => b.bottom)) } : null; }, q);
  const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
  const faces = await box('[data-key="you"]');
  await shot(page, 'small-home');
  for (const id of [SUI, LYRA, MARV]) {
    await page.locator(`[data-key="face:${id}"]`).focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-island-quick-chat] [aria-live]').waitFor({ timeout: 15_000 }).catch(() => {});
    await townReady(page);
    const field = await page.evaluate(() => { const r = document.querySelector('[data-island-quick-chat] input').parentElement.parentElement.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; });
    const say = await box('[data-island-quick-chat] [aria-live]');
    check("smallest window: her words are off the player's name", !!say && apart(faces, say), JSON.stringify([faces, say]));
    check('smallest window: her words are off the field', !!say && apart(field, say), JSON.stringify([field, say]));
    await shot(page, `small-chat-${id.slice(0, 4)}`);
    await page.keyboard.press('Escape');
    await page.locator('[data-island-quick-chat]').waitFor({ state: 'detached' });
  }
  await townReady(page);
  await clickBuilding(page, 'guild');
  await page.waitForTimeout(400);
  const guild = await box('[data-island-box="guild"]');
  check("smallest window: the guild box shows, off the player's name", !!guild && apart(faces, guild), JSON.stringify(guild));
  await shot(page, 'small-guild');
  await close();
}

async function fallback() {
  const { page, configFile, close } = await start({ config: { home_view: 'island' }, args: ['--disable-3d-apis'] });
  await page.waitForTimeout(3000);
  check('no WebGL: classic home', (await count(page, '[data-island-paused]')) === 0 && (await count(page, 'nav[aria-label="Primary"]')) === 1);
  check('no WebGL: the choice stays saved', JSON.parse(fs.readFileSync(configFile, 'utf8')).home_view === 'island');
  await shot(page, 'fallback-classic');
  await close();
}

const model = await startModel();
try {
  for (const part of [classic, buildings, look, ways, sides, views, chat, roofs, life, rest, forms, words, memory, crowd, restart, small, fallback]) if (ONLY.includes(part.name)) await part();
} catch (err) {
  failed += 1;
  console.error(err);
  for (const a of [...running]) {
    await a.page?.screenshot({ path: path.join(OUT, 'stopped-here.png') }).catch(() => {});
    await a.close();
  }
} finally {
  model.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
