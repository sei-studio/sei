/**
 * The built Electron app on a synthetic profile, for scripts/island-shots.mjs
 * and scripts/island-clip.mjs: a local stand-in for Ollama, launch and close,
 * and where things are in the drawn town. No key, no network, analytics off.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

export const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROFILE = 'Sei Island';
export const REPLY = 'I was just watching the clouds go by. Want to build something?';
export const SUI = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
export const LYRA = 'e4511df2-fd20-470b-9131-f8f9968e1c01';
export const MARV = '25770cd6-a50b-409d-a7e2-6cc2026dd673';
/** "Use my own API key" in the seven languages. */
const OWN_KEY = /my own API key|propia clave de API|própria chave de API|mia chiave API|自分のAPIキー|自己的 API|свой API-ключ/i;
/** Software drawing: the checks need WebGL on machines without a graphics card. */
export const SOFT_GL = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

/** A time zone in which it is `hour` o'clock now, so day and night do not depend on when the script runs. */
export function zoneFor(hour) {
  let off = hour - new Date().getUTCHours();
  if (off > 12) off -= 24;
  if (off < -12) off += 24;
  // POSIX signs are the other way round.
  return `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`;
}

/**
 * Answers /api/chat like Ollama and counts the turns. `model.reply` is the
 * line she says; `model.gate`, when set, is awaited first, so a script can
 * decide when the answer comes. `model.think({ line, tools, last, body })`, when
 * set, may answer instead: a line, or { say, call: { name, input } }. `line` is
 * the player's last message without what the app adds, `last` the last message
 * as it came. `model.seen` holds every request.
 */
export function startModel() {
  const model = { chats: 0, lastUser: '', reply: REPLY, gate: null, think: null, seen: [], port: 0, close: () => server.close() };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      const send = (o) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(o));
      };
      if (req.url === '/api/chat') {
        const p = JSON.parse(body);
        model.chats += 1;
        model.lastUser = JSON.stringify(p.messages?.filter((m) => m.role === 'user').at(-1)?.content ?? '');
        model.seen.push(p);
        await (model.gate ?? new Promise((r) => setTimeout(r, 1500)));
        const last = p.messages?.at(-1);
        const a = model.think?.({ line: String(p.messages?.filter((m) => m.role === 'user').at(-1)?.content ?? ''), tools: (p.tools ?? []).map((t) => t.function?.name), last, body: p }) ?? model.reply;
        const { say, call } = typeof a === 'string' ? { say: a, call: null } : a;
        send({ message: { role: 'assistant', content: say ?? '', ...(call ? { tool_calls: [{ function: { name: call.name, arguments: call.input } }] } : {}) }, done: true, done_reason: 'stop' });
      } else if (req.url === '/api/tags') send({ models: [{ name: 'stand-in' }] });
      else if (req.url === '/api/ps') send({ models: [] });
      else send({ capabilities: ['completion', 'tools', 'vision'] });
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => ((model.port = server.address().port), r(model))));
}

/** The config that sends chat to the stand-in. */
export const localModel = (model) => ({
  provider: 'ollama',
  provider_config: { ollama: { model: 'stand-in', base_url: `http://127.0.0.1:${model.port}` } },
});

/**
 * o: { config, party: ids of the companions on Home, extra: how many made-up
 * ones, faces: { id: png }, skins: { id: png }, cast: see below, blurbs: { id: text on the card in the chat }, memory: { id: MEMORY.md text } }
 */
