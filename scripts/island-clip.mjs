#!/usr/bin/env node
/**
 * A short film of the island home (T845), from the real app, on a machine
 * without a graphics card: the page's clock is replaced, so every picture is
 * exactly 1/30 s after the one before, however long it takes to draw.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 1400x900x24' node scripts/island-clip.mjs --out clip.mp4 [--film tour|look|town|buttons] [--faces <folder with face-sui.png, face-lyra.png>] [--cast people.json] [--visit <name>] [--keep]
 *
 * Needs ffmpeg. The companion's answer comes from the stand-in model.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildingSpots, groundSpot, launch, localModel, LYRA, personSpot, running, SOFT_GL, startModel, SUI, townReady } from './island-app.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const OUT = path.resolve(arg('out', 'island-clip.mp4'));
const FACES = arg('faces', '');
const FILM = arg('film', 'tour');
/** { cast, faces, skins } of island-app.mjs */
const CAST = arg('cast', '') ? JSON.parse(fs.readFileSync(arg('cast', ''), 'utf8')) : {};
const FPS = Number(arg('fps', '30')); // 6 for a quick look at the story
const LINE = 'Want to play something?';
const ANSWER = 'Yes! I was just watching the clouds. Pick a game and I’m there.';
const SHOWN = ANSWER.slice(0, -1); // a chat line loses its last full stop

const dir = `${OUT}.frames`;
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

/** Replaces the page's clock, timers and animation frames by ones that move only when told to. */
function takeClock() {
  const real = { raf: window.requestAnimationFrame.bind(window), D: Date };
  let now = performance.now();
  let day = Date.now() - now;
  let ids = 1e6;
  let queue = new Map();
  const timers = new Map();
  performance.now = () => now;
  window.Date = class extends real.D {
    constructor(...a) { super(...(a.length ? a : [Math.floor(day + now)])); }
    // Whole numbers, as the real one: the app refuses a call that lasted 1833.3 ms, and then it never ends.
    static now() { return Math.floor(day + now); }
  };
  window.requestAnimationFrame = (f) => (queue.set(++ids, f), ids);
  window.cancelAnimationFrame = (id) => void queue.delete(id);
  window.setTimeout = (f, ms = 0, ...a) => (timers.set(++ids, { at: now + (ms || 0), f, a }), ids);
  window.setInterval = (f, ms = 0, ...a) => (timers.set(++ids, { at: now + ms, every: Math.max(1, ms), f, a }), ids);
  window.clearTimeout = window.clearInterval = (id) => void timers.delete(id);
  // Effects written in CSS stand still too and are moved by hand.
  const seen = new WeakSet();
  for (const an of document.getAnimations()) if (Number.isFinite(an.effect?.getComputedTiming().endTime)) { seen.add(an); an.finish(); }
  const css = (ms) => {
    for (const an of document.getAnimations()) {
      if (!seen.has(an)) { seen.add(an); an.pause(); an.currentTime = 0; continue; }
      const end = an.effect?.getComputedTiming().endTime ?? 0;
      const t = Number(an.currentTime ?? 0) + ms;
      if (t >= end) an.finish(); else an.currentTime = t;
    }
  };
  const run = () => {
    for (const [id, t] of [...timers]) {
      if (t.at > now || !timers.has(id)) continue;
      if (t.every) t.at = now + t.every; else timers.delete(id);
      t.f(...t.a);
    }
  };
  // One that starts between two steps (an answer from the app) would run in real time until the next step and
  // show its end for a picture. It is caught before the browser draws it.
  const hold = () => {
    for (const an of document.getAnimations()) if (!seen.has(an)) { seen.add(an); an.pause(); an.currentTime = 0; }
    real.raf(hold);
  };
  hold();
  // The pointer: the picture is taken from the page, which has none.
  const p = document.createElement('div');
  p.innerHTML = '<svg width="30" height="36" viewBox="0 0 20 24"><path d="M2 1.5v17.2l4.4-4 3 6.8 3.3-1.4-3-6.7h6z" fill="#fff" stroke="#16202e" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  Object.assign(p.style, { position: 'fixed', left: 0, top: 0, zIndex: 2147483647, pointerEvents: 'none', transformOrigin: '3px 2px', filter: 'drop-shadow(0 2px 2px rgba(10,20,35,.4))' });
  document.body.append(p);
  window.__film = {
    async step(ms, x, y, down) {
      now += ms;
      p.style.transform = `translate(${x - 3}px,${y - 2}px) scale(${down ? 0.84 : 1})`;
      run();
      const q = queue;
      queue = new Map();
      for (const f of q.values()) f(now);
      await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
      css(ms);
      await new Promise((r) => real.raf(() => real.raf(r)));
    },
    /** The clock on the wall jumps; whoever looks at it from time to time looks now. */
    hour(h) {
      const d = new real.D(day + now);
      d.setHours(h, 10, 0, 0);
      day = d.getTime() - now;
      for (const f of window.__slow) f();
    },
  };
}

