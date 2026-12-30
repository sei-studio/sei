/** Companions look like themselves: what each source says, and who wins. */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { rgb2lch } from '../figure/color';
import { BOTTOM, EXTRA, HAIR, HAT, SHOES, TOP, type Look } from '../figure/look';
import { STARDEW_HAIR_LEGEND, STARDEW_SHIRT_LEGEND, STARDEW_SKIN_LEGEND } from '@shared/stardewAppearance';
import { alike, lookFor, looksFor, type Sources } from './looks';
import { readPortrait, shrink } from './portrait';
import type { Seen } from './seen';
import { readSkin } from './skin';
import { readStardew, type StardewRow } from './stardew';
import { readDescription, readSheet } from './words';

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const near = (a: string | undefined, b: string): number => (a ? Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i])) : 999);
const names = (l: readonly { name: string }[]): string[] => l.map((o) => o.name);

/** A plain drawn portrait: a head with hair, eyes and clothes on a background. */
async function portrait(o: { back: string; hair: string; skin: string; cloth: string; long?: boolean; eyes?: string; shade?: string }, size = 640): Promise<Seen> {
  const strands = o.long ? `<rect x="22" y="30" width="12" height="70" fill="${o.hair}"/><rect x="66" y="30" width="12" height="70" fill="${o.hair}"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><rect width="100" height="100" fill="${o.back}"/>
    <ellipse cx="50" cy="36" rx="25" ry="26" fill="${o.hair}"/><rect x="43" y="56" width="14" height="16" fill="${o.skin}"/><path d="M14 100 Q16 70 50 70 Q84 70 86 100Z" fill="${o.cloth}"/>${strands}
    <ellipse cx="50" cy="42" rx="17" ry="20" fill="${o.skin}"/><path d="M33.500 38 A17 20 0 0 0 66.500 38Z" fill="${o.shade ?? o.skin}"/><path d="M32 34 Q50 20 68 34 L68 28 Q50 10 32 28Z" fill="${o.hair}"/>
    <ellipse cx="43" cy="43" rx="3" ry="3.500" fill="${o.eyes ?? '#1c2430'}"/><ellipse cx="57" cy="43" rx="3" ry="3.500" fill="${o.eyes ?? '#1c2430'}"/><rect x="46" y="54" width="8" height="1.500" fill="#803030"/></svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pic = { data, width: info.width, height: info.height };
  return readPortrait(shrink(pic), pic).seen;
}

describe('a portrait', () => {
  it('gives the colours of hair, skin and clothes, and how long the hair is', async () => {
    const short = await portrait({ back: '#dfe6ee', hair: '#a33a2a', skin: '#f2cdb0', cloth: '#2f5fb0' });
    expect(near(short.hairColor, '#a33a2a')).toBeLessThan(40);
    expect(near(short.skin, '#f2cdb0')).toBeLessThan(40);
    expect(near(short.topColor, '#2f5fb0')).toBeLessThan(40);
    expect(short.hairLength).not.toBe('long');
    const long = await portrait({ back: '#22303c', hair: '#e8d9a0', skin: '#8d5a3a', cloth: '#7a2f6a', long: true });
    expect(near(long.hairColor, '#e8d9a0')).toBeLessThan(40);
    expect(near(long.skin, '#8d5a3a')).toBeLessThan(40);
    expect(long.hairLength).toBe('long');
  });
  it('says the same at every size, and sees the eyes', async () => {
    const o = { back: '#dfe6ee', hair: '#854d38', skin: '#edd5cc', cloth: '#c7c2be', long: true, eyes: '#3a7b97' };
    for (const size of [96, 200, 512, 760, 1024]) {
      const s = await portrait(o, size);
      expect(near(s.skin, o.skin), `skin at ${size}`).toBeLessThan(25);
      expect(near(s.hairColor, o.hair), `hair at ${size}`).toBeLessThan(25);
      expect(near(s.eyeColor, o.eyes), `eyes at ${size}`).toBeLessThan(40);
    }
    expect((await portrait({ ...o, eyes: '#1c1c1c' })).eyeColor).toBeUndefined();
  }, 30_000);
  it('goes by the lit half of a face, not by the half in the shade', async () => {
    const pic = (skin: string, shade: string): Promise<Seen> => portrait({ back: '#3a4450', hair: '#dfd9df', skin, cloth: '#221e21', shade });
    expect(near((await pic('#f2cab4', '#bd8b71')).skin, '#f2cab4')).toBeLessThan(25);
    // brown skin stays brown
    expect(near((await pic('#a86a3d', '#7c4a2a')).skin, '#a86a3d')).toBeLessThan(40);
  }, 30_000);
  it('leaves white and black without the tint of the light, and pale colours with theirs', async () => {
    const hair = async (c: string) => (await portrait({ back: '#4a6a8a', hair: c, skin: '#c98f6a', cloth: '#3f6fb0' })).hairColor!;
    const spread = (c: string): number => Math.max(...rgb(c)) - Math.min(...rgb(c));
    expect(spread(await hair('#dfd4d6'))).toBeLessThan(3);
    expect(spread(await hair('#2d282d'))).toBeLessThan(3);
    expect(spread(await hair('#d0d0e3'))).toBeGreaterThan(12);
    expect(spread(await hair('#e8d9a0'))).toBeGreaterThan(40);
  }, 30_000);
  it('takes the shine off black hair, and leaves brown and grey alone', async () => {
    const hair = async (c: string) => (await portrait({ back: '#dfe6ee', hair: c, skin: '#edd5cc', cloth: '#3f6fb0', long: true })).hairColor;
    expect(near(await hair('#5e5551'), '#222222')).toBeLessThan(25);
    for (const c of ['#5a3c28', '#8d8a92']) expect(near(await hair(c), c), c).toBeLessThan(25);
  }, 30_000);
  it('without a face says so, and gives the one colour there is', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#e8eef4"/><rect x="50" y="40" width="100" height="160" fill="#2a8a4a"/></svg>';
    const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const seen = readPortrait(shrink({ data, width: info.width, height: info.height })).seen;
    expect(seen.faceless).toBe(true);
    expect(seen.hairColor).toBeUndefined();
    expect(near(seen.topColor, '#2a8a4a')).toBeLessThan(40);
  });
});

describe('a Minecraft skin', () => {
  const skin = (paint: [number, number, number, number, string][], h = 64): Seen => {
    const data = new Uint8Array(64 * h * 4);
    for (const [x, y, w, tall, c] of paint)
      for (let b = y; b < y + tall; b++) for (let a = x; a < x + w; a++) data.set([...rgb(c), 255], (b * 64 + a) * 4);
    return readSkin({ data, width: 64, height: h });
  };
  const base: [number, number, number, number, string][] = [
    [8, 0, 8, 8, '#603018'],
    [0, 8, 32, 8, '#603018'],
    [8, 10, 8, 6, '#e8b890'],
    [16, 16, 24, 16, '#3060a0'],
    [0, 16, 16, 13, '#404040'],
    [0, 29, 16, 3, '#201008'],
  ];
  it('gives every piece of clothing its colour', () => {
    const s = skin(base);
    expect(near(s.hairColor, '#603018')).toBeLessThan(8);
    expect(near(s.skin, '#e8b890')).toBeLessThan(8);
    expect(near(s.topColor, '#3060a0')).toBeLessThan(8);
    expect(near(s.bottomColor, '#404040')).toBeLessThan(8);
    expect(near(s.shoeColor, '#201008')).toBeLessThan(8);
    expect(s.hairLength).not.toBe('long');
    expect(skin([...base, [32, 20, 8, 8, '#603018']]).hairLength).toBe('long');
  });
  it('a file that is no skin says nothing', () => {
    expect(readSkin({ data: new Uint8Array(50 * 50 * 4), width: 50, height: 50 })).toEqual({});
  });
});

describe('written looks', () => {
  it('a sheet: each colour goes with its own piece', () => {
    const s = readSheet({
      gender: 'female',
      age: 24,
      background: 'human',
      appearance: {
        hair: 'long wavy hair, black-to-red ombre',
        eyes: 'sharp emerald green eyes',
        skin: 'warm brown',
        height: 'tall',
        build: 'slender',
        outfit: 'an oversized navy hoodie over a white tee, black pleated skirt, and brown knee-high boots',
        accessories: 'round glasses, a red scarf',
      },
    });
    expect(s).toMatchObject({ masc: false, hair: 'Long, wavy', hairMix: 'tips', eyes: 'Sharp', body: 'Tall, slim', top: 'Hoodie', bottom: 'Skirt', shoes: 'Tall boots', extras: ['Round glasses', 'Scarf'] });
    expect(near(s.topColor, '#2d3a70')).toBeLessThan(10);
    expect(near(s.bottomColor, '#26232d')).toBeLessThan(10);
    expect(near(s.extraColor, '#c23a38')).toBeLessThan(10);
  });
  it('a sheet of any length is read at once: it can come from somebody else', () => {
    const long = 'long hair, '.repeat(9_000) + 'a silver braid',
      dashes = '-a'.repeat(50_000);
    const t0 = performance.now();
    const seen = readSheet({ appearance: { hair: long, outfit: 'a blazer, '.repeat(10_000), accessories: Array.from({ length: 50_000 }, () => 'a long red scarf'), eyes: 'wide '.repeat(20_000) } });
    readDescription(`${dashes} hair the ${dashes}`, true);
    expect(performance.now() - t0).toBeLessThan(700);
    expect(seen).toMatchObject({ hair: 'Long, straight', top: 'Jacket' });
  });
  it('a description only counts where it can hardly mean anything else', () => {
    expect(readDescription('A grumpy robot who fixes ships.', true).being).toEqual({ kind: 'robot' });
    // With a human face in the portrait it is a word about character.
    expect(readDescription('He works like a machine.', false).being).toBeUndefined();
    expect(readDescription('She is a catgirl with silver hair.', false)).toMatchObject({ masc: false, extras: ['Cat ears'], hairColor: '#d4d8e4' });
    expect(readDescription('He loves his cat and the forest.', false).extras).toBeUndefined();
  });
  it('a Stardew Valley look: every number of the game leads to a part that exists', () => {
    const row: StardewRow = { gender: 'female', skin: 4, hair: 30, hairColor: '#FF00AA', eyeColor: '#00aa00', shirt: 1000, pants: 3, pantsColor: '#112233', accessory: 8, source: 'auto', version: 2 };
    expect(readStardew(row)).toMatchObject({ masc: false, hair: 'Pigtails', hairColor: '#ff00aa', bottom: 'Skirt', bottomColor: '#112233', extras: ['Round glasses'] });
    for (const { id } of STARDEW_HAIR_LEGEND) expect(names(HAIR), String(id)).toContain(readStardew({ ...row, hair: id })?.hair);
    for (const { id } of STARDEW_SKIN_LEGEND) expect(readStardew({ ...row, skin: id })?.skin, String(id)).toMatch(/^#/);
    for (const { id } of STARDEW_SHIRT_LEGEND) expect(names(TOP), String(id)).toContain(readStardew({ ...row, shirt: id })?.top);
    for (const a of [-1, 0, 1, 3, 5, 6, 7, 8, 10, 13, 15, 16]) for (const x of readStardew({ ...row, accessory: a })?.extras ?? []) expect(names(EXTRA)).toContain(x);
    // The first version guessed from the personality.
    expect(readStardew({ ...row, version: 1 })).toBeNull();
    expect(readStardew({ ...row, version: undefined, source: 'user' })).not.toBeNull();
  });
});

describe('a look for each companion', () => {
  const seen: Seen = { hairColor: '#d0d0e3', skin: '#fdebdf', hairLength: 'long', topColor: '#2a2a3a' };
  const c = (id: string, more: Partial<Sources> = {}): Sources => ({ id, ...more });
  it('names only parts that exist, for anybody', () => {
    for (let i = 0; i < 300; i++) {
      const l = lookFor(c(`id-${i}`, i % 2 ? { portrait: { ...seen, hairLength: (['none', 'short', 'chin', 'long'] as const)[i % 4] } } : {}));
      expect(names(HAIR)).toContain(l.hair);
      expect(names(TOP)).toContain(l.top);
      expect(names(BOTTOM)).toContain(l.bottom);
      expect(names(SHOES)).toContain(l.shoes);
      expect(names(HAT)).toContain(l.hat ?? 'None');
    }
  });
  it('the written look wins over the picture, the picture over chance', () => {
    const l = lookFor(c('a', { portrait: seen, sheet: { hair: 'Two buns', hairColor: '#c23a38' }, stardew: { hairColor: '#3aa3a0' } }));
    expect(l).toMatchObject({ hair: 'Two buns', hairColor: '#3aa3a0', skin: '#fdebdf', topColor: '#2a2a3a' });
    expect(lookFor(c('a', { portrait: seen })).hair).toMatch(/^Long/);
  });
  it('clothes come from the skin, unless it is the skin of somebody else', () => {
    const own: Seen = { hairColor: '#c8c8dc', skin: '#f8e0d0', topColor: '#8a1c2c', bottomColor: '#101010', shoeColor: '#503010' };
    expect(lookFor(c('a', { portrait: seen, skin: own }))).toMatchObject({ topColor: '#8a1c2c', bottomColor: '#101010', shoeColor: '#503010' });
    expect(lookFor(c('a', { portrait: seen, skin: { ...own, hairColor: '#20160c' } })).topColor).toBe('#2a2a3a');
  });
  it('a pale face in the shade does not turn brown, a brown one stays brown', () => {
    expect(rgb2lch(...rgb(lookFor(c('a', { portrait: { ...seen, skin: '#c19e8e' } })).skin!))[0]).toBeGreaterThan(0.85);
    expect(lookFor(c('a', { portrait: { ...seen, skin: '#a86a3d' } })).skin).toBe('#a86a3d');
  });
  it('Marv is the red robot he is', () => {
    expect(lookFor(c(DEFAULT_CHARACTER_UUIDS.marv)).being).toEqual({ kind: 'robot' });
  });
  it('never two alike, and nobody changes when somebody joins', () => {
    const twins = Array.from({ length: 12 }, (_, i) => c(`t${i}`, { portrait: seen, sheet: { hair: 'Bob', top: 'Hoodie' }, created: `2026-01-${10 + i}` }));
    const before = looksFor(twins.slice(0, 5)),
      after = looksFor([...twins].reverse());
    for (const [id, l] of before) expect(after.get(id)).toEqual(l);
    const all: Look[] = [...after.values()];
    for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) expect(alike(all[i], all[j])).toBe(false);
    const robots = looksFor([c('r1', { words: { being: { kind: 'robot' } }, portrait: { faceless: true, topColor: '#888888' } }), c('r2', { words: { being: { kind: 'robot' } }, portrait: { faceless: true, topColor: '#888888' } })]);
    expect(alike(robots.get('r1')!, robots.get('r2')!)).toBe(false);
  });
});
