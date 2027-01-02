/**
 * The island's shell mounted as the player has it (T845): PanelHost, Town with
 * a stand-in scene, the controls, and the return tile. Escape, the boxes, the
 * keyboard, and what stays open when the graphics go.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createPortal } from 'react-dom';
import { openPage, MiniEvent, type MiniElement, type Page } from '../lib/miniDom.testutil';

/** The scene the town talks to: it draws nothing and says what was asked of it. */
const scenes = vi.hoisted(() => ({
  made: 0, fail: false, first: Promise.resolve(), hit: (_: unknown): void => {}, rest: (_id: string, _r: 'arrived' | 'stuck'): void => {}, over: (_: unknown): void => {}, walks: [] as string[], paused: [] as boolean[], drawn: null as null | (() => void),
  people: [] as { id: string; at?: string | null; follows?: string }[], where: {} as Record<string, { place: string | null; moving: boolean }>, did: [] as string[], view: 'diagonal', grown: [] as unknown[],
}));
vi.mock('./sceneFactory', () => ({
  createIslandScene: async () => {
    scenes.made++;
    if (scenes.fail) throw new Error('no graphics');
    const none = (): void => {};
    return {
      setPeople: (p: typeof scenes.people) => { scenes.people = p; },
      setGrowth: async (g: unknown) => { if (g) scenes.grown.push(g); },
      where: (id: string) => scenes.where[id] ?? null,
      placeAt: () => null,
      gesture: (id: string, g: string) => { scenes.did.push(`${id} ${g}`); },
      setView: (v: string) => { scenes.view = v; }, focus: none, setTime: none, setWinter: none, setPaused: (b: boolean) => { scenes.paused.push(b); }, setReducedMotion: none, dispose: none, firstPicture: () => scenes.first,
      walk: async (id: string, to: unknown) => { scenes.walks.push(`${id} ${JSON.stringify(to)}`); return 'arrived'; },
      view: () => scenes.view,
      screenPos: () => ({ x: 640, y: 300 }),
      buildingRects: () => [],
      on: (what: string, f: (h: unknown) => void) => {
        if (what === 'hit') scenes.hit = f;
        if (what === 'rest') scenes.rest = f as typeof scenes.rest;
        if (what === 'over') scenes.over = f;
        if (what === 'drawn') scenes.drawn = f as () => void;
        return none;
      },
    };
  },
}));
vi.mock('../components/UpdateRailButton', () => ({ UpdateRailButton: () => null }));
// Draws pixels: the small DOM has no canvas.
vi.mock('./hud/watchPicture', () => ({ drawWatch: () => undefined, W: 72, H: 40 }));
vi.mock('../components/PixelPortrait', () => ({ PixelPortrait: () => null }));

// The first test loads half the app; a busy machine needs a while for that.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ME = 'me';
const who = (id: string, name: string): Record<string, unknown> => ({ id, name, owner: ME, is_default: false, created: `2026-01-0${id.length}` });
const PARTY = [who('a', 'Ann'), who('bb', 'Ben')];

let page: Page;
const track = vi.fn();
const merged = vi.fn(async () => ({ characters: [] as unknown[] }));

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_SEI_ISLAND', '1');
  track.mockClear();
  merged.mockClear();
  merged.mockResolvedValue({ characters: [] });
  scenes.made = 0;
  scenes.fail = false;
  scenes.first = Promise.resolve();
  Object.assign(scenes, { people: [], where: {}, did: [], view: 'diagonal', grown: [], walks: [], paused: [], drawn: null });
  page = await openPage(vi.stubGlobal, { track, town: undefined, islandAccount: undefined, quests: undefined, charsListMerged: merged, getConfig: async () => ({ has_been_welcomed: true }), saveConfig: async () => {} });
});
afterEach(async () => {
  await page.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Stores = {
  ui: typeof import('../lib/stores/useUiStore')['useUiStore'];
  island: typeof import('../lib/stores/useIslandStore')['useIslandStore'];
  data: typeof import('../lib/stores/useDataStore')['useDataStore'];
  voice: typeof import('../lib/stores/useVoiceStore')['useVoiceStore'];
  auth: typeof import('../lib/stores/useAuthStore')['useAuthStore'];
};

/** The app from the shell down: one screen per view, and the tile above everything, as in App.tsx. */
async function open(screens: Partial<Record<string, React.ReactElement>> = {}, party = PARTY): Promise<Stores> {
  const s: Stores = {
    ui: (await import('../lib/stores/useUiStore')).useUiStore,
    island: (await import('../lib/stores/useIslandStore')).useIslandStore,
    data: (await import('../lib/stores/useDataStore')).useDataStore,
    voice: (await import('../lib/stores/useVoiceStore')).useVoiceStore,
    auth: (await import('../lib/stores/useAuthStore')).useAuthStore,
  };
  const { default: IslandRoot } = await import('./IslandRoot');
  const { MiniTile } = await import('../components/MiniTile');
  const { useIslandOn, useTellIslandShown } = await import('../lib/stores/useIslandStore');
  s.auth.setState({ state: { kind: 'signed_in', user: { id: ME } } } as never);
  s.data.setState({ characters: party } as never);
  s.island.setState({ homeView: 'island' });
  s.ui.setState({ view: { kind: 'home' }, homeTab: 'home' });
  function App(): React.ReactElement {
    const kind = s.ui((x) => x.view.kind);
    const on = useIslandOn();
    useTellIslandShown(on);
    const screen = screens[kind] ?? <p data-screen={kind}>{kind}</p>;
    return !on ? <main data-classic="true">{screen}</main> : (
      <>
        <IslandRoot>{screen}</IslandRoot>
        <MiniTile />
      </>
    );
  }
  await page.mount(<App />);
  return s;
}
const panel = (): string | null => page.find('[data-island-panel]')?.getAttribute('data-island-panel') ?? null;
const focused = (): string | null => page.document.activeElement.getAttribute('data-key') ?? page.document.activeElement.getAttribute('role');
const call = (s: Stores): Promise<void> => page.act(() => s.voice.setState({ participants: ['a'], status: 'live' } as never));
const loseGraphics = (): Promise<void> => page.act(() => page.find('canvas')!.dispatchEvent(new MiniEvent('webglcontextlost', false)));

function Form({ kind }: { kind?: string }): React.ReactElement {
  const [text, setText] = React.useState('');
  return <input type={kind} data-form="true" value={text} onChange={(e) => setText(e.target.value)} />;
}

describe('Escape', () => {
  it('closes a screen that holds nothing, and goes back first when there is a way back', async () => {
    const s = await open();
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'a' }));
    await page.act(() => s.ui.getState().navigate({ kind: 'character', id: 'a' }));
    await page.key('Escape');
    expect(panel()).toBe('chat');
    await page.key('Escape');
    expect(panel()).toBeNull();
  });
  it('never throws away a new companion that is half written', async () => {
    const s = await open({ 'add-character': <Form /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'add-character' }));
    await page.type(page.find('[data-form]'), 'A pirate who hates the sea');
    for (let i = 0; i < 3; i++) await page.key('Escape');
    expect(panel()).toBe('add-character');
    expect(page.find('[data-form]')?.value).toBe('A pirate who hates the sea');
  });
  it('keeps any other screen open while a field in it holds typed text', async () => {
    const s = await open({ settings: <Form />, 'coming-soon': <Form />, chat: <Form /> });
    for (const view of [{ kind: 'settings' }, { kind: 'coming-soon' }, { kind: 'chat', characterId: 'a' }] as const) {
      await page.act(() => s.ui.getState().navigate(view));
      await page.type(page.find('[data-form]'), 'sk-12');
      for (let i = 0; i < 3; i++) await page.key('Escape');
      expect(panel()).toBe(view.kind);
      await page.type(page.find('[data-form]'), '');
      await page.key('Escape');
      await page.key('Escape');
      expect(panel(), `${view.kind}, emptied again`).toBeNull();
    }
  });
  it('keeps a page open while its save bar is up or a file waits to be sent', async () => {
    const s = await open({ character: <div data-save-bar="true" />, chat: <div data-unsaved="true" /> });
    for (const view of [{ kind: 'character', id: 'a' }, { kind: 'chat', characterId: 'a' }] as const) {
      await page.act(() => s.ui.getState().navigate(view));
      await page.key('Escape');
      expect(panel()).toBe(view.kind);
    }
  });
  it('a search, a field that saves on its own, or an editor just saved does not hold the screen', async () => {
    const s = await open({
      settings: <div data-saves-itself="true"><Form /></div>, 'coming-soon': <Form kind="search" />, character: <section data-editor="true"><Form /></section>,
    });
    for (const view of [{ kind: 'settings' }, { kind: 'coming-soon' }, { kind: 'character', id: 'a' }] as const) {
      const { kind } = view;
      await page.act(() => s.ui.getState().navigate(view));
      await page.type(page.find('[data-form]'), 'Sam');
      await page.key('Escape');
      expect(panel(), 'the first press leaves the field').toBe(kind);
      await page.key('Escape');
      expect(panel()).toBeNull();
    }
  });
  it('that closes the hint on a page leaves the page', async () => {
    const { RegenHint } = await import('../components/RegenHint');
    const closed = vi.fn();
    function Look(): React.ReactElement {
      const [hint, setHint] = React.useState(true);
      return <span>{hint ? <RegenHint onClose={() => { closed(); setHint(false); }} onOutside={() => {}} onRegenerate={() => {}} /> : null}</span>;
    }
    const s = await open({ character: <Look /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'character', id: 'a' }));
    await page.key('Escape');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(panel()).toBe('character');
    await page.key('Escape');
    expect(panel()).toBeNull();
  });
  it('that closes the room editor on a page leaves the page', async () => {
    const { RoomEditor } = await import('../components/seilink/RoomEditor');
    const closed = vi.fn();
    const source = { packs: async () => [], load: async () => null, save: async (r: unknown) => r };
    function Room(): React.ReactElement {
      const [on, setOn] = React.useState(true);
      return <span>{on ? <RoomEditor inline source={source as never} onClose={() => { closed(); setOn(false); }} /> : null}</span>;
    }
    const s = await open({ character: <Room /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'character', id: 'a' }));
    await page.key('Escape');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(panel()).toBe('character');
  });
  it('typed in a field of the room editor stays there', async () => {
    const s = await open({ character: <div data-room-editor="1"><Form /></div> });
    await page.act(() => s.ui.getState().navigate({ kind: 'character', id: 'a' }));
    await page.act(() => page.find('[data-form]')!.focus());
    await page.key('Escape');
    expect(panel()).toBe('character');
  });
  it('that somebody else used and stopped is not used twice', async () => {
    const s = await open({ settings: <button type="button" data-tip="true" onKeyDown={(e) => e.stopPropagation()} /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'settings' }));
    await page.act(() => page.find('[data-tip]')!.focus());
    await page.key('Escape');
    expect(panel()).toBe('settings');
  });
  it('closes a quick chat and keeps what was typed for the next time', async () => {
    await open();
    await page.click(page.button('Ann'));
    await page.type(page.find('[data-island-quick-chat] input'), 'are you');
    await page.key('Escape');
    await page.key('Escape');
    expect(page.find('[data-island-quick-chat]')).toBeNull();
    await page.click(page.button('Ann'));
    expect(page.find('[data-island-quick-chat] input')?.value).toBe('are you');
    await page.click(page.button('Ben'));
    expect(page.find('[data-island-quick-chat] input')?.value).toBe('');
  });
});

