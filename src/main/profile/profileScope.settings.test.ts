/**
 * 261226 (T816): what a profile switch carries over. A new player onboards in
 * the 'local' profile and signs in part way through, which moves to an empty
 * account profile: the language the app was in (and a privacy opt-out) must
 * come along, before the renderer is told to reload, and so must the island
 * home (T845). Runs the real switch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { system, captureSpy, identifySpy, failConfigWrites, terms } = vi.hoisted(() => {
  // Tests run unpackaged, which sends nothing without this (analyticsContext.ts).
  process.env.SEI_ANALYTICS_DEV = '1';
  return {
    system: { languages: ['ru-RU'] as string[] },
    captureSpy: vi.fn(),
    identifySpy: vi.fn(),
    failConfigWrites: { on: false, hang: false },
    /** The signed-in account the terms prompt sees, what it recorded, and main's IPC handlers. */
    terms: {
      user: null as string | null,
      recorded: [] as Array<Record<string, unknown>>,
      handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    },
  };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '9.9.9',
    getPath: (_k: string) => tmpdir(),
    getPreferredSystemLanguages: () => system.languages,
    getLocale: () => system.languages[0] ?? 'en-US',
    getAppPath: () => process.cwd(),
    on: () => {},
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void terms.handlers.set(channel, fn),
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {},
  dialog: {},
  session: {},
  screen: {},
  nativeImage: {},
  systemPreferences: {},
  powerMonitor: { on: () => {} },
}));
vi.mock('../auth/supabaseClient', async (orig) => {
  const m = await orig<typeof import('../auth/supabaseClient')>();
  return {
    ...m,
    getClient: () =>
      terms.user === null
        ? m.getClient()
        : {
            auth: { getSession: async () => ({ data: { session: { user: { id: terms.user } } } }) },
            from: () => ({
              insert: (row: Record<string, unknown>) => ({
                abortSignal: async () => {
                  terms.recorded.push(row);
                  return { error: null };
                },
              }),
            }),
          },
  };
});
vi.mock('posthog-node', () => ({
  PostHog: class {
    capture = captureSpy;
    alias = vi.fn();
    identify = identifySpy;
    shutdown = vi.fn(async () => {});
  },
}));
vi.mock('../cloud/cloudCharacterClient', async (orig) => ({
  ...(await orig<typeof import('../cloud/cloudCharacterClient')>()),
  fetchMyProfileName: async () => null,
}));
vi.mock('../cloud/cacheOnDemand', async (orig) => ({
  ...(await orig<typeof import('../cloud/cacheOnDemand')>()),
  cacheMyCloudCharacters: async () => undefined,
}));
vi.mock('../configStore', async (orig) => {
  const m = await orig<typeof import('../configStore')>();
  return {
    ...m,
    updateConfig: (...args: Parameters<typeof m.updateConfig>) => {
      if (failConfigWrites.on) return Promise.reject(new Error('ENOSPC'));
      // The carried settings are the first write of a sign-in.
      if (failConfigWrites.hang) {
        failConfigWrites.hang = false;
        return new Promise<never>(() => {});
      }
      return m.updateConfig(...args);
    },
  };
});

import { _setUserDataOverride, getActiveScope, profileRootFor, setActiveScope } from '../paths';
import { IpcChannel } from '../../shared/ipc';
import { initProfileScope, switchScopeForAuth, _resetForTests } from './profileScope';
import { _resetScopeBarrierForTests } from './scopeBarrier';
import { capture, identifyUser, getAnalyticsOptOut, initAnalytics, resetUser, setAnalyticsOptOut } from '../analytics';
import { applyLocaleDetection } from '../localeDetect';

const ANN = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
const BOB = 'e4511df2-fd20-470b-9131-f8f9968e1c01';

let tmp: string;
/** The new profile's config as the renderer would read it on each scope push. */
let seenAtPush: Array<Record<string, unknown>>;

const configFile = (scope: string): string => path.join(profileRootFor(scope), 'config.json');

async function seed(scope: string, config: Record<string, unknown>): Promise<void> {
  await mkdir(profileRootFor(scope), { recursive: true });
  await writeFile(configFile(scope), JSON.stringify(config), 'utf8');
}

async function saved(scope: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(configFile(scope), 'utf8'));
  } catch {
    return {};
  }
}

function lastEvent(name: string): { distinctId: string; properties: Record<string, unknown> } | undefined {
  return captureSpy.mock.calls.map((c) => c[0]).filter((e) => e.event === name).pop();
}

