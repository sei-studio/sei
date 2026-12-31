/**
 * The scene in a headless browser with software drawing. Usage: node browser.mjs <mode> [out folder] [args]
 *   shots     all eight sides by day, two by night, with people
 *   compare   same pixels as the approved page? needs its folder: ISLAND_SOURCE=/path/to/page
 *   walk      a walk behind a building as single pictures
 *   clicks    a real mouse on every building, from every side
 *   seen      how much of each new thing is seen from the two sides of the town (T845): node browser.mjs seen <out folder> [places.json]
 *   grow      what grew (T845): node browser.mjs grow <out folder> <view.json,...> [sides, 0,2] [n for night too]
 *   idle      one round of the idle camera as pictures, by a clock of its own (T845): node browser.mjs idle <out folder> [seconds a move, 5]
 *             [pictures a second, 10] [seed] [full | people=3 | view=flat | turn=2: every second picture of the turn | growth.json ...]; and is the view the same after it?
 *   smooth    how even the idle camera moves (T845): node browser.mjs smooth - [seconds a move, 30] [seed] [size=1440x900x1] [hz=60] [view=flat] [full: everybody does something, so it can ask them for a walk] [rows=file.json].
 *             Every screen refresh of a round by a clock of its own, nothing drawn; prints for each move how much the speed on
 *             the screen changes from one refresh to the next. 0 is perfectly even, 1 a hop of one screen pixel.
 *   life      focus, pause, lost graphics, open and close 20 times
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
  p.on('console', (m) => { if (!/GPU stall/.test(m.text()) && (m.type() === 'error' || m.type() === 'warning')) console.log('console', m.type(), m.text().slice(0, 600)); });
  p.on('pageerror', (e) => { console.log('PAGE ERROR', e.message.slice(0, 600)); process.exitCode = 1; });
  await p.goto(url + query);
  await p.waitForFunction(ready, null, { timeout: 240000 });
  return p;
};
const say = (name, ok, more = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, more); if (!ok) process.exitCode = 1; };
/** The canvas itself, drawn and read in one go: far quicker than a page screenshot when there is no graphics card. */
const png = async (p, name, box) => {
  const url = await p.evaluate((box) => {
    window.__island.stats.engine.draw();
    const c = document.querySelector('canvas');
    if (!box) return c.toDataURL();
    const t = document.createElement('canvas');
    t.width = box.width; t.height = box.height; t.getContext('2d').drawImage(c, -box.x, -box.y);
    return t.toDataURL();
  }, box);
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  console.log('wrote', name);
};

