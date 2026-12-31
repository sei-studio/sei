/**
 * What stands where a portrait should be (T900): in the island home a plain tile, then the picture or a letter, never the
 * pixel sprite, and a missing file is asked for once. Classic keeps the sprite and asks for nothing.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MiniElement, MiniEvent, openPage, type Page } from '../lib/miniDom.testutil';

const ID = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
const REF = `${ID}.png`;
MiniElement.prototype.getContext = () => null;
let page: Page;
let prepare: ReturnType<typeof vi.fn>;

async function show(home: 'island' | 'classic', portrait: string | null = REF) {
  vi.resetModules();
  vi.stubEnv('VITE_SEI_ISLAND', '1');
  prepare = vi.fn(async () => {});
  page = await openPage(vi.stubGlobal, { charsOpenPrepare: prepare, getCharacter: async () => ({ id: ID, name: 'Édith', portrait_image: portrait }), track: vi.fn() });
  const { useIslandStore } = await import('../lib/stores/useIslandStore');
  const { useDataStore } = await import('../lib/stores/useDataStore');
  const { PixelPortrait } = await import('./PixelPortrait');
  useIslandStore.setState({ homeView: home });
  useDataStore.setState({ characters: [{ id: ID, name: 'Édith', portrait_image: portrait }] } as never);
  // Two of them, as in the rail and the bar above it.
  function Both(): React.ReactElement {
    const c = useDataStore((s) => s.characters[0]!);
    const one = (k: string): React.ReactElement => <PixelPortrait key={k} seed={c.id + c.name} palette={[]} portraitImage={c.portrait_image} />;
    return <>{['a', 'b'].map(one)}</>;
  }
  await page.mount(<Both />);
}
const all = (tag: string) => {
  const out: string[] = [];
  const walk = (n: { childNodes: unknown[]; localName?: string; getAttribute?: (k: string) => string | null; textContent: string | null }): void => {
    if (n.localName === tag) out.push(n.getAttribute?.('src') ?? n.textContent ?? '');
    for (const c of n.childNodes) walk(c as never);
  };
  walk(page.document.body as never);
  return out;
};
const calm = () => /calm/.test(page.find('[role="img"]')!.className);
const send = (type: 'error' | 'load') => page.act(() => page.find('img')!.dispatchEvent(new MiniEvent(type, false, false)));

afterEach(async () => {
  await page.unmount();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('PixelPortrait', () => {
  it('island: a plain tile while the picture loads, then only the picture', async () => {
    await show('island');
    expect([all('canvas'), all('text'), all('img').length, calm()]).toEqual([[], [], 2, true]);
    await send('load');
    expect(calm()).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('island: a missing file is asked for once, and every face of that companion looks again', async () => {
    await show('island');
    await send('error');
    expect(prepare.mock.calls).toEqual([[ID]]);
    expect(all('img')).toEqual([`sei-portrait://local/${REF}?v=1`, `sei-portrait://local/${REF}?v=1`]);
    // Still not there: a letter, and no second question.
    await send('error');
    expect([all('canvas'), all('text'), all('img').length]).toEqual([[], ['É'], 1]);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('island: a companion without a picture is their first letter', async () => {
    await show('island', null);
    expect([all('canvas'), all('text'), all('img')]).toEqual([[], ['É', 'É'], []]);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('classic: the sprite, as before, and nothing is asked for', async () => {
    await show('classic');
    expect(calm()).toBe(false);
    await send('error');
    expect([all('canvas').length, all('text'), all('img').length]).toEqual([1, [], 1]);
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe('mendPortrait', () => {
  it('waits a minute before it asks again, and leaves addresses on the web alone', async () => {
    await show('island');
    const { mendPortrait } = await import('../lib/portraitMend');
    await mendPortrait('https://example.com/a.png', 0);
    await mendPortrait(null, 0);
    await mendPortrait(REF, 0);
    await mendPortrait(REF, 59_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    await mendPortrait(REF, 60_000);
    expect(prepare).toHaveBeenCalledTimes(2);
  });
});