/** The player taps Agree on a new version of the terms or the privacy page: the real `tos:accept`. */
async function agreeToTerms(): Promise<void> {
  terms.user = getActiveScope();
  const before = terms.recorded.length;
  try {
    expect(await terms.handlers.get(IpcChannel.tos.accept)!({})).toEqual({ ok: true });
  } finally {
    terms.user = null;
  }
  expect(terms.recorded).toHaveLength(before + 1);
}

beforeAll(async () => {
  // The move imports most of main; load it here, not inside a test's bound.
  await Promise.all([import('../ipc'), import('../migration'), import('../llm/capability'), import('../apiKeyStore')]);
  const { registerIpcHandlers } = await import('../ipc');
  registerIpcHandlers({ supervisor: {} } as unknown as Parameters<typeof registerIpcHandlers>[0]);
}, 60_000);

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-scope-settings-'));
  _setUserDataOverride(tmp);
  setActiveScope('local');
  system.languages = ['ru-RU'];
  failConfigWrites.on = false;
  failConfigWrites.hang = false;
  captureSpy.mockClear();
  identifySpy.mockClear();
  resetUser();
  seenAtPush = [];
  const send = (channel: string): void => {
    if (channel !== IpcChannel.app.scopeChanged) return;
    try {
      seenAtPush.push(JSON.parse(readFileSync(configFile(getActiveScope()), 'utf8')));
    } catch {
      seenAtPush.push({});
    }
  };
  initProfileScope({
    supervisor: { stop: vi.fn(async () => {}) } as unknown as Parameters<typeof initProfileScope>[0]['supervisor'],
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as unknown as Electron.BrowserWindow,
    stepTimeoutMs: 2_000,
  });
});

afterEach(async () => {
  failConfigWrites.on = false;
  failConfigWrites.hang = false;
  _resetForTests();
  _resetScopeBarrierForTests(); // a hung write would hold the next test's switch
  _setUserDataOverride(null);
  setActiveScope('local');
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

describe('the app language across a profile switch', { timeout: 20_000 }, () => {
  it('a new Russian player who signs up stays in Russian (detected at first launch)', async () => {
    await applyLocaleDetection(); // the first launch, signed out
    expect((await saved('local')).ui_language).toBe('ru');
    await switchScopeForAuth(ANN);
    expect(seenAtPush).toHaveLength(1);
    expect(seenAtPush[0].ui_language).toBe('ru');
  });

  it('a language picked on the onboarding globe comes along, not the system one', async () => {
    await seed('local', { ui_language: 'es' });
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].ui_language).toBe('es');
  });

  it('English picked by hand on a Russian system stays English, also after a restart', async () => {
    await seed('local', { ui_language: 'en' });
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].ui_language).toBe('en');
    await applyLocaleDetection(); // the next launch, on the account profile
    expect((await saved(ANN)).ui_language).toBe('en');
  });

  it('no choice in the profile being left: the system language', async () => {
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].ui_language).toBe('ru');
  });

  it('writes nothing on an English system with no choice (absent, not an explicit en)', async () => {
    system.languages = ['en-US'];
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0]).not.toHaveProperty('ui_language');
  });

  it.each(['en', 'ja'])('never overwrites the language the account profile already has (%s)', async (has) => {
    await seed('local', { ui_language: 'ru' });
    await seed(ANN, { ui_language: has, preferred_name: 'Ann' });
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].ui_language).toBe(has);
    expect((await saved(ANN)).preferred_name).toBe('Ann');
  });

  it('a session restored after boot landed on local gets it too', async () => {
    await seed('local', { ui_language: 'ru' });
    await seed(ANN, { preferred_name: 'Ann' });
    await switchScopeForAuth(ANN, { restored: true });
    expect(seenAtPush[0].ui_language).toBe('ru');
  });

  it('account to account: the other person\'s language does not follow', async () => {
    system.languages = ['es-MX'];
    await seed(ANN, { ui_language: 'ja' });
    setActiveScope(ANN);
    await switchScopeForAuth(BOB);
    expect(seenAtPush[0].ui_language).toBe('es');
    expect((await saved(ANN)).ui_language).toBe('ja');
  });

  it('account to account through a sign-out: the first account\'s language does not follow', async () => {
    system.languages = ['es-MX'];
    await seed(ANN, { ui_language: 'ja' });
    setActiveScope(ANN);
    await switchScopeForAuth(null);
    await switchScopeForAuth(BOB);
    expect(seenAtPush.map((c) => c.ui_language)).toEqual(['es', 'es']);
  });

  it('sign-out returns to the language of the signed-out profile', async () => {
    await seed('local', { ui_language: 'ru' });
    await seed(ANN, { ui_language: 'ja' });
    setActiveScope(ANN);
    await switchScopeForAuth(null);
    expect(seenAtPush[0].ui_language).toBe('ru');
  });

  it('a config that cannot be written does not stop the sign-in', async () => {
    await seed('local', { ui_language: 'ru' });
    failConfigWrites.on = true;
    await switchScopeForAuth(ANN);
    expect(getActiveScope()).toBe(ANN);
    expect(seenAtPush).toHaveLength(1);
  });

  it('a config write that never returns does not hold the sign-in', async () => {
    await seed('local', { ui_language: 'ru' });
    failConfigWrites.hang = true;
    await switchScopeForAuth(ANN);
    expect(failConfigWrites.hang).toBe(false); // it was reached
    expect(getActiveScope()).toBe(ANN);
    expect(seenAtPush).toHaveLength(1);
  });
});

