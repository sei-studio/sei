#!/usr/bin/env node
/**
 * The long film of the island home (T845) in parts: every button, the one-line popup, the pickers, what grew, activities and the
 * idle camera. The clock is the one of island-clip.mjs: every picture is exactly 1/fps s after the one before.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 1400x900x24' npx tsx scripts/island-final.mjs --work <folder> --base --faces <folder with face-sui.png, face-lyra.png>
 *   xvfb-run -a -s '-screen 0 1400x900x24' npx tsx scripts/island-final.mjs --work <folder> --run early --parts view,pages,popup,pickers,before [--fps 6]
 *   xvfb-run -a -s '-screen 0 1400x900x24' npx tsx scripts/island-final.mjs --work <folder> --run later --parts after,acts,idle-day
 *   xvfb-run -a -s '-screen 0 1400x900x24' npx tsx scripts/island-final.mjs --work <folder> --run night --parts idle-night,swing
 *   npx tsx scripts/island-final.mjs --work <folder> --join film.mp4 [--fps 6] [--crf 16]
 *
 * --base makes the player everything is filmed with, once. Each part becomes <folder>/<fps>/<part>.mp4. Needs ffmpeg.
 * Staged: who does what and where, the plan on the Playtime page, the answers (stand-in model), which idle moves come and how long
 * they last, the wait before them. Speeds are the app's own.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { EXAMPLES } from '../src/renderer/src/island/figure/examples';
import { drawOne } from '../src/renderer/src/island/figure/sheet';
import { rosterOf } from '../src/shared/town';
import { anchorFor, groupOf } from '../src/renderer/src/island/scene/acts/player';
import { actById, isDrawn, playOf } from '../src/shared/townActs';
import { takeClock } from './island-clock.mjs';
import { buildingSpots, HERE, launch, localModel, LYRA, personSpot, running, SOFT_GL, startModel, SUI, townReady } from './island-app.mjs';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };
const has = (name) => process.argv.includes(`--${name}`);
const WORK = path.resolve(arg('work', 'island-final'));
const FPS = Number(arg('fps', '30'));
const OUT = path.join(WORK, String(FPS));
const BASE = path.join(WORK, 'base');
const PROFILE = 'Sei Island/profiles/local';
/** In the order of the film; `fade`: this part fades in over the end of the one before. */
const PARTS = [['view'], ['pages'], ['popup'], ['pickers', 0.3], ['before'], ['after', 0.3], ['acts'], ['idle-day', 0.3], ['idle-night', 0.3], ['swing', 0.3]];

/** Three townspeople made up for this, next to Sui and Lyra. Each with a face of their own. */
const MADE_UP = [
  { name: 'Amara', look: { ...EXAMPLES.amara, mouth: 'smile' }, back: '#bfe3d3', source: 'A painter who sees a color in everything.', description: 'dark skin, black hair in two puffs, yellow dungarees' },
  { name: 'Otto', look: { ...EXAMPLES.otto, mouth: 'neutral' }, back: '#f3dfb6', source: 'A retired sailor with a long beard and longer stories.', description: 'bald, long white beard, red checked shirt' },
  { name: 'Vesper', look: { ...EXAMPLES.blue, mouth: 'stern' }, back: '#d9cdf0', source: 'A careful scholar from the night side of the sky.', description: 'light blue skin, white hair, small horns, purple robe' },
];
const BLURBS = { [SUI]: 'Sui is the OG Sei AI player, she likes playing Minecraft. Let her play with you', [LYRA]: 'Lyra keeps the tea warm and the stories long.' };

const ff = (...a) => { const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit', timeout: 900_000 }); if (r.status) throw new Error('ffmpeg'); };
const seconds = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));

// ---- the player

/** The head of a figure on a plain ground, in large pixels. */
async function portraitOf(look, back, file) {
  const p = drawOne(look), px = p.data;
  let top = p.height;
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 128) { top = Math.floor(i / 4 / p.width); break; }
  const side = 22, head = await sharp(Buffer.from(px), { raw: { width: p.width, height: p.height, channels: 4 } })
    .extract({ left: Math.round((p.width - side) / 2), top: Math.max(0, Math.min(top - 2, p.height - side)), width: side, height: side }).png().toBuffer();
  await sharp(head).resize(side * 28, side * 28, { kernel: 'nearest' }).flatten({ background: back }).png().toFile(file);
}