const modes = {
  /** any expression in the page: node browser.mjs ask - '<query>' '<code>' */
  async ask() { const p = await open(args[0]); console.log(JSON.stringify(await p.evaluate(args[1]))); },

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

  async grow() {
    const p = await open('?bare&still');
    for (const f of args[0].split(',')) {
      const g = JSON.parse(fs.readFileSync(f, 'utf8')), t = await p.evaluate(async (g) => { const a = performance.now(); await window.__island.scene.setGrowth(g); return Math.round(performance.now() - a); }, g);
      console.log(path.basename(f), t, 'ms');
      for (const night of args[2] ? [0, 1] : [0]) for (const v of (args[1] ?? '0,2').split(',').map(Number)) {
        await p.evaluate(async ([v, n]) => { const { scene, stats, pose } = window.__island; scene.setPaused(false); scene.setTime(n ? 'night' : 'day'); while (stats.engine.night !== n) await new Promise((r) => setTimeout(r, 100)); scene.setPaused(true); pose(v * 45, 3.2, 1); }, [v, night]);
        await png(p, `${path.basename(f, '.json')}-${night ? 'night-' : ''}${v}`);
      }
    }
  },

  async idle() {
    const [seconds = '5', rate = '10', seed = '1', ...more] = args, has = (n) => more.find((m) => m.startsWith(n)), grown = more.find((m) => m.endsWith('.json'));
    const p = await open(`?bare${has('night') ? '&night' : ''}`, ...(has('size=')?.slice(5).split('x').map(Number) ?? []));
    await p.evaluate(async ([full, people, flat, g]) => {
      const { scene, stats } = window.__island, crowd = stats.crowd;
      while (![...scene.figures.values()].every(Boolean)) await new Promise((r) => setTimeout(r, 100));
      if (people) scene.setPeople([...crowd.all.values()].map((w) => w.person).slice(0, people + 1));
      if (full) {
        await window.__acts.speed();
        // Two of them have nothing to do, so that they can be sent around.
        const all = [...crowd.all.values()].map((w) => w.person), free = all.filter((p) => !p.isPlayer && !p.own?.group).slice(-2);
        scene.setPeople(all.map((p) => (free.includes(p) ? { ...p, own: undefined } : p)));
      }
      if (g) await scene.setGrowth(g);
      if (flat) scene.setView('flat');
      await new Promise((r) => setTimeout(r, 4000));
      while (scene.turning || stats.engine.dirty) await new Promise((r) => setTimeout(r, 200));
      // From here on nothing runs by itself: each picture is asked for.
      window.requestAnimationFrame = () => 1;
      await new Promise((r) => setTimeout(r, 300));
      const from = crowd.clock(), canvas = document.querySelector('canvas');
      let now = scene.last;
      // One for all pictures: a new one each time fills the memory before it is cleared away.
      const c = document.createElement('canvas'), q = c.getContext('2d', { willReadFrequently: true });
      c.width = canvas.width; c.height = canvas.height;
      crowd.clock = () => from + now - window.__film.from;
      window.__film = {
        from: now, turned: 0,
        step(ms, jpg = true, held = 1) {
          // In the turn all of the town is drawn each time, which takes this machine long.
          const old = scene.idle?.pose?.turning && ++window.__film.turned % held;
          // A picture of the page's own may still have come in between, with a later time.
          scene.last = now;
          now += ms;
          scene.lastDraw = old ? now : 0;
          const a = performance.now();
          scene.frame(now);
          canvas.getContext('webgl2').finish();
          const took = performance.now() - a;
          q.globalAlpha = 1;
          if (!old) q.drawImage(canvas, 0, 0);
          for (const x of document.getAnimations()) {
            x.pause();
            if (x.currentTime + ms >= x.effect.getTiming().duration) x.finish();
            else { x.currentTime += ms; q.globalAlpha = Number(getComputedStyle(x.effect.target).opacity); q.drawImage(x.effect.target, 0, 0); }
          }
          return { url: jpg ? c.toDataURL('image/jpeg', 0.93) : c.toDataURL(), took, pose: scene.idle?.pose ?? null };
        },
      };
    }, [!!has('full'), Number(has('people=')?.slice(7) ?? 0), has('view=') === 'view=flat', grown ? JSON.parse(fs.readFileSync(grown, 'utf8')) : null]);
    const before = await p.evaluate(() => window.__film.step(0, false).url), dt = 1000 / Number(rate), log = [];
    await p.evaluate(([seconds, seed]) => window.__island.scene.setIdle({ seconds, seed }), [Number(seconds), Number(seed)]);
    for (let n = 0, begun = 0, was = ''; n < 3000; n++) {
      const r = await p.evaluate(([dt, walk, held]) => {
        const { scene, stats } = window.__island, c = stats.crowd, all = [...c.all.values()].filter((w) => !w.person.isPlayer && !w.own && w.pose !== 'sit');
        // Somebody is always on their way, or there would be nobody to follow.
        if (walk && all.length && !all.some((w) => w.going)) { const w = all[walk % all.length], to = ['portal', 'jetty', 'guild', 'house1', 'house3', 'terminal', 'house4']; void scene.walk(w.person.id, to[walk % to.length]); }
        return window.__film.step(dt, true, held);
      }, [dt, has('still') ? 0 : 1 + Math.floor(n / 40), Number(has('turn=')?.slice(5) ?? 1)]);
      if (process.env.ISLAND_LOG && n % 5 === 0) console.log(n, JSON.stringify(r.pose), Math.round(r.took));
      if (r.pose.move === 'wide' && was !== 'wide' && begun++) break;
      if (r.pose.move !== was) log.push(`${(n / rate).toFixed(1)} s ${r.pose.move} size ${r.pose.k} side ${r.pose.yaw.toFixed(0)}`);
      was = r.pose.move;
      fs.writeFileSync(path.join(OUT, `f${String(n).padStart(4, '0')}.jpg`), Buffer.from(r.url.split(',')[1], 'base64'));
    }
    console.log(log.join('\n'));
    // Back: what the player sees when the last picture has faded, against what they had. People walk and water runs, so those stand still here.
    await p.evaluate(() => { const { stats } = window.__island; stats.crowd.set([]); window.__island.scene.setIdle(null); });
    const same = await p.evaluate(() => { const e = window.__island.stats.engine; return [e.yaw, e.k, ...e.pan, document.querySelectorAll('canvas').length]; });
    console.log('back at', same.join(' '), 'first picture', before.length);
  },

  async smooth() {
    const [seconds = '30', seed = '1', ...more] = args, has = (n, d) => more.find((m) => m.startsWith(`${n}=`))?.slice(n.length + 1) ?? d;
    const [w, h, dpr = 1] = has('size', '1440x900x1').split('x').map(Number), hz = Number(has('hz', '60')), p = await open('?bare', w, h, dpr);
    const { rows, turnedIn, turnDraws } = await p.evaluate(async ([seconds, seed, hz, flat, full]) => {
      const { scene, stats } = window.__island, crowd = stats.crowd, e = stats.engine;
      if (full) await window.__acts.speed();
      let a = seed; Math.random = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
      while (![...scene.figures.values()].every(Boolean)) await new Promise((r) => setTimeout(r, 100));
      if (flat) scene.setView('flat');
      await new Promise((r) => setTimeout(r, 3000));
      while (scene.turning || e.dirty) await new Promise((r) => setTimeout(r, 200));
      window.requestAnimationFrame = () => 1;
      await new Promise((r) => setTimeout(r, 300));
      // What a picture would show, instead of the picture. `look` still needs a real one of the town at rest.
      let seen = null, draws = 0;
      const RIM = [1, 12, 1.5];
      e.draw = () => {
        draws++;
        if (e.dirty) { if (scene.idle?.pose?.turning) e.dirty = false; else e.drawStill(); }
        const o = e.offset(), k = e.k, at = (q) => { const s = e.screen(q); return [(s[0] + o[2]) / k + o[0], (s[1] + o[3]) / k + o[1]]; };
        const on = (q) => [(q[0] - o[0]) * k - o[2], (q[1] - o[1]) * k - o[3]], grid = (q) => q.map(Math.round);
        const folk = {};
        for (const m of e.actors) folk[m.id] = on(e.foot ? e.foot(m) : grid(at(m.at)));
        seen = { n: draws, yaw: e.yaw, ground: [-(o[0] * k + o[2]), -(o[1] * k + o[3])], rim: on(grid(at(RIM))), folk };
      };
      const rows = [], dt = 1000 / hz, ids = [...crowd.all.values()].filter((q) => !q.person.isPlayer).map((q) => q.person.id), to = ['portal', 'jetty', 'guild', 'house1', 'house3', 'terminal', 'house4'];
      let now = scene.last, begun = 0, cut = 0, was = '', n = 0, turnedIn = 0, turnDraws = 0;
      const zero = now, from = crowd.clock();
      crowd.clock = () => from + now - zero;
      scene.setIdle({ seconds, seed });
      for (; n < 400 * hz; n++) {
        if (!full && n % (12 * hz) === 0 && ![...crowd.all.values()].some((q) => q.going)) void scene.walk(ids[(n / hz / 12) % ids.length], to[(n / hz / 12) % to.length]);
        scene.last = now; now += dt;
        const had = draws;
        scene.frame(now);
        for (const x of document.getAnimations()) x.finish();
        const q = scene.idle.pose;
        if (q.turning) { turnedIn += dt / 1000; turnDraws += draws - had; }
        if (q.move === 'wide' && was !== 'wide' && begun++) break;
        was = q.move;
        // Until the first picture of a new size is there the old one stands: that is a fade, no hop.
        if (q.soft) cut = draws;
        if (seen) rows.push({ move: q.move, zooms: q.wide > 0 && q.wide < 1, k: q.k, soft: seen.n <= cut, ...seen, who: scene.idle.round.shot?.who?.[0] ?? null });
      }
      return { rows, turnedIn, turnDraws };
    }, [Number(seconds), Number(seed), hz, has('view') === 'flat', more.includes('full')]);
    if (has('rows')) fs.writeFileSync(has('rows'), JSON.stringify(rows));
    /** Largest and usual change of speed between two refreshes, in what a and b are measured in. */
    const jumps = (get, of) => {
      let most = 0, sum = 0, n = 0, still = 0, fast = 0;
      for (let i = 2; i < rows.length; i++) {
        const q = [rows[i - 2], rows[i - 1], rows[i]];
        if (!q.every((r) => of(r)) || q.some((r) => r.move !== q[0].move) || q.some((r) => r.soft)) continue;
        const [a, b, c] = q.map(get);
        if (!a || !b || !c) continue;
        const v = Math.hypot(...c.map((x, j) => x - b[j])), d = Math.hypot(...c.map((x, j) => x - 2 * b[j] + a[j]));
        most = Math.max(most, d); sum += d * d; n++; fast = Math.max(fast, v); if (v < 1e-9) still++;
      }
      return n ? `largest ${most.toFixed(3)}  usual ${Math.sqrt(sum / n).toFixed(3)}  fastest ${fast.toFixed(2)} a refresh, stood still in ${Math.round((still / n) * 100)}% of ${n}` : 'never seen';
    };
    console.log(`${w}x${h} dpr ${dpr}, ${hz} Hz, seed ${seed}, ${rows.length} refreshes; change of speed from one refresh to the next, in screen pixels`);
    for (const m of ['wide', 'walk', 'near', 'way', 'small', 'turn']) console.log(`${m.padEnd(6)} ground        ${jumps((r) => r.ground, (r) => r.move === m && !r.zooms)}`);
    console.log(`walk   who is followed ${jumps((r) => r.folk[r.who], (r) => r.move === 'walk' && !r.zooms)}`);
    console.log(`zoom   who is followed ${jumps((r) => r.folk[r.who], (r) => r.zooms)}`);
    console.log(`zoom   a rock in front ${jumps((r) => r.rim, (r) => r.zooms)}`);
    console.log(`zoom   size, percent   ${jumps((r) => [Math.log(r.k) * 100], (r) => r.zooms)}`);
    console.log(`turn   angle, degrees  ${jumps((r) => [r.yaw], (r) => r.move === 'turn')}`);
    console.log(`turn   a rock in front ${jumps((r) => r.rim, (r) => r.move === 'turn')}`);
    console.log(`turn   ${turnedIn.toFixed(1)} s, ${turnDraws} pictures`);
  },

  /** How much of each new thing is seen from the two sides the town has, with something small on every place there is; or, with a file of [x, y, z], how much of a barrel would be seen there. */
  async seen() {
    const p = await open('?bare&still'), places = args[0] ? JSON.parse(fs.readFileSync(args[0], 'utf8')) : null;
    const left = await p.evaluate(async (places) => {
      const { scene, pose } = window.__island, e = scene.e, part = { part: 'barrel' }, ground = {}, houses = {};
      for (let i = 0; i < 10; i++) for (const l of ['home', 'meadow', 'firs', 'shore', 'ruins', 'cave', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `islet ${n}`)]) ground[`${l}:${i}`] = part;
      for (const h of ['house1', 'house2', 'house3', 'house4', 'house5']) houses[h] = { slots: {}, paint: {}, yard: Array(6).fill(part) };
      const set = e.setThings.bind(e);
      let list = [];
      e.setThings = (l) => { list = l; set(l); };
      await scene.setGrowth({ houses, ground, lands: 13, stage: 0 });
      const own = list.filter((t) => typeof t.shape === 'string'), barrel = list.find((t) => typeof t.shape !== 'string').shape, out = [];
      const lots = places ? Array.from({ length: Math.ceil(places.length / 60) }, (_, i) => places.filter((_, k) => k % Math.ceil(places.length / 60) === i).map((at) => ({ shape: barrel, at }))) : [list];
      for (const lot of lots) {
        set(places ? [...lot, ...own] : lot);
        e.things.slice(0, lot.length).forEach((o, i) => { const f = o.onBeforeRender; o.onBeforeRender = () => { f(); e.pm.uniforms.uId.value = 60 + i; }; });
        const some = lot.map((t) => ({ name: typeof t.shape === 'string' ? t.shape : 'barrel', at: t.at, n: [] }));
        for (const v of [0, 7]) {
          e.dirty = true;
          pose(v * 45, 3.2, 1);
          const look = e.look(e.W >> 1, e.H >> 1, Math.max(e.W, e.H)), n = some.map(() => 0);
          for (let y = 0; y < e.H; y++) for (let x = 0; x < e.W; x++) { const h = look(x, y); if (h && h.id >= 60 && h.id < 60 + n.length) n[h.id - 60]++; }
          some.forEach((o, i) => o.n.push(n[i]));
        }
        out.push(...some);
      }
      return out;
    }, places);
    fs.writeFileSync(path.join(OUT, `seen-${places ? 'places' : 'own'}.json`), JSON.stringify(left));
    for (const t of left.sort((a, b) => Math.max(...a.n) - Math.max(...b.n))) console.log(t.name, t.at.map((v) => v.toFixed(2)).join(' '), 'pixels', t.n.join(' / '));
    for (const v of places ? [] : [0, 7]) { await p.evaluate((v) => window.__island.pose(v * 45, 3.2, 1), v); await png(p, `seen-${v}`); }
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
      await png(p, `walk-${String(i).padStart(2, '0')}`, { x: Math.max(0, Math.min(1140, c[0] - 150)), y: Math.max(0, Math.min(660, c[1] - 140)), width: 300, height: 240 });
    }
    console.log('wrote walk');
  },

  async clicks() {
    const p = await open('?bare&still'); // no water frames in between: software drawing would take minutes
    // clicks with a real mouse, on every side
    await p.evaluate(() => { window.__hits = []; window.__island.scene.on('hit', (h) => window.__hits.push(h)); });
    const click = async (x, y) => { await p.evaluate(() => { window.__hits.length = 0; }); await p.mouse.click(x, y); await p.waitForTimeout(60); return p.evaluate(() => window.__hits[0] ?? null); };
    const rest = (v) => p.waitForFunction((v) => { const e = window.__island.stats.engine; return e.yaw === v * 45 && !e.dirty && (!e.fadeSet() || e.ghost === 1); }, v, { timeout: 60000 });
    for (let v = 0; v < 8; v++) {
      await rest(v);
      const spots = await p.evaluate(() => {
        // the middle pixel of what is in sight of every building, read from the picture itself
        const { stats } = window.__island, e = stats.engine, items = e.items, out = {}, seen = new Map(), look = e.look(...e.pixel(innerWidth / 2, innerHeight / 2), 900);
        for (let y = 4; y < innerHeight; y += 4) for (let x = 4; x < innerWidth; x += 4) { const [px, py] = e.pixel(x, y), id = look(px, py)?.id ?? 255, b = items[id - 1]?.building; if (b) seen.set(b, [...(seen.get(b) ?? []), [x, y]]); }
        for (const [b, l] of seen) out[b] = l[l.length >> 1];
        return out;
      });
      const wrong = [];
      for (const [b, [x, y]] of Object.entries(spots)) { const h = await click(x, y); if (h?.kind !== 'person' && h?.id !== b) wrong.push(`${b} gave ${JSON.stringify(h)}`); }
      say(`side ${v}: a click on each of ${Object.keys(spots).length} buildings in sight`, !wrong.length, wrong.join('; '));
      const sky = await click(20, 20); say(`side ${v}: the sky is nothing`, sky === null, JSON.stringify(sky));
      await p.evaluate(() => window.__island.scene.turn(1));
    }
  },

  async life() {
    const p = await open('?bare'), cdp = await p.context().newCDPSession(p);
    await cdp.send('Performance.enable');
    const count = async () => { await cdp.send('HeapProfiler.collectGarbage'); const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((q) => [q.name, q.value])); return { listeners: m.JSEventListeners, nodes: m.Nodes, heap: Math.round(m.JSHeapUsedSize / 1e6) }; };
    await p.evaluate(() => window.__island.scene.focus('portal', { shiftX: -0.2 * innerWidth }));
    await p.waitForTimeout(2500);
    const q = await p.evaluate(() => { const { stats } = window.__island, e = stats.engine, i = e.items.find((t) => t.building === 'portal'); return e.screen([...i.mid, (i.at[2] + i.top) / 2]); });
    say('focus puts the portal into the middle of the left 60%', Math.abs(q[0] - 432) < 3 && q[1] > 200 && q[1] < 700, q.map(Math.round).join());
    await png(p, 'focus');
    await p.evaluate(() => window.__island.scene.focus(null));
    await p.waitForTimeout(1500);
    // paused means no frames
    const still = await p.evaluate(async () => { const { scene, stats } = window.__island; scene.setPaused(true); void scene.walk('me', 'portal'); scene.turn(1); scene.setTime('night'); const n = stats.frames; await new Promise((r) => setTimeout(r, 1500)); const m = stats.frames; scene.setPaused(false); await new Promise((r) => setTimeout(r, 1500)); return [m - n, stats.frames - m]; });
    say('no frames while paused, frames again after', still[0] === 0 && still[1] > 0, still.join());
    // lost graphics
    const back = await p.evaluate(async () => {
      const { stats } = window.__island, gl = document.querySelector('canvas').getContext('webgl2'), x = gl.getExtension('WEBGL_lose_context'), n = stats.frames;
      x.loseContext(); await new Promise((r) => setTimeout(r, 300)); const m = stats.frames; x.restoreContext(); await new Promise((r) => setTimeout(r, 4000)); return [n, m, stats.frames, gl.isContextLost(), gl.getError()];
    });
    say('draws again after the graphics were lost', back[2] > back[1] && !back[3] && back[4] === 0, back.join());
    await png(p, 'after-lost');
    await p.evaluate(() => window.__island.scene.dispose());
    const cycle = (same) => p.evaluate(async (same) => {
      const { openScene } = window.__island, mine = document.createElement('canvas'); mine.style.cssText = 'width:400px;height:300px';
      for (let i = 0; i < 20; i++) {
        const c = same ? mine : mine.cloneNode(); document.body.append(c);
        const { scene, stats } = await openScene(c);
        scene.setPeople([{ id: 'a', name: 'a', figure: 'sui' }]); void scene.walk('a', 'portal'); if (i % 5 === 0) scene.setTime('night');
        await new Promise((r) => setTimeout(r, 30)); while (!stats.frames) await new Promise((r) => setTimeout(r, 20));
        scene.dispose(); scene.dispose(); c.remove();
        if (stats.engine.memory.textures || stats.engine.memory.geometries) return stats.engine.memory;
      }
      return null;
    }, same);
    await cycle(false);
    const a = await count(), left = await cycle(false), b = await count(), again = await cycle(true), c = await count();
    say('20 times on new canvases: nothing left on the card', left === null, JSON.stringify(left));
    say('20 times on one canvas: nothing left on the card', again === null, JSON.stringify(again));
    say('no listeners or memory pile up', b.listeners <= a.listeners + 2 && c.listeners <= b.listeners + 4 && c.heap < a.heap + 15, JSON.stringify([a, b, c]));
    const twice = await p.evaluate(async () => {
      const { openScene } = window.__island, c = document.createElement('canvas'); c.style.cssText = 'width:400px;height:300px'; document.body.append(c);
      const first = openScene(c).then((q) => q.scene.dispose()), { scene, stats } = await openScene(c); // as React does while developing
      await first; await new Promise((r) => setTimeout(r, 1500)); const n = stats.frames, lost = c.getContext('webgl2').isContextLost(); scene.dispose(); c.remove(); return [n, lost];
    });
    say('opened twice at once on one canvas, first one closed: second one draws', twice[0] > 0 && !twice[1], twice.join());
    const no = await p.evaluate(async () => { const c = document.createElement('canvas'); c.getContext = () => null; try { await window.__island.openScene(c); return null; } catch (e) { return e.message; } });
    say('says so without WebGL', !!no, no);
  },

  async cost() {
    const [w = 1440, h = 900, d = 1] = args.map(Number), t = Date.now(), p = await open('?bare', w, h, d), cdp = await p.context().newCDPSession(p);
    console.log(`SOFTWARE DRAWING (no graphics card), ${w}x${h} at ${d}`, `ready after ${Date.now() - t} ms`);
    await p.waitForTimeout(3000);
    const r = await p.evaluate(async () => {
      const { scene, stats } = window.__island, e = stats.engine, gl = document.querySelector('canvas').getContext('webgl2'), done = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      scene.setPaused(true);
      const time = (n, f) => { const l = []; for (let i = 0; i < n; i++) { const a = performance.now(); f(i); e.draw(); done(); l.push(performance.now() - a); } l.sort((a, b) => a - b); return `${l[n >> 1].toFixed(0)} ms (slowest ${l[n - 1].toFixed(0)})`; };
      const out = { 'water or walking': time(15, (i) => { e.time = i / 8; }), 'turning, fine': time(8, (i) => { e.yaw = i * 7; e.dirty = true; }) };
      e.fine = 1; out['turning, quick'] = time(8, (i) => { e.yaw = i * 7; e.dirty = true; }); e.fine = 2; e.dirty = true;
      e.night = 1; out.night = time(10, (i) => { e.time = i / 8; }); e.night = 0;
      const n = stats.frames; scene.setPaused(false); await new Promise((r) => setTimeout(r, 500)); const m = stats.frames, a = performance.now(); await new Promise((r) => setTimeout(r, 4000)); out['pictures a second at rest'] = ((stats.frames - m) / (performance.now() - a) * 1000).toFixed(1); void n;
      out.onCard = e.memory; out.buffer = `${e.W}x${e.H}`;
      return out;
    });
    console.log(r);
    await cdp.send('Performance.enable'); await cdp.send('HeapProfiler.collectGarbage');
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((q) => [q.name, q.value]));
    console.log('script memory MB', Math.round(m.JSHeapUsedSize / 1e6));
  },
};
try { await modes[mode](); } finally { await browser.close(); for (const s of servers) s.close(); }