/** What stands on their cards in the public library. */
const BLURBS = { [SUI]: 'Sui is the OG Sei AI player, she likes playing Minecraft. Let her play with you' };

const model = await startModel();
model.reply = ANSWER;
let page;
let n = 0;
const REST = [1175, 330];
const at = { x: REST[0], y: REST[1] };
let down = false;
const t0 = Date.now();

async function frame() {
  await page.evaluate(([ms, x, y, d]) => window.__film.step(ms, x, y, d), [1000 / FPS, at.x, at.y, down]);
  await page.screenshot({ path: path.join(dir, `${String(n).padStart(4, '0')}.png`), animations: 'allow' });
  n += 1;
  if (n % 60 === 0) console.log(`${n / FPS} s of film, ${Math.round((Date.now() - t0) / 1000)} s`);
}
const hold = async (s) => { for (let i = 0; i < Math.round(s * FPS); i++) await frame(); };
/** Moves the pointer there the way a hand does: quick start, soft end, a slight bow. */
async function move([x, y], s) {
  const a = { ...at };
  const steps = Math.round(s * FPS);
  const bow = Math.min(40, Math.hypot(x - a.x, y - a.y) * 0.08);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    at.x = a.x + (x - a.x) * e;
    at.y = a.y + (y - a.y) * e - Math.sin(Math.PI * e) * bow;
    await page.mouse.move(at.x, at.y);
    await frame();
  }
}
async function click() {
  down = true;
  await page.mouse.down();
  await frame();
  await frame();
  await page.mouse.up();
  down = false;
  await frame();
}
const middle = async (locator) => { const b = await locator.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
/** Draws frames until something is true (it may depend on the main process, which runs in real time). */
async function until(f, max = 6) {
  for (let i = 0; i < max * FPS; i++) { if (await f()) return; await frame(); }
  throw new Error('waited too long');
}
const still = () => page.evaluate(() => !document.querySelector('[data-island-paused]').islandScene.crowd.moving);
const turned = () => page.evaluate(() => { const s = document.querySelector('[data-island-paused]').islandScene; const e = s.stats.engine; return Math.abs(e.yaw - s.target) < 0.01 && (!e.fadeSet() || e.ghost === 1); });

/** A click on the grass, a turn, a word with Sui, the portal, the evening. */
async function tour() {
  // At rest.
  await hold(1.4);
  // A click on the grass, and over there.
  await move(await groundSpot(page, 5.75, 7.4), 0.8);
  await click();
  await hold(0.5);
  const button = page.getByRole('button', { name: 'Flat or diagonal view' });
  await move(await middle(button), 0.8);
  await until(still);
  await hold(0.2);
  // The flat side.
  await click();
  await until(turned);
  await hold(0.4);
  // A word with her.
  await move(await personSpot(page, SUI), 0.8);
  await click();
  await until(async () => (await page.locator('[data-island-quick-chat] input').count()) > 0);
  await hold(0.5);
  let open;
  model.gate = new Promise((r) => (open = r));
  for (const c of LINE) { await page.keyboard.type(c); await frame(); if (c === ' ') await frame(); }
  await hold(0.2);
  const asked = model.chats;
  await page.keyboard.press('Enter');
  await hold(0.7);
  for (let i = 0; i < 100 && model.chats === asked; i++) await new Promise((r) => setTimeout(r, 100));
  open();
  for (let i = 0; i < 100 && !(await page.getByText(SHOWN).count()); i++) await new Promise((r) => setTimeout(r, 100));
  await until(async () => (await page.getByText(SHOWN).count()) > 0);
  await hold(2.6);
  // Through the portal.
  await page.keyboard.press('Escape');
  await hold(0.2);
  await move((await buildingSpots(page)).portal, 0.8);
  await click();
  await hold(0.5);
  await move(await middle(page.locator('[data-island-who="play"]').getByText('Sui')), 0.5);
  await click();
  await until(async () => (await page.locator('[aria-labelledby="games-picker-title"]').count()) > 0);
  await page.waitForTimeout(1500);
  await hold(1.9);
  await page.keyboard.press('Escape');
  await hold(0.5);
  // Later that day.
  await page.evaluate(() => window.__film.hour(21));
  await move(REST, 0.8);
  await hold(3);
}

/** Open ground a step away from a companion (by name; the first one otherwise), where a click lands on it. */
async function beside(name) {
  const c = await page.evaluate((n) => { const l = [...document.querySelector('[data-island-paused]').islandScene.crowd.all.values()].filter((w) => !w.person.isPlayer); const w = l.find((q) => q.person.name.startsWith(n)) ?? l[0]; return [w.x, w.y]; }, name);
  for (const far of [0.8, 1, 1.3, 1.6, 2])
    for (let k = 0; k < 16; k++) {
      const spot = await groundSpot(page, c[0] + Math.cos((k * Math.PI) / 8) * far, c[1] + Math.sin((k * Math.PI) / 8) * far).catch(() => null);
      if (spot && spot[1] < 560 && (await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'CANVAS', spot))) return spot;
    }
  throw new Error('no open ground there');
}

