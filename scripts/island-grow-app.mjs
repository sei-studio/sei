#!/usr/bin/env node
/**
 * What grew (T845), in the built app: one made-up player after 1, 7, 30 and 90 days from the two sides the town has, a stage of land paid through the
 * channel, the same after a restart, after a kill in the middle of writing, with a broken and a newer file, and how long opening takes.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 1440x900x24' node scripts/island-grow-app.mjs [--out island-grow] [--only days,news,land,file,time] [--days 1,7,30,90] [--before <another checkout with a build>]
 *
 * Without a graphics card a picture takes seconds; the times here are for comparing, not for a player's computer.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, launch, localModel, LYRA, MARV, running, SOFT_GL, startModel, SUI, townReady } from './island-app.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', 'island-grow')), ONLY = arg('only', 'days,news,land,file,time').split(',');
fs.mkdirSync(OUT, { recursive: true });
let bad = 0;
const check = (what, ok, more = '') => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'BAD '} ${what}${more ? `: ${more}` : ''}`); };

const model = await startModel(), errors = [];
const CARD = '# IDENTITY\nA friend.\n\n# VOICE\nShort and plain.';
const first = {
  args: SOFT_GL, size: [1440, 900], hour: 14, party: [SUI, LYRA, MARV], onPageError: (e) => errors.push(e),
  cast: [
    { name: 'Pip', source: 'A gardener with too many plants and a cat.', expanded: CARD, description: 'short brown hair, green shirt' },
    { name: 'Juno', source: 'A sharp hacker who fixes every machine and drinks coffee.', expanded: CARD, description: 'black hair, red hoodie, headphones' },
  ],
  config: { home_view: 'island', preferred_name: 'Mika', ...localModel(model) },
};
const scene = (page, f, x) => page.evaluate(([code, y]) => new Function('s', 'x', `return (${code})(s, x)`)(document.querySelector('[data-island-paused]').islandScene, y), [String(f), x]);
/** Everything that grew is made and drawn. */
const grown = async (page) => { await townReady(page); await page.waitForFunction(() => { const s = document.querySelector('[data-island-paused]').islandScene; return s.grown !== 'null' && s.shown === s.grown; }, null, { timeout: 240_000, polling: 300 }); await townReady(page); };
const file = (home) => path.join(home, 'Sei Island/profiles/local/town/growth.json');
const read = (home) => JSON.parse(fs.readFileSync(file(home), 'utf8'));
const put = (home, text) => { fs.mkdirSync(path.dirname(file(home)), { recursive: true }); fs.writeFileSync(file(home), text); fs.rmSync(file(home).replace('.json', '.bak.json'), { force: true }); };
const shot = (page, n) => page.screenshot({ path: path.join(OUT, `${n}.png`), timeout: 180_000 });
const WORDS = 'some words that somebody says in an evening ';
/** Years of chat: 20,000 lines for each of them, every hundredth a call. */
const talk = (home, ids) => {
  for (const id of ids) {
    const dir = path.join(home, 'Sei Island/profiles/local/memory', id), now = Date.now(), out = [];
    for (let i = 0; i < 20_000; i++) {
      const row = { id: `0b5f1c1e-1111-4111-8111-${String(i).padStart(12, '0')}`, ts: now - (20_000 - i) * 26 * 60_000 };
      out.push(JSON.stringify(i % 100 === 99 ? { ...row, role: 'system', text: '', event: { kind: 'call', durationMs: 900_000 } } : { ...row, role: i % 2 ? 'companion' : 'user', text: WORDS.repeat(1 + (i % 5)) }));
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chat.jsonl'), `${out.join('\n')}\n`);
  }
};
/** From the click that leaves the sign-in card to the drawn town, on the page's clock, and the longest the main process was away meanwhile. */
async function opening(a) {
  await a.app.evaluate(() => {
    const g = globalThis;
    clearInterval(g.beat?.timer);
    g.beat = { worst: 0, last: performance.now() };
    g.beat.timer = setInterval(() => { const n = performance.now(); g.beat.worst = Math.max(g.beat.worst, n - g.beat.last - 5); g.beat.last = n; }, 5);
  });
  await a.page.reload();
  const own = a.page.getByRole('button', { name: /my own API key/i });
  await own.waitFor();
  await a.page.waitForTimeout(1500);
  await a.page.evaluate(() => {
    const t = (window.__t = { from: 0, town: 0, people: 0, grown: 0, frame: 0, log: [] });
    addEventListener('click', () => { t.from ||= performance.now(); }, { capture: true, once: true });
    let last = performance.now(), was = '';
    const look = () => { const now = performance.now(); if (t.town) t.frame = Math.max(t.frame, now - last); last = now; requestAnimationFrame(look); };
    look();
    // A thing counts once a picture was drawn with it.
    const need = { people: 0, grown: 0 };
    setInterval(() => {
      const now = performance.now(), s = document.querySelector('[data-island-paused]')?.islandScene;
      if (!s) return;
      const n = s.stats.frames, have = { people: s.figures.size > 1 && [...s.figures.values()].every(Boolean), grown: Boolean(s.shown) && s.shown !== 'null' && s.shown === s.grown };
      if (n > 0) t.town ||= now;
      for (const k of ['people', 'grown']) { if (have[k] && !need[k]) need[k] = n + 1; if (need[k] && n >= need[k]) t[k] ||= now; }
      const at = `figures ${[...s.figures.values()].filter(Boolean).length}/${s.figures.size}, grown ${s.grown === 'null' ? '-' : 'asked'}${have.grown ? ' made' : ''}, frames ${n}`;
      if (at !== was) { was = at; t.log.push(`${Math.round(now - t.from)} ${at}`); }
    }, 20);
  });
  await own.click();
  await a.page.waitForFunction(() => window.__t.people > 0, null, { timeout: 120_000 });
  await a.page.waitForTimeout(25_000);
  const t = await a.page.evaluate(() => window.__t), since = (x) => (x ? Math.round(x - t.from) : null);
  if (process.env.ISLAND_LOG) console.log(t.log.slice(0, 60).join('\n'));
  return { town: since(t.town), people: since(t.people), grown: since(t.grown), longestFrame: Math.round(t.frame), mainAway: Math.round(await a.app.evaluate(() => globalThis.beat.worst)) };
}
/** Everything the line over the town says from here on. */
const listen = (page) => page.evaluate(() => {
  window.__said = [];
  setInterval(() => { for (const e of document.querySelectorAll('[role="status"]')) if (e.textContent && window.__said.at(-1) !== e.textContent) window.__said.push(e.textContent); }, 200);
});
const said = (page) => page.evaluate(() => window.__said);

let home = null;
try {
  // The first start makes the profile and the looks.
  let a = await launch(first);
  await grown(a.page);
  const ids = Object.keys((await a.page.evaluate(() => window.sei.town.growLook())).growth.homes);
  check('five houses begin', ids.length === 5);
  await shot(a.page, 'first-visit');
  home = await a.close({ keep: true });

  const life = path.join(OUT, 'life'), again = { ...first, again: home };
  execFileSync(path.join(HERE, 'node_modules/.bin/tsx'), [path.join(HERE, 'scripts/island-grow.ts'), life, '--ids', ids.join(',')], { stdio: 'inherit', env: { ...process.env, TZ: 'UTC' } });
  const day = (n) => fs.readFileSync(path.join(life, `day-${n}.json`), 'utf8');

  if (ONLY.includes('days')) for (const n of arg('days', '1,7,30,90').split(',').map(Number)) {
    put(home, day(n));
    a = await launch(again);
    await grown(a.page);
    await shot(a.page, `day-${String(n).padStart(2, '0')}-a`);
    await scene(a.page, (s) => { s.turn(-1); });
    await townReady(a.page);
    await shot(a.page, `day-${String(n).padStart(2, '0')}-b`);
    if (n === 90) {
      await scene(a.page, (s) => { s.turn(1); s.setTime('night'); });
      await a.page.waitForFunction(() => document.querySelector('[data-island-paused]').islandScene.stats.engine.night === 1, null, { timeout: 120_000 });
      await townReady(a.page);
      await shot(a.page, 'day-90-night');
    }
    await a.close({ keep: true });
  }

  if (ONLY.includes('news')) {
    const g = JSON.parse(day(90)), [one, two] = ids;
    put(home, JSON.stringify({ ...g, news: [{ kind: 'home', who: one, slot: 'roof_top', part: 'flag' }, { kind: 'home', who: two, slot: 'yard', part: 'barrel' }, { kind: 'land', land: 'meadow', stage: 3 }, { kind: 'grown', spot: 'home:0', plant: 'oak', stage: 1 }, { kind: 'basket', coins: 60, seeds: 1 }] }));
    a = await launch({ ...again, onPage: listen });
    await grown(a.page);
    const lines = await said(a.page);
    check('a long time away is one line', lines.length === 1 && lines[0].split('.').length <= 3, JSON.stringify(lines));
    check('what was said is put away', read(home).news.length === 0, `${read(home).news.length} left`);
    await a.close({ keep: true });
  }

  if (ONLY.includes('land')) {
    const g = JSON.parse(day(7));
    // One stage short of the next land, and the coins for it.
    put(home, JSON.stringify({ ...g, coins: 900, stage: 0, lands: 0, paid: 0, ground: {} }));
    a = await launch({ ...again, onPage: listen });
    await grown(a.page);
    await shot(a.page, 'land-0');
    check('no new land before it is paid', (await scene(a.page, (s) => s.e.lands.length)) === 0);
    const act = (x) => a.page.evaluate((y) => window.sei.town.growAct(y), x);
    for (let stage = 1; stage <= 3; stage++) {
      const before = (await a.page.evaluate(() => window.sei.town.growLook())).growth;
      const r = await act({ do: 'land', coins: before.coins });
      check(`land stage ${stage} is paid`, r.code === 'ok' && r.growth.coins < before.coins, `${before.coins} to ${r.growth.coins} coins, lands ${r.growth.lands}, stage ${r.growth.stage}`);
      // The town asks again when the player comes back to it after a minute.
      const was = await scene(a.page, (s) => s.shown);
      await a.page.evaluate(() => { const now = Date.now; Date.now = () => now() + 61_000; });
      await a.page.getByRole('button', { name: 'Playtime' }).first().click();
      await a.page.waitForSelector('[data-island-panel]');
      await a.page.waitForTimeout(1500);
      await a.page.keyboard.press('Escape');
      await a.page.waitForFunction((x) => { const s = document.querySelector('[data-island-paused]').islandScene; return s.shown !== x && s.shown === s.grown; }, was, { timeout: 120_000, polling: 300 });
      await townReady(a.page);
      const lands = await scene(a.page, (s) => s.e.lands.length);
      check(`stage ${stage} appears in the open town`, lands === 1, `${lands} pieces of land`);
      await shot(a.page, `land-${stage}`);
    }
    check('new land is said in the open town', (await said(a.page)).some((l) => /new land/.test(l)), JSON.stringify(await said(a.page)));
    const had = read(home), much = await act({ do: 'land', coins: 99_999 });
    check('no more is taken than is missing', much.code === 'ok' && had.coins - much.growth.coins < 100 && much.growth.stage === had.stage + 1, `${had.coins} to ${much.growth.coins} coins`);
    const kept = read(home);
    await a.close({ keep: true });
    a = await launch(again);
    await grown(a.page);
    const now = read(home);
    for (const k of ['lands', 'stage', 'paid', 'homes', 'you', 'owned', 'ground', 'gifts', 'quests', 'board', 'earned']) if (k in kept) check(`a restart keeps ${k}`, JSON.stringify(now[k]) === JSON.stringify(kept[k]));
    check('and the coins', now.coins >= kept.coins, `${kept.coins}, ${now.coins}`);
    const pieces = await scene(a.page, (s) => s.e.lands.length);
    check('and both pieces of land are drawn', pieces === 2, String(pieces));
    await shot(a.page, 'land-restart');
    await a.close({ keep: true });
  }

  if (ONLY.includes('file')) {
    put(home, day(30));
    a = await launch(again);
    await grown(a.page);
    // Many writes, and gone in the middle of them.
    await a.page.evaluate(() => { for (let i = 0; i < 40; i++) void window.sei.town.growAct({ do: 'paint', what: 'roof', colour: i % 2 ? '#4a7a8a' : '#c04848' }); });
    await a.page.waitForTimeout(60);
    await a.close({ keep: true, now: true });
    let g = null;
    try { g = read(home); } catch { /* checked below */ }
    check('killed while writing: the file is whole', g !== null && g.lands === JSON.parse(day(30)).lands, g ? `roof ${g.you.paint.roof}` : 'cannot be read');
    a = await launch(again);
    await grown(a.page);
    check('and the island opens as before', (await scene(a.page, (s) => s.e.lands.length)) > 3);
    await a.close({ keep: true });

    put(home, '{"v":1,"coins":');
    a = await launch({ ...again, onPage: listen });
    await townReady(a.page);
    // Nothing grew yet, so there is nothing to wait for in the picture.
    await a.page.waitForFunction(() => window.__said.length > 0, null, { timeout: 60_000 }).catch(() => {});
    check('a broken file is said, and the island begins anew', (await said(a.page)).some((l) => /old file was kept/.test(l)) && read(home).v === 1, JSON.stringify(await said(a.page)));
    check('the broken file was kept', fs.readdirSync(path.dirname(file(home))).some((f) => /growth.*(broken|corrupt|bad)/i.test(f)), fs.readdirSync(path.dirname(file(home))).join(' '));
    await a.close({ keep: true });

    const newer = JSON.stringify({ ...JSON.parse(day(30)), v: 99 });
    put(home, newer);
    a = await launch({ ...again, onPage: listen });
    await townReady(a.page);
    await a.page.waitForFunction(() => window.__said.some((l) => /newer/.test(l)), null, { timeout: 60_000 }).then(() => check('a newer file is said', true), () => check('a newer file is said', false));
    await a.page.waitForTimeout(1500);
    check('and is not touched', fs.readFileSync(file(home), 'utf8') === newer);
    await a.close({ keep: true });
  }
  if (ONLY.includes('time')) {
    // The same profile in another build (before the growth), if one is given.
    for (const repo of [arg('before', null), HERE].filter(Boolean)) {
      fs.rmSync(path.join(home, 'Sei Island/profiles/local/memory'), { recursive: true, force: true });
      put(home, day(30));
      a = await launch({ ...again, repo });
      await townReady(a.page);
      const say = async (what) => console.log(`time ${repo === HERE ? 'after ' : 'before'} ${what}: ${JSON.stringify(await opening(a))}`);
      await say('short chats');
      await say('short chats');
      if (arg('talk', 'yes') === 'no') { await a.close({ keep: true }); continue; }
      talk(home, ids);
      await say('5 x 20,000 new lines');
      await say('5 x 20,000 lines, nothing new');
      await a.close({ keep: true });
    }
  }
} catch (e) {
  check('the script came to its end', false, String(e).slice(0, 600));
} finally {
  for (const r of running) await r.close({ now: true });
  model.close();
}
check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
if (home) fs.rmSync(home, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
