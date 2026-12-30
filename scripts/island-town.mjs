#!/usr/bin/env node
/**
 * The companions in the town (T845), checked in the built app with a stand-in
 * model that calls the `town` tool: asked to the campfire in the quick chat,
 * one of two on a call sent to the bridge, followed across the island, a real
 * summon into Minecraft in the middle of a walk (a small server made of
 * minecraft-protocol answers as the world), and the menu on a companion.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 1440x900x24' node scripts/island-town.mjs [--out island-town] [--only fire,group,follow,game,menu,gone]
 *
 * What is not real: the model, and on the call the voices. The two on the call
 * are sent the same turns the call director sends.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { groundSpot, launch, localModel, LYRA, personAt, personSpot, running, SOFT_GL, startModel, SUI, townReady } from './island-app.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', 'island-town'));
const ONLY = arg('only', 'fire,group,follow,game,menu,gone').split(',');
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (what, ok, more = '') => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'BAD '} ${what}${more ? `: ${more}` : ''}`); };
const PIP_CARD = '# IDENTITY\nYou are Pip, a cheerful tinkerer.\n\n# VOICE\nShort and plain.';

const model = await startModel();
model.gate = null;
const errors = [];
const a = await launch({
  args: SOFT_GL, size: [1280, 720], hour: 14, party: [SUI, LYRA], onPageError: (e) => errors.push(e),
  cast: [{ name: 'Pip', source: 'a cheerful tinkerer', expanded: PIP_CARD, description: 'short brown hair, green shirt' }],
  config: { home_view: 'island', preferred_name: 'Mika', ...localModel(model) },
});
const { page } = a;
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`), timeout: 120_000 });
const people = () => page.evaluate(() => Object.fromEntries([...document.querySelector('[data-island-paused]').islandScene.crowd.all.values()].map((w) => [w.person.name, w.person.id])));
const place = (id) => page.evaluate((who) => { const s = document.querySelector('[data-island-paused]').islandScene; return s.where(who); }, id);
const far = async (x, y) => { const [p, q] = [await personAt(page, x), await personAt(page, y)]; return Math.hypot(p.x - q.x, p.y - q.y); };
const rest = (id, ms = 180_000) => page.waitForFunction((who) => document.querySelector('[data-island-paused]').islandScene.where(who)?.moving === false, id, { timeout: ms, polling: 100 });
/** The stamps in these messages: a stamp has no label, it begins a line of its own. */
const stampsIn = (messages) => JSON.stringify(messages ?? []).match(/(?<="|\\n)(?:You (?:are|just|could)|Earlier you) [^"\\]*/g) ?? [];
/** The last stamp a model heard. */
const lastStamp = () => { for (const q of [...model.seen].reverse()) { const m = stampsIn(q.messages.filter((x) => x.role === 'user')); if (m.length) return m.at(-1); } return null; };
/** What the main process believes. */
const truth = async (id) => (await page.evaluate(() => window.sei.town.view({ seen: 'open', playerAt: document.querySelector('[data-island-paused]').islandScene.where('player').place })))?.figures[id];
async function quick(id, text) {
  await page.keyboard.press('Escape');
  const field = page.locator('[data-island-quick-chat] input');
  await field.waitFor({ state: 'detached' });
  await page.waitForFunction(() => !document.querySelector('[data-island-paused]').islandScene.glide);
  // Without a graphics card a picture takes so long that somebody who walks is elsewhere when the click lands.
  for (let i = 0; i < 4 && !(await field.count()); i++) {
    await rest(id);
    await page.waitForTimeout(400);
    await page.mouse.click(...(await personSpot(page, id)));
    await field.waitFor({ timeout: 5000 }).catch(() => {});
  }
  await field.waitFor({ timeout: 1000 });
  if (!text) return;
  await field.fill(text);
  await page.keyboard.press('Enter');
}
const until = async (f, ms = 60_000) => { for (const t = Date.now(); Date.now() - t < ms; ) { if (await f()) return true; await page.waitForTimeout(150); } return false; };