describe('the return tile and the town', () => {
  const tile = (): MiniElement | null => page.document.querySelectorAll('button').find((b) => b.textContent === 'Call' && !b.hasAttribute('data-key') && !b.closest('[data-island-quick-chat]') && !b.className.includes('ico')) ?? null;
  it('steps aside for a box over a building, and comes back', async () => {
    const s = await open();
    await call(s);
    expect(tile()).not.toBeNull();
    await page.act(() => scenes.hit({ kind: 'building', id: 'workshop' }));
    expect(tile()).toBeNull();
    await page.key('Escape');
    expect(tile()).not.toBeNull();
  });
});

describe('the line under a clicked companion', () => {
  const quick = (): MiniElement => page.find('[data-island-quick-chat]')!;
  const names = (): string[] => quick().querySelectorAll('button').map((b) => b.getAttribute('aria-label') ?? '');
  const of = (name: string): MiniElement => quick().querySelectorAll('button').find((b) => b.getAttribute('aria-label') === name)!;
  it('has the face, the field, send, chat, call and play in the order of the Tab key, each with a name, and no words', async () => {
    await open();
    await page.click(page.button('Ann'));
    expect(names()).toEqual(["Open Ann's profile", 'Send', 'Chat', 'Call', 'Play']);
    expect(quick().querySelectorAll('button,input').map((e) => e.tagName.toLowerCase())).toEqual(['button', 'input', 'button', 'button', 'button', 'button']);
    for (const b of quick().querySelectorAll('button')) expect([b.getAttribute('title'), b.textContent, b.hasAttribute('tabindex')]).toEqual([b.getAttribute('aria-label'), '', false]);
    expect(page.document.activeElement).toBe(quick().querySelector('input'));
  });
  it('the face opens their page, and closing that gives the focus back', async () => {
    await open();
    await page.act(() => page.button('Ann')!.focus());
    await page.click(page.button('Ann'));
    await page.click(of("Open Ann's profile"));
    expect([panel(), page.find('[data-island-quick-chat]')]).toEqual(['character', null]);
    await page.key('Escape');
    expect([panel(), focused()]).toEqual([null, 'face:a']);
  });
  it('with the playtime used up, the line over her has the way to the plans under it; any other line has none', async () => {
    const s = await open();
    const { useChatStore } = await import('../lib/stores/useChatStore');
    const { useCreditsStore } = await import('../lib/stores/useCreditsStore');
    const line = (id: string): Promise<void> => page.act(() => useChatStore.setState({ messages: { a: [{ id, role: 'system', text: 'Used up.', ts: 1 }] } } as never));
    const up = (): MiniElement | null => page.find('[data-quick-upgrade]');
    await page.click(page.button('Ann'));
    await line('local-err-net-1');
    expect(up()).toBeNull();
    await line('local-err-allowance-1');
    expect(up()?.textContent).toBe('Upgrade');
    await page.act(() => useCreditsStore.setState({ plan: 'party' } as never));
    expect(up()?.textContent).toBe('Top up');
    await page.act(() => useCreditsStore.setState({ plan: 'free' } as never));
    await page.click(up());
    expect([panel(), s.ui.getState().view]).toEqual(['credits', { kind: 'credits', from: 'cap_popup' }]);
    expect(page.find('[data-island-quick-chat]')).toBeNull();
  });
  it('send sleeps until there is something to send', async () => {
    const s = await open();
    const { useChatStore } = await import('../lib/stores/useChatStore');
    const send = vi.fn(async () => {});
    await page.act(() => useChatStore.setState({ send } as never));
    await page.click(page.button('Ann'));
    expect(of('Send').hasAttribute('disabled')).toBe(true);
    await page.type(quick().querySelector('input'), '  ');
    expect(of('Send').hasAttribute('disabled')).toBe(true);
    await page.type(quick().querySelector('input'), 'come with me ');
    expect(of('Send').hasAttribute('disabled')).toBe(false);
    await page.click(of('Send'));
    expect(send.mock.calls).toEqual([['a', 'come with me', undefined, undefined, { typed: true }]]);
    expect([of('Send').hasAttribute('disabled'), s.island.getState().drafts.a]).toEqual([true, '']);
    expect(page.document.activeElement).toBe(quick().querySelector('input'));
  });
  it('Escape leaves typed words first, then closes, keeps them, and gives the focus back', async () => {
    await open();
    await page.act(() => page.button('Ann')!.focus());
    await page.click(page.button('Ann'));
    await page.type(quick().querySelector('input'), 'hey');
    await page.key('Escape');
    expect(page.find('[data-island-quick-chat]')).not.toBeNull();
    await page.key('Escape');
    expect([page.find('[data-island-quick-chat]'), focused()]).toEqual([null, 'face:a']);
    await page.click(page.button('Ann'));
    expect((quick().querySelector('input') as unknown as { value: string }).value).toBe('hey');
  });
  it('chat and play open theirs, and Escape in the empty field closes the line', async () => {
    const s = await open();
    await page.click(page.button('Ben'));
    await page.click(of('Play'));
    expect(s.ui.getState().modal).toMatchObject({ kind: 'games-picker', characterId: 'bb' });
    await page.act(() => s.ui.getState().closeModal());
    await page.click(page.button('Ben'));
    await page.key('Escape');
    expect(page.find('[data-island-quick-chat]')).toBeNull();
    await page.click(page.button('Ben'));
    await page.click(of('Chat'));
    expect(s.ui.getState().view).toMatchObject({ kind: 'chat', characterId: 'bb' });
  });
});

