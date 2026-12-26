#!/usr/bin/env node
/**
 * Screenshots of the Playtime page (261110), headless, no Electron.
 *
 *   node scripts/playtime-shots.mjs [--out playtime-shots] [--prefix name-]
 *                                   [--shots sei,chatgpt,...] [--size 1280x800]
 *                                   [--query '<extra params>'] [--full 1]
 *                                   (--query 'lang=zh' for another language)
 *
 * Same machinery as profile-shots.mjs: the renderer's Vite dev server and
 * Chrome through playwright, opening the `?dashshot=playtime` harness
 * (DevPlaytimeShot). `--full 1` captures the whole scrolled page body.
 * Everything it starts is closed before it exits. CHROME_PATH overrides the
 * browser (default /usr/bin/google-chrome). Analytics are stubbed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const OUT = path.resolve(arg('out', 'playtime-shots'));
const [VW, VH] = arg('size', '1280x800').split('x').map(Number);
const PREFIX = arg('prefix', '');
const QUERY = arg('query', '');
const FULL = arg('full', '') === '1';
const SHOTS = {
  sei: 'setup=cloud&plan=quest',
  'sei-free': 'setup=cloud',
  // 261120: Sei > Voice > Advanced, opened (no Fish key; Fish key + Fish picked).
  'sei-advanced': 'setup=cloud&plan=quest',
  'sei-advanced-fish': 'setup=cloud&plan=quest&fishkey=1&cloudvoice=fish',
  'sei-advanced-zh': 'setup=cloud&plan=quest&lang=zh',
  'sei-advanced-ru': 'setup=cloud&plan=quest&lang=ru',
  'sei-inactive': 'setup=mykeys&tab=sei',
  chatgpt: 'setup=chatgpt',
  'chatgpt-device': 'setup=chatgpt&voice=device&engine=kokoro',
  'chatgpt-none': 'setup=cloud&tab=chatgpt&gpt=none',
  'chatgpt-limited': 'setup=chatgpt&gpt=limited',
  mykeys: 'setup=mykeys&alert=1',
  'mykeys-eleven': 'setup=mykeys&voice=elevenlabs&key=1',
  'mykeys-fish': 'setup=mykeys&voice=fish',
  'mykeys-inactive': 'setup=cloud&tab=mykeys',
  'mykeys-ollama': 'setup=mykeys&provider=ollama',
  // T822: pressing the switch with no key saved (then: a refused key, a key
  // that works, a provider that needs none, from the ChatGPT plan).
  'mykeys-setup': 'setup=cloud&tab=mykeys&nokey=1',
  'mykeys-setup-refused': 'setup=cloud&tab=mykeys&nokey=1&refuse=rejected',
  'mykeys-setup-saved': 'setup=cloud&tab=mykeys&nokey=1',
  'mykeys-setup-ollama': 'setup=cloud&tab=mykeys&nokey=1',
  'mykeys-setup-chatgpt': 'setup=chatgpt&tab=mykeys&nokey=1',
  'mykeys-confirm': 'setup=cloud&tab=mykeys',
  // T822: the no-key failure and its way back to Sei, in chat and at launch.
  'nokey-chat': 'dashshot=screen&screen=chat&backend=local&nokey=1',
  'nokey-chat-back': 'dashshot=screen&screen=chat&backend=local&nokey=1',
  'nokey-chat-signedout': 'dashshot=screen&screen=chat&backend=local&nokey=1&signedout=1',
  'nokey-mc': 'dashshot=mclaunch&nokey=1&ready=1',
  'nokey-dst': 'dashshot=dstlaunch&nokey=1',
  'nokey-stardew': 'dashshot=stardewlaunch&nokey=1',
  banner: 'setup=mykeys&alert=1&banner=1',
  settings: 'setup=cloud&part=settings',
  'mykeys-zh': 'setup=mykeys&alert=1&lang=zh',
  'mykeys-ru': 'setup=mykeys&alert=1&lang=ru',
  'chatgpt-ja': 'setup=chatgpt&lang=ja',
};
const ADVANCED = '[data-testid="cloud-voice-advanced"]';
const CLICKS = {
  'sei-advanced': ADVANCED,
  'sei-advanced-fish': ADVANCED,
  'sei-advanced-zh': ADVANCED,
  'sei-advanced-ru': ADVANCED,
};
/** T822 flows: open the setup, and for some type a key and submit it. */
const openSetup = async (page) => {
  await page.click('[data-testid="mykeys-invite"] button');
  await page.waitForTimeout(500);
};
const typeKey = async (page) => {
  await openSetup(page);
  await page.fill('[data-testid="mykeys-setup"] input[type="password"]', 'sk-example-key');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
};
const sendChat = async (page) => {
  await page.locator('textarea').last().fill('hey, are you there?');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2500);
};
const FLOWS = {
  'mykeys-setup': openSetup,
  'mykeys-setup-refused': typeKey,
  'mykeys-setup-saved': typeKey,
  'mykeys-setup-chatgpt': openSetup,
  'mykeys-confirm': openSetup,
  'nokey-chat': sendChat,
  'nokey-chat-signedout': sendChat,
  'nokey-chat-back': async (page) => {
    await sendChat(page);
    await page.click('[data-testid="back-to-sei"] button');
    await page.waitForTimeout(500);
  },
  'mykeys-setup-ollama': async (page) => {
    await openSetup(page);
    await page.click('[data-testid="mykeys-setup"] [aria-haspopup="listbox"]');
    await page.locator('[role="option"]', { hasText: 'Ollama' }).click();
    await page.waitForTimeout(300);
  },
};
const names = arg('shots', Object.keys(SHOTS).join(',')).split(',');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: path.join(REPO, 'src/renderer'),
    plugins: [react()],
    resolve: { alias: { '@': path.join(REPO, 'src/renderer/src'), '@shared': path.join(REPO, 'src/shared') } },
    server: { host: '127.0.0.1', port: 0, fs: { strict: false } },
    logLevel: 'warn',
  });
  let browser;
  try {
    await vite.listen();
    const viteUrl = vite.resolvedUrls.local[0].replace(/\/$/, '');
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome' });
    const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(`[page ${m.type()}] ${m.text().slice(0, 240)}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400) console.log(`[http ${r.status()}] ${r.url().slice(0, 240)}`);
    });
    page.on('pageerror', (e) => console.log(`[page error] ${e.message.slice(0, 300)}`));
    for (const name of names) {
      const q = SHOTS[name];
      if (!q) {
        console.log(`unknown shot ${name}`);
        continue;
      }
      const url = `${viteUrl}/?${q.startsWith('dashshot=') ? '' : 'dashshot=playtime&'}${q}${QUERY ? `&${QUERY}` : ''}`;
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForSelector('h1, h2, h3, textarea', { timeout: 60_000 }).catch(() => console.log(`${name}: no page title`));
      // Let the page's open animation, the portrait and the rows' reads settle.
      await page.waitForTimeout(1600);
      if (CLICKS[name]) {
        await page.click(CLICKS[name]).catch((e) => console.log(`${name}: click failed: ${e.message.slice(0, 120)}`));
        await page.mouse.move(0, 0);
        await page.waitForTimeout(500);
      }
      if (FLOWS[name]) await FLOWS[name](page).catch((e) => console.log(`${name}: flow failed: ${e.message.slice(0, 160)}`));
      const file = path.join(OUT, `${PREFIX}${name}.png`);
      if (FULL) {
        // Grow the viewport to the scrolled body's height so nothing is cut.
        const h = await page.evaluate(() => {
          const el = [...document.querySelectorAll('main *')].find((n) => n.scrollHeight > n.clientHeight + 4);
          return el ? el.scrollHeight + 120 : 0;
        });
        if (h > VH) await page.setViewportSize({ width: VW, height: h });
        await page.waitForTimeout(300);
      }
      await page.screenshot({ path: file });
      if (FULL) await page.setViewportSize({ width: VW, height: VH });
      console.log(file);
    }
  } finally {
    await browser?.close().catch(() => {});
    await vite.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
