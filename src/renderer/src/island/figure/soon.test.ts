/** Drawing in small steps gives the same pictures as drawing at once, and keeps them. */
import { afterEach, describe, expect, it, vi } from 'vitest';

/** A look that cannot be drawn, for the tests that need one. */
const broken = vi.hoisted(() => ({ hair: '' }));
vi.mock('./sheet', async (real) => {
  const sheet = await real<typeof import('./sheet')>();
  const drawCells: typeof sheet.drawCells = (look, cells) => {
    if (broken.hair && look.hair === broken.hair) throw new Error('cannot be drawn');
    return sheet.drawCells(look, cells);
  };
  return { ...sheet, drawCells };
});

import { drawSheet } from './sheet';
import { pictureKept, pictureSoon, PLAIN, sheetNow, sheetSoon } from './soon';
import type { Look } from './look';

const look: Look = { hair: 'Afro', top: 'Robe', topColor: '#8a62c0', extras: ['Cape'] };

describe('drawing a little at a time', () => {
  it('the sheet is the one drawn at once, and is drawn once', async () => {
    const first = sheetSoon(look);
    expect(sheetSoon({ ...look })).toBe(first);
    const sheet = await first;
    expect([sheet.width, sheet.height]).toEqual([13 * 32, 4 * 48]);
    expect(Buffer.from(sheet.data).equals(Buffer.from(drawSheet(look).data))).toBe(true);
  }, 30_000);
  it('gives the window its turn while a sheet is drawn', async () => {
    let turns = 0;
    const timer = setInterval(() => turns++, 1);
    await sheetSoon({ ...look, hair: 'Locs' });
    clearInterval(timer);
    expect(turns).toBeGreaterThan(2);
  }, 30_000);
  it('finishes a sheet at once when it is needed at once', async () => {
    const hurry = { ...look, hair: 'Bob' },
      soon = sheetSoon(hurry);
    let ready = false;
    void soon.then(() => (ready = true));
    sheetNow(hurry);
    // no timer had its turn in between
    await Promise.resolve();
    await Promise.resolve();
    expect(ready).toBe(true);
    expect(Buffer.from((await soon).data).equals(Buffer.from(drawSheet(hurry).data))).toBe(true);
  }, 30_000);
  it('a picture nobody waits for any more is not drawn', async () => {
    const shown: string[] = [];
    const stop = pictureSoon(look, 'b', () => shown.push('back'));
    stop();
    await new Promise<void>((done) => pictureSoon(look, 'f', () => (shown.push('front'), done())));
    expect(shown).toEqual(['front']);
    expect(pictureKept(look, 'b')).toBeUndefined();
    expect(pictureKept(look, 'f')?.width).toBe(32);
  });

  describe('a figure that cannot be drawn', () => {
    afterEach(() => {
      broken.hair = '';
      vi.restoreAllMocks();
    });
    const said = (): void => void vi.spyOn(console, 'warn').mockImplementation(() => {});
    it('gets a plain picture, and the ones after it are drawn', async () => {
      said();
      broken.hair = 'Mohawk';
      const plain = await new Promise<Uint8ClampedArray>((done) => pictureSoon({ ...look, hair: 'Mohawk' }, 'f', (p) => done(p.data)));
      const next = await new Promise<Uint8ClampedArray>((done) => pictureSoon({ ...look, hair: 'Bob' }, 'l', (p) => done(p.data)));
      expect(plain.some((v) => v > 0)).toBe(true);
      expect(Buffer.from(plain).equals(Buffer.from(next))).toBe(false);
      // Not kept as if it were the real one.
      expect(pictureKept({ ...look, hair: 'Mohawk' }, 'f')).toBeUndefined();
    }, 30_000);
    it('walks the town in a plain sheet', async () => {
      said();
      broken.hair = 'Mohawk';
      const sheet = await sheetSoon({ ...look, hair: 'Mohawk' });
      broken.hair = '';
      expect(Buffer.from(sheet.data).equals(Buffer.from(drawSheet(PLAIN).data))).toBe(true);
    }, 30_000);
    it('a picture that cannot be shown does not hold up the next one', async () => {
      said();
      pictureSoon(look, 'f', () => {
        throw new Error('no canvas');
      });
      await new Promise<void>((done) => pictureSoon(look, 'f', () => done()));
    }, 30_000);
  });
});
