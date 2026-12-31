/** The main-process side of the second cloud route (261231, T906): the file,
 * the bots, and what goes into analytics. The routing is tested in
 * src/bot/net/directRoute.test.js. */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirectRoute } from '../bot/net/directRoute.js';

const h = vi.hoisted(() => ({
  dir: '',
  country: 'US',
  languages: ['en-US'],
  capture: vi.fn(),
  throttled: vi.fn(),
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => h.dir,
    getLocaleCountryCode: () => h.country,
    getPreferredSystemLanguages: () => h.languages,
  },
}));
vi.mock('./lazyAnalytics', () => ({
  loadAnalytics: async () => ({ capture: h.capture, captureDiagnosticThrottled: h.throttled }),
}));

import { currentDispatcher, setGlobalDispatcher } from '../bot/net/systemProxy.js';
import {
  cloudRouteForBot, cloudRouteFromBot, currentCloudRoute, installMainDirectRoute, onCloudRouteChange,
  reportCloudRoute, setCloudRouteForTest,
} from './directRoute';

const DAY = 24 * 60 * 60_000;
const file = (): string => path.join(h.dir, 'cloud-route.json');
const direct = () => ({ route: 'direct', since: Date.now(), until: Date.now() + DAY - 1_000 });
let before: { dispatch: () => boolean };

async function install(): Promise<DirectRoute> {
  setGlobalDispatcher(before);
  await installMainDirectRoute();
  return (await currentDispatcher()).route as DirectRoute;
}

beforeEach(async () => {
  h.dir = mkdtempSync(path.join(tmpdir(), 'cloud-route-'));
  h.country = 'US';
  h.languages = ['en-US'];
  h.capture.mockClear();
  h.throttled.mockClear();
  before = await currentDispatcher();
});
afterEach(() => {
  setGlobalDispatcher(before);
  setCloudRouteForTest(null);
});

describe('what is remembered', () => {
  it('a fresh install starts on the normal address and writes nothing', async () => {
    await install();
    expect(currentCloudRoute()).toBe('main');
    expect(existsSync(file())).toBe(false);
  });

  it('a bot finds the direct address: main, the file and the other bots follow', async () => {
    await install();
    const told = vi.fn();
    const off = onCloudRouteChange(told);
    const state = direct();
    cloudRouteFromBot(state);
    off();
    expect(currentCloudRoute()).toBe('direct');
    expect(told).toHaveBeenCalledExactlyOnceWith(state);
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(state));
    expect(JSON.parse(cloudRouteForBot() ?? '')).toEqual(state);
    // The bot that sent it gets it back; that must not go round again.
    cloudRouteFromBot(state);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('a restart uses it, and going back removes the file', async () => {
    writeFileSync(file(), JSON.stringify(direct()));
    const route = await install();
    expect(currentCloudRoute()).toBe('direct');
    route.directClosed();
    expect(currentCloudRoute()).toBe('main');
    await vi.waitFor(() => expect(existsSync(file())).toBe(false));
  });

  it.each(['', 'not json', '{"route":"https://evil.example","until":9e15}'])('ignores a broken file: %s', async (text) => {
    writeFileSync(file(), text);
    await install();
    expect(currentCloudRoute()).toBe('main');
  });

  it('junk from a bot changes nothing', async () => {
    await install();
    for (const bad of [undefined, null, 'direct', { route: 'x' }]) cloudRouteFromBot(bad);
    expect(currentCloudRoute()).toBe('main');
  });
});

describe('the early check', () => {
  it.each([
    ['US', ['en-US'], false],
    ['RU', ['en-US'], true],
    ['BY', ['be-BY'], true],
    ['DE', ['de-DE', 'ru-RU'], true],
    ['BR', ['pt-BR'], false],
  ])('%s %j: %s', async (country, languages, early) => {
    h.country = country as string;
    h.languages = languages as string[];
    expect((await install()).early).toBe(early);
  });
});

describe('analytics', () => {
  it('sends only tokens, numbers and yes/no, and only its own events', async () => {
    reportCloudRoute('cloud_route_switched', { route: 'direct', reason: 'no_answer', lost_ms: 7000, url: 'https://x.y/z', text: 'hello there', o: {} }, 'bot');
    reportCloudRoute('message_sent', { a: 1 }, 'bot');
    reportCloudRoute('cloud_route_check', { route: 'main', reason: 'early', result: 'other_closed' }, 'main');
    await vi.waitFor(() => expect(h.throttled).toHaveBeenCalledTimes(1));
    expect(h.capture.mock.calls).toEqual([
      ['cloud_route_switched', { process: 'bot', route: 'direct', reason: 'no_answer', lost_ms: 7000 }],
    ]);
    expect(h.throttled.mock.calls[0]?.[1]).toBe('main|main|early|other_closed');
  });
});
