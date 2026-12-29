/**
 * The island's shell mounted as the player has it (T845): PanelHost, Town with
 * a stand-in scene, the controls, and the return tile. Escape, the boxes, the
 * keyboard, and what stays open when the graphics go.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, MiniEvent, type MiniElement, type Page } from '../lib/miniDom.testutil';

/** The scene the town talks to: it draws nothing and says what was asked of it. */
const scenes = vi.hoisted(() => ({ made: 0, fail: false, hit: (_: unknown): void => {} }));
vi.mock('./sceneFactory', () => ({
  createIslandScene: async () => {
    scenes.made++;
    if (scenes.fail) throw new Error('no graphics');
    const none = (): void => {};
    return {
      setPeople: none, turn: none, setView: none, focus: none, setTime: none, setPaused: none, dispose: none,
      walk: async () => 'arrived',
      view: () => 'flat',
      screenPos: () => ({ x: 640, y: 300 }),
      buildingRects: () => [],
      on: (what: string, f: (h: unknown) => void) => {
        if (what === 'hit') scenes.hit = f;
        return none;
      },
    };
  },
}));
vi.mock('../components/UpdateRailButton', () => ({ UpdateRailButton: () => null }));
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
  page = await openPage(vi.stubGlobal, { track, charsListMerged: merged, getConfig: async () => ({ has_been_welcomed: true }), saveConfig: async () => {} });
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
  s.auth.setState({ state: { kind: 'signed_in', user: { id: ME } } } as never);
  s.data.setState({ characters: party } as never);
  s.island.setState({ homeView: 'island' });
  s.ui.setState({ view: { kind: 'home' }, homeTab: 'home' });
  function App(): React.ReactElement {
    const kind = s.ui((x) => x.view.kind);
    const failed = s.island((x) => x.failed);
    const screen = screens[kind] ?? <p data-screen={kind}>{kind}</p>;
    return failed ? <main data-classic="true">{screen}</main> : (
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
    const s = await open({ settings: <Form />, credits: <Form />, chat: <Form /> });
    for (const view of [{ kind: 'settings' }, { kind: 'credits' }, { kind: 'chat', characterId: 'a' }] as const) {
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
      settings: <div data-saves-itself="true"><Form /></div>, credits: <Form kind="search" />, character: <section data-editor="true"><Form /></section>,
    });
    for (const view of [{ kind: 'settings' }, { kind: 'credits' }, { kind: 'character', id: 'a' }] as const) {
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
  it('steps aside for the "who?" list and comes back', async () => {
    const s = await open();
    await call(s);
    expect(tile()).not.toBeNull();
    await page.click(page.button('Play'));
    expect(page.find('[data-island-who]')).not.toBeNull();
    expect(tile()).toBeNull();
    await page.key('Escape');
    expect(page.find('[data-island-who]')).toBeNull();
    expect(tile()).not.toBeNull();
  });
  it('steps aside for a box over a building, but not for the menu', async () => {
    const s = await open();
    await call(s);
    await page.act(() => scenes.hit({ kind: 'building', id: 'guild' }));
    expect(tile()).toBeNull();
    await page.click(page.button('Menu'));
    expect(tile()).not.toBeNull();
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
  it('a menu takes the focus and the arrow keys, and gives the focus back', async () => {
    await open();
    await page.act(() => page.button('Menu')!.focus());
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
    expect(focused()).toBe('menu');
  });
  it('goes back to what opened a screen, a list or a box', async () => {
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
    expect(focused()).toBe('menuitem');
    await page.key('Enter');
    expect(panel()).toBe('chat');
    await page.key('Escape');
    expect(focused()).toBe('chat');
    await from('Menu');
    await page.click(page.button('Guild'));
    expect(page.find('[data-island-box]')).not.toBeNull();
    await page.key('Escape');
    expect(focused()).toBe('menu');
  });
  it('stays where it is after a click on the island itself', async () => {
    await open();
    await page.click(page.button('Menu'));
    await page.click(page.find('[data-island-paused]'));
    expect(page.find('[role="menu"]')).toBeNull();
    expect(page.document.active).toBeNull();
  });
  it('faces say what somebody is doing, in the words of the side rail', async () => {
    const s = await open();
    await call(s);
    await page.act(() => s.data.setState({ summons: { bb: { kind: 'online' } } } as never));
    expect(page.button('Ann, on a call')).not.toBeNull();
    expect(page.button('Ben, playing a game')).not.toBeNull();
  });
});

describe('the menu and the party row', () => {
  it('the workshop can be reached without its building', async () => {
    await open();
    await page.click(page.button('Menu'));
    await page.click(page.button('Workshop'));
    expect(page.find('[data-island-box="workshop"]')).not.toBeNull();
  });
  it('opening World from the town counts as browsing it', async () => {
    const full = [...PARTY, who('ccc', 'Cat'), who('dddd', 'Dan')];
    const s = await open({}, full);
    await page.act(() => scenes.hit({ kind: 'building', id: 'terminal' }));
    expect(s.ui.getState().homeTab).toBe('world');
    expect(track.mock.calls.filter(([e]) => e === 'world_browsed')).toHaveLength(1);
  });
  it('a companion that is only in the cloud is shown, takes a place, and opens', async () => {
    merged.mockResolvedValue({ characters: [{ id: 'far', name: 'Far', source: 'cloud' }, { id: 'a', name: 'Ann', source: 'both' }, { id: 'gone', name: 'Gone', source: 'cloud' }] });
    const s = await open({}, [...PARTY, who('ccc', 'Cat')]);
    await page.act(() => s.data.setState({ recentlyDeletedIds: new Set(['gone']) }));
    const face = page.button('Far, Stored in cloud');
    expect(face?.getAttribute('data-cloud')).toBe('true');
    expect(page.document.querySelectorAll('[data-cloud]')).toHaveLength(1);
    expect(page.button('Awaken a companion')).toBeNull();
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