describe('the island home across a profile switch', { timeout: 20_000 }, () => {
  const ISLAND = { home_view: 'island', island_rail: true, island_seen: { tour: 'done', hints: ['card'], homes: ['x'], levels: { x: 2 } } };
  const home = (c: Record<string, unknown>): unknown[] => [c.home_view, c.island_rail, c.island_seen];

  it('signing in from the island stays on the island, with its rail, and the tour does not start again', async () => {
    await seed('local', ISLAND);
    await switchScopeForAuth(ANN);
    expect(home(seenAtPush[0])).toEqual(['island', true, { tour: 'done', hints: ['card'] }]);
    expect(home(await saved(ANN))).toEqual(home(seenAtPush[0]));
  });

  it('a home view the account already has stands, and so do its rail and its tour', async () => {
    await seed('local', ISLAND);
    await seed(ANN, { home_view: 'classic' });
    await switchScopeForAuth(ANN);
    expect(home(seenAtPush[0])).toEqual(['classic', undefined, undefined]);
    await switchScopeForAuth(null);
    await seed(BOB, { island_rail: false, island_seen: { tour: 'talk' } });
    await switchScopeForAuth(BOB);
    expect(home(seenAtPush[2])).toEqual(['island', false, { tour: 'talk' }]);
  });

  it('nothing is carried on sign-out, from account to account, or from a profile without a home view', async () => {
    await seed(ANN, ISLAND);
    setActiveScope(ANN);
    await switchScopeForAuth(BOB);
    await switchScopeForAuth(ANN);
    await switchScopeForAuth(null);
    expect([seenAtPush[0], seenAtPush[2]].map(home)).toEqual([[undefined, undefined, undefined], [undefined, undefined, undefined]]);
    await seed('local', { island_rail: true });
    await switchScopeForAuth(BOB);
    expect(home(seenAtPush[3])).toEqual([undefined, undefined, undefined]);
  });
});

describe('analytics across a profile switch', { timeout: 20_000 }, () => {
  beforeEach(async () => {
    await initAnalytics();
    captureSpy.mockClear();
  });

  it('ui_language follows the active profile', async () => {
    await seed('local', { ui_language: 'ru' });
    await seed(ANN, { ui_language: 'ja' });
    await switchScopeForAuth(ANN);
    capture('probe');
    expect(lastEvent('probe')?.properties.ui_language).toBe('ja');
    await switchScopeForAuth(null);
    capture('probe');
    expect(lastEvent('probe')?.properties.ui_language).toBe('ru');
  });

  it('an opt-out made before signing in holds in the account, on disk and at once', async () => {
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].analytics_opt_out).toBe(true);
    identifyUser(ANN);
    capture('probe');
    expect(captureSpy).not.toHaveBeenCalled();
    expect(identifySpy).not.toHaveBeenCalled();
    await initAnalytics(); // the next launch
    capture('probe');
    expect(captureSpy).not.toHaveBeenCalled();
  });

  it('an account that opted out is not measured after signing in from a profile that did not', async () => {
    await seed(ANN, { analytics_opt_out: true });
    await switchScopeForAuth(ANN);
    identifyUser(ANN);
    capture('signed_in');
    expect(captureSpy).not.toHaveBeenCalled();
    expect(identifySpy).not.toHaveBeenCalled();
  });

  it('signing out of an opted-out account does not start measuring again', async () => {
    await seed('local', { analytics_opt_out: false });
    await seed(ANN, { analytics_opt_out: true });
    await switchScopeForAuth(ANN);
    identifyUser(ANN);
    await switchScopeForAuth(null);
    capture('signed_out');
    resetUser();
    capture('probe');
    expect(captureSpy).not.toHaveBeenCalled();
    expect((await saved('local')).analytics_opt_out).toBe(true);
  });

  it('account to account: the opt-out stays with its owner, and nothing is sent under their id', async () => {
    await seed(ANN, { analytics_opt_out: true });
    await switchScopeForAuth(ANN);
    identifyUser(ANN);
    await switchScopeForAuth(BOB);
    capture('probe'); // still attributed to Ann until the new sign-in is identified
    expect(captureSpy).not.toHaveBeenCalled();
    identifyUser(BOB);
    capture('probe');
    expect(lastEvent('probe')?.distinctId).toBe(BOB);
    expect(await saved(BOB)).not.toHaveProperty('analytics_opt_out');
  });

  it('an opt-out still applies when the new profile cannot be written', async () => {
    await setAnalyticsOptOut(true);
    failConfigWrites.on = true;
    await switchScopeForAuth(ANN);
    capture('probe');
    expect(captureSpy).not.toHaveBeenCalled();
  });
});