describe('the other view', () => {
  it('one quiet button without a word goes there and back, and leaves while a companion is clicked or a page is open', async () => {
    const s = await open();
    const view = (): MiniElement | null => page.find('[data-key="view"]');
    expect([view()!.getAttribute('aria-label'), view()!.getAttribute('title'), view()!.textContent, view()!.hasAttribute('tabindex')]).toEqual(['Flat or diagonal view', null, 'View angle', false]);
    await page.click(view());
    expect(scenes.view).toBe('flat');
    await page.click(view());
    expect(scenes.view).toBe('diagonal');
    expect(page.document.querySelectorAll('button').filter((b) => /Turn the town/.test(b.getAttribute('aria-label') ?? ''))).toEqual([]);
    await page.click(page.button('Ann'));
    expect(view()).toBeNull();
    await page.key('Escape');
    await page.act(() => s.ui.getState().navigate({ kind: 'settings' }));
    expect(view()).toBeNull();
  });
});

describe('a new companion that is half written', () => {
  /** The form as the frame knows it: its own Back, and what would be lost. */
  async function creating(): Promise<{ s: Stores; write(v: string): Promise<void>; formBack(): Promise<void>; close(): Promise<void>; dialog(): MiniElement | null; choose(n: number): Promise<void> }> {
    const { usePanelFrame } = await import('../lib/panelFrame');
    function Create(): React.ReactElement {
      const frame = usePanelFrame();
      const [text, setText] = React.useState('');
      React.useEffect(() => { frame?.setUnsaved(text !== ''); return () => frame?.setUnsaved(false); }, [frame, text]);
      return <><input data-form="true" value={text} onChange={(e) => setText(e.target.value)} /><button data-form-back="true" onClick={() => frame?.back()} /></>;
    }
    const s = await open({ 'add-character': <Create /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'awaken' }));
    await page.act(() => s.ui.getState().navigate({ kind: 'add-character' }));
    const dialog = (): MiniElement | null => page.find('[aria-modal="true"]');
    return {
      s, dialog, write: (v) => page.type(page.find('[data-form]'), v), formBack: () => page.click(page.find('[data-form-back]')), close: () => page.click(page.find('[data-island-close]')),
      choose: (n) => page.click(dialog()!.querySelectorAll('button')[n]),
    };
  }
  it('has one way back, that of the form; a page before it keeps the arrow', async () => {
    const { s } = await creating();
    expect(page.find('[data-island-back]')).toBeNull();
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'a' }));
    await page.act(() => s.ui.getState().navigate({ kind: 'character', id: 'a' }));
    expect(page.find('[data-island-back]')).not.toBeNull();
  });
  it('Close asks first, and staying keeps every word', async () => {
    const f = await creating();
    await f.write('A pirate who hates the sea');
    await f.close();
    expect(f.dialog()).not.toBeNull();
    await f.choose(0);
    expect([f.dialog(), panel(), page.find('[data-form]')?.value]).toEqual([null, 'add-character', 'A pirate who hates the sea']);
    await f.close();
    await f.choose(1);
    expect([f.dialog(), panel()]).toEqual([null, null]);
  });
  it('so does its Back when that leaves the form, to where the player came from', async () => {
    const f = await creating();
    await f.write('x');
    await f.formBack();
    await f.choose(1);
    expect(panel()).toBe('awaken');
  });
  it('nothing is asked when nothing was typed', async () => {
    const f = await creating();
    await f.close();
    expect([f.dialog(), panel()]).toEqual([null, null]);
  });
});

describe('quick chat', () => {
  it('goes when she is removed from elsewhere, and the corner buttons are back', async () => {
    const s = await open();
    await page.act(() => s.island.getState().setBox({ kind: 'quick-chat', characterId: 'a' }));
    expect(page.find('[data-key="settings"]')).toBeNull();
    await page.act(() => s.data.setState({ characters: [PARTY[1]] } as never));
    expect(s.island.getState().box).toBeNull();
    expect(page.find('[data-key="settings"]')).not.toBeNull();
  });
  it('stays when somebody else is removed', async () => {
    const s = await open();
    await page.act(() => s.island.getState().setBox({ kind: 'quick-chat', characterId: 'a' }));
    await page.act(() => s.data.setState({ characters: [PARTY[0]] } as never));
    expect(s.island.getState().box).toEqual({ kind: 'quick-chat', characterId: 'a' });
  });
});

