/** Drawing in small steps gives the same pictures as drawing at once, and keeps them. */
import { describe, expect, it } from 'vitest';
import { drawSheet } from './sheet';
import { pictureKept, pictureSoon, sheetNow, sheetSoon } from './soon';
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
});