/** Your look, and a walk among companions who look like themselves. */
async function look() {
  const panel = page.locator('[data-island-panel]');
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  const pick = (name) => page.locator('#look-choices').getByRole('radio', { name, exact: true });
  const press = async (locator, s = 0.45) => { await move(await middle(locator), s); await click(); };
  /** The small pictures are drawn in spare moments; the film waits for them. */
  const drawn = () => until(() => page.evaluate(() => [...document.querySelectorAll('#look-choices canvas')].every((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean))));
  await hold(0.6);
  await move(await personSpot(page, 'player'), 0.6);
  await click();
  await until(() => pick('Long, wavy').count());
  await drawn();
  await hold(0.4);
  await press(pick('Long, wavy'));
  await hold(0.35);
  await press(pick('Hair color 12'));
  await hold(0.35);
  await press(tab('Top'));
  await drawn();
  await press(pick('Hoodie'));
  await press(pick('Color 9'));
  await hold(0.3);
  await press(tab('Extras'));
  await drawn();
  await press(page.locator('#look-choices').getByRole('checkbox', { name: 'Cat ears', exact: true }));
  await hold(0.3);
  await press(page.getByRole('button', { name: 'Turn left' }));
  await hold(0.25);
  await click();
  await hold(0.25);
  await click();
  await hold(0.25);
  await click();
  await hold(0.2);
  await press(page.locator('[data-look-surprise]'), 0.6);
  await hold(0.45);
  await click();
  await hold(0.45);
  await click();
  await hold(0.6);
  await press(page.locator('[data-look-done]'), 0.6);
  await until(async () => (await panel.count()) === 0);
  await until(() => page.evaluate(() => { const s = document.querySelector('[data-island-paused]').islandScene; return !!s.figures.get(s.crowd.all.get('player').person.figure); }), 10);
  await hold(0.5);
  // Nearer, then over to somebody who has the room for it.
  await move(await personSpot(page, 'player'), 0.6);
  await page.mouse.wheel(0, -240);
  await hold(0.6);
  await move(await beside(arg('visit', '')), 0.7);
  await click();
  await until(still, 8);
  await hold(0.8);
}