describe('the quest book in the guild', () => {
  const quest = (id: string, more: object = {}): object => ({ id, chapter: id.split('.')[0], state: 'open', points: 20, canReset: false, who: [], titles: [], ...more });
  const BOOK = {
    quests: [quest('chess.end'), quest('chess.win'), quest('minecraft.diamond'), quest('stardew.fish', { state: 'needs', needs: 'stardew_mod' })],
    titles: [{ id: 'chess.bronze', set: 'chess', rank: 'bronze', state: 'open', progress: { have: 2, of: 3 } }, { id: 'island.bronze', set: 'island', rank: 'bronze', state: 'won', at: 5, progress: { have: 3, of: 3 } }],
    worn: null, days: 3, ask: null,
  };
  const asked: unknown[] = [];
  let told: (d: object) => void = () => {};
  const visit = async (book: object | null = BOOK, party = PARTY): Promise<Stores> => {
    asked.length = 0;
    Object.assign(page.window.sei as object, {
      quests: {
        look: async () => book,
        reset: async (id: string) => { asked.push(['reset', id]); return { code: 'ok', view: book }; },
        wear: async (id: string | null) => { asked.push(['wear', id]); return { code: 'ok', view: { ...book, worn: id } }; },
        iAm: async (name: string | null) => { asked.push(['i am', name]); return { ...book, ask: null }; },
        onDone: (f: typeof told) => { told = f; return () => {}; },
      },
    });
    const s = await open({}, party);
    await page.act(() => scenes.hit({ kind: 'building', id: 'guild' }));
    return s;
  };
  const shown = (): (string | null)[] => ['quests', 'quest', 'quest-state'].map((k) => page.find(`[data-${k}]`)?.getAttribute(`data-${k}`) ?? null);
  const text = (sel: string): string => page.find(sel)?.textContent ?? '';
  it('opens with what comes next, and a game opens on one press and closes with Escape before the book does', async () => {
    await visit();
    expect([panel(), ...shown()]).toEqual(['quests', 'all', 'chess.end', 'open']);
    expect(text('[data-quest-group="arcade"]')).toContain('0 of 2');
    await page.click(page.find('[data-quest-group="arcade"]'));
    expect(shown()[0]).toBe('arcade');
    await page.click(page.find('[data-quest-row="chess.win"]'));
    expect(shown()[1]).toBe('chess.win');
    expect(text('[data-quest-title]')).toContain('yours after this quest');
    await page.key('Escape');
    expect([panel(), shown()[0]]).toEqual(['quests', 'all']);
    await page.key('Escape');
    expect(panel()).toBeNull();
  });
  it('starts a quest with the companion that is chosen', async () => {
    const s = await visit();
    await page.click(page.find('[data-quest-group="minecraft"]'));
    await page.click(page.find('[data-companions]')!.querySelectorAll('button')[1]);
    await page.click(page.find('[data-quest-go]'));
    // Her chat, with the world she comes into.
    expect(s.ui.getState().view).toMatchObject({ kind: 'chat', characterId: 'bb' });
  });
  it('says when and with whom something was done, and opens it again', async () => {
    await visit({ ...BOOK, quests: [quest('chess.end', { state: 'done', at: Date.UTC(2026, 11, 24, 12), who: ['a', 'bb', 'gone'], canReset: true }), quest('chess.win')] });
    await page.click(page.find('[data-quest-group="arcade"]'));
    await page.click(page.find('[data-quest-row="chess.end"]'));
    expect(text('[data-quest-when]')).toBe('December 24, 2026, with Ann and Ben');
    expect(page.find('[data-quest-go]')).toBeNull();
    await page.click(page.find('[data-quest-again]'));
    expect(asked).toEqual([['reset', 'chess.end']]);
  });
  it('asks once which player you are, here and nowhere else, and lets you put it right', async () => {
    await visit({ ...BOOK, ask: { game: 'minecraft', names: ['Steve', 'Alex'] } });
    expect(text('[data-who-are-you] p')).toBe('Who are you in Minecraft?');
    await page.click(page.button('Alex'));
    expect(text('[data-who-are-you] p')).toBe('You are Alex in Minecraft.');
    await page.click(page.button('Change'));
    await page.click(page.button('None of these'));
    expect(asked).toEqual([['i am', 'Alex'], ['i am', null]]);
  });
  it('puts a won title on and takes it off; one that is not won has no button', async () => {
    await visit();
    await page.click(page.find('[data-quest-tab="titles"]'));
    await page.click(page.find('[data-wear="island.bronze"]'));
    await page.click(page.find('[data-wear="off"]'));
    expect(asked).toEqual([['wear', 'island.bronze'], ['wear', null]]);
    await page.click(page.find('[data-title="chess.bronze"]'));
    expect(page.find('[data-wear]')).toBeNull();
    expect(text('aside')).toMatch(/Chess: (all )?3 quests/);
  });
  it('has a first step for somebody without companions', async () => {
    const s = await visit(BOOK, []);
    expect(page.find('[data-companions]')).toBeNull();
    await page.click(page.find('[data-quest-go]'));
    expect(s.ui.getState().modal ?? s.ui.getState().view).toMatchObject({ kind: 'awaken' });
  });
  it('says it when the book cannot be read', async () => {
    await visit(null);
    expect(text('[data-quest-book]')).toContain('The quest book does not open right now.');
    expect(page.button('Try again')).not.toBeNull();
  });
  it('tells what was finished on the bare town only, never over a page or a game, and once', async () => {
    const s = await visit();
    const moment = (): string | null => page.find('[data-quest-moment]')?.textContent ?? null;
    await page.act(() => s.island.setState({ seen: { tour: 'done' } } as never));
    await page.act(() => told({ quests: [{ id: 'chess.end', who: ['a'] }], titles: ['chess.bronze'], past: false }));
    expect(moment()).toBeNull();
    await page.key('Escape');
    expect(moment()).toContain('Play a game to the end');
    expect(moment()).toMatch(/\+\d+ points with Ann/);
    await page.act(() => s.ui.getState().navigate({ kind: 'settings' }));
    expect(moment()).toBeNull();
    await page.key('Escape');
    expect(moment()).toBeNull();
    expect(s.island.getState().seen!.quests!.done).toBeUndefined();
  });
});