/**
 * Product call 261227: analytics turned off before signing in stays off.
 * "Accepted the terms" writes `analytics_opt_out: false` into an account, so
 * that value alone is not the player's own answer; using the switch is.
 */
describe('analytics turned off before signing in stays off', { timeout: 20_000 }, () => {
  beforeEach(async () => {
    await initAnalytics();
    captureSpy.mockClear();
    identifySpy.mockClear();
  });

  const nothingSent = (id: string): void => {
    identifyUser(id);
    capture('probe');
    expect(captureSpy).not.toHaveBeenCalled();
    expect(identifySpy).not.toHaveBeenCalled();
  };

  it('a new account: also after tapping Agree on the terms, and after a restart', async () => {
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(ANN);
    await agreeToTerms();
    nothingSent(ANN);
    expect((await saved(ANN)).analytics_opt_out).toBe(true);
    await initAnalytics(); // the next launch, still signed in
    nothingSent(ANN);
  });

  it('an existing account that accepted the terms before', async () => {
    await seed(ANN, { analytics_opt_out: false, preferred_name: 'Ann' });
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].analytics_opt_out).toBe(true);
    nothingSent(ANN);
    await initAnalytics();
    nothingSent(ANN);
  });

  it('an account where it was switched on earlier: the later choice wins', async () => {
    setActiveScope(ANN);
    await setAnalyticsOptOut(true);
    await setAnalyticsOptOut(false);
    await switchScopeForAuth(null);
    await new Promise((r) => setTimeout(r, 5));
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(ANN);
    captureSpy.mockClear();
    identifySpy.mockClear();
    nothingSent(ANN);
  });

  it('switched on in the account afterwards: signing out and in again leaves it on', async () => {
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(ANN);
    await new Promise((r) => setTimeout(r, 5));
    await setAnalyticsOptOut(false); // the switch in Settings, signed in
    await switchScopeForAuth(null);
    expect((await saved('local')).analytics_opt_out).toBe(true);
    await switchScopeForAuth(ANN);
    expect((await saved(ANN)).analytics_opt_out).toBe(false);
    capture('probe');
    expect(lastEvent('probe')).toBeDefined();
  });

  it('switched on in the account: signing in from a profile with the default leaves it on', async () => {
    setActiveScope(ANN);
    await setAnalyticsOptOut(false);
    setActiveScope('local');
    await switchScopeForAuth(ANN);
    expect((await saved(ANN)).analytics_opt_out).toBe(false);
    capture('probe');
    expect(lastEvent('probe')).toBeDefined();
  });

  it('an opt-out from a version that did not date it is the no of the player', async () => {
    await seed('local', { analytics_opt_out: true });
    await seed(ANN, { analytics_opt_out: false });
    await switchScopeForAuth(ANN);
    expect(seenAtPush[0].analytics_opt_out).toBe(true);
    nothingSent(ANN);
    await agreeToTerms();
    await initAnalytics();
    nothingSent(ANN);
  });

  it('that undated no is older than any dated choice: switched on in the account, it stays on', async () => {
    await seed('local', { analytics_opt_out: true });
    setActiveScope(ANN);
    await setAnalyticsOptOut(false);
    setActiveScope('local');
    await switchScopeForAuth(ANN);
    expect((await saved(ANN)).analytics_opt_out).toBe(false);
  });

  it('switched on in the account, then Agree on newer terms: signing out and in leaves it on', async () => {
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(ANN);
    await new Promise((r) => setTimeout(r, 5));
    await setAnalyticsOptOut(false);
    await agreeToTerms();
    await switchScopeForAuth(null);
    await switchScopeForAuth(ANN);
    expect((await saved(ANN)).analytics_opt_out).toBe(false);
    capture('probe');
    expect(lastEvent('probe')).toBeDefined();
  });

  it('switched off while signed out after a sign-out had left one behind: it is the player who said no', async () => {
    await seed(BOB, { analytics_opt_out: false });
    await seed(ANN, { analytics_opt_out: true });
    setActiveScope(ANN);
    await initAnalytics();
    await switchScopeForAuth(null); // leaves Ann's behind
    await setAnalyticsOptOut(false);
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(BOB);
    nothingSent(BOB);
  });

  it("another account's opt-out, left behind by its sign-out, does not switch this one off", async () => {
    await seed(BOB, { analytics_opt_out: false });
    await seed(ANN, { analytics_opt_out: true });
    setActiveScope(ANN);
    await initAnalytics();
    await switchScopeForAuth(null);
    await switchScopeForAuth(BOB);
    expect((await saved(BOB)).analytics_opt_out).toBe(false);
  });

  it('account to account: a switch used in the first stays there, also after Agree in the second', async () => {
    setActiveScope(ANN);
    await setAnalyticsOptOut(true);
    await switchScopeForAuth(BOB);
    await agreeToTerms();
    expect((await saved(BOB)).analytics_opt_out).not.toBe(true);
    expect((await saved(ANN)).analytics_opt_out).toBe(true);
  });
});