/** Asked to the fire, she says so and goes; both sit down; then she comes along over the bridge. */
async function town() {
  const say = async (line, answer, name) => {
    let open;
    model.gate = new Promise((r) => (open = r));
    model.think = ({ last }) => (last.role === 'tool' ? answer.say : answer);
    await move(await personSpot(page, name), 0.7);
    await click();
    await until(async () => (await page.locator('[data-island-quick-chat] input').count()) > 0);
    await hold(0.25);
    for (const c of line) { await page.keyboard.type(c); await frame(); }
    await hold(0.2);
    const asked = model.chats;
    await page.keyboard.press('Enter');
    await hold(0.5);
    for (let i = 0; i < 100 && model.chats === asked; i++) await new Promise((r) => setTimeout(r, 100));
    open();
    const shown = page.getByText(answer.say.replace(/\.$/, ''));
    for (let i = 0; i < 100 && !(await shown.count()); i++) await new Promise((r) => setTimeout(r, 100));
    await until(async () => (await shown.count()) > 0);
  };
  const go = (input) => ({ name: 'island', input });
  const seated = (id) => page.evaluate((who) => document.querySelector('[data-island-paused]').islandScene.crowd.all.get(who)?.pose === 'sit', id);
  await hold(0.5);
  await say('come to the campfire with me', { say: 'Okay, I’m coming!', call: go({ do: 'go', what: 'campfire' }) }, SUI);
  await hold(0.9);
  await page.keyboard.press('Escape');
  await hold(0.3);
  // Closer, with the wheel, as anybody can.
  const fireAt = (await buildingSpots(page)).campfire;
  await move([fireAt[0] + 60, fireAt[1] + 40], 0.4);
  await page.mouse.wheel(0, -120);
  await hold(0.3);
  const near = (await buildingSpots(page)).campfire;
  // The player goes too: the grass at the fire.
  const fire = await page.evaluate(() => { const s = document.querySelector('[data-island-paused]').islandScene; const m = s.crowd.map; const out = []; for (let x = 0; x < 20; x += 0.25) for (let y = 0; y < 20; y += 0.25) if (m.nearest(x, y, undefined, 0.2, () => true) && s.placeAt({ x, y }) === 'campfire') out.push([x, y]); return out; });
  const beside = [near[0] + 110, near[1] + 20];
  const open = [];
  for (const f of fire) {
    const q = await groundSpot(page, ...f).catch(() => null);
    if (q && (await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'CANVAS', q))) open.push(q);
  }
  // In front of the fire, not behind it.
  const far = (q) => Math.hypot(q[0] - beside[0], q[1] - beside[1]);
  const spot = open.sort((q, r) => far(q) - far(r))[0];
  if (!spot) throw new Error('no open ground at the fire');
  await move(spot, 0.6);
  await click();
  await until(async () => (await seated(SUI)) && (await still()), 10);
  await hold(1.2);
  await say('walk with me?', { say: 'Sure, lead the way.', call: go({ do: 'follow' }) }, SUI);
  await hold(0.6);
  await page.keyboard.press('Escape');
  // The camera goes back to where it was.
  await until(() => page.evaluate(() => !document.querySelector('[data-island-paused]').islandScene.glide), 4);
  await hold(0.1);
  const [tx, ty] = arg('to', '10.4,6.3').split(',').map(Number);
  let to = null;
  for (let r = 0; r <= 1.5 && !to; r += 0.25) for (const [dx, dy] of [[-r, 0], [0, r], [r, 0], [0, -r], [-r, r], [r, -r]]) to ??= await groundSpot(page, tx + dx, ty + dy).catch(() => null);
  if (!to) throw new Error('no open ground at the end of the walk');
  await move(to, 0.6);
  await click();
  await hold(0.5);
  await until(still, 14);
  await hold(1);
}