async function makeBase(model) {
  fs.mkdirSync(WORK, { recursive: true });
  const faces = { [SUI]: path.join(arg('faces', ''), 'face-sui.png'), [LYRA]: path.join(arg('faces', ''), 'face-lyra.png') }, cast = [];
  for (const m of MADE_UP) {
    const portrait = path.join(WORK, `${m.name}.png`);
    await portraitOf(m.look, m.back, portrait);
    cast.push({ name: m.name, source: m.source, expanded: `# IDENTITY\n${m.source}\n\n# VOICE\nShort and plain.`, description: m.description, portrait });
  }
  const a = await launch({ args: ARGS, size: [1280, 720], hour: 14, party: [SUI, LYRA], faces, cast, onPage: named, blurbs: BLURBS, said: 'Counting boats. Three so far, one of them might be a log.', config: { home_view: 'island', preferred_name: 'Mika', ...localModel(model) } });
  await townReady(a.page);
  // Without the voice module the call page only asks to download it (40 MB, once). This player did that before the film, with Lyra.
  await a.page.locator('[data-key="call"]').click();
  await a.page.locator('[data-island-who="call"]').getByText('Lyra').click();
  const install = a.page.getByRole('button', { name: 'Install' });
  await install.click({ timeout: 60_000 });
  await install.waitFor({ state: 'detached' });
  await a.page.getByRole('dialog', { name: 'Voice module setup' }).waitFor({ state: 'detached', timeout: 240_000 });
  await a.page.waitForTimeout(6000);
  await a.page.getByRole('button', { name: 'Leave call' }).click();
  await a.page.waitForTimeout(3000);
  const home = await a.close({ keep: true });
  const root = path.join(home, PROFILE), cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
  const ids = JSON.parse(fs.readFileSync(path.join(root, 'characters/index.json'), 'utf8')).order.filter((id) => MADE_UP.some((m) => m.name === JSON.parse(fs.readFileSync(path.join(root, 'characters', `${id}.json`), 'utf8')).name));
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ ...cfg, added_world_ids: [SUI, LYRA, ...ids] }));
  fs.rmSync(path.join(root, 'memory', LYRA, 'chat.jsonl'), { force: true });
  fs.copyFileSync(path.join(root, 'memory', SUI, 'chat.jsonl'), path.join(root, 'memory', LYRA, 'chat.jsonl'));
  const otto = path.join(root, 'memory', ids[1], 'chat.jsonl');
  fs.writeFileSync(otto, fs.readFileSync(otto, 'utf8').replace('hey, what are you up to?', 'good morning, Otto!').replace(/Counting boats[^"]*/, 'Morning! Best hour for fishing'));
  execFileSync(path.join(HERE, 'node_modules/.bin/tsx'), [path.join(HERE, 'scripts/island-grow.ts'), path.join(WORK, 'grown'), '--ids', [SUI, LYRA, ...ids].join(','), '--days', '1,30']);
  fs.cpSync(home, BASE, { recursive: true });
  fs.rmSync(home, { recursive: true, force: true });
  console.log('base', BASE);
}

// ---- filming

/** tsx marks functions with this; the page they are sent to does not have it. */
const named = (p) => p.evaluate('globalThis.__name = (f) => f');
const ARGS = [...SOFT_GL, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
const SKY = [900, 60];
const at = { x: SKY[0], y: SKY[1] };
let page, model, ids, down = false, hidden = false, n = 0, dir = '';
const t0 = Date.now();

const step = (ms) => page.evaluate(([t, x, y, d]) => window.__film.step(t, x, y, d), [ms, hidden ? -200 : at.x, hidden ? -200 : at.y, down]);
async function frame() {
  await step(1000 / FPS);
  await page.screenshot({ path: path.join(dir, `${String(n).padStart(4, '0')}.png`), animations: 'allow' });
  n += 1;
  if (n % 60 === 0) console.log(`  ${n / FPS} s, ${Math.round((Date.now() - t0) / 1000)} s`);
}
/** Time that passes without a picture. */
const skip = async (s, ms = 100) => { for (let t = 0; t < s * 1000 - 1; t += ms) await step(ms); };
const hold = async (s) => { for (let i = 0; i < Math.round(s * FPS); i++) await frame(); };
/** Moves the pointer there the way a hand does: quick start, soft end, a slight bow. */
async function move([x, y], s) {
  const a = { ...at }, steps = Math.max(1, Math.round(s * FPS)), bow = Math.min(40, Math.hypot(x - a.x, y - a.y) * 0.08);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    at.x = a.x + (x - a.x) * e;
    at.y = a.y + (y - a.y) * e - Math.sin(Math.PI * e) * bow;
    await page.mouse.move(at.x, at.y);
    await frame();
  }
}
async function click() {
  down = true;
  await page.mouse.down();
  await hold(0.08);
  await page.mouse.up();
  down = false;
  await frame();
}
const middle = async (l) => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const press = async (l, s = 0.45) => { await move(await middle(l), s); await hold(0.08); await click(); };
const key = (k) => page.locator(`[data-key="${k}"]`);
/** What the main process answers arrives in real time, not in film time. */
async function until(f, max = 6) {
  for (let i = 0; i < max * FPS; i++) { if (await f()) return; await frame(); }
  throw new Error('waited too long');
}
const open = async (what) => { await until(async () => (await page.locator(what).count()) > 0); await page.waitForTimeout(1500); };
const turned = () => page.evaluate(() => { const s = document.querySelector('[data-island-paused]').islandScene, e = s.stats.engine; return Math.abs(e.yaw - s.target) < 0.01 && (!e.fadeSet() || e.ghost === 1); });
const OPEN = '[data-island-panel],[data-island-box],[data-island-who],[role="menu"],[role="dialog"]';
async function away(s = 0.35) {
  const x = page.locator('[data-island-close]');
  if (await x.count()) await press(x, s); else await page.keyboard.press('Escape');
  for (let i = 0; i < 6 && (await page.locator(OPEN).count()); i++) await frame();
  if (await page.locator(OPEN).count()) throw new Error('something stays open');
}
/** A few words in the app's own box. */
const label = (text) => page.evaluate((t) => {
  let l = document.getElementById('film-label');
  if (!l) {
    const like = getComputedStyle(document.querySelector('[data-key="menu"] span'));
    l = document.createElement('div');
    l.id = 'film-label';
    Object.assign(l.style, { position: 'fixed', left: '24px', top: '126px', zIndex: 2147483646, padding: '0 16px', lineHeight: '40px', whiteSpace: 'nowrap', pointerEvents: 'none', opacity: 0, transition: 'opacity .3s', font: like.font, fontSize: '22px', color: like.color, background: like.backgroundColor, borderRadius: like.borderRadius });
    l.style.lineHeight = '40px';
    document.body.append(l);
    void l.offsetWidth;
  }
  if (t) l.textContent = t;
  l.style.opacity = t ? 1 : 0;
}, text);

// ---- who does what

/** A row: { act, place, thing, near (one of its spots, on the ground), with, role, into (seconds since it began) } or { at: a building }. */
async function stage(plan) {
  const now = await page.evaluate(() => Date.now()), roster = rosterOf(Object.values(ids).map((id, i) => ({ id, name: id, created: String(i) })), 'Mika');
  const mine = {};
  for (const [name, id] of Object.entries(ids)) {
    const p = plan[name] ?? { at: `house${Object.keys(ids).indexOf(name) + 1}` }, look = MADE_UP.find((m) => m.name === name)?.look;
    mine[id] = { ...(look ? { figure: JSON.stringify(look) } : {}), at: p.at ?? null, own: null };
    if (!p.act) continue;
    const a = actById(p.act);
    if (!a || !isDrawn(a)) throw new Error(`cannot be drawn: ${p.act}`);
    const version = a.versions.findIndex((v) => (!p.place || v.place === p.place) && (!p.thing || v.thing === p.thing));
    if (version < 0) throw new Error(`${p.act} not at ${p.place}`);
    const own = (from) => playOf({ act: p.act, version, from, until: from + 36e5, with: (p.with ?? []).map((w) => ids[w]), role: p.role ?? 0, host: ids[p.host ?? name] }, id, roster);
    // Which of a place's spots they take follows from the moment they began: some ms earlier gives the one wanted.
    const there = (o) => { const a = anchorFor(o, groupOf(o, id), o.where, 0, () => false); return a && Math.hypot(a.at[0] - p.near[0], a.at[1] - p.near[1]) < 0.2; };
    let from = now - (p.into ?? 3) * 1000, tries = 0;
    while (p.near && !there(own(from))) { from -= 1; if (++tries > 500) throw new Error(`${p.act}: no such spot`); }
    mine[id].own = own(from);
  }
  await page.evaluate((m) => {
    const s = document.querySelector('[data-island-paused]').islandScene;
    window.__mine = m;
    if (!s.staged) {
      const real = s.setPeople.bind(s);
      s.staged = (people) => { window.__folk = people; real(people.map((p) => (window.__mine[p.id] ? { ...p, speech: undefined, ...window.__mine[p.id], own: window.__mine[p.id].own ?? undefined } : p))); };
      s.setPeople = s.staged;
      s.unstage = () => real([]);
      window.__folk = [...s.crowd.all.values()].map((w) => w.person);
      // A film has 30 pictures a second; the town would take that for a slow machine and draw its turns coarser.
      Object.defineProperty(s, 'slow', { get: () => 0, set: () => {} });
      s.quick = false;
    }
    s.unstage();
    s.staged(window.__folk);
  }, mine);
  await skip(0.6);
  await page.waitForFunction(() => { const s = document.querySelector('[data-island-paused]').islandScene; return [...s.figures.values()].every(Boolean) && [...s.more.values()].every(Boolean); }, null, { timeout: 60_000 }).catch(() => {});
  await skip(0.6);
}

/**
 * Five minutes without a touch, in one step, and the camera begins. `order`: its moves; `who`: for `near`, the names in each; `small`:
 * for `small`, the places and how near; `walks`: whom it goes along with; `close`: nearer than it goes in a window under 750 high; `seconds`: how long a move takes, or each of them (shorter, not faster).
 */
async function idle({ order, seconds, who = [], small = [], walks = '', close = null, seed = 5 }) {
  await page.evaluate((o) => {
    const s = document.querySelector('[data-island-paused]').islandScene;
    s.realIdle ??= s.setIdle.bind(s);
    s.setIdle = (q) => {
      const on = s.realIdle(q && { ...q, seconds: [o.seconds].flat()[0], seed: o.seed, quiet: () => 0 });
      if (!q || !on) return on;
      const r = s.idle.round, pick = r.pick.bind(r), glide = r.glide.bind(r);
      let near = 0, small = 0;
      r.glide = (m, w, k, ...rest) => glide(m, w, (m === 'near' ? o.close : m === 'small' ? o.small[small - 1]?.[3] : null) ?? k, ...rest);
      r.deal = () => {
        if (Array.isArray(o.seconds)) r.seconds = o.seconds[Math.min(r.rounds, o.seconds.length - 1)];
        r.left = [o.order[Math.min(r.rounds, o.order.length - 1)]];
        r.rounds++;
        if (r.left[0] === 'way') { const roll = r.roll, first = [0, 0.5]; r.roll = () => first.shift() ?? roll(); } // from the high fall on, downwards
      };
      r.walker = (w) => w.people.find((p) => p.id === o.walks && p.way > 2) ?? null;
      r.together = () => [[...s.crowd.all.values()].filter((w) => (o.who[near] ?? []).includes(w.person.id)).map((w) => ({ id: w.person.id, at: [w.x, w.y, w.z], way: 0, to: [0, 0], group: null, busy: true }))];
      r.pick = (m, from, name) => {
        if (m === 'way') return 0;
        if (m === 'near') { near++; return from[0]; }
        if (m === 'small' && o.small[small]) { const p = o.small[small++]; return from.reduce((a, b) => (Math.hypot(a[0] - p[0], a[1] - p[1], a[2] - p[2]) <= Math.hypot(b[0] - p[0], b[1] - p[1], b[2] - p[2]) ? a : b)); }
        return pick(m, from, name);
      };
      return on;
    };
  }, { order, seconds, seed, small, close, walks: ids[walks], who: who.map((l) => l.map((w) => ids[w])) });
  // Something opened and closed starts the watch anew, on the film's clock.
  await page.mouse.move(at.x, at.y);
  await key('menu').click();
  await skip(0.5);
  await page.keyboard.press('Escape');
  await skip(0.8);
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(SKY[0], SKY[1]);
  [at.x, at.y] = SKY;
  await skip(1.2);
  await step(5 * 60_000 - 1900);
}
/** The camera has begun; nothing of the wait is filmed. */
async function begun() {
  for (let i = 0; i < 40; i++) { if (await idling()) return; await step(100); }
  throw new Error(`the camera does not begin: ${await page.evaluate(() => JSON.stringify([document.hidden, document.activeElement?.outerHTML.slice(0, 80), document.querySelectorAll('[aria-expanded="true"],[role="dialog"],[role="menu"]').length]))}`);
}
const idling = () => page.evaluate(() => !!document.querySelector('[data-island-paused]').islandScene.idle);
/** Which move runs, for how long, and the how manyth it is. */
const shot = () => page.evaluate(() => { const r = document.querySelector('[data-island-paused]').islandScene.idle?.round; return r?.shot ? { move: r.shot.move, t: r.shot.t, n: r.rounds } : null; });

const DAY = {
  Sui: { act: 'read_book', place: 'bigTree' }, Lyra: { act: 'water_flowers', place: 'house' }, Amara: { act: 'easel', place: 'pool' }, Otto: { act: 'fish_sit', place: 'jetty' }, Vesper: { act: 'kite', place: 'clearing', into: 12 },
};

const film = {
  /** No film: one picture for each of --look 'easel@pool:Amara,picnic_together@bigTree:Sui+Lyra', to choose from. */
  async look() {
    hidden = true;
    const all = arg('look', '').split(',').map((q) => { const [, act, place, names] = /^(\w+)@(\w+):(.+)$/.exec(q); return { act, place, names: names.split('+') }; });
    await idle({ order: all.map(() => 'near'), seconds: 9, who: all.map((q) => q.names), close: Number(arg('close', '3')) });
    await begun();
    for (const q of all) {
      await stage(Object.fromEntries(q.names.map((name, role) => [name, { act: q.act, place: q.place, into: 14, role, with: q.names.filter((o) => o !== name) }])));
      await page.evaluate(() => { document.querySelector('[data-island-paused]').islandScene.idle.round.shot.rest = 9; });
      await skip(1.8, 200);
      await frame();
    }
  },
  /** The wide town, then the small corner button and back. */
  async view() {
    await hold(2);
    await press(key('view'), 0.6);
    await until(turned);
    await hold(1.3);
    await click();
    await until(turned);
    await hold(1.2);
  },
  async pages() {
    await press(key('menu'), 0.6);
    await hold(1.1);
    await click();
    await hold(0.1);
    await press(key('star'), 0.3);
    await open('[data-island-panel]');
    await hold(1.3);
    await away();
    await press(key('chat'), 0.45);
    await hold(0.5);
    await press(page.locator('[data-island-who="chat"]').getByText('Lyra'), 0.3);
    await open('[data-island-panel]');
    await move([760, 470], 0.4);
    await hold(1);
    await away();
    await press(key('call'), 0.45);
    await hold(0.5);
    await press(page.locator('[data-island-who="call"]').getByText('Sui'), 0.3);
    await open('[data-island-panel]');
    await move([1000, 560], 0.4);
    await hold(2.3); // she needs 2.2 s to walk in
    await press(page.getByRole('button', { name: 'Leave call' }), 0.3);
    for (let i = 0; i < 100 && (await page.locator('[data-island-panel]').count()); i++) { await page.waitForTimeout(60); if (i % 10 === 9) await frame(); }
    await hold(0.1);
    await press(key('play'), 0.45);
    await hold(0.5);
    await press(page.locator('[data-island-who="play"]').getByText('Sui'), 0.3);
    await open('[aria-labelledby="games-picker-title"]');
    await hold(1.3);
    await away();
    await hold(0.2);
  },
  /** A click on somebody, a line, three dots, the answer. */
  async popup() {
    const box = page.locator('[data-island-quick-chat]');
    let answer;
    model.gate = new Promise((r) => (answer = r));
    model.reply = 'One boot so far. It fits, though!';
    await hold(0.2);
    await move(await personSpot(page, ids.Otto), 0.6);
    await click();
    await until(async () => (await box.locator('input').count()) > 0);
    await hold(0.9);
    for (const c of 'Caught anything?') { await page.keyboard.type(c); await hold(0.067); }
    const asked = model.chats;
    await press(box.getByRole('button', { name: 'Send' }), 0.35);
    await hold(0.9);
    for (let i = 0; i < 200 && model.chats === asked; i++) await page.waitForTimeout(100);
    answer();
    const shown = box.getByText('One boot so far');
    for (let i = 0; i < 200 && !(await shown.count()); i++) await page.waitForTimeout(100);
    await until(async () => (await shown.count()) > 0);
    model.gate = null;
    await hold(2.2);
  },
  /** The two buildings that open a picker. */
  async pickers() {
    for (const b of ['portal', 'arcade']) {
      await move((await buildingSpots(page))[b], b === 'portal' ? 0.6 : 0.4);
      await click();
      const who = page.locator('[data-island-who="play"]'), picker = page.locator('[aria-labelledby="games-picker-title"]');
      await until(async () => (await who.count()) + (await picker.count()) > 0);
      if (await who.count()) { await hold(0.35); await press(who.getByText('Lyra'), 0.3); }
      await open('[aria-labelledby="games-picker-title"]');
      await move([1050, b === 'portal' ? 330 : 420], 0.35);
      await hold(1);
      await away(0.3);
    }
  },
  /** The same view at the start and some weeks later. */
  async before() { hidden = true; await hold(2); },
  async after() { hidden = true; await label('A few weeks later'); await skip(0.5); await hold(2.3); },
  /** Close by, as the idle camera sees it. */
  async acts() {
    hidden = true;
    const seconds = 4, all = [['Amara'], ['Otto'], ['Vesper'], ['Sui', 'Lyra']];
    await stage({ ...DAY, Amara: { act: 'easel', place: 'clearing', near: [7.2, 5.15] }, Vesper: { act: 'soup_stir', place: 'campfire', near: [6.85, 9.65] }, Sui: { act: 'picnic_together', place: 'bigTree', with: ['Lyra'], role: 0 }, Lyra: { act: 'picnic_together', place: 'bigTree', with: ['Sui'], role: 1 } });
    await idle({ order: all.map(() => 'near'), seconds, who: all, close: 5 });
    await begun();
    let took = 0;
    for (let was = null, i = 0; i < 4000 && took < all.length; i++) {
      const s = await shot();
      if (s && s.n !== was && s.t >= 1.65) {
        was = s.n;
        await hold(1.5);
        took += 1;
        await page.evaluate(() => { document.querySelector('[data-island-paused]').islandScene.idle.round.shot.rest = 9; }); // the next one, now
      } else await step(s && s.t > 1.5 && s.t < 1.65 ? 50 : 150);
    }
    if (took < all.length) throw new Error('not every activity was seen');
  },
  /** The buttons go, the wide look, along with Sui, three together. */
  async 'idle-day'() {
    const pie = { act: 'food_share', place: 'campfire' }, three = ['Amara', 'Otto', 'Vesper'];
    await stage({ Sui: { at: 'guild' }, Lyra: { act: 'read_book', place: 'bigTree' }, ...Object.fromEntries(three.map((name, role) => [name, { ...pie, role, with: three.filter((o) => o !== name) }])) });
    await idle({ order: ['wide', 'walk', 'near'], seconds: 6, who: [three], walks: 'Sui', close: 3 });
    await label('After 5 minutes without a click');
    await skip(0.35);
    hidden = false;
    await hold(0.5);
    for (let i = 0; i < 3 * FPS && !(await idling()); i++) await frame();
    if (!(await idling())) throw new Error('the camera does not begin');
    hidden = true;
    let walks = false, before = '';
    for (let i = 0; i < 25 * FPS; i++) {
      const s = await shot();
      if (s.move !== before) { console.log(`  ${(n / FPS).toFixed(1)} s ${s.move}`); before = s.move; }
      if (s.move === 'wide' && s.t > 1.6) await label(null);
      if (!walks && s.move === 'wide' && s.t > 3.6) { walks = true; await page.evaluate(([id, to]) => void document.querySelector('[data-island-paused]').islandScene.walk(id, to), [ids.Sui, 'house1']); }
      // She is home; the camera would rest there a little longer.
      if (s.move === 'walk' && s.t > 5.2) await page.evaluate(() => { document.querySelector('[data-island-paused]').islandScene.idle.round.shot.rest = 9; });
      if (s.move === 'near' && s.t > 4.6) return;
      await frame();
    }
  },
  /** Down the river from the high fall, then the two lit doors. */
  async 'idle-night'() {
    hidden = true;
    const small = await page.evaluate(() => { const s = document.querySelector('[data-island-paused]').islandScene; return [['portal', 2.2, 3], ['arcade', 1.8, 3]].map(([b, up, k]) => { const i = s.stats.engine.items.find((q) => q.building === b); return [i.mid[0], i.mid[1], i.at[2] + up, k]; }); });
    await idle({ order: ['way', 'small', 'small'], seconds: [7.6, 5, 5], small });
    await begun();
    for (let i = 0; i < 400 && ((await shot())?.t ?? 0) < 1.65; i++) await step(100);
    let before = 0;
    for (let i = 0; i < 25 * FPS; i++) {
      const s = await shot();
      if (s.n !== before) { console.log(`  ${(n / FPS).toFixed(1)} s ${s.move}`); before = s.n; }
      if (s.n > 3 || (s.n === 3 && s.t > 3.8)) return;
      await frame();
    }
  },
  /** The middle of the swing from one view to the other; a touch of the mouse ends it. */
  async swing() {
    hidden = true;
    await idle({ order: ['turn'], seconds: 5 });
    await begun();
    await skip(1.5); // the buttons are gone
    // 0.7 s until it turns, 16 s for the turn: 2.5 s before its middle.
    await page.evaluate(() => { document.querySelector('[data-island-paused]').islandScene.idle.round.shot.t = 0.7 + 8 - 2.5; });
    await skip(0.2);
    await hold(5);
    hidden = false;
    await move([SKY[0] - 130, SKY[1] + 70], 0.35);
    if (await idling()) throw new Error('the camera goes on');
    await hold(1.1);
  },
};
const fire = (role, ...o) => ({ act: 'marshmallow_two', place: 'campfire', role, with: o });
const NIGHT = { Sui: { act: 'star_telescope', place: 'tower' }, Lyra: { act: 'fireflies', place: 'river' }, Otto: fire(0, 'Amara', 'Vesper'), Amara: fire(1, 'Otto', 'Vesper'), Vesper: fire(2, 'Otto', 'Amara') };

async function shoot(run, parts) {
  const home = path.join(WORK, `home-${run}-${process.pid}`);
  fs.cpSync(BASE, home, { recursive: true });
  const root = path.join(home, PROFILE), file = path.join(root, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), home_view: 'island', ...localModel(model) }));
  fs.mkdirSync(path.join(root, 'town'), { recursive: true });
  fs.copyFileSync(path.join(WORK, 'grown', `day-${run === 'early' ? 1 : 30}.json`), path.join(root, 'town/growth.json'));
  ids = { Sui: SUI, Lyra: LYRA };
  for (const id of JSON.parse(fs.readFileSync(file, 'utf8')).added_world_ids) { const { name } = JSON.parse(fs.readFileSync(path.join(root, 'characters', `${id}.json`), 'utf8')); if (id !== SUI && id !== LYRA) ids[name] = id; }
  // The row of faces is sorted by the last talk. Otto, Sui, Lyra from the start: the call (Sui) and the popup (Otto) then change nothing.
  for (const [name, at] of [['Otto', '2099-01-01'], ['Sui', '2026-12-30'], ['Lyra', '2026-12-29']]) {
    const f = path.join(root, 'characters', `${ids[name]}.json`);
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), last_chatted: `${at}T10:00:00.000Z` }));
  }
  // The word with Otto in the first part was the last thing that happened.
  if (run !== 'early') fs.appendFileSync(path.join(root, 'memory', ids.Otto, 'chat.jsonl'), [['user', 'Caught anything?'], ['companion', 'One boot so far. It fits, though!']].map(([role, text], i) => `${JSON.stringify({ id: `seed-${3 + i}`, role, text, ts: Date.now() - 60_000 + i * 5000 })}\n`).join(''));
  const a = await launch({
    args: ARGS, size: [1280, 720], hour: run === 'night' ? 22 : 14, again: home,
    onPage: async (p) => {
      await named(p);
      // The town looks at the wall clock every few minutes; the film has to know that timer.
      await p.evaluate(() => { const real = window.setInterval.bind(window); window.__slow = []; window.setInterval = (f, ms, ...rest) => { if (ms > 60_000) window.__slow.push(f); return real(f, ms, ...rest); }; });
    },
  });
  page = a.page;
  // The Playtime page as it is with a Sei plan. Chat goes on with the stand-in.
  const plan = { plan: 'quest', usage_pct: 35, over_limit: false, resets_at: new Date(Date.now() + 2 * 864e5).toISOString(), extra_credits_used: 0, extra_credits_total: 0, renews_at: null, ends_at: null, subscription_status_raw: 'active', ai_backend_kind: 'cloud-proxy', period_days: 3, feedback_reward_available: false };
  await a.app.evaluate(({ ipcMain }, p) => { ipcMain.removeHandler('credits:get'); ipcMain.handle('credits:get', () => p);
    // The page is told of the plan; what the app itself reads stays with the stand-in.
    const all = ipcMain._invokeHandlers, get = all.get('config:get');
    all.set('config:get', async (...a) => ({ ...(await get(...a)), ai_backend_kind: 'cloud-proxy' }));
  }, plan);
  await a.push('credits:status:update', plan);
  // A plan that is new gets its welcome page first.
  const welcome = page.getByRole('button', { name: 'Back to Sei' });
  if (await welcome.waitFor({ timeout: 15_000 }).then(() => true, () => false)) await welcome.click();
  for (let i = 0; i < 20 && (await page.locator('[data-island-panel]').count()); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(500); }
  await townReady(page);
  await page.waitForFunction(() => { const s = document.querySelector('[data-island-paused]').islandScene; return s.grown !== 'null' && s.shown === s.grown; }, null, { timeout: 90_000 });
  await page.waitForTimeout(3000);
  await page.mouse.move(at.x, at.y);
  await page.evaluate(takeClock);
  for (const part of parts) {
    [n, hidden] = [0, false];
    dir = path.join(OUT, `${part}.frames`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    [at.x, at.y] = SKY;
    await page.mouse.move(at.x, at.y);
    await stage(run === 'night' ? NIGHT : DAY);
    await label(null);
    await skip(0.5);
    console.log(part);
    await film[part]();
    if (await idling()) { await page.mouse.move(at.x + 20, at.y + 20); await skip(1.5); }
    for (let i = 0; i < 4 && (await page.locator(`${OPEN},[data-island-quick-chat]`).count()); i++) { await page.keyboard.press('Escape'); await skip(0.6); }
    await skip(0.5);
    const out = path.join(OUT, `${part}.mp4`);
    ff('-framerate', String(FPS), '-i', path.join(dir, '%04d.png'), '-c:v', 'libx264', '-threads', '2', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv444p', out);
    if (!has('keep')) fs.rmSync(dir, { recursive: true, force: true });
    console.log(`${part}: ${n} pictures, ${(n / FPS).toFixed(1)} s, after ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  await a.close();
}

// ---- together

function join(out) {
  const list = PARTS.filter(([p]) => fs.existsSync(path.join(OUT, `${p}.mp4`))).map(([p, fade = 0]) => ({ p, fade, file: path.join(OUT, `${p}.mp4`) }));
  let long = 0, last = '[v0]';
  const parts = list.map((q, i) => `[${i}:v]fps=${FPS},settb=AVTB,format=yuv444p[v${i}]`), times = [];
  for (const [i, q] of list.entries()) {
    const s = seconds(q.file), fade = i ? q.fade : 0;
    times.push(`${(long - fade).toFixed(1).padStart(5)} s  ${q.p}`);
    if (i) { parts.push(fade ? `${last}[v${i}]xfade=duration=${fade}:offset=${(long - fade).toFixed(3)},settb=AVTB[j${i}]` : `${last}[v${i}]concat=n=2:v=1,settb=AVTB[j${i}]`); last = `[j${i}]`; }
    long += s - fade;
  }
  times.push(`${long.toFixed(1).padStart(5)} s  end`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  for (let crf = Number(arg('crf', '16')); ;) {
    ff(...list.flatMap((q) => ['-i', q.file]), '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-filter_complex', parts.join(';'), '-map', last, '-map', `${list.length}:a`, '-t', long.toFixed(3),
      '-c:v', 'libx264', '-threads', '3', '-preset', 'slow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out);
    const mb = fs.statSync(out).size / 1e6;
    console.log(`crf ${crf}: ${mb.toFixed(1)} MB`);
    if (mb < 19) break;
    crf += Math.max(1, Math.round(Math.log(mb / 19) / Math.log(1.1))); // each step makes it about a tenth smaller
  }
  ff('-i', out, '-vf', `fps=1,scale=384:-1,tile=8x${Math.ceil(long / 8)}:padding=4`, '-frames:v', '1', '-update', '1', out.replace(/\.mp4$/, '-sheet.jpg'));
  fs.writeFileSync(out.replace(/\.mp4$/, '-times.txt'), `${times.join('\n')}\n`);
  console.log(times.join('\n'));
}

if (arg('join', '')) join(path.resolve(arg('join', '')));
else {
  model = await startModel();
  try {
    if (has('base')) await makeBase(model);
    if (arg('run', '')) await shoot(arg('run', ''), arg('parts', '').split(','));
  } catch (err) {
    console.error(err);
    await page?.screenshot({ path: path.join(WORK, 'stopped.png') }).catch(() => {});
    process.exitCode = 1;
  } finally {
    for (const a of [...running]) await a.close();
    model.close();
  }
}
