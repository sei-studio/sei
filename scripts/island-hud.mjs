/**
 * The parts on the bare town (T904: card, letters, call box, labels, hearts, tour, somebody new) in the built app, headless:
 * checks plus pictures. The account is a stand-in in the main process; no key, no network, analytics off.
 *
 *   VITE_SEI_ISLAND=1 npm run build
 *   xvfb-run -a -s '-screen 0 2000x1200x24' node scripts/island-hud.mjs --out <folder> [--faces <folder>]
 *     [--only corners,card,letters,call,hearts,tour,fresh,workshop,backseat,words] [--langs ru,ja] [--sizes 1000x600,1440x900]
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildingSpots, HERE, launch, localModel, LYRA, MARV, running, SOFT_GL, startModel, SUI, townReady } from './island-app.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const OUT = path.resolve(arg('out', 'island-hud'));
const ONLY = arg('only', '').split(',').filter(Boolean);
const FACES = arg('faces', '');
const faces = FACES ? { [SUI]: path.join(FACES, 'face-sui.png'), [LYRA]: path.join(FACES, 'face-lyra.png'), [MARV]: path.join(FACES, 'face-marv.png') } : {};
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

const book = () => ({
  v: 1, quests: {}, titles: {}, talk: {}, today: {}, here: {}, counts: {}, keeps: {}, letters: {},
  worn: { is: null, at: 0 }, theme: { is: null, at: 0 },
  card: { since: Date.UTC(2026, 10, 3), show: { is: 'picture', at: 0 }, name: { is: '', at: 0 }, look: { is: null, at: 0 }, picture: { is: null, at: 0 } },
});
const view = (o = {}) => ({ book: book(), points: {}, finished: [], days: 1, sync: 'saved', unread: 0, unsent: [], ...o });
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 31, 10);
const LETTERS = [
  { id: 'l3', title: 'About the bridge you asked for', body: 'Hello Mika,\n\nyou wrote that the bridge to the second island comes too late. We read that, and you are right. We are looking at it now.\n\nIs there anything else you miss there?', personal: true, lang: 'en', at: NOW, read: false, canAnswer: true, answers: [] },
  { id: 'l2', title: 'A lantern for the first snow', body: 'It snowed on every island last night. Your companions have already been outside.\n\nStay warm!', personal: false, lang: 'en', at: NOW - 3 * DAY, read: false, canAnswer: false, answers: [] },
  { id: 'l1', title: 'Welcome to your island', body: 'We are glad you are here. Everything on this island is yours.', personal: false, lang: 'en', at: NOW - 40 * DAY, read: true, canAnswer: false, answers: [] },
];

/** What the account answers from now on. `not_taken` as the reply to every answer. */
const account = (a, v, letters = [], reply = { ok: true, state: 'sent' }) =>
  a.app.evaluate(({ ipcMain }, [look, list, said]) => {
    for (const [ch, r] of Object.entries({ look, letters: list, read: null, take: true, answer: said, act: look })) {
      ipcMain.removeHandler(`island-account:${ch}`);
      ipcMain.handle(`island-account:${ch}`, (_e, x) => {
        if (ch === 'act' && x?.do === 'show') look.book.card.show = { is: x.show, at: 1 };
        return ch === 'act' ? { view: look } : r;
      });
    }
  }, [v, letters, reply]).then(() => a.push('island-account:changed', { growth: false, card: false }));
const signIn = async (a) => {
  await a.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('tos:status');
    ipcMain.handle('tos:status', () => ({ accepted: true, tosVersion: '', privacyVersion: '' }));
  });
  await a.push('auth:state', { kind: 'signed_in', user: { id: '11111111-1111-4111-8111-111111111111', email: 'player@example.com', emailVerified: true, createdAt: '2026-01-01T00:00:00Z' } });
  const note = a.page.getByRole('alert').getByRole('button').first(); // no key store on this machine
  if (await note.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    await note.click();
    await a.page.mouse.move(4, 500); // it lies over the corner buttons
  }
};

const model = await startModel();
const start = async (o = {}) => {
  const a = await launch({ faces, size: [1440, 900], hour: 12, repo: path.resolve(arg('repo', HERE)), onPageError: (e) => check('no page error', false, e), args: SOFT_GL, ...o, config: { home_view: 'island', preferred_name: 'Mika', ...localModel(model), ...o.config } });
  await townReady(a.page);
  await a.page.mouse.move(4, 500); // the pointer of the made-up screen may lie on a button
  return a;
};
const shot = async (page, name) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), timeout: 120_000 });
};
const key = (page, k) => page.locator(`[data-key="${k}"]`).click();
const box = (page, k) => page.locator(`[data-island-box="${k}"]`);
const esc = async (page) => { await page.keyboard.press('Escape'); await page.waitForTimeout(300); };

