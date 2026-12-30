/** Loading the looks of the companions: what is read, what is kept, and what an account switch may not mix up. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type Page } from '../../lib/miniDom.testutil';
import type { Look } from '../figure/look';

// One pixel says what hair the portrait shows; how portraits are really read is in looks.test.ts.
vi.mock('./portrait', () => ({
  shrink: (p: unknown) => p,
  readPortrait: (p: { data: number[] }) => ({ seen: { hairColor: `#${[...p.data.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`, skin: '#fdebdf', hairLength: 'long', topColor: '#8a1c2c' } }),
}));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const RED = [200, 30, 30, 255],
  BLUE = [30, 30, 200, 255];
/** The pictures there are, by file name. */
let files: Record<string, number[]>;
/** Every address that was loaded. */
let asked: string[];
let config: Record<string, unknown>;
let page: Page;
let looks: ReadonlyMap<string, Look>;
let holdPictures: Promise<void> | null;
const keep = vi.fn(async (_rows: Record<string, unknown>) => undefined);

const who = (id: string, more: Record<string, unknown> = {}): never => ({ id, name: id, created: '2026-01-01', portrait_image: `${id}.png`, persona: { source: '' }, ...more }) as never;
let shown: ((p: { party: never[]; onTown: boolean }) => null) | null;
const show = async (party: never[], onTown = true): Promise<void> => {
  const { useLooks } = await import('./useLooks');
  const Town = (p: { party: never[]; onTown: boolean }): null => {
    looks = useLooks(p.party, p.onTown);
    return null;
  };
  shown ??= Town;
  const T = shown;
  await page.mount(<T party={party} onTown={onTown} />);
  await page.act();
};
beforeEach(async () => {
  vi.resetModules();
  keep.mockClear();
  files = { 'a.png': RED, 'b.png': BLUE };
  asked = [];
  config = {};
  shown = null;
  holdPictures = null;
  page = await openPage(vi.stubGlobal, { getConfig: async () => config, islandKeepLooks: keep, voiceListVoices: async () => [] });
  vi.stubGlobal('Image', class {
    src = '';
    naturalWidth = 0;
    naturalHeight = 1;
    async decode(): Promise<void> {
      asked.push(this.src);
      await holdPictures;
      const file = files[this.src.split('/').pop()!.split('?')[0]];
      if (!file) throw new Error('not there');
      this.naturalWidth = 1;
      Object.assign(this, { file: [...file] });
    }
  });
  vi.stubGlobal('OffscreenCanvas', class {
    getContext(): unknown {
      let data: number[] = [];
      return { drawImage: (img: { file: number[] }) => void (data = img.file), getImageData: () => ({ data, width: 1, height: 1 }) };
    }
  });
});
afterEach(async () => {
  await page.unmount();
  vi.unstubAllGlobals();
});

