import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { EXAMPLES } from './examples';
import { drawSheet } from './sheet';

const PEOPLE = path.resolve(__dirname, 'testdata');

describe('a made figure next to the drawn townspeople', () => {
  // The townspeople were made with the maker and then given the island's lines and colours by a separate tool. Drawing the same looks here
  // has to give the same pictures, or a made figure would look foreign in the town.
  it.each(Object.keys(EXAMPLES))('%s is drawn as in the town', async (name) => {
    const want = await sharp(name === 'kai' ? path.resolve(__dirname, '../scene/assets/people/kai.png') : path.join(PEOPLE, `${name}.png`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const got = drawSheet(EXAMPLES[name]);
    expect([got.width, got.height]).toEqual([want.info.width, want.info.height]);
    let shape = 0,
      off = 0,
      far = 0,
      solid = 0;
    for (let i = 0; i < got.data.length; i += 4) {
      if (got.data[i + 3] !== want.data[i + 3]) shape++;
      if (!want.data[i + 3]) continue;
      solid++;
      const d = Math.max(...[0, 1, 2].map((k) => Math.abs(got.data[i + k] - want.data[i + k])));
      if (d > 2) off++;
      if (d > 12) far++;
    }
    if (process.env.SHOW) console.log(name, { shape, off, far, solid });
    expect(shape).toBe(0);
    expect(far / solid).toBeLessThan(0.002);
    expect(off / solid).toBeLessThan(0.01);
  });
});