describe('the buildings with games', () => {
  const BEN_LAST = [PARTY[0], { ...PARTY[1], last_chatted: '2026-02-01' }];
  const game = (id: string): MiniElement | null => page.find(`[data-arcade-game="${id}"],[data-portal-game="${id}"]`);
  const pressed = (): (string | null)[] => page.document.querySelectorAll('[data-companions] [aria-pressed="true"]').map((b) => b.getAttribute('aria-label'));
  const visit = async (id: 'portal' | 'arcade', party: typeof PARTY = BEN_LAST): Promise<Stores> => {
    const s = await open({}, party);
    await page.act(() => scenes.hit({ kind: 'building', id }));
    return s;
  };
  it.each(['portal', 'arcade'] as const)('the %s is a page of its own, with the companion of the last time', async (id) => {
    const s = await visit(id);
    expect([panel(), s.ui.getState().view, s.ui.getState().modal]).toEqual([id, { kind: id, characterId: 'bb' }, null]);
    await page.key('Escape');
    expect(panel()).toBeNull();
  });
  it('Play in the corner has all of them', async () => {
    const s = await open({}, [PARTY[0]]);
    await page.click(page.find('[data-key="play"]'));
    expect(s.ui.getState().modal).toEqual({ kind: 'games-picker', characterId: 'a' });
  });
  it('the Arcade starts the chosen game with the chosen companion, and Back finds both as they were', async () => {
    const s = await visit('arcade');
    expect(pressed()).toEqual(['Ben']);
    await page.click(page.button('Ann'));
    await page.click(game('draw'));
    expect([pressed(), game('draw')?.getAttribute('aria-pressed'), game('chess')?.getAttribute('aria-pressed')]).toEqual([['Ann'], 'true', 'false']);
    await page.click(page.find('[data-place-play]'));
    expect(s.ui.getState().view).toEqual({ kind: 'draw', characterId: 'a' });
    await page.key('Escape');
    expect([panel(), pressed(), game('draw')?.getAttribute('aria-pressed')]).toEqual(['arcade', ['Ann'], 'true']);
  });
  it.each(['CONNECT4', 'BATTLESHIP'])('%s opens at its own board, and while it runs the companion is in a game', async (id) => {
    const s = await visit('arcade');
    const { useConnect4Store } = await import('../lib/stores/useConnect4Store');
    const { useBattleshipStore } = await import('../lib/stores/useBattleshipStore');
    const store: { getState(): { panelIntent: Record<string, boolean | undefined> }; setState(s: object): void } = id === 'CONNECT4' ? useConnect4Store : useBattleshipStore;
    await page.click(game(id));
    await page.click(page.find('[data-place-play]'));
    expect([s.ui.getState().view, store.getState().panelIntent.bb]).toEqual([{ kind: 'chat', characterId: 'bb' }, true]);
    await page.key('Escape');
    expect([panel(), pressed(), game(id)?.getAttribute('aria-pressed')]).toEqual(['arcade', ['Ben'], 'true']);
    const ben = (): unknown => scenes.people.find((p) => (p as { id: string }).id === 'bb');
    await page.key('Escape');
    const home = (ben() as { at: string }).at;
    await page.act(() => store.setState({ games: { bb: { characterId: 'bb', status: 'active' } } }));
    expect(ben()).toMatchObject({ at: 'portal' }); // until the main process says which game it is (people.test.ts)
    // The town rests, but moves back to the middle when the board beside it goes.
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'bb' }));
    scenes.paused.length = 0;
    await page.key('Escape');
    await page.act(() => scenes.drawn?.());
    await new Promise((ok) => setTimeout(ok, 1600));
    expect([scenes.paused[0], scenes.paused.at(-1)]).toEqual([false, true]);
    await page.act(() => store.setState({ games: { bb: { characterId: 'bb', status: 'ended' } } }));
    expect(ben()).toMatchObject({ at: home });
  });
  it('a game the model cannot see says so and has no Play', async () => {
    const s = await visit('arcade');
    await page.act(() => s.ui.setState({ llmVision: 'no', llmModel: 'tiny' }));
    expect(page.find('[data-place-play]')?.hasAttribute('disabled')).toBe(false);
    await page.click(game('draw'));
    expect(page.find('[data-place-play]')?.hasAttribute('disabled')).toBe(true);
    expect(page.find('[data-arcade]')?.textContent).toContain('tiny');
  });
  it('the Portal: a game opens on the page, Escape goes to all games first, then to the town', async () => {
    const s = await visit('portal');
    const move = async (): Promise<void> => { await new Promise((ok) => setTimeout(ok, 450)); await page.act(); };
    const shown = (): string | null | undefined => page.find('[data-portal]')?.getAttribute('data-portal');
    expect(shown()).toBe('all');
    const others = page.document.querySelectorAll('[data-portal-game]').length - 1;
    await page.click(game('stardew'));
    await move();
    expect([shown(), page.find('[data-shelf]')?.querySelectorAll('button').length]).toEqual(['stardew', others]);
    // The shelf leads to another one.
    await page.click(page.find('[data-shelf]')!.querySelector('[data-portal-game="backseat"]'));
    await move();
    expect(shown()).toBe('backseat');
    await page.key('Escape');
    await move();
    expect([shown(), panel(), page.find('[data-shelf]')]).toEqual(['all', 'portal', null]);
    await page.key('Escape');
    expect(panel()).toBeNull();
    expect(s.ui.getState().view).toEqual({ kind: 'home' });
  });
  it('Play in the Portal goes to the setup of the game, Any other game to Backseat', async () => {
    const s = await visit('portal');
    await page.click(game('backseat'));
    await page.click(page.find('[data-place-play]'));
    expect(s.ui.getState().modal).toEqual({ kind: 'share-screen', characterId: 'bb' });
    await page.act(() => s.ui.getState().closeModal());
    await page.click(page.find('[data-portal-steps="roblox"]'));
    expect(s.ui.getState().modal).toEqual({ kind: 'backseat-game', characterId: 'bb', gameId: 'roblox' });
    await page.act(() => s.ui.getState().closeModal());
    await page.click(page.find('[data-shelf]')!.querySelector('[data-portal-game="stardew"]'));
    await page.click(page.find('[data-place-play]'));
    expect(s.ui.getState().view).toEqual({ kind: 'chat', characterId: 'bb' });
    const { useMcDashboardStore } = await import('../lib/stores/useMcDashboardStore');
    expect(useMcDashboardStore.getState().launch.bb).toBe('stardew');
  });
  it('Suggest a game is there, quiet, and Escape closes the form first', async () => {
    await visit('portal');
    await page.click(game('minecraft'));
    await page.click(page.find('[data-suggest-game]'));
    expect(page.find('[role="dialog"]')).not.toBeNull();
    await page.key('Escape');
    expect([page.find('[role="dialog"]'), page.find('[data-portal]')?.getAttribute('data-portal')]).toEqual([null, 'minecraft']);
  });
});

describe('what grew', () => {
  const sui = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
  /** Answers like main: what a look brought stays until it is said. */
  async function growing(news: object[], problem: string | null = null): Promise<{ growLook: Mock<() => Promise<object | null>>; growAct: Mock<() => Promise<object | null>> }> {
    const { newGrowth } = await import('@shared/grow');
    const g = { ...newGrowth('x', Date.now(), 0), homes: { [sui]: { slots: { roof_top: { part: 'flag', since: 0, by: 'self' }, door: { part: 'door home', since: 0, by: 'start' } }, paint: {}, yard: [], moved: 0, next: 0, turns: 0, had: [] } } };
    const answer = (left: object[]): object => ({ growth: problem ? null : { ...g, news: left }, problem, held: false, news: left });
    const api = { growLook: vi.fn(async (): Promise<object | null> => answer(news)), growAct: vi.fn(async (): Promise<object | null> => ({ ...answer([]), code: 'ok' })) };
    Object.assign((globalThis as unknown as { window: { sei: object } }).window.sei, { town: { shown: vi.fn(), view: vi.fn(async () => null), order: vi.fn(), arrived: vi.fn(), attend: vi.fn(), onChanged: () => () => {}, onGesture: () => () => {}, ...api } });
    return api;
  }
  const wait = async (ms: number): Promise<void> => { await new Promise((ok) => setTimeout(ok, ms)); await page.act(); };
  const line = (): string | undefined => page.find('[role="status"]')?.textContent ?? undefined;

  it('is asked once when the town opens, drawn without what was there from the start, and said in one line', async () => {
    const t = await growing([{ kind: 'home', who: sui, slot: 'roof_top', part: 'flag' }]);
    await open({}, [who(sui, 'Sui')]);
    expect(t.growLook).not.toHaveBeenCalled();
    await wait(600);
    expect(t.growLook).toHaveBeenCalledTimes(1);
    expect(scenes.grown).toEqual([expect.objectContaining({ houses: expect.objectContaining({ house1: { slots: { roof_top: { part: 'flag' } }, paint: {}, yard: [] } }) })]);
    expect(line()).toBe('Sui changed their house.');
    expect(t.growAct.mock.calls).toEqual([[{ do: 'seen' }]]);
  });
  it('is asked again after a call, and said only when nothing lies over the town', async () => {
    const t = await growing([{ kind: 'land', land: 'meadow', stage: 3 }]);
    const s = await open({}, [who(sui, 'Sui')]);
    await page.act(() => s.ui.getState().navigate({ kind: 'settings' }));
    await wait(600);
    expect([t.growLook.mock.calls.length, line()]).toEqual([1, undefined]);
    await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    expect(line()).toBe('There is new land by the island.');
    await page.act(() => s.voice.setState({ participants: [sui], status: 'live' } as never));
    await wait(1700);
    expect(t.growLook).toHaveBeenCalledTimes(2);
  });
  it('a file that cannot be read is said, and changes nothing in the town', async () => {
    const t = await growing([], 'newer');
    await open({}, [who(sui, 'Sui')]);
    await wait(600);
    expect(line()).toBe('This island was saved by a newer version of Sei. Update Sei to see it.');
    expect([scenes.grown, t.growAct.mock.calls]).toEqual([[], []]);
  });
  it('is said once when it cannot be put away, and that is not tried again at once', async () => {
    const news = [{ kind: 'home', who: sui, slot: 'roof_top', part: 'flag' }];
    const t = await growing(news);
    // The disk is full: main answers with what is in the file, news and all.
    t.growAct.mockImplementation(async () => (t.growAct.mock.calls.length > 20 ? null : { ...(JSON.parse(JSON.stringify(await t.growLook())) as object), code: 'closed' }));
    const said: string[] = [];
    await open({}, [who(sui, 'Sui')]);
    for (let i = 0; i < 12; i++) { await wait(100); if (line() && said.at(-1) !== line()) said.push(line()!); }
    expect(said).toEqual(['Sui changed their house.']);
    expect(t.growAct).toHaveBeenCalledTimes(1);
    // Something new on top of it is said alone.
    t.growLook.mockImplementation(async () => ({ growth: { ...(await import('@shared/grow')).newGrowth('x', Date.now(), 0), news: [...news, { kind: 'land', land: 'meadow', stage: 3 }] }, problem: null, held: false, news: [] }));
    const { growLook } = await import('./growth/useGrowth');
    await growLook();
    await wait(50);
    expect(line()).toBe('There is new land by the island.');
    expect(t.growAct).toHaveBeenCalledTimes(2);
  });
  it('stays as it was when the file cannot be read for a moment', async () => {
    const t = await growing([]);
    await open({}, [who(sui, 'Sui')]);
    await wait(600);
    const { growLook, useGrowthStore } = await import('./growth/useGrowth');
    const before = useGrowthStore.getState().growth;
    expect(before).not.toBeNull();
    t.growLook.mockImplementation(async () => ({ growth: null, problem: 'unreadable', held: false, news: [] }));
    await growLook();
    await wait(50);
    expect(useGrowthStore.getState().growth).toBe(before);
    expect(line()).toContain("Sei can't read the island's file right now.");
  });
  it('a copy that took the place of the file is said before the news', async () => {
    const t = await growing([{ kind: 'land', land: 'meadow', stage: 3 }]);
    const look = t.growLook.getMockImplementation()!;
    t.growLook.mockImplementationOnce(async () => ({ ...(await look()), problem: 'restored' }));
    await open({}, [who(sui, 'Sui')]);
    await wait(600);
    expect([line(), t.growAct.mock.calls.length]).toEqual(['The island was restored from an earlier day, so the newest things may be missing.', 0]);
    const { growLook } = await import('./growth/useGrowth');
    await growLook();
    await wait(50);
    expect(line()).toBe('There is new land by the island.');
  });
  it('of another account is put away at once, and asked for anew', async () => {
    const t = await growing([]);
    const s = await open({}, [who(sui, 'Sui')]);
    await wait(600);
    const { useGrowthStore } = await import('./growth/useGrowth');
    expect(useGrowthStore.getState().growth).not.toBeNull();
    await page.act(() => s.island.getState().resetForScope());
    expect(useGrowthStore.getState().growth).toBeNull();
    await wait(600);
    expect(t.growLook).toHaveBeenCalledTimes(2);
  });
});