describe('the looks of the party', () => {
  it('come from the portraits, are saved once, and the pictures are read once', async () => {
    await show([who('a'), who('b')]);
    expect([looks.get('a')?.hairColor, looks.get('b')?.hairColor]).toEqual(['#c81e1e', '#1e1ec8']);
    expect(keep).toHaveBeenCalledTimes(1);
    expect(Object.keys(keep.mock.calls[0][0])).toEqual(['a', 'b']);
    const first = looks;
    config = { island_looks: JSON.parse(JSON.stringify(keep.mock.calls[0][0])) };
    await show([who('a'), who('b')], false);
    await show([who('b'), who('a')], true);
    expect(looks).toEqual(first);
    expect(asked).toHaveLength(2);
    expect(keep).toHaveBeenCalledTimes(1);
  });
  it('a saved look is the one that is shown', async () => {
    await show([who('a')]);
    const [rows] = keep.mock.calls[0] as [Record<string, { look: Look; portrait: string }>];
    config = { island_looks: { a: { ...rows.a, look: { hair: 'Mohawk', hairColor: '#123456', mouth: 'grin' } } } };
    vi.resetModules();
    shown = null;
    keep.mockClear();
    await show([who('a')]);
    expect(looks.get('a')).toEqual({ hair: 'Mohawk', hairColor: '#123456', mouth: 'grin' });
    expect(keep).not.toHaveBeenCalled();
  });
  it('the face comes from what is written: the short texts, then the card', async () => {
    await show([
      who('a', { metadata: { description: 'A stoic guard.' }, persona: { source: '', expanded: 'You are cheerful.' } }),
      who('b', { persona: { source: 'keeps bees', expanded: 'You wear a flat expression.' } }),
      who('c', { portrait_image: 'a.png', metadata: { soulcaster_sheet: { personality: { tone: 'sunny and curious' }, appearance: {} } } }),
    ]);
    expect(['a', 'b', 'c'].map((id) => looks.get(id)?.mouth)).toEqual(['stern', 'neutral', 'smile']);
  });
  it('a portrait changed on another computer is read again, at the same address', async () => {
    await show([who('a', { cloud_updated_at: '2026-01-01' })]);
    // Something else about the companion changed: the picture is the same, and so is the look.
    const first = looks.get('a');
    await show([who('a', { cloud_updated_at: '2026-01-02' })]);
    expect(looks.get('a')).toBe(first);
    expect(keep).toHaveBeenCalledTimes(1);
    files['a.png'] = BLUE;
    await show([who('a', { cloud_updated_at: '2026-01-03' })]);
    expect(looks.get('a')?.hairColor).toBe('#1e1ec8');
    // The window would answer the same address with the picture it has.
    expect(new Set(asked).size).toBe(3);
    expect(keep).toHaveBeenCalledTimes(2);
  });
  it('without a portrait yet nothing is saved, and the real look comes once', async () => {
    delete files['a.png'];
    await show([who('a')]);
    const waiting = looks.get('a');
    expect(waiting).toBeDefined();
    expect(keep).not.toHaveBeenCalled();
    await show([who('a')], false);
    await show([who('a')]);
    expect(looks.get('a')).toEqual(waiting);
    files['a.png'] = RED;
    await show([who('a')], false);
    await show([who('a')]);
    expect(looks.get('a')?.hairColor).toBe('#c81e1e');
    expect(keep).toHaveBeenCalledTimes(1);
  });
  it('a companion nobody can make sense of does not keep the others outside', async () => {
    await show([who('a'), { id: 'odd', get metadata(): never { throw new Error('odd'); } } as never]);
    expect(looks.get('a')?.hairColor).toBe('#c81e1e');
    expect(looks.has('odd')).toBe(true);
  });
  it('when the settings cannot be read, a figure is shown but nothing is written over the saved ones', async () => {
    const real = config;
    config = null as never;
    await page.unmount();
    page = await openPage(vi.stubGlobal, { getConfig: async () => { if (!config) throw new Error('busy'); return config; }, islandKeepLooks: keep, voiceListVoices: async () => [] });
    await show([who('a')]);
    expect(looks.get('a')?.hairColor).toBe('#c81e1e');
    expect(keep).not.toHaveBeenCalled();
    config = real;
    await show([who('a')], false);
    await show([who('a')]);
    expect(keep).toHaveBeenCalledTimes(1);
  });
  it('does not look while the town is covered', async () => {
    await show([who('a')], false);
    expect(looks.size).toBe(0);
    expect(asked).toEqual([]);
  });
});

describe('an account switch', () => {
  const swap = async (): Promise<void> => {
    const { useIslandStore } = await import('../../lib/stores/useIslandStore');
    await page.act(() => useIslandStore.getState().resetForScope());
  };
  it('while the pictures load: nothing is shown and nothing is saved', async () => {
    let go = (): void => {};
    holdPictures = new Promise((ok) => (go = ok));
    await show([who('a')]);
    expect(asked).toHaveLength(1);
    // The next account has nobody yet.
    await swap();
    await show([]);
    await page.act(go);
    expect(looks.size).toBe(0);
    expect(keep).not.toHaveBeenCalled();
  });
  it('the same companion with another portrait there is read anew', async () => {
    await show([who('a')]);
    expect(looks.get('a')?.hairColor).toBe('#c81e1e');
    files['a.png'] = BLUE;
    config = {};
    await swap();
    await show([who('a')]);
    expect(looks.get('a')?.hairColor).toBe('#1e1ec8');
  });
});