try {
  await townReady(page);
  await until(async () => (await people()).Pip);
  const PIP = (await people()).Pip;
  await page.waitForTimeout(1000);
  await shot('0-start');

  if (ONLY.includes('fire')) {
    model.think = ({ line, last }) => (/campfire/.test(line) && last.role !== 'tool' ? { say: 'Okay, let’s sit by the fire.', call: { name: 'town', input: { do: 'go', what: 'campfire' } } } : 'It is warm here.');
    const chats = model.chats;
    await quick(SUI, 'come to the campfire with me');
    check('fire: her line is there', await until(() => page.getByText('sit by the fire').count()));
    check('fire: one call to the model', model.chats === chats + 1, `${model.chats - chats}`);
    check('fire: she is walking', await until(async () => (await place(SUI)).moving, 5000));
    await shot('1-fire-walking');
    check('fire: the main process knows she is on her way', (await truth(SUI))?.walking === true);
    await rest(SUI);
    check('fire: she sits there', (await personAt(page, SUI)).pose === 'sit' && (await place(SUI)).place === 'campfire');
    await page.waitForTimeout(500);
    check('fire: the arrival reached the main process', (await truth(SUI))?.walking === false);
    await shot('2-fire-there');
    await quick(SUI, 'nice, right?');
    await until(() => page.getByText('It is warm here').count());
    check('fire: the next turn says where she is', /^You are sitting at the campfire/.test(lastStamp() ?? ''), lastStamp());
  }

  if (ONLY.includes('group')) {
    model.think = ({ body, line, last }) => (!/bridge/.test(line) ? 'Mhm.' : last.role === 'tool' ? 'Done.' : JSON.stringify(body.messages[0]).includes('cheerful tinkerer') ? { say: 'On my way.', call: { name: 'town', input: { do: 'go', what: 'bridge' } } } : 'I stay here then.');
    await page.keyboard.press('Escape');
    const before = await place(LYRA);
    await page.evaluate(async ([p, l]) => {
      for (const id of [p, l]) await window.sei.voiceCallSetActive({ characterId: id, active: true, live: true });
    }, [PIP, LYRA]);
    await rest(PIP); await rest(LYRA);
    await page.waitForTimeout(800);
    await rest(PIP); await rest(LYRA);
    check('group: a call brings both to the campfire', (await truth(PIP))?.at === 'campfire' && (await truth(LYRA))?.at === 'campfire', JSON.stringify([await place(PIP), await place(LYRA), before]));
    const said = await page.evaluate(([p, l]) => Promise.all([[p, 'Lyra'], [l, 'Pip']].map(([id, peer]) => window.sei.chatSend({ characterId: id, text: 'Pip, go to the bridge', voicePeers: [peer] }))), [PIP, LYRA]);
    console.log(`     ${JSON.stringify(said).slice(0, 300)}`);
    await page.waitForTimeout(700);
    await shot('3-group-walking');
    await rest(PIP); await rest(LYRA);
    check('group: Pip is on the bridge', (await place(PIP)).place === 'bridge', JSON.stringify(await place(PIP)));
    check('group: Lyra stays at the fire', (await place(LYRA)).place === 'campfire', JSON.stringify(await place(LYRA)));
    await shot('4-group-there');
    await page.evaluate(async ([p, l]) => { for (const id of [p, l]) await window.sei.voiceCallSetActive({ characterId: id, active: false }); }, [PIP, LYRA]);
  }

  if (ONLY.includes('follow')) {
    model.think = ({ line, last }) => (/with me/.test(line) && last.role !== 'tool' ? { say: 'Sure, lead the way.', call: { name: 'town', input: { do: 'follow' } } } : 'Right behind you.');
    await quick(SUI, 'walk with me');
    check('follow: on the way to the player at first, at no place', await until(async () => { const f = await truth(SUI); return f?.follow && f.walking && f.at === null; }, 20_000), JSON.stringify(await truth(SUI)));
    await until(() => page.getByText('lead the way').count());
    await page.keyboard.press('Escape');
    await rest(SUI);
    const trail = [];
    for (const to of [[5.75, 7.4], 'jetty', 'portal']) {
      await page.evaluate((t) => void document.querySelector('[data-island-paused]').islandScene.walk('player', Array.isArray(t) ? { x: t[0], y: t[1] } : t), to);
      await page.waitForTimeout(2500);
      if (to === 'jetty') await shot('5-follow-walking');
      let most = 0;
      while ((await place('player')).moving) { most = Math.max(most, await far(SUI, 'player')); await page.waitForTimeout(200); }
      await page.waitForTimeout(1500);
      await rest(SUI);
      trail.push([String(to), +most.toFixed(1), +(await far(SUI, 'player')).toFixed(1)]);
    }
    check('follow: she is beside the player after every walk', trail.every((t) => t[2] < 1.4), JSON.stringify(trail));
    await shot('6-follow-there');
    // With the arrow keys as well.
    await page.keyboard.down('ArrowDown'); await page.waitForTimeout(3000); await page.keyboard.up('ArrowDown');
    await rest('player'); await page.waitForTimeout(1500); await rest(SUI);
    check('follow: and after the arrow keys', (await far(SUI, 'player')) < 1.4, (await far(SUI, 'player')).toFixed(1));
    // The keys may end behind a house, where no click finds her.
    await page.evaluate(() => void document.querySelector('[data-island-paused]').islandScene.walk('player', { x: 6.6, y: 6.1 }));
    await page.waitForTimeout(1500); await rest('player'); await page.waitForTimeout(1500);
    await quick(SUI, 'where are we?');
    await until(() => page.getByText('Right behind you').count());
    check('follow: the stamp says so', /with the player/.test(lastStamp() ?? ''), lastStamp());
  }

  if (ONLY.includes('menu')) {
    const chats = model.chats;
    await quick(LYRA);
    await page.waitForTimeout(400);
    await shot('7-menu');
    await page.getByRole('button', { name: 'Go to' }).click();
    await page.waitForTimeout(300);
    await shot('8-menu-places');
    await page.locator('[data-place="tower"]').click();
    check('menu: she sets off', await until(async () => (await place(LYRA)).moving, 5000));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
    const asked = await personAt(page, LYRA);
    await page.waitForTimeout(500);
    await rest(LYRA);
    const stood = await personAt(page, LYRA), half = await truth(LYRA);
    // On a slow machine she may be close to the tower by the time the button is pressed.
    check('menu: Stay ends the walk half way', half.at === null && !half.walking && Math.hypot(stood.x - asked.x, stood.y - asked.y) < 1.5, JSON.stringify([half.at, asked, stood]));
    await page.getByRole('button', { name: 'Go to' }).click();
    await page.locator('[data-place="bigTree"]').click();
    await page.waitForTimeout(500); await rest(LYRA);
    check('menu: at the big tree', (await place(LYRA)).place === 'bigTree');
    await shot('9-menu-tree');
    const comes = page.getByRole('button', { name: 'Come with me' });
    await comes.click();
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
    await page.waitForTimeout(500);
    const [at, was] = [await truth(LYRA), await personAt(page, LYRA)];
    await page.waitForTimeout(3000);
    const now = await personAt(page, LYRA);
    check('menu: Stay on the way to the player stops her there', at.at === null && !at.walking && Math.hypot(now.x - was.x, now.y - was.y) < 0.3 && (await far(LYRA, 'player')) > 1.4, JSON.stringify([at.at, await far(LYRA, 'player')]));
    await comes.click();
    await page.waitForTimeout(500); await rest(LYRA);
    check('menu: comes to the player', (await far(LYRA, 'player')) < 1.4, (await far(LYRA, 'player')).toFixed(1));
    check('menu: no call to the model', model.chats === chats, `${model.chats - chats}`);
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
  }

  if (ONLY.includes('game')) {
    await page.evaluate(() => { window.sei.onLan((s) => { window.__lan = s.kind; }); });
    const mc = createRequire(import.meta.url)('minecraft-protocol');
    const server = mc.createServer({ 'online-mode': false, version: '1.21.1', port: 0, host: '127.0.0.1', motd: 'A test world', keepAlive: false });
    // Just enough of a world to stand in: the first packets, and nothing around.
    let joined = 0;
    const { loginPacket } = createRequire(import.meta.url)('minecraft-data')('1.21.1');
    server.on('playerJoin', (c) => {
      joined += 1;
      c.on('error', () => {});
      c.write('login', { ...loginPacket, entityId: c.id });
      c.write('position', { x: 0, y: 100, z: 0, yaw: 0, pitch: 0, flags: 0, teleportId: 1 });
      c.write('update_health', { health: 20, food: 20, foodSaturation: 5 });
    });
    server.on('error', (e) => console.log(`     server: ${e.message}`));
    try {
      model.think = ({ line, last }) => (/jetty/.test(line) && last.role !== 'tool' ? { say: 'Going.', call: { name: 'town', input: { do: 'go', what: 'jetty' } } } : 'Mhm.');
      // Out of the way: two at the portal hide each other.
      await page.evaluate(() => void document.querySelector('[data-island-paused]').islandScene.walk('player', 'yourHouse'));
      check('game: the app sees the world', await until(() => page.evaluate(() => window.__lan === 'open'), 60_000));
      await quick(SUI, 'go to the jetty');
      check('game: she sets off to the jetty', await until(async () => (await truth(SUI))?.at === 'jetty' && (await place(SUI)).moving));
      await page.waitForTimeout(600);
      const summon = page.evaluate((id) => window.sei.summon(id, 'minecraft').then(() => 'ok', (e) => String(e).slice(0, 200)), SUI);
      check('game: the main process sends her to the portal', await until(async () => (await truth(SUI))?.at === 'portal', 30_000), JSON.stringify(await truth(SUI)));
      check('game: she is at the portal', await until(async () => (await place(SUI)).place === 'portal' && !(await place(SUI)).moving, 60_000), JSON.stringify(await place(SUI)));
      await shot('10-game');
      check('game: she is in the world', await until(async () => { const d = (await truth(SUI))?.doing; return d?.kind === 'game' && !d.waiting; }, 120_000), JSON.stringify((await truth(SUI))?.doing));
      await page.waitForTimeout(3000);
      const n = model.seen.length;
      await page.evaluate((id) => window.sei.chatSend({ characterId: id, text: 'how is it' }), SUI).catch(() => {});
      const during = model.seen.slice(n);
      check('game: nothing of the town in what a model hears now', !/floating island/.test(JSON.stringify(during)) && !during.some((q) => stampsIn(q.messages?.filter((x) => x.role === 'user')).length), `${during.length} requests`);
      console.log(`     joined ${joined}`);
      await page.evaluate((id) => window.sei.stop(id), SUI).catch((e) => console.log(`     ${String(e).slice(0, 200)}`));
      console.log(`     summon: ${await Promise.race([summon, new Promise((r) => setTimeout(() => r('still waiting'), 20_000))])}`);
      check('game: back on the island afterwards', await until(async () => { const f = await truth(SUI); return f && f.doing === null; }, 60_000), JSON.stringify(await truth(SUI)));
      await quick(SUI, 'that was fun');
      await until(() => model.seen.length > n + during.length);
      check('game: the next turn knows where she comes from', /You just came back from Minecraft with the player/.test(lastStamp() ?? ''), lastStamp());
    } finally {
      server.close();
    }
  }

  if (ONLY.includes('gone')) {
    model.think = () => 'Mhm.';
    const hear = async () => { const n = model.seen.length; await page.evaluate((id) => window.sei.chatSend({ characterId: id, text: 'hello' }), LYRA); return JSON.stringify(model.seen.slice(n)); };
    check('gone: with the island she knows of it', (await hear()).includes('floating island'));
    for (let i = 0; i < 2; i++) {
      await townReady(page);
      await page.evaluate(() => void document.querySelector('[data-island-paused] canvas').dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
      await page.waitForTimeout(1500);
    }
    check('gone: the classic home is there', await until(async () => !(await page.locator('[data-island-paused]').count()), 20_000));
    check('gone: and nothing of the town in what she hears', !/floating island/.test(await hear()));
  }
  check('no errors in the page', errors.length === 0, errors.join(' | '));
} catch (err) {
  bad += 1;
  console.error(err);
  await shot('stopped').catch(() => {});
} finally {
  for (const x of [...running]) await x.close();
  model.close();
}
console.log(bad ? `${bad} bad` : 'all ok');
process.exit(bad ? 1 : 0);