describe('where the companions are', () => {
  const figure = (o: object): object => ({ at: 'house2', walking: false, sit: false, follow: false, doing: null, walk: 0, icon: null, by: null, ...o });
  /** The other side: answers a view report, takes orders, and can push. */
  function town(first: unknown): { shown: ReturnType<typeof vi.fn>; view: ReturnType<typeof vi.fn>; arrived: ReturnType<typeof vi.fn>; push(s: unknown): Promise<void>; gesture(id: string, g: string): Promise<void> } {
    let changed: (s: unknown) => void = () => {};
    let moved: (g: unknown) => void = () => {};
    const api = {
      shown: vi.fn(), view: vi.fn(async () => first), order: vi.fn(async () => true), arrived: vi.fn(), attend: vi.fn(),
      onChanged: (f: typeof changed) => ((changed = f), () => {}), onGesture: (f: typeof moved) => ((moved = f), () => {}),
    };
    Object.assign((globalThis as unknown as { window: { sei: object } }).window.sei, { town: api });
    return { ...api, push: (s) => page.act(() => changed(s)), gesture: (characterId, gesture) => page.act(() => moved({ characterId, gesture })) };
  }
  const sui = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
  const withSui = [who(sui, 'Sui')];
  const her = (): (typeof scenes.people)[number] | undefined => scenes.people.find((p) => p.id === sui);

  it('she stands where the town says, walks when it changes, and the end of the walk is told once', async () => {
    const t = town({ figures: { [sui]: figure({ at: 'jetty' }) } });
    scenes.where = { player: { place: 'yourHouse', moving: false }, [sui]: { place: 'jetty', moving: false } };
    await open({}, withSui);
    expect(t.view).toHaveBeenCalledWith({ seen: 'open', playerAt: 'yourHouse' });
    expect(her()).toMatchObject({ at: 'jetty' });
    scenes.where[sui] = { place: null, moving: true };
    await t.push({ figures: { [sui]: figure({ at: 'bridge', walking: true, walk: 4, by: 'player' }) } });
    expect(her()).toMatchObject({ at: 'bridge' });
    expect(t.arrived).not.toHaveBeenCalled();
    scenes.where[sui] = { place: 'bridge', moving: false };
    await page.act(() => { scenes.rest(sui, 'arrived'); scenes.rest(sui, 'arrived'); });
    expect(t.arrived.mock.calls).toEqual([[{ characterId: sui, walk: 4, outcome: 'arrived', at: 'bridge' }]]);
  });
  it('a panel over the town, and a town that closes, are told', async () => {
    const t = town({ figures: {} });
    const s = await open({}, withSui);
    await page.act(() => s.ui.getState().navigate({ kind: 'settings' }));
    expect(t.view.mock.calls.at(-1)).toEqual([expect.objectContaining({ seen: 'covered' })]);
    await loseGraphics();
    await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    await loseGraphics();
    expect(t.view.mock.calls.at(-1)).toEqual([{ seen: 'closed', playerAt: null }]);
  });
  it('says whether the island is really there: not in a guided tour, not after the graphics failed', async () => {
    const t = town({ figures: {} });
    await open({}, withSui);
    const { useTutorialStore } = await import('../lib/stores/useTutorialStore');
    expect(t.shown.mock.calls).toEqual([[true]]);
    await page.act(() => useTutorialStore.setState({ active: true } as never));
    expect(t.shown.mock.calls).toEqual([[true], [false]]);
    await page.act(() => useTutorialStore.setState({ active: false } as never));
    await loseGraphics();
    await loseGraphics();
    expect(t.shown.mock.calls).toEqual([[true], [false], [true], [false]]);
  });
  it('with the town off she still answers a click', async () => {
    town(null);
    await open({}, withSui);
    await page.act(() => scenes.hit({ kind: 'person', id: sui }));
    expect(page.find('[data-island-quick-chat]')).not.toBeNull();
    expect(her()).toMatchObject({ at: 'house1' });
  });
  it('a gesture shows on the figure and as a picture over it', async () => {
    const t = town({ figures: { [sui]: figure({}) } });
    await open({}, withSui);
    await t.gesture(sui, 'dance');
    expect(scenes.did).toEqual([`${sui} dance`]);
    expect(page.find('[data-island-icon="note"]')).not.toBeNull();
  });
});

describe('the first moments', () => {
  it('shows the sky of the hour and the season, and the town only when its first picture is done', async () => {
    let done = (): void => {};
    scenes.first = new Promise((ok) => { done = ok; });
    await open();
    expect(page.find('[data-sky]')!.getAttribute('data-sky')).toMatch(/^(winter|green)-(day|night)$/);
    expect(page.find('canvas')!.getAttribute('data-seen')).toBeNull();
    await page.act(() => done());
    expect(page.find('canvas')!.getAttribute('data-seen')).toBe('');
  });
});

