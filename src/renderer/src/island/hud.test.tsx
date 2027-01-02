/** The parts on the bare town (T904), mounted as the player has them: labels, call, card, letters, hearts, tour, newcomers. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { emptyBook, type IslandAccountView, type Letter } from '@shared/islandAccount';
import { openPage, type MiniElement, type Page } from '../lib/miniDom.testutil';

const scenes = vi.hoisted(() => ({
  hit: (_: unknown): void => {}, over: (_: unknown): void => {},
  people: [] as { id: string; at?: string | null }[], walks: [] as string[], focus: [] as unknown[],
}));
vi.mock('./sceneFactory', () => ({
  createIslandScene: async () => {
    const none = (): void => {};
    return {
      setPeople: (p: typeof scenes.people) => { scenes.people = p; },
      setGrowth: async () => {}, firstPicture: async () => {}, where: () => null, placeAt: () => null, gesture: none, setView: none, setTime: none, setWinter: none, setPaused: none, setReducedMotion: none, setIdle: none, dispose: none,
      focus: (id: unknown) => { scenes.focus.push(id); },
      walk: async (id: string, to: unknown) => { scenes.walks.push(`${id} ${JSON.stringify(to)}`); return 'arrived'; },
      view: () => 'diagonal',
      screenPos: () => ({ x: 640, y: 300 }),
      buildingRects: () => [],
      on: (what: string, f: (h: unknown) => void) => {
        if (what === 'hit') scenes.hit = f;
        if (what === 'over') scenes.over = f;
        return none;
      },
    };
  },
}));
vi.mock('../components/UpdateRailButton', () => ({ UpdateRailButton: () => null }));
vi.mock('../components/PixelPortrait', () => ({ PixelPortrait: () => null }));
vi.mock('./hud/watchPicture', () => ({ drawWatch: () => undefined, W: 72, H: 40 }));
vi.mock('./look/Figure', () => ({ Figure: () => null }));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SUI = DEFAULT_CHARACTER_UUIDS.sui;
const who = (id: string, name: string, day = 1): Record<string, unknown> => ({ id, name, owner: 'me', is_default: false, created: `2026-01-0${day}` });
const PARTY = [who(SUI, 'Sui'), who('a', 'Ann', 2)];

let page: Page;
let cfg: Record<string, unknown>;
const track = vi.fn();
const account = {
  view: null as IslandAccountView | null,
  letters: null as Letter[] | null,
  read: vi.fn(async (_id: string) => {}),
  answer: vi.fn(async (_id: string, _body: string): Promise<unknown> => ({ ok: true, state: 'sent' })),
  act: vi.fn(async (_a: unknown) => null),
};
const viewWith = (o: Partial<IslandAccountView> = {}): IslandAccountView => ({ book: emptyBook(), points: {}, finished: [], days: 1, sync: 'saved', unread: 0, unsent: [], ...o });
const letter = (id: string, o: Partial<Letter> = {}): Letter => ({ id, title: `Title ${id}`, body: `Body ${id} <b>x</b>`, personal: false, lang: 'en', at: Date.UTC(2026, 11, 30), read: false, canAnswer: false, answers: [], ...o });

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_SEI_ISLAND', '1');
  for (const f of [track, account.read, account.answer, account.act]) f.mockClear();
  Object.assign(account, { view: viewWith(), letters: [] });
  Object.assign(scenes, { people: [], walks: [], focus: [] });
  cfg = { has_been_welcomed: true };
  page = await openPage(vi.stubGlobal, {
    track, town: undefined, charsListMerged: async () => ({ characters: [] }), charsOpenPrepare: async () => {},
    getConfig: async () => cfg, saveConfig: async (c: Record<string, unknown>) => { cfg = c; },
    userGetProfile: async () => ({ profilePicture: null }),
    quests: undefined,
    islandAccount: { look: async () => account.view, letters: async () => account.letters, read: account.read, answer: account.answer, act: account.act, take: async () => true, onChanged: () => () => {} },
  });
});
afterEach(async () => {
  await page.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const settle = (): Promise<void> => page.act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
async function open(seen: Record<string, unknown> | null = { tour: 'done', homes: [SUI, 'a'] }, party = PARTY, signedIn = true) {
  const { useUiStore: ui } = await import('../lib/stores/useUiStore');
  const { useIslandStore: isl } = await import('../lib/stores/useIslandStore');
  const { useDataStore: data } = await import('../lib/stores/useDataStore');
  const { useAuthStore: auth } = await import('../lib/stores/useAuthStore');
  const { default: IslandRoot } = await import('./IslandRoot');
  auth.setState({ state: signedIn ? { kind: 'signed_in', user: { id: 'me' } } : { kind: 'signed_out' } } as never);
  data.setState({ characters: party } as never);
  isl.getState().hydrate({ home_view: 'island', ...(seen ? { island_seen: seen } : {}) } as never);
  ui.setState({ view: { kind: 'home' }, homeTab: 'home' });
  function App(): React.ReactElement {
    const kind = ui((x) => x.view.kind);
    return <IslandRoot><p>{kind}</p></IslandRoot>;
  }
  await page.mount(<App />);
  await settle();
  return { ui: ui.getState, isl: isl.getState, data };
}
const box = (kind: string): MiniElement | null => page.find(`[data-island-box="${kind}"]`);
const shown = (): string[] => page.find('[aria-label="Places"]')!.querySelectorAll('[data-shown]').map((b) => b.textContent);
const parts = (): string[] => track.mock.calls.filter((c) => c[0] === 'island_part').map((c) => [c[1].part, c[1].step, c[1].what].filter(Boolean).join(' '));

describe('labels', () => {
  it('come with the mouse on a place, and all at once with "?"', async () => {
    const s = await open();
    expect(shown()).toEqual([]);
    await page.act(() => scenes.over({ kind: 'building', id: 'portal' }));
    expect(shown()).toEqual(['Big games']);
    await page.act(() => scenes.over(null));
    await page.click(page.find('[data-key="help"]'));
    expect(shown()).toHaveLength(13);
    await page.key('Escape');
    expect([shown(), s.isl().labels]).toEqual([[], false]);
  });
});

describe('call', () => {
  it('explains Backseat once in a lifetime, and starts the existing window for it', async () => {
    const s = await open();
    await page.click(page.find('[data-key="call"]'));
    expect(page.find('[data-first-help]')).not.toBeNull();
    await page.key('Escape');
    await page.click(page.find('[data-key="call"]'));
    expect(page.find('[data-first-help]')).toBeNull();
    await settle();
    expect(cfg.island_seen).toMatchObject({ hints: ['backseat'] });
    await page.click(page.find('[data-call-backseat]'));
    expect(page.find('[data-call-backseat]')!.getAttribute('aria-checked')).toBe('true');
    await page.click(page.find('[data-island-call]'));
    expect(s.ui().modal).toMatchObject({ kind: 'share-screen' });
    expect(s.isl().box).toBeNull();
  });
  it('without a model that sees, the switch is off and says why, and the call still goes', async () => {
    const s = await open();
    const { useUiStore } = await import('../lib/stores/useUiStore');
    await page.act(() => useUiStore.setState({ llmVision: 'no', llmModel: 'some-model' } as never));
    await page.click(page.find('[data-key="call"]'));
    expect(page.find('[data-call-backseat]')!.hasAttribute('disabled')).toBe(true);
    expect(page.find('[id="island-call-blind"]')!.textContent.length).toBeGreaterThan(10);
    await page.click(page.find('[data-island-call]'));
    expect(s.ui().view).toMatchObject({ kind: 'voice-call' });
  });
});

describe('the card', () => {
  it('shows either side, leaves out what is not known, and saves a new name', async () => {
    const s = await open();
    await page.click(page.find('[data-key="you"]'));
    expect(box('card')!.textContent).not.toMatch(/since/);
    await page.click(page.find('[data-card-side="pixel"]'));
    expect(account.act).toHaveBeenCalledWith({ do: 'show', show: 'pixel' });
    await page.click(page.find('[data-card-name]'));
    await page.type(box('card')!.querySelector('input'), 'Mika');
    await page.key('Enter');
    await settle();
    expect(cfg.preferred_name).toBe('Mika');
    expect(page.find('[data-key="you"]')!.textContent).toBe('MikaYour card');
    expect(s.isl().box?.kind).toBe('card');
  });
});

describe('letters', () => {
  it('reads the newest, answers it, and shows what was not sent', async () => {
    account.letters = [letter('l2', { personal: true, canAnswer: true }), letter('l1', { read: true })];
    account.view = viewWith({ unread: 1, unsent: [{ id: 'x', letter: 'gone', body: 'my lost words', at: 1, state: 'refused' }] });
    const s = await open();
    expect(page.button('Letters, 1 new')).not.toBeNull();
    await page.click(page.find('[data-key="letter"]'));
    await settle();
    expect(page.find('article')!.textContent).toContain('Body l2 <b>x</b>');
    expect(page.find('article')!.querySelector('b')).toBeNull();
    expect(account.read).toHaveBeenCalledWith('l2');
    expect(page.button('Letters, 1 new')).toBeNull();
    const field = (): MiniElement | null => page.find('[data-letter-answer]');
    await page.type(field(), 'see https://a.example');
    await page.click(page.find('[data-letter-send]'));
    expect(page.find('[role="alert"]')!.textContent).toMatch(/links/);
    expect(account.answer).not.toHaveBeenCalled();
    account.answer.mockResolvedValueOnce({ ok: false, why: 'not_taken' });
    await page.type(field(), 'Thank you');
    await page.click(page.find('[data-letter-send]'));
    await settle();
    expect([page.find('[role="alert"]')!.textContent, field()!.value]).toEqual(['This text could not be sent. Try other words.', 'Thank you']);
    await page.click(page.find('[data-letter-send]'));
    await settle();
    expect(field()!.value).toBe('');
    await page.click(page.find('[data-letter="not-sent"]'));
    expect(page.find('article')!.textContent).toContain('my lost words');
    expect(page.find('[data-answer-copy]')).not.toBeNull();
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/Thank you|lost words|a\.example/);
    await page.click(page.find('[data-letter="l1"]'));
    expect(field()).toBeNull();
    expect(s.isl().box?.kind).toBe('letters');
  });
  it('says what is the matter without any', async () => {
    const words = async (o: Partial<IslandAccountView>, letters: Letter[] | null = []): Promise<string> => {
      const { readAccount } = await import('./hud/useIslandAccount');
      Object.assign(account, { view: viewWith(o), letters });
      await page.act(() => readAccount());
      return page.find('[data-island-box="letters"] [role="status"]')!.textContent;
    };
    await open();
    await page.click(page.find('[data-key="letter"]'));
    expect(await words({})).toMatch(/^No letters yet/);
    expect(await words({ sync: 'waiting' })).toMatch(/Looking/);
    expect(await words({ sync: 'offline' })).toMatch(/cannot be reached/);
    expect(await words({ sync: 'newer' })).toMatch(/Update Sei/);
  });
  it('signed out: that they need an account', async () => {
    account.view = viewWith({ sync: 'local' });
    await open(undefined, PARTY, false);
    await page.click(page.find('[data-key="letter"]'));
    expect(page.find('[data-letters-signed-out]')!.textContent).toMatch(/need a Sei account/);
  });
});

describe('hearts', () => {
  it('nothing without points, then the number, and a new level once', async () => {
    const s = await open();
    const quick = (): Promise<void> => page.act(() => scenes.hit({ kind: 'person', id: 'a' }));
    await quick();
    expect(page.find('[data-heart]')).toBeNull();
    const { readAccount } = await import('./hud/useIslandAccount');
    account.view = viewWith({ points: { a: 30 } });
    await page.act(() => readAccount());
    expect(page.find('[data-heart]')!.getAttribute('data-heart')).toBe('2');
    await page.act(() => s.isl().setBox(null));
    // What was there before the first look is not told.
    expect(page.find('[data-level-up]')).toBeNull();
    expect(s.isl().seen?.levels).toEqual({ a: 2 });
    account.view = viewWith({ points: { a: 90 } });
    await page.act(() => readAccount());
    expect(page.find('[data-level-up]')!.textContent).toMatch(/Good company/);
    await page.click(page.find('[data-level-up]')!.querySelector('button'));
    await page.act(() => readAccount());
    expect([page.find('[data-level-up]'), s.isl().seen?.levels]).toEqual([null, { a: 3 }]);
  });
});

describe('the tour', () => {
  const step = (): string | null => page.find('[data-island-tour]')?.getAttribute('data-island-tour') ?? null;
  const next = (): Promise<void> => page.click(page.find('[data-tour-next]'));
  const sui = (): unknown => scenes.people.find((p) => p.id === SUI)?.at;

  it('goes through every place with her, and is over for good', async () => {
    const s = await open(null);
    const been: [string | null, unknown][] = [];
    for (let i = 0; i < 8; i++) {
      been.push([step(), sui()]);
      await next();
    }
    expect(been).toEqual([['hello', 'yourHouse'], ['talk', 'campfire'], ['terminal', 'terminal'], ['workshop', 'workshop'], ['backseat', 'tower'], ['play', 'portal'], ['guild', 'guild'], ['end', 'yourHouse']]);
    expect([step(), s.isl().seen?.tour]).toEqual([null, 'done']);
    await settle();
    expect(cfg.island_seen).toMatchObject({ tour: 'done' });
    expect(parts().at(-1)).toBe('tour used end');
  });
  it('goes on after a restart, and doing what she says is as good as Next', async () => {
    const s = await open({ tour: 'talk', homes: [SUI, 'a'] });
    expect(step()).toBe('talk');
    await page.click(page.find('[data-key="chat"]'));
    expect(step()).toBeNull();
    await page.act(() => s.ui().navigate({ kind: 'home' }));
    expect(step()).toBe('terminal');
    // Something else keeps the step.
    await page.act(() => s.ui().navigate({ kind: 'settings' }));
    await page.act(() => s.ui().navigate({ kind: 'home' }));
    expect(step()).toBe('terminal');
    await page.click(page.button("Meet other people's companions"));
    expect([s.ui().view.kind, s.ui().homeTab]).toEqual(['home', 'world']);
  });
  it('without her, it is the others the player can talk to', async () => {
    await open({ tour: 'talk', homes: ['a'] }, PARTY.filter((c) => c.id !== SUI));
    expect(page.find('[data-island-tour]')?.textContent).toContain('everyone who lives here');
    await page.click(page.find('[data-key="chat"]'));
    expect(step()).toBeNull();
  });
  it('can be left at any step, also without her or anybody', async () => {
    const s = await open({ tour: 'backseat' }, []);
    expect(step()).toBe('backseat');
    expect(page.find('[data-island-tour]')?.textContent).toContain('your companion sees your screen');
    await page.click(page.find('[data-tour-skip]'));
    expect([step(), s.isl().seen?.tour]).toEqual([null, 'done']);
    expect(parts()).toContain('tour closed backseat');
  });
});

describe('the island on the desktop', () => {
  const desk = { now: { supported: true, on: false, state: 'off', displays: null, moved: false } as Record<string, unknown>, tell: (_: unknown): void => {} };
  const push = (o: Record<string, unknown>): Promise<void> => page.act(() => desk.tell((desk.now = { ...desk.now, ...o })));
  const toast = (): string | undefined => page.find('[role="status"]')?.textContent;
  async function withDesk() {
    desk.now = { supported: true, on: false, state: 'off', displays: null, moved: false };
    const { sei } = await import('../lib/ipcClient');
    (sei as unknown as Record<string, unknown>).islandDesktop = {
      status: async () => desk.now,
      set: async (c: { on?: boolean }) => (desk.now = { ...desk.now, on: c.on, state: c.on ? 'starting' : 'off' }),
      onChanged: (f: (s: unknown) => void) => { desk.tell = f; return () => {}; },
    };
    await open();
    await page.click(page.find('[data-key="desktop"]'));
    await settle();
  }
  it('says that it is there only once it is', async () => {
    await withDesk();
    expect(toast()).toBeUndefined();
    await push({ state: 'on' });
    expect(toast()).toContain('The island is on your desktop now');
  });
  it('says why it is not', async () => {
    await withDesk();
    await push({ state: 'failed', failure: 'spawn_failed' });
    expect(toast()).toContain('could not be shown');
  });
  it('says that a companion has the only screen', async () => {
    await withDesk();
    await push({ state: 'waiting' });
    expect(toast()).toContain('comes back when they leave');
  });
  it('does not speak up later by itself', async () => {
    await withDesk();
    await page.click(page.find('[data-key="desktop"]'));
    expect(toast()).toContain('left your desktop');
    await push({ on: true, state: 'on' });
    expect(toast()).toContain('left your desktop');
  });
});

describe('somebody new', () => {
  it('comes from the Terminal, and is marked until the player was with them', async () => {
    const s = await open();
    await page.act(() => s.data.setState({ characters: [...PARTY, who('b', 'Bo', 3)] } as never));
    expect(shown()).toEqual(['Bo moved in']);
    const { useUiStore } = await import('../lib/stores/useUiStore');
    await settle();
    await new Promise((ok) => setTimeout(ok, 1800));
    await settle();
    expect(scenes.focus).toContain('b');
    await page.act(() => useUiStore.getState().navigate({ kind: 'character', id: 'b' }));
    await page.act(() => useUiStore.getState().navigate({ kind: 'home' }));
    expect(shown()).toEqual([]);
    expect(s.isl().seen?.homes).toContain('b');
  });
});