/** Every button on the bare town, one after another: what opens, and away again. Last a click on Sui and a word with her. */
async function buttons() {
  const key = (k) => page.locator(`[data-key="${k}"]`);
  const press = async (locator, s = 0.45) => { await move(await middle(locator), s); await hold(0.1); await click(); };
  const inTown = async () => !(await page.locator('[data-island-panel],[data-island-box],[data-island-who],[role="menu"],[role="dialog"]').count());
  /** What the main process answers arrives in real time, not in film time. */
  const open = async (what) => { await until(async () => (await page.locator(what).count()) > 0); await page.waitForTimeout(1200); };
  // As a player with a mouse closes it; Escape would leave the ring of the keyboard round the button.
  const away = async (s = 0.35) => {
    const x = page.locator('[data-island-close]');
    if (await x.count()) await press(x, s); else await page.keyboard.press('Escape');
    for (let i = 0; i < 4 && !(await inTown()); i++) await frame();
    if (!(await inTown())) throw new Error('something stays open');
    await hold(0.1);
  };
  // Where each part starts, for the cut and for finding a picture again.
  const mark = (name) => console.log(`${(n / FPS).toFixed(1).padStart(5)} s  ${name}`);
  await hold(0.4);
  mark('view: flat');
  await press(key('view'));
  await until(turned);
  await hold(0.3);
  mark('view: diagonal');
  await click();
  await until(turned);
  await hold(0.2);
  mark('menu');
  await press(key('menu'), 0.5);
  await hold(1.1);
  await click(); // the same button closes it
  await hold(0.1);
  mark('playtime');
  await press(key('star'), 0.3);
  await open('[data-island-panel]');
  await hold(1.2);
  await away();
  for (const [k, kind, what] of [['chat', 'chat', '[data-island-panel]'], ['call', 'call', '[data-island-panel]'], ['play', 'play', '[aria-labelledby="games-picker-title"]']]) {
    mark(k);
    await press(key(k), 0.45);
    await hold(0.3);
    await press(page.locator(`[data-island-who="${kind}"]`).getByText('Sui'), 0.3);
    await open(what);
    await hold(k === 'call' ? 2.4 : 1.2); // she needs 2.2 s to walk in
    if (k === 'call') await hangUp();
    await away();
  }
  mark('a click on Sui');
  await move(await personSpot(page, SUI), 0.6);
  await click();
  await until(async () => (await page.locator('[data-island-quick-chat] input').count()) > 0);
  await hold(0.8);
  let answer;
  model.gate = new Promise((r) => (answer = r));
  model.reply = 'Hi! Nice day for a game, isn’t it?';
  mark('typing');
  for (const c of 'Hi Sui!') { await page.keyboard.type(c); await hold(0.09); }
  const asked = model.chats;
  await press(page.locator('[data-island-quick-chat]').getByRole('button', { name: 'Send' }), 0.4);
  await hold(0.2);
  for (let i = 0; i < 100 && model.chats === asked; i++) await new Promise((r) => setTimeout(r, 100));
  answer();
  const shown = page.locator('[data-island-quick-chat]').getByText('Nice day for a game');
  for (let i = 0; i < 100 && !(await shown.count()); i++) await new Promise((r) => setTimeout(r, 100));
  await until(async () => (await shown.count()) > 0);
  mark('answer');
  await hold(1.7);
}
/** Leaves the call with its own red button, which leads to the chat. */
async function hangUp() {
  const end = page.getByRole('button', { name: 'Leave call' });
  if (!(await end.count())) return;
  await move(await middle(end), 0.3);
  await click();
}
/** Without the voice module the call page only asks to download it (40 MB, once). This player did that before the film,
 *  with Lyra, so nothing of it stands in the chat with Sui. */
async function voiceModule() {
  await page.locator('[data-key="call"]').click();
  await page.locator('[data-island-who="call"]').getByText('Lyra').click();
  const install = page.getByRole('button', { name: 'Install' });
  await install.click({ timeout: 30_000 });
  await install.waitFor({ state: 'detached' });
  await page.getByRole('dialog', { name: 'Voice module setup' }).waitFor({ state: 'detached', timeout: 240_000 });
  await page.waitForTimeout(8000);
  await page.screenshot({ path: `${OUT}.call.png` });
  await page.getByRole('button', { name: 'Leave call' }).click();
  await page.waitForTimeout(1000);
  await page.locator('[data-island-close]').click();
}