describe('when the graphics go', () => {
  it('one lost context is replaced; a second one soon after ends the island', async () => {
    const s = await open();
    await loseGraphics();
    expect(scenes.made).toBe(2);
    expect(s.island.getState().failed).toBe(false);
    await loseGraphics();
    expect(s.island.getState().failed).toBe(true);
    expect(track).toHaveBeenCalledWith('island_fallback', { reason: 'context_lost' });
  });
  it('losses with a long good run between them are not counted together', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const s = await open();
    for (let day = 1; day < 5; day++) {
      await loseGraphics();
      expect(s.island.getState().failed, `day ${day}`).toBe(false);
      expect(scenes.made).toBe(day + 1);
      now += 24 * 3600_000;
    }
    await loseGraphics();
    now += 60_000;
    await loseGraphics();
    expect(s.island.getState().failed).toBe(true);
  });
  it('an open screen stays with its text; classic comes when it closes', async () => {
    const s = await open({ 'add-character': <Form /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'add-character' }));
    const field = page.find('[data-form]');
    await page.type(field, 'half written');
    await loseGraphics();
    await loseGraphics();
    expect(page.find('[data-form]')).toBe(field);
    expect(field?.value).toBe('half written');
    expect(s.island.getState().failed).toBe(false);
    expect(page.find('canvas')).toBeNull();
    await page.click(page.button('Close'));
    expect(s.island.getState().failed).toBe(true);
    expect(page.find('[data-classic]')).not.toBeNull();
  });
  it('no graphics at all: classic at once', async () => {
    scenes.fail = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await open();
    expect(s.island.getState().failed).toBe(true);
    expect(track).toHaveBeenCalledWith('island_fallback', { reason: 'scene_failed' });
  });
});

describe('the keyboard', () => {
  it('a list takes the focus and the arrow keys, and gives the focus back', async () => {
    await open();
    await page.act(() => page.button('Your house')!.focus());
    await page.key('Enter');
    const items = page.document.querySelectorAll('[role^="menuitem"]');
    const now = (): number => items.indexOf(page.document.activeElement);
    expect(now()).toBe(0);
    await page.key('ArrowDown');
    expect(now()).toBe(1);
    await page.key('ArrowUp');
    await page.key('ArrowUp');
    expect(now()).toBe(items.length - 1);
    await page.key('Home');
    expect(now()).toBe(0);
    await page.key('End');
    expect(now()).toBe(items.length - 1);
    await page.key('Escape');
    expect(focused()).toBe('place:yourHouse');
  });
  it('reaches every companion and every building, by name', async () => {
    const s = await open();
    const names = page.find('[aria-label="Places"]')!.querySelectorAll('button').map((b) => b.textContent);
    expect(names).toEqual(['Ann', 'Ben', 'Big games', 'Small games', 'Quests', 'Calls', 'Backseat', 'New companions', 'Looks and voice', 'Your house', 'Empty house', "Ann's house", "Ben's house", 'Empty house', 'Empty house']);
    await page.act(() => page.button('Campfire: Calls')!.focus());
    await page.key('Enter');
    expect(s.island.getState().box).toMatchObject({ kind: 'call' });
    await page.key('Escape');
    expect(focused()).toBe('place:campfire');
  });
  it('goes back to what opened a screen or a box', async () => {
    await open();
    const from = async (label: string): Promise<void> => {
      await page.act(() => page.button(label)!.focus());
      await page.key('Enter');
    };
    await from('Ann');
    expect(page.document.activeElement.localName).toBe('input');
    await page.key('Escape');
    expect(focused()).toBe('face:a');
    await from('Chat');
    expect(panel()).toBe('chat');
    await page.key('Escape');
    expect(focused()).toBe('chat');
    await from('Guild: Quests');
    expect(panel()).toBe('quests');
    await page.key('Escape');
    expect(focused()).toBe('place:guild');
  });
  it('stays where it is after a click on the island itself', async () => {
    await open();
    await page.click(page.button('Your house'));
    await page.click(page.find('[data-island-paused]'));
    expect(page.find('[role="menu"]')).toBeNull();
    expect(page.document.active).toBeNull();
  });
});

describe('the way to everybody', () => {
  it('faces say what somebody is doing, in the words of the side rail', async () => {
    const s = await open();
    await call(s);
    await page.act(() => s.data.setState({ summons: { bb: { kind: 'online' } } } as never));
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'a' }));
    expect(page.button('Ann, on a call')).not.toBeNull();
    expect(page.button('Ben, playing a game')).not.toBeNull();
  });
  it('opening World from the town counts as browsing it', async () => {
    const full = [...PARTY, who('ccc', 'Cat'), who('dddd', 'Dan')];
    const s = await open({}, full);
    await page.act(() => scenes.hit({ kind: 'building', id: 'terminal' }));
    expect(s.ui.getState().homeTab).toBe('world');
    expect(track.mock.calls.filter(([e]) => e === 'world_browsed')).toHaveLength(1);
  });
  // Companions of Sei, so nobody of their own is in the workshop. Four live in houses 2 to 5, two in 2 and 3.
  it.each([['workshop', 4], ['house1', 4], ['workshop', 2], ['house1', 2]] as const)('from the %s with %i companions: World when there is no room, or a new one', async (id, n) => {
    const theirs = [...PARTY, who('ccc', 'Cat'), who('dddd', 'Dan')].slice(0, n).map((c) => ({ ...c, is_default: true }));
    const { useLibraryStateStore } = await import('../lib/stores/useLibraryStateStore');
    useLibraryStateStore.setState({ addedDefaultIds: new Set(theirs.map((c) => (c as Record<string, unknown>).id as string)) } as never);
    const s = await open({}, theirs);
    await page.act(() => scenes.hit({ kind: 'building', id }));
    await page.click(page.find('[data-island-box]')!.querySelectorAll('button').find((b) => /(^|[\s_-])main([\s_-]|$)/.test(b.className))!);
    expect(n === 4 ? s.ui.getState().homeTab : s.ui.getState().view.kind).toBe(n === 4 ? 'world' : 'awaken');
    expect(s.ui.getState().view.kind === 'awaken').toBe(n === 2);
  });
  it('a companion that is only in the cloud is shown, takes a place, and opens', async () => {
    merged.mockResolvedValue({ characters: [{ id: 'far', name: 'Far', source: 'cloud' }, { id: 'a', name: 'Ann', source: 'both' }, { id: 'gone', name: 'Gone', source: 'cloud' }] });
    const s = await open({}, [...PARTY, who('ccc', 'Cat')]);
    await page.act(() => s.data.setState({ recentlyDeletedIds: new Set(['gone']) }));
    // They take a place: with three others the terminal has only World left.
    await page.act(() => scenes.hit({ kind: 'building', id: 'terminal' }));
    expect(s.ui.getState().homeTab).toBe('world');
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'a' }));
    const face = page.button('Far, Stored in cloud');
    expect(face?.getAttribute('data-cloud')).toBe('true');
    expect(page.document.querySelectorAll('[data-cloud]')).toHaveLength(1);
    await page.click(face);
    expect(s.ui.getState().view).toEqual({ kind: 'chat', characterId: 'far' });
  });
  it('asks nothing of the cloud when signed out', async () => {
    const s = await open();
    merged.mockClear();
    await page.act(() => s.auth.setState({ state: { kind: 'signed_out' } } as never));
    await page.act(() => s.ui.getState().navigate({ kind: 'settings' }));
    await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    expect(merged).not.toHaveBeenCalled();
  });
});