/**
 * Product call 270101: agreeing to new terms never switches analytics back on.
 * Before that, an opt-out made in the account itself was cleared by it.
 */
describe('agreeing to new terms leaves the analytics choice alone', { timeout: 20_000 }, () => {
  const probe = (id: string): boolean => {
    captureSpy.mockClear();
    identifyUser(id);
    capture('probe');
    return lastEvent('probe') !== undefined;
  };

  it('switched off in the account: stays off, at once and after a restart', async () => {
    setActiveScope(ANN);
    await initAnalytics();
    await setAnalyticsOptOut(true);
    const before = await saved(ANN);
    await agreeToTerms();
    expect(await saved(ANN)).toEqual(before);
    expect(await getAnalyticsOptOut()).toBe(true); // what Settings shows
    expect(probe(ANN)).toBe(false);
    await initAnalytics();
    expect(probe(ANN)).toBe(false);
  });

  it('stays off through several versions, signing out and in, and restarts in between', async () => {
    setActiveScope(ANN);
    await initAnalytics();
    await setAnalyticsOptOut(true);
    for (let version = 0; version < 3; version++) {
      await agreeToTerms();
      await switchScopeForAuth(null);
      expect(await getAnalyticsOptOut()).toBe(true);
      await initAnalytics();
      await switchScopeForAuth(ANN);
      expect((await saved(ANN)).analytics_opt_out).toBe(true);
      expect(probe(ANN)).toBe(false);
      await initAnalytics();
      expect(probe(ANN)).toBe(false);
    }
  });

  it('an opt-out made before signing in that could not be saved: agreeing does not switch it on', async () => {
    await initAnalytics();
    await setAnalyticsOptOut(true);
    failConfigWrites.on = true;
    await switchScopeForAuth(ANN);
    failConfigWrites.on = false;
    await agreeToTerms();
    expect(probe(ANN)).toBe(false);
  });

  it('never chose: on, as before, also after agreeing and a restart', async () => {
    setActiveScope(ANN);
    await initAnalytics();
    await agreeToTerms();
    expect((await saved(ANN)).analytics_opt_out).not.toBe(true);
    expect((await saved(ANN)).analytics_choice_at).toBeUndefined();
    expect(probe(ANN)).toBe(true);
    await initAnalytics();
    expect(probe(ANN)).toBe(true);
  });

  it("never chose, and agreed once: another account's opt-out on this device does not switch it off", async () => {
    await seed(ANN, { analytics_opt_out: true });
    setActiveScope(BOB);
    await initAnalytics();
    await agreeToTerms();
    await switchScopeForAuth(ANN);
    await switchScopeForAuth(null); // leaves Ann's opt-out behind
    await switchScopeForAuth(BOB);
    expect(probe(BOB)).toBe(true);
  });

  it('switched on in the account: stays on and keeps its date', async () => {
    setActiveScope(ANN);
    await initAnalytics();
    await setAnalyticsOptOut(true);
    await setAnalyticsOptOut(false);
    const before = await saved(ANN);
    await agreeToTerms();
    expect(await saved(ANN)).toEqual(before);
    expect(probe(ANN)).toBe(true);
  });
});