try {
  const faces = FACES ? { [SUI]: path.join(FACES, 'face-sui.png'), [LYRA]: path.join(FACES, 'face-lyra.png') } : {};
  const a = await launch({ args: [...SOFT_GL, ...(FILM === 'buttons' ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : [])], size: [1280, 720], hour: 14, party: [SUI, LYRA], faces, ...(FILM === 'buttons' ? { blurbs: BLURBS } : {}), ...CAST, ...(FILM === 'town' ? { said: 'I’m on the bridge, watching the water.' } : {}), config: { home_view: 'classic', ...(FILM === 'town' || FILM === 'buttons' ? { preferred_name: 'Mika' } : {}), ...localModel(model) } });
  page = a.page;
  // The town looks at the wall clock every few minutes; the film has to know that timer, so it is opened after this.
  await page.evaluate(() => {
    const real = window.setInterval.bind(window);
    window.__slow = [];
    window.setInterval = (f, ms, ...rest) => { if (ms > 60_000) window.__slow.push(f); return real(f, ms, ...rest); };
  });
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.locator('[data-home-view-group]').getByText('Island', { exact: true }).click();
  // Settings moves over into a panel of the island, which takes a moment on a slow machine. The town rests behind it.
  await page.waitForSelector('[data-island-paused] canvas', { timeout: 60_000 });
  for (let i = 0; i < 20 && (await page.locator('[data-island-panel]').count()); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(500); }
  await townReady(page);
  if (FILM === 'town') {
    // The same start whatever the day is like: Sui on the bridge, Lyra at the jetty.
    await page.evaluate(([a, b]) => Promise.all([window.sei.town.order({ characterId: a, do: 'go', place: 'bridge' }), window.sei.town.order({ characterId: b, do: 'go', place: 'jetty' })]), [SUI, LYRA]);
    for (let i = 0; i < 120 && !(await page.evaluate((ids) => { const s = document.querySelector('[data-island-paused]').islandScene; return s.where(ids[0]).place === 'bridge' && s.where(ids[1]).place === 'jetty' && ids.every((id) => !s.where(id).moving); }, [SUI, LYRA])); i++) await page.waitForTimeout(500);
  }
  if (FILM === 'buttons') { await voiceModule(); await townReady(page); }
  await page.waitForTimeout(2500);
  await page.mouse.move(at.x, at.y);
  await page.evaluate(takeClock);
  await frame();
  fs.rmSync(path.join(dir, '0000.png'));
  n = 0;

  await (FILM === 'look' ? look() : FILM === 'town' ? town() : FILM === 'buttons' ? buttons() : tour());
  await a.close();
} catch (err) {
  console.error(err);
  // For an answer that never came: what the stand-in was asked last and what the app has written down.
  for (const p of model.seen.slice(-4)) console.error('asked:', JSON.stringify(String(p.messages?.at(-1)?.content ?? '').slice(-200)));
  for (const a of running) {
    const log = path.join(path.dirname(a.configFile), 'memory', SUI, 'chat.jsonl');
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').trim().split('\n').slice(-6).join('\n'));
  }
  await page?.screenshot({ path: `${OUT}.stopped.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  for (const a of [...running]) await a.close();
  model.close();
}
console.log(`${n} pictures, ${(n / FPS).toFixed(1)} s`);
if (!process.exitCode) {
  const ff = (...a) => { const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit', timeout: 600_000 }); if (r.status) throw new Error('ffmpeg'); };
  ff('-framerate', String(FPS), '-i', path.join(dir, '%04d.png'), '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-shortest', '-c:v', 'libx264', '-threads', '2',
    '-preset', 'medium', '-crf', arg('crf', '20'), '-maxrate', '2600k', '-bufsize', '5200k', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', OUT);
  ff('-i', OUT, '-vf', `fps=20/${(n / FPS).toFixed(2)},scale=480:-1,tile=4x5:padding=6`, '-frames:v', '1', '-update', '1', OUT.replace(/\.mp4$/, '.jpg'));
  console.log(OUT, `${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB`);
}
if (!process.argv.includes('--keep')) fs.rmSync(dir, { recursive: true, force: true });