describe('the companions beside a page', () => {
  const rail = (): MiniElement | null => page.find('[data-island-rail]');
  const faces = (): string[] => rail()!.querySelectorAll('button').map((b) => b.getAttribute('aria-label')!);
  const viewOf = (s: Stores): unknown => s.ui.getState().view;

  it('Chat opens with the last one; the rail changes to another, and closing leads to the town', async () => {
    const party = [PARTY[0], { ...PARTY[1], last_chatted: '2026-02-01' }];
    const s = await open({}, party);
    // Opening a chat reads that companion again.
    Object.assign((globalThis as unknown as { window: { sei: object } }).window.sei, { getCharacter: async (id: string) => party.find((c) => c.id === id) });
    await page.click(page.find('[data-key="chat"]'));
    expect(viewOf(s)).toEqual({ kind: 'chat', characterId: 'bb' });
    expect(faces()).toEqual(['Ann', 'Ben']);
    expect(rail()!.querySelector('[aria-current]')!.getAttribute('aria-label')).toBe('Ben');
    await page.click(rail()!.querySelectorAll('button')[0]);
    expect(viewOf(s)).toEqual({ kind: 'chat', characterId: 'a' });
    expect(page.find('[data-island-back]')).toBeNull();
    await page.key('Escape');
    expect(panel()).toBeNull();
  });
  it('before anybody was talked to it is Sui', async () => {
    const sui = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
    const s = await open({}, [...PARTY, { ...who(sui, 'Sui'), created: '2020-01-01' }]);
    await page.click(page.find('[data-key="chat"]'));
    expect(viewOf(s)).toEqual({ kind: 'chat', characterId: sui });
  });
  it('Call and the campfire ask with whom first; only the yellow button dials', async () => {
    const s = await open();
    for (const go of [() => page.click(page.find('[data-key="call"]')), () => page.act(() => scenes.hit({ kind: 'building', id: 'campfire' }))]) {
      await go();
      expect([s.island.getState().box?.kind, panel()]).toEqual(['call', null]);
      expect(page.document.querySelectorAll('[data-island-call]')).toHaveLength(1);
      await page.click(page.find('[data-call-with="bb"]'));
      expect([viewOf(s), s.island.getState().box]).toEqual([{ kind: 'home' }, { kind: 'call', characterId: 'bb' }]);
      await page.click(page.find('[data-island-call]'));
      expect([viewOf(s), s.island.getState().box]).toEqual([{ kind: 'voice-call', characterId: 'bb' }, null]);
      await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    }
  });
  it('Call with a call running goes to that call', async () => {
    const s = await open();
    await call(s);
    await page.click(page.find('[data-key="call"]'));
    expect(viewOf(s)).toEqual({ kind: 'voice-call', characterId: 'a' });
  });
  it('is not there for the chat next to the rail of the app', async () => {
    const s = await open();
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'a' }));
    expect(rail()).not.toBeNull();
    await page.act(() => s.island.setState({ showRail: true }));
    expect(rail()).toBeNull();
  });
  it('the box before a call closes when that companion is removed elsewhere', async () => {
    const s = await open();
    await page.click(page.find('[data-key="call"]'));
    await page.click(page.find('[data-call-with="bb"]'));
    await page.act(() => s.data.setState({ characters: [PARTY[0]] } as never));
    expect(s.island.getState().box).toBeNull();
  });
  it('nobody to talk to: every button leads to the terminal', async () => {
    const s = await open({}, []);
    for (const key of ['chat', 'call', 'play']) {
      await page.click(page.find(`[data-key="${key}"]`));
      expect(viewOf(s), key).toEqual({ kind: 'awaken' });
      await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    }
  });
});

describe('the corners', () => {
  it('the player top left, letters, view, settings and labels top right, three buttons below', async () => {
    const s = await open();
    expect(page.document.querySelectorAll('[data-key]').map((b) => b.getAttribute('data-key')).filter((k) => !/^(face|place):/.test(k!))).toEqual(['you', 'letter', 'view', 'settings', 'help', 'star', 'chat', 'call', 'play']);
    expect(page.find('[data-key="you"]')!.textContent).toBe('YouYour card');
    await page.click(page.find('[data-key="you"]'));
    expect(s.island.getState().box).toEqual({ kind: 'card' });
    await page.click(page.find('[data-card-look]'));
    expect(panel()).toBe('look');
    await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    await page.click(page.find('[data-key="settings"]'));
    expect(panel()).toBe('settings');
  });
});

describe('the frame round a page', () => {
  // The modules are fresh for each test: the page must ask the same one as the frame.
  let usePanelFrame: typeof import('../lib/panelFrame')['usePanelFrame'];
  beforeEach(async () => { ({ usePanelFrame } = await import('../lib/panelFrame')); });
  function Screen(): React.ReactElement {
    const frame = usePanelFrame();
    return <p data-framed={String(frame !== null)}>{frame?.actions ? createPortal(<button type="button">Own button</button>, frame.actions) : null}</p>;
  }

  it('holds the name and the buttons a page hands over, and the name leads to her page', async () => {
    const s = await open({ chat: <Screen /> });
    await page.act(() => s.ui.getState().navigate({ kind: 'chat', characterId: 'bb' }));
    expect(page.find('[data-framed]')?.getAttribute('data-framed')).toBe('true');
    const bar = page.find('[data-island-panel] header')!;
    expect(bar.textContent).toBe('BenOwn button');
    await page.click(page.button("Open Ben's profile"));
    expect(s.ui.getState().view).toEqual({ kind: 'character', id: 'bb' });
  });

  it('is dark whatever the theme is, and gives the theme back with the classic home', async () => {
    const s = await open();
    await page.act(() => s.ui.setState({ themeMode: 'ice' }));
    const { applyTheme } = await import('../lib/theme');
    const scheme = (): string | null => page.document.documentElement.getAttribute('data-scheme');
    applyTheme('ice');
    expect(scheme()).toBe('dark');
    await page.act(() => s.island.setState({ homeView: 'classic' }));
    expect(scheme()).toBe('light');
    expect(page.document.documentElement.getAttribute('data-theme')).toBe('ice');
  });
});

describe('the end of a call', () => {
  it('leads back to where the call was started', async () => {
    const s = await open();
    const { leaveCallView } = await import('../lib/leaveCall');
    const go = (v: import('../lib/stores/useUiStore').View): Promise<void> => page.act(() => s.ui.getState().navigate(v));
    await go({ kind: 'voice-call', characterId: 'a' });
    await page.act(() => leaveCallView('a'));
    expect(s.ui.getState().view).toEqual({ kind: 'home' });
    await go({ kind: 'chat', characterId: 'a' });
    await go({ kind: 'voice-call', characterId: 'a' });
    await page.act(() => leaveCallView('a'));
    expect(s.ui.getState().view).toEqual({ kind: 'chat', characterId: 'a' });
  });

  it('is her chat on the classic home', async () => {
    const s = await open();
    const { leaveCallView } = await import('../lib/leaveCall');
    await page.act(() => s.island.setState({ homeView: 'classic' }));
    await page.act(() => s.ui.getState().navigate({ kind: 'voice-call', characterId: 'a' }));
    await page.act(() => leaveCallView('a'));
    expect(s.ui.getState().view).toEqual({ kind: 'chat', characterId: 'a' });
  });
});

describe('small ways home', () => {
  it('the whole picture of a call leads back to it', async () => {
    const s = await open();
    await call(s);
    await page.act(() => s.ui.getState().navigate({ kind: 'home' }));
    const tile = page.find('[data-mini-tile]')!;
    expect([tile.tagName.toLowerCase(), tile.getAttribute('aria-label'), tile.querySelectorAll('button').length]).toEqual(['button', 'Call', 0]);
    await page.click(tile.querySelector('img') ?? tile.querySelector('span'));
    expect(s.ui.getState().view).toMatchObject({ kind: 'voice-call', characterId: 'a' });
  });
  it('choosing a home view leads to that home', async () => {
    const s = await open();
    const { HomeViewGroup } = await import('../components/HomeViewGroup');
    await page.mount(<HomeViewGroup onSaved={() => {}} />);
    for (const [name, v] of [['Classic', 'classic'], ['Island', 'island']]) {
      await page.act(() => s.ui.setState({ view: { kind: 'settings' }, homeTab: 'world' } as never));
      await page.click(page.button(name));
      await page.act();
      expect([s.island.getState().homeView, s.ui.getState().view, s.ui.getState().homeTab]).toEqual([v, { kind: 'home' }, 'home']);
    }
  });
});