function makeProfile(configHome, o) {
  const root = path.join(configHome, PROFILE);
  const chars = 3 + (o.cast?.length ?? o.extra ?? 0);
  execFileSync(path.join(HERE, 'node_modules/.bin/tsx'), [path.join(HERE, 'scripts/startup-bench/makeFixture.ts'), root, 'current', String(chars)], { stdio: 'ignore' });
  const profile = path.join(root, 'profiles/local');
  const file = path.join(profile, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...cfg, added_world_ids: o.party ?? [SUI, LYRA, MARV], realistic_typing: false, island_seen: { tour: 'done' }, ...o.config }));
  // Real people instead of the made-up ones, by a list of { name, source, expanded, description, portrait, skin }.
  const ids = JSON.parse(fs.readFileSync(path.join(profile, 'characters/index.json'), 'utf8')).order.filter((id) => ![SUI, LYRA, MARV].includes(id));
  const faces = { ...o.faces };
  const skins = { ...o.skins };
  for (const [n, c] of (o.cast ?? []).entries()) {
    const card = path.join(profile, 'characters', `${ids[n]}.json`);
    const was = JSON.parse(fs.readFileSync(card, 'utf8'));
    fs.writeFileSync(card, JSON.stringify({ ...was, name: c.name, persona: { ...was.persona, source: c.source, expanded: c.expanded }, metadata: { ...was.metadata, description: c.description } }));
    if (c.portrait) faces[ids[n]] = c.portrait;
    if (c.skin) skins[ids[n]] = c.skin;
  }
  for (const [id, png] of Object.entries(skins)) {
    const card = path.join(profile, 'characters', `${id}.json`);
    const was = JSON.parse(fs.readFileSync(card, 'utf8'));
    const file = fs.readFileSync(png);
    fs.mkdirSync(path.join(profile, 'skins'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'skins', `${id}.png`), file);
    fs.writeFileSync(card, JSON.stringify({ ...was, skin: { ...was.skin, source: 'upload', png_sha256: createHash('sha256').update(file).digest('hex') } }));
  }
  // A card older than its row in the public library is replaced by that row (picture and text) as soon as the
  // chat opens. One with a text given here counts as newer, so that the picture given with it stays.
  for (const [id, text] of Object.entries(o.blurbs ?? {})) {
    const card = path.join(profile, 'characters', `${id}.json`);
    const was = JSON.parse(fs.readFileSync(card, 'utf8'));
    fs.writeFileSync(card, JSON.stringify({ ...was, description: text, cloud_updated_at: '2099-01-01T00:00:00.000Z', metadata: { ...was.metadata, description: text } }));
  }
  // Real pictures and a short history instead of the bench's filler bytes.
  for (const f of fs.readdirSync(path.join(profile, 'portraits'))) fs.rmSync(path.join(profile, 'portraits', f));
  for (const [id, png] of Object.entries(faces)) fs.copyFileSync(png, path.join(profile, 'portraits', `${id}.png`));
  for (const id of fs.readdirSync(path.join(profile, 'memory'))) {
    const rows = [
      { id: 'seed-1', role: 'user', text: 'hey, what are you up to?', ts: Date.now() - 7200_000 },
      { id: 'seed-2', role: 'companion', text: o.said ?? 'Counting boats. Three so far, one of them might be a log.', ts: Date.now() - 7190_000 },
    ];
    fs.writeFileSync(path.join(profile, 'memory', id, 'chat.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    if (o.memory?.[id]) fs.writeFileSync(path.join(profile, 'memory', id, 'MEMORY.md'), o.memory[id]);
  }
  return file;
}

/** Every app started here, so a script that stops half way can put them away. */
export const running = new Set();

/**
 * o: makeProfile's options plus { args, size: [w, h], hour, repo, onPageError }, or { again: what close({ keep: true }) gave back } for the
 * same profile once more.
 */
export async function launch(o = {}) {
  const configHome = o.again ?? fs.mkdtempSync(path.join(tmpdir(), 'sei-island-'));
  const configFile = o.again ? path.join(configHome, PROFILE, 'profiles/local/config.json') : makeProfile(configHome, o);
  const app = await electron.launch({
    executablePath: path.join(HERE, 'node_modules/electron/dist/electron'),
    args: ['--no-sandbox', ...(o.args ?? []), o.repo ?? HERE],
    env: {
      ...process.env,
      POSTHOG_KEY: '',
      POSTHOG_HOST: '',
      XDG_CONFIG_HOME: configHome,
      SEI_DEV_USERDATA: PROFILE,
      ...(o.hour === undefined ? {} : { TZ: zoneFor(o.hour) }),
    },
    timeout: 60_000,
  });
  const main = (fn, arg) => app.evaluate(fn, arg);
  const a = {
    app,
    page: null,
    configFile,
    /** Calls a method of the app window. */
    window: (method, ...args) =>
      main(({ BrowserWindow }, [m, x]) => {
        for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('renderer/index.html')) w[m](...x);
      }, [method, args]),
    /** What the main process would push to the page. */
    push: (channel, payload) =>
      main(({ BrowserWindow }, [c, p]) => {
        for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('renderer/index.html')) w.webContents.send(c, p);
      }, [channel, payload]),
    /** `now`: ended from outside, without a goodbye. */
    async close({ keep = false, now = false } = {}) {
      running.delete(a);
      if (now) app.process().kill('SIGKILL');
      await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))]).catch(() => {});
      try { process.kill(app.process().pid, 'SIGKILL'); } catch { /* gone */ }
      if (keep) return configHome;
      fs.rmSync(configHome, { recursive: true, force: true });
    },
  };
  running.add(a);
  for (let i = 0; i < 300 && !a.page; i++) {
    a.page = app.windows().find((w) => /renderer\/index\.html$/.test(w.url().split('?')[0])) ?? null;
    if (!a.page) await new Promise((r) => setTimeout(r, 200));
  }
  if (!a.page) throw new Error('no app window');
  const { page } = a;
  page.setDefaultTimeout(90_000); // a busy machine without a graphics card is slow
  if (process.env.ISLAND_LOG) page.on('console', (m) => console.log(`  [${m.type()}] ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => o.onPageError?.(String(e).slice(0, 200)));
  await a.window('setContentSize', ...(o.size ?? [1440, 900]));
  await o.onPage?.(page); // before the town is there
  // A signed-out profile that is set up starts at the sign-in card; its
  // own-key line goes straight home.
  await page.getByRole('button', { name: OWN_KEY }).click({ timeout: 90_000 });
  await page.waitForSelector('main', { timeout: 60_000 });
  // The note about the missing Linux key store: nothing to do with the island.
  const note = page.getByRole('alert').filter({ has: page.getByRole('button') }).first();
  if (await note.waitFor({ timeout: 30_000 }).then(() => true, () => false)) {
    await note.getByRole('button').click();
    await note.waitFor({ state: 'detached' }).catch(() => {});
  }
  await page.waitForTimeout(2500);
  return a;
}

// ---- the drawn town. Town.tsx hangs the live scene on its element.

const STAGE = '[data-island-paused]';

/** Waits until the town has drawn, stands still, and shows its people. */
export async function townReady(page) {
  await page.waitForSelector(`${STAGE} canvas[data-seen]`, { timeout: 90_000 });
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-island-paused]').islandScene;
    if (!s) return false;
    const e = s.stats.engine;
    // A notice above the town that goes away moves everything: the size has to be the same for a while.
    const size = `${innerWidth} ${e.cw} ${e.ch}`;
    if (window.__townSize?.size !== size) window.__townSize = { size, since: performance.now() };
    if (performance.now() - window.__townSize.since < 1500) return false;
    return e.cw > 2 && !e.dirty && !s.glide && (!e.fadeSet() || e.ghost === 1) && [...s.figures.values()].every(Boolean) && Math.abs(e.yaw - s.target) < 0.01;
  }, null, { timeout: 90_000 }).catch(async (err) => {
    console.log('  the town never stood still:', await page.evaluate(() => {
      const s = document.querySelector('[data-island-paused]')?.islandScene, e = s?.stats.engine;
      return s ? { size: `${e.cw}x${e.ch}`, dirty: !!e.dirty, glide: !!s.glide, fades: !!e.fadeSet(), ghost: e.ghost, noFigure: [...s.figures].filter(([, f]) => !f).map(([k]) => k), turn: e.yaw - s.target, frames: s.stats.frames } : 'no scene';
    }).catch(() => 'no answer'));
    throw err;
  });
}

/** Pictures drawn so far. */
export const frames = (page) => page.evaluate((q) => document.querySelector(q).islandScene.stats.frames, STAGE);

/** Side the island shows, 0 to 7. */
export const side = (page) =>
  page.evaluate((q) => ((Math.round(document.querySelector(q).islandScene.stats.engine.yaw / 45) % 8) + 8) % 8, STAGE);

/**
 * For each building in sight the middle one of its visible pixels, read from
 * the picture itself, in page pixels. What a box, a button or a figure covers
 * is left out. A see-through one counts where nothing else is in front.
 */
export const buildingSpots = (page) =>
  page.evaluate((q) => {
    const host = document.querySelector(q);
    const canvas = host.querySelector('canvas');
    const e = host.islandScene.stats.engine;
    const r = canvas.getBoundingClientRect();
    const d = canvas.width / r.width;
    const look = e.look(...e.pixel(canvas.width / 2, canvas.height / 2), 4000);
    const whole = e.fading ? e.look(...e.pixel(canvas.width / 2, canvas.height / 2), 4000, true) : () => null;
    const folk = e.drawn();
    const seen = new Map();
    const pale = new Map(); // see-through, and still a click on it
    for (let y = 4; y < r.height; y += 4)
      for (let x = 4; x < r.width; x += 4) {
        const [px, py] = e.pixel(x * d, y * d);
        const of = (l) => e.items[(l(px, py)?.id ?? 255) - 1]?.building;
        const b = of(look) ?? of(whole);
        if (!b || folk.some((f) => px >= f.x - 3 && px <= f.x + f.w + 3 && py >= f.y - 3 && py <= f.y + f.h + 3)) continue;
        if (document.elementFromPoint(r.x + x, r.y + y) !== canvas) continue;
        const into = of(look) ? seen : pale;
        if (!into.has(b)) into.set(b, []);
        into.get(b).push([r.x + x, r.y + y]);
      }
    // Not one on the edge: a click is rounded to a pixel, and the next one may be the ground.
    const inner = (l) => {
      const all = new Set(l.map(String));
      const i = l.filter(([x, y]) => [[x - 4, y], [x + 4, y], [x, y - 4], [x, y + 4]].every((q) => all.has(String(q))));
      return i.length ? i : l;
    };
    return Object.fromEntries([...pale, ...seen].map(([b, l]) => [b, inner(l)]).map(([b, l]) => [b, l[l.length >> 1]]));
  }, STAGE);

/** The middle of a figure, in page pixels. */
export const personSpot = (page, id) =>
  page.evaluate(([q, who]) => {
    const host = document.querySelector(q);
    const r = host.getBoundingClientRect();
    const a = host.islandScene.screenPos(who, 'over');
    const b = host.islandScene.screenPos(who, 'foot');
    return a && b ? [r.x + (a.x + b.x) / 2, r.y + (a.y + b.y) / 2] : null;
  }, [STAGE, id]);

/** Page pixels of a spot on the ground (tiles); it has to be in sight. */
export const groundSpot = (page, x, y) =>
  page.evaluate(([q, gx, gy]) => {
    const host = document.querySelector(q);
    const s = host.islandScene;
    const c = host.querySelector('canvas');
    const r = c.getBoundingClientRect();
    const z = s.crowd.map.heightAt(gx, gy);
    const [px, py] = s.stats.engine.screen([gx, gy, z]);
    const [ix, iy] = s.stats.engine.pixel(px, py);
    if (s.stats.engine.look(ix, iy, 2)(ix, iy)?.id !== 0) throw new Error(`something stands in front of ${gx}, ${gy}`);
    const d = c.width / r.width;
    return [r.x + px / d, r.y + py / d];
  }, [STAGE, x, y]);

export const personAt = (page, id) =>
  page.evaluate(([q, who]) => {
    const w = document.querySelector(q).islandScene.crowd.all.get(who);
    return w && { x: w.x, y: w.y, pose: w.pose, building: w.goal.building ?? null, figure: w.person.figure };
  }, [STAGE, id]);