/** Words cut off, words over words, and boxes out of the window. Names that end in "..." on purpose carry a title. */
async function tidy(page, what) {
  const bad = await page.evaluate(() => {
    const town = document.querySelector('[data-island-paused]').parentElement;
    const out = [];
    const boxes = [...town.querySelectorAll('[data-island-box],[data-island-tour],[data-level-up],[data-hud],[data-shown],button > [aria-hidden="true"]')].filter((e) => e.offsetWidth && getComputedStyle(e).visibility === 'visible');
    for (const e of boxes) {
      const r = e.getBoundingClientRect();
      if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(`outside: ${e.textContent.slice(0, 30)} ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
      for (const x of e.querySelectorAll('span,p,b,small,h2,h3,button,li')) {
        const s = getComputedStyle(x);
        if (x.scrollWidth > x.clientWidth + 1 && s.overflowX !== 'visible' && x.clientWidth && !x.closest('[title],[data-key="you"]')) out.push(`cut: ${x.textContent.slice(0, 40)}`);
        if (x.children.length === 0 && x.textContent.trim()) {
          const q = x.getBoundingClientRect();
          if (q.width && (q.right > r.right + 1 || q.left < r.left - 1) && s.position !== 'absolute') out.push(`sticks out: ${x.textContent.slice(0, 40)}`);
        }
      }
    }
    // The words under the icons stand outside of what holds them.
    const tops = boxes.filter((e) => getComputedStyle(e).position === 'absolute' && (e.parentElement?.matches('button') || !boxes.some((b) => b !== e && b.contains(e))));
    for (let i = 0; i < tops.length; i++)
      for (let j = i + 1; j < tops.length; j++) {
        const a = tops[i].getBoundingClientRect(), b = tops[j].getBoundingClientRect();
        if (tops[i].contains(tops[j]) || tops[j].contains(tops[i])) continue;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        // The card grows out of the player's corner.
        if ([tops[i], tops[j]].some((e) => e.matches('[data-key="you"]')) && [tops[i], tops[j]].some((e) => e.matches('[data-island-box="card"]'))) continue;
        // In a small window: the very first call panel lies over the corner icons, and the tallest box of the tour over the tops of the buttons.
        const pair = [tops[i], tops[j]], small = innerWidth < 1161 && pair.some((e) => e.matches('[data-hud]'));
        if (small && pair.some((e) => e.querySelector('[data-first-help]'))) continue;
        if (small && h < 32 && pair.some((e) => e.dataset.islandTour === 'terminal')) continue;
        if (w > 1 && h > 1) out.push(`over each other: ${tops[i].textContent.slice(0, 20) || tops[i].className} / ${tops[j].textContent.slice(0, 20) || tops[j].className} ${Math.round(w)}x${Math.round(h)}`);
      }
    return [...new Set(out)];
  });
  check(`${what}: nothing cut, over each other or outside`, bad.length === 0, bad.slice(0, 6).join('; '));
}
const see = async (page, name) => { await shot(page, name); await tidy(page, name); };

const VIEWS = ['diagonal', 'flat'];
async function corners() {
  for (const hour of [12, 23]) {
    const a = await start({ hour });
    const { page } = a;
    await account(a, view({ unread: 2 }), LETTERS);
    for (const v of VIEWS) {
      for (const [w, h] of arg('sizes', '1000x600,1440x900,1920x1080').split(',').map((x) => x.split('x').map(Number))) {
        await a.window('setContentSize', w, h);
        await townReady(page);
        const n = `${hour === 12 ? 'day' : 'night'}-${v}-${w}`;
        await see(page, `a-home-${n}`);
        await key(page, 'help');
        await page.waitForTimeout(400);
        check(`${n}: every label is there`, (await page.locator('[data-shown]').count()) >= 11, String(await page.locator('[data-shown]').count()));
        await see(page, `a-labels-${n}`);
        await esc(page);
      }
      await key(page, 'view');
    }
    await a.close();
  }
}

async function card() {
  const a = await start();
  const { page } = a;
  await account(a, view());
  await key(page, 'you');
  await see(page, 'd-card-picture');
  await page.locator('[data-card-side="pixel"]').click();
  await see(page, 'd-card-pixel');
  await page.locator('[data-card-name]').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Maximiliane von der Vogelweide');
  await shot(page, 'd-card-name-typing');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  await see(page, 'd-card-long-name');
  await page.keyboard.press('Tab');
  await shot(page, 'd-card-focus');
  await esc(page);
  check('card: Escape closes it', (await box(page, 'card').count()) === 0);
  await see(page, 'a-home-long-name');
  await a.close();
}

async function letters() {
  const a = await start();
  const { page } = a;
  await account(a, view({ sync: 'local' }));
  await key(page, 'letter');
  await see(page, 'e-signed-out');
  await signIn(a);
  await page.waitForTimeout(500);
  for (const [name, v] of [['empty', {}], ['waiting', { sync: 'waiting' }], ['offline', { sync: 'offline' }], ['newer', { sync: 'newer' }]]) {
    await account(a, view(v));
    await page.waitForTimeout(500);
    await see(page, `e-${name}`);
  }
  await esc(page);
  await account(a, view({ unread: 2 }), LETTERS, { ok: false, why: 'not_taken' });
  await page.waitForTimeout(500);
  await see(page, 'e-new-mark');
  await key(page, 'letter');
  await see(page, 'e-letters');
  await page.locator('[data-letter-answer]').fill('A bench next to the bridge would be lovely.');
  await page.locator('[data-letter-send]').click();
  await see(page, 'e-refused-while-writing');
  await account(a, view({ unread: 1, unsent: [{ id: 'x1', letter: 'l3', body: 'A bench next to the bridge would be lovely.', at: NOW, state: 'refused' }, { id: 'x2', letter: 'gone', body: 'Thank you for the lantern!', at: NOW, state: 'refused' }] }), [{ ...LETTERS[0], canAnswer: false, answers: [{ body: 'A bench next to the bridge would be lovely.', at: NOW, state: 'refused' }, { body: 'And a lamp.', at: NOW, state: 'waiting' }] }, ...LETTERS.slice(1)]);
  await page.waitForTimeout(500);
  await see(page, 'e-refused');
  await page.locator('[data-letter="not-sent"]').click();
  await see(page, 'e-refused-letter-gone');
  await a.window('setContentSize', 1000, 600);
  await page.waitForTimeout(700);
  await page.locator('[data-letter="l3"]').click();
  await see(page, 'e-letters-1000');
  await a.close();
}

async function call() {
  const a = await start();
  const { page } = a;
  await key(page, 'call');
  await see(page, 'b-first-time');
  await esc(page);
  await key(page, 'call');
  check('call: the help is gone the second time', (await page.locator('[data-first-help]').count()) === 0);
  await page.locator('[data-call-backseat]').click();
  await see(page, 'b-backseat-on');
  await page.locator(`[data-call-with="${LYRA}"]`).click();
  await see(page, 'b-lyra');
  await page.locator('[data-island-call]').click();
  await page.waitForTimeout(800);
  await shot(page, 'b-choose-window');
  await esc(page);
  await a.window('setContentSize', 1000, 600);
  await page.waitForTimeout(500);
  await key(page, 'call');
  await see(page, 'b-1000');
  await a.close();
}

async function hearts() {
  const a = await start();
  const { page } = a;
  const person = () => page.locator(`[data-key="face:${SUI}"]`).evaluate((b) => b.click());
  await account(a, view());
  await person();
  check('hearts: nothing without points', (await page.locator('[data-heart]').count()) === 0);
  await see(page, 'f-no-points');
  await account(a, view({ points: { [SUI]: 130 } }));
  await page.waitForTimeout(600);
  await see(page, 'f-number');
  await page.locator('[data-heart]').hover();
  await page.waitForTimeout(300);
  await see(page, 'f-bar');
  await esc(page);
  await page.mouse.move(700, 850);
  await account(a, view({ points: { [SUI]: 230 } }));
  await page.waitForSelector('[data-level-up]');
  await see(page, 'f-level-up');
  await page.locator('[data-level-up] button').click();
  await key(page, 'chat');
  await page.waitForTimeout(1500);
  await shot(page, 'f-chat');
  await a.close();
}

const STEPS = ['hello', 'talk', 'terminal', 'workshop', 'backseat', 'play', 'guild', 'end'];
async function tour() {
  const a = await start({ config: { island_seen: {} } });
  const { page } = a;
  const at = () => page.locator('[data-island-tour]').getAttribute('data-island-tour');
  for (const [i, s] of STEPS.entries()) {
    check(`tour: ${s}`, (await at()) === s);
    await page.waitForTimeout(6000); // she walks there
    await townReady(page);
    await see(page, `g-${i + 1}-${s}`);
    if (s === 'workshop') {
      const again = await a.close({ keep: true });
      return tourAgain(again);
    }
    await page.locator('[data-tour-next]').click();
  }
}
async function tourAgain(again) {
  const a = await start({ again });
  const { page } = a;
  check('tour: goes on after a restart', (await page.locator('[data-island-tour]').getAttribute('data-island-tour')) === 'workshop');
  await a.window('setContentSize', 1000, 600);
  for (const s of STEPS.slice(3)) {
    await page.waitForTimeout(6000);
    await townReady(page);
    await see(page, `g-${STEPS.indexOf(s) + 1}-${s}-1000`);
    await page.locator('[data-tour-next]').click();
  }
  check('tour: over', (await page.locator('[data-island-tour]').count()) === 0);
  await key(page, 'settings');
  const b = page.locator('[data-tour-again] button');
  await b.scrollIntoViewIfNeeded();
  await shot(page, 'g-settings-row');
  await b.click();
  await page.waitForTimeout(1500);
  check('tour: again from Settings', (await page.locator('[data-island-tour]').getAttribute('data-island-tour')) === 'hello');
  await townReady(page);
  await see(page, 'g-1-hello-1000');
  await page.locator('[data-tour-skip]').click();
  await a.close();
}

async function fresh() {
  const a = await start({ extra: 1, config: { island_seen: { tour: 'done', homes: [SUI, LYRA, MARV] } } });
  const { page } = a;
  await page.waitForSelector('[data-fresh]', { timeout: 30_000 });
  await see(page, 'i-moved-in-arriving');
  await page.waitForTimeout(12_000);
  await townReady(page);
  await see(page, 'i-moved-in');
  await a.close();
}

async function workshop() {
  for (const [name, o] of [['none', {}], ['made', { extra: 1 }]]) {
    const a = await start({ ...o, config: { island_seen: { tour: 'done', homes: [] } } });
    await a.page.mouse.click(...(await buildingSpots(a.page)).workshop);
    await a.page.waitForTimeout(800);
    await see(a.page, `g-workshop-${name}`);
    await a.close();
  }
}

/** A call with Backseat on the whole (empty) screen of this machine; no real microphone, no voice. */
async function backseat() {
  const a = await start({ args: [...SOFT_GL, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const { page } = a;
  const dialog = page.getByRole('dialog');
  const tile = dialog.locator('[class*="tile"]').first();
  for (let i = 0; i < 4; i++) { // without a real screen the list of screens sometimes never comes
    await key(page, 'call');
    if ((await page.locator('[data-call-backseat]').getAttribute('aria-checked')) !== 'true') await page.locator('[data-call-backseat]').click();
    await page.locator('[data-island-call]').click();
    await dialog.getByRole('tab').nth(1).click();
    if (await tile.waitFor({ timeout: 25_000 }).then(() => true, () => false)) break;
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(1000);
  }
  await shot(page, 'b-choose-screen');
  await tile.click();
  await dialog.locator('[data-kind="primary"], button').last().click();
  const install = page.getByRole('button', { name: 'Install', exact: true });
  if (await install.waitFor({ timeout: 12_000 }).then(() => true, () => false)) {
    await shot(page, 'b-voice-setup');
    await install.click();
    await install.waitFor({ state: 'detached', timeout: 180_000 }).catch(() => {});
    await page.waitForTimeout(40_000);
  }
  await page.waitForTimeout(12_000);
  await shot(page, 'b-running');
  await page.locator('[data-island-close]').first().click().catch(() => {});
  await page.waitForTimeout(3000);
  await shot(page, 'b-running-home');
  await a.window('setContentSize', 1000, 600);
  await key(page, 'call');
  await page.waitForTimeout(1500);
  await shot(page, 'b-running-1000');
  await a.close();
}

/** Every language, in the smallest window: labels, the call box, letters, the longest tour steps. */
async function words() {
  for (const lang of arg('langs', 'ru,ja,es,pt-BR,it,zh').split(',')) {
    const a = await start({ size: [1000, 600], config: { ui_language: lang, preferred_name: lang === 'ja' ? '月明かりの下を歩く長い名前の旅人さん' : 'Александра Константиновна Белая' } });
    const { page } = a;
    await see(page, `w-${lang}-home`);
    await key(page, 'help');
    await page.waitForTimeout(400);
    await see(page, `w-${lang}-labels`);
    await esc(page);
    await key(page, 'call');
    await see(page, `w-${lang}-call`);
    await esc(page);
    await key(page, 'you');
    await see(page, `w-${lang}-card`);
    await esc(page);
    await signIn(a);
    await account(a, view({ points: { [SUI]: 130 }, unsent: [{ id: 'x2', letter: 'gone', body: 'Thank you!', at: NOW, state: 'refused' }] }), LETTERS);
    await page.waitForTimeout(500);
    await key(page, 'letter');
    await see(page, `w-${lang}-letters`);
    await esc(page);
    await key(page, 'settings');
    await page.waitForTimeout(800);
    await page.locator('[data-tour-again] button').click();
    for (const s of STEPS) {
      await page.waitForTimeout(2500);
      await townReady(page);
      await see(page, `w-${lang}-tour-${s}`);
      await page.locator('[data-tour-next]').click();
    }
    await a.close();
  }
}

const parts = { corners, card, letters, call, hearts, tour, fresh, workshop, backseat, words };
try {
  for (const name of ONLY.length ? ONLY : Object.keys(parts)) await parts[name]();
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
