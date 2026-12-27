/**
 * TerrariaLaunchPanel + useTerrariaSetupSteps (261227). Static renders over
 * mocked stores (the FactorioSteps.test pattern). Invariants:
 *   1. Mod missing: "Set up"; mod in: "Launch" with the help link.
 *   2. Waiting for the world (T595): an enabled "Stop waiting" and the line.
 *   3. A failed summon reads as copy, never the raw code.
 *   4. Every t() key in the files has an entry in all six languages, no em dash.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { TerrariaSetupState } from '@shared/terrariaIpc';

const __dirname = dirname(fileURLToPath(import.meta.url));

const READY: TerrariaSetupState = {
  terrariaInstalled: true, tmlInstalled: true, saveDirFound: true,
  modInstalled: true, modVersion: '0.1.0', packVersion: '0.1.0', modEnabled: true, linked: true,
};
const NO_MOD: TerrariaSetupState = { ...READY, modInstalled: false, modVersion: null, modEnabled: false, linked: false };

beforeEach(() => {
  (globalThis as unknown as { window: unknown }).window = {
    sei: { gamePackState: vi.fn(async () => ({ kind: 'ready', root: '/r' })), onGamePackProgress: vi.fn(() => () => undefined) },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
});

async function renderPanel(setup: TerrariaSetupState, summon: unknown = { kind: 'idle', characterId: 'c1' }): Promise<string> {
  vi.resetModules();
  const trr = { setup, installBusy: false, launching: false, failure: null, refresh: vi.fn(async () => setup), runInstall: vi.fn(), launchGame: vi.fn() };
  vi.doMock('./useTerrariaStore', () => ({
    useTerrariaStore: Object.assign((selector: (s: typeof trr) => unknown) => selector(trr), { getState: () => trr }),
  }));
  const data = { summons: { c1: summon }, characters: [{ id: 'c1', name: 'Sui' }], worlds: { terraria: { game: 'terraria', kind: 'closed' } } };
  vi.doMock('../../lib/stores/useDataStore', () => ({
    useDataStore: Object.assign((selector: (s: typeof data) => unknown) => selector(data), { getState: () => data }),
  }));
  const packs = { packs: { terraria: { kind: 'ready', root: '/r' } }, refresh: vi.fn(), ensure: vi.fn(), init: vi.fn() };
  vi.doMock('../../lib/stores/useGamePackStore', () => ({
    useGamePackStore: (selector: (s: typeof packs) => unknown) => selector(packs),
  }));
  const { TerrariaLaunchPanel } = await import('./TerrariaLaunchPanel');
  return renderToStaticMarkup(React.createElement(TerrariaLaunchPanel, { characterId: 'c1' }));
}

// The first test pays for the cold import of the launch panel's module graph.
describe('TerrariaLaunchPanel', { timeout: 60_000 }, () => {
  it('offers Set up without the mod and Launch with it', async () => {
    const setUp = await renderPanel(NO_MOD);
    expect(setUp).toContain('>Set up<');
    expect(setUp).not.toContain('How do I set up launch?');
    const ready = await renderPanel(READY);
    expect(ready).toContain('>Launch<');
    expect(ready).toContain('How do I set up launch?');
  });

  it('waiting for the world: an enabled Stop waiting and the waiting line', async () => {
    const panel = await renderPanel(READY, { kind: 'connecting', characterId: 'c1', stage: 'waiting_world' });
    const big = panel.match(/<button[^>]*>Stop waiting<\/button>/)?.[0] ?? '';
    expect(big).not.toBe('');
    expect(big).not.toContain('disabled');
    expect(panel).toContain('Waiting for your world...');
  });

  it('a failed summon shows copy, not the code', async () => {
    const panel = await renderPanel(READY, { kind: 'error', characterId: 'c1', error: 'GAME_NOT_ANSWERING', message: 'GAME_NOT_ANSWERING: raw text' });
    expect(panel).toContain('role="alert"');
    expect(panel).not.toContain('GAME_NOT_ANSWERING');
  });

  it('every t() key has an entry in all six languages and no em dash', async () => {
    const keys: string[] = [];
    for (const file of ['TerrariaSteps.tsx', 'TerrariaLaunchPanel.tsx', 'TerrariaSetupBody.tsx']) {
      const src = readFileSync(resolve(__dirname, file), 'utf8');
      keys.push(...[...src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'")));
      keys.push(...[...src.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]));
    }
    expect(keys.length).toBeGreaterThanOrEqual(25);
    const { ZH } = await import('../../lib/i18n/zh');
    const i18n = (l: string): string => readFileSync(resolve(__dirname, `../../lib/i18n/${l}.ts`), 'utf8');
    const others = ['es', 'it', 'ja', 'pt-BR', 'ru'].map((l) => [l, i18n(l)] as const);
    for (const k of keys) {
      expect(k).not.toContain('—');
      expect(ZH[k], `missing zh entry for "${k}"`).toBeTypeOf('string');
      for (const [l, src] of others) expect(src.includes(`${JSON.stringify(k)}:`) || src.includes(`'${k.replace(/'/g, "\\'")}':`), `missing ${l} entry for "${k}"`).toBe(true);
    }
  });
});
