#!/usr/bin/env node
/**
 * Pictures of the new-moving-face offer (T905), headless, no Electron: every
 * state on WorldLink's move-in page, and the plan cards with and without new
 * faces, in the classic and the island look.
 *
 *   node scripts/new-face-shots.mjs [--out new-face-shots] [--only <part of a name>]
 *
 * Same machinery as playtime-shots.mjs; the answers are staged
 * (devHarnessStubs.ts: &face, &order). CHROME_PATH overrides the browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { islandType } from './lib/islandType.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const OUT = path.resolve(arg('out', 'new-face-shots'));
const ONLY = arg('only', '');
const SHEET = 'dashshot=screen&screen=home&modal=movein&name=Aria';
const LANGS = ['es', 'it', 'ja', 'pt-BR', 'ru', 'zh'];

/** name: [query, press the button first] */
const SHOTS = {};
for (const home of ['classic', 'island']) {
  const h = home === 'island' ? '&home=island' : '';
  for (const face of ['offer', 'plans', 'empty', 'limit', 'used_up', 'off', 'making', 'refused']) SHOTS[`${home}-sheet-${face}`] = [`${SHEET}&face=${face}${h}`];
  for (const order of ['ready', 'failed', 'late', 'network', 'try_later', 'refused']) SHOTS[`${home}-sheet-after-${order}`] = [`${SHEET}&face=offer&order=${order}${h}`, true];
  SHOTS[`${home}-sheet-light-offer`] = [`${SHEET}&face=offer&theme=light${h}`];
  for (const plan of ['free', 'quest']) {
    SHOTS[`${home}-plans-${plan}-on`] = [`dashshot=playtime&setup=cloud&plan=${plan}&face=plan${h}`];
    SHOTS[`${home}-plans-${plan}-off`] = [`dashshot=playtime&setup=cloud&plan=${plan}${h}`];
  }
  for (const lang of LANGS) {
    SHOTS[`${home}-sheet-plans-${lang}`] = [`${SHEET}&face=plans&lang=${lang}${h}`];
    SHOTS[`${home}-plans-${lang}`] = [`dashshot=playtime&setup=cloud&plan=quest&face=plan&lang=${lang}${h}`];
  }
}

const vite = await createServer({
  configFile: false,
  root: path.join(REPO, 'src/renderer'),
  plugins: [react()],
  css: { postcss: { plugins: [islandType()] } },
  resolve: { alias: { '@': path.join(REPO, 'src/renderer/src'), '@shared': path.join(REPO, 'src/shared') } },
  server: { host: '127.0.0.1', port: 0, fs: { strict: false } },
  logLevel: 'warn',
});
let browser;
try {
  fs.mkdirSync(OUT, { recursive: true });
  await vite.listen();
  const url = vite.resolvedUrls.local[0].replace(/\/$/, '');
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('pageerror', (e) => console.log(`[page error] ${e.message.slice(0, 300)}`));
  for (const [name, [query, press]] of Object.entries(SHOTS)) {
    if (!name.includes(ONLY)) continue;
    await page.mouse.move(0, 0);
    await page.goto(`${url}/?${query}`, { waitUntil: 'load', timeout: 120_000 });
    const sheet = name.includes('-sheet-');
    await page.waitForSelector(sheet ? '[data-new-face]' : 'main h1, main h2, [role="tabpanel"]', { timeout: 60_000 }).catch(() => console.log(`${name}: nothing there`));
    await page.waitForTimeout(1200);
    if (press) {
      await page.click('[data-new-face] button');
      await page.mouse.move(0, 0);
      await page.waitForTimeout(600);
    }
    const at = sheet ? page.locator('[data-new-face]').locator('..') : page;
    await at.screenshot({ path: path.join(OUT, `${name}.png`) });
    console.log(name);
  }
} finally {
  await browser?.close().catch(() => {});
  await vite.close().catch(() => {});
}
