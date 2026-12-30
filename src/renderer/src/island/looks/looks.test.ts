/** Companions look like themselves: what each source says, and who wins. */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { rgb2lch } from '../figure/color';
import { BOTTOM, EXTRA, HAIR, HAT, SHOES, TOP, type Look } from '../figure/look';
import { STARDEW_HAIR_LEGEND, STARDEW_SHIRT_LEGEND, STARDEW_SKIN_LEGEND } from '@shared/stardewAppearance';
import { drawCells } from '../figure/sheet';
import { readKept, type Kept } from './kept';
import { alike, lookFor, looksFor, type Sources } from './looks';
import { readPortrait, shrink } from './portrait';
import type { Seen } from './seen';
import { readSkin } from './skin';
import { readStardew, type StardewRow } from './stardew';
import { restingFace } from './temper';
import { readDescription, readSheet } from './words';

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const near = (a: string | undefined, b: string): number => (a ? Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i])) : 999);
const names = (l: readonly { name: string }[]): string[] => l.map((o) => o.name);

/** A plain drawn portrait: a head with hair, eyes and clothes on a background. */
async function portrait(o: { back: string; hair: string; skin: string; cloth: string; long?: boolean; eyes?: string; shade?: string; mouth?: string; whites?: boolean }, size = 640): Promise<Seen> {
  const strands = o.long ? `<rect x="22" y="30" width="12" height="70" fill="${o.hair}"/><rect x="66" y="30" width="12" height="70" fill="${o.hair}"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><rect width="100" height="100" fill="${o.back}"/>
    <ellipse cx="50" cy="36" rx="25" ry="26" fill="${o.hair}"/><rect x="43" y="56" width="14" height="16" fill="${o.skin}"/><path d="M14 100 Q16 70 50 70 Q84 70 86 100Z" fill="${o.cloth}"/>${strands}
    <ellipse cx="50" cy="42" rx="17" ry="20" fill="${o.skin}"/><path d="M33.500 38 A17 20 0 0 0 66.500 38Z" fill="${o.shade ?? o.skin}"/><path d="M32 34 Q50 20 68 34 L68 28 Q50 10 32 28Z" fill="${o.hair}"/>
    ${o.whites ? [43, 57].map((x) => `<ellipse cx="${x}" cy="42.500" rx="6" ry="4.500" fill="#201820"/><ellipse cx="${x}" cy="43" rx="5" ry="3.500" fill="#fbfaf8"/>`).join('') : ''}
    <ellipse cx="43" cy="43" rx="3" ry="3.500" fill="${o.eyes ?? '#1c2430'}"/><ellipse cx="57" cy="43" rx="3" ry="3.500" fill="${o.eyes ?? '#1c2430'}"/>${o.mouth ?? '<rect x="46" y="54" width="8" height="1.500" fill="#803030"/>'}</svg>`;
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
  it('tells red and grey eyes from a blush and from shade, when it can see them well', async () => {
    const o = { back: '#dfe6ee', hair: '#26232d', skin: '#edd5cc', cloth: '#3f6fb0', whites: true };
    for (const eyes of ['#c23a38', '#8f8d8e']) expect(near((await portrait({ ...o, eyes }, 1024)).eyeColor, eyes), eyes).toBeLessThan(40);
    expect(near((await portrait({ ...o, eyes: '#3a7b97' }, 1024)).eyeColor, '#3a7b97')).toBeLessThan(40);
    // Red cheeks and grey clothes are no eyes.
    const cheeks = '<ellipse cx="40" cy="51" rx="4" ry="2.500" fill="#eda79c"/><ellipse cx="60" cy="51" rx="4" ry="2.500" fill="#eda79c"/>';
    for (const more of [{ mouth: cheeks }, { cloth: '#8f8d8e' }]) expect((await portrait({ ...o, whites: false, ...more, eyes: '#1c1c1c' }, 1024)).eyeColor ?? '').not.toMatch(/^#(8|9|c|d)/);
  }, 30_000);
  it('sees a smile, and says nothing about any other mouth', async () => {
    const o = { back: '#dfe6ee', hair: '#5a3c28', skin: '#f2cdb0', cloth: '#2f5fb0' },
      line = (d: string, more = 'fill="none" stroke-width="1"'): string => `<path d="${d}" stroke="#602020" stroke-linecap="round" ${more}/>`,
      mouth = async (m: string): Promise<Seen['mouth']> => (await portrait({ ...o, mouth: m }, 1024)).mouth;
    expect(await mouth(line('M44 53 Q50 57.500 56 53'))).toBe('smile');
    expect(await mouth(line('M43 52.500 Q50 54 57 52.500 Q50 60 43 52.500Z', 'fill="#ffffff" stroke-width=".8"'))).toBe('grin');
    expect(await mouth(line('M45 54.500 H55'))).toBeUndefined();
    expect(await mouth(line('M44 56 Q50 52 56 56'))).toBeUndefined();
    expect(await mouth('')).toBeUndefined();
    // A mask, with its edge over the nose.
    expect(await mouth('<path d="M32 48 Q50 46 68 48 L66 58 Q50 66 34 58Z" fill="#30303a"/>')).toBeUndefined();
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
  it('a face: one that is named, then the temper, and no answer when it can be both', () => {
    const says = (short: string, card = ''): unknown => restingFace(short, card);
    for (const t of ['A baker with a warm smile for everyone.', 'Always smiling, even in the rain.', 'A cheerful gardener.', 'She is warm, chatty and loves bees.']) expect(says(t), t).toEqual({ mouth: 'smile' });
    expect(says('A pirate with a cocky grin.')).toEqual({ mouth: 'grin' });
    for (const t of ['A stoic guard.', 'He never smiles.', 'She doesn’t smile.', 'A captain with a permanent scowl.', 'Stern but fair judge.', 'A cold, silent hunter.']) expect(says(t), t).toEqual({ mouth: 'stern' });
    expect(says('A clerk with a blank expression.')).toEqual({ mouth: 'neutral' });
    // Said of something else, turned around, or both at once.
    for (const t of ['Sells cold drinks and warm bread.', 'A potter who is not cheerful at all.', 'Not a gentle person.', 'A gruff but playful sailor.', 'Playful, with a dry wit.', 'A kind of wizard.', '']) expect(says(t), t).toEqual({});
  });
  it('a face from a whole card: the short text goes first, and one word of many is not enough', () => {
    const card = 'You keep bees. You are blunt with strangers and ruthless at cards.';
    expect(restingFace('A cheerful beekeeper.', card)).toEqual({ mouth: 'smile' });
    expect(restingFace('A beekeeper.', card)).toEqual({ mouthGuess: 'stern' });
    expect(restingFace('A beekeeper.', `${card} You are gentle with bees.`)).toEqual({});
    expect(restingFace('A beekeeper.', 'You are blunt with strangers.')).toEqual({});
    expect(restingFace('A beekeeper.', `${card} You wear a flat expression.`)).toEqual({ mouth: 'stern' });
    expect(restingFace('A beekeeper.', 'You wear a flat expression.')).toEqual({ mouth: 'neutral' });
    // A smile that is told about somebody hard is a moment, not their face.
    expect(restingFace('A beekeeper.', `${card} Now and then a warm smile.`)).toEqual({ mouthGuess: 'stern' });
    const t0 = performance.now();
    restingFace('cold '.repeat(40_000), 'not warm smile '.repeat(40_000));
    expect(performance.now() - t0).toBeLessThan(700);
  });
  it('a sheet: the face comes from tone and card line', () => {
    expect(readSheet({ personality: { tone: 'stoic and meticulous' }, appearance: {} }).mouth).toBe('stern');
    expect(readSheet({ personality: { tone: 'sunny, earnest' }, card_line: 'A florist who talks to her plants.' }).mouth).toBe('smile');
    expect(readSheet({ personality: { tone: 'gentle and brooding' } }).mouth).toBeUndefined();
    expect(readSheet({ personality: 'sunny', card_line: 7, appearance: { distinguishing_features: ['a crooked grin'] } }).mouth).toBe('grin');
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
  it('the face at rest: what is written, then a smile in the portrait, and neutral when nobody knows', () => {
    const smiling: Seen = { ...seen, mouth: 'smile' },
      grinning: Seen = { ...seen, mouth: 'grin' };
    for (let i = 0; i < 40; i++) {
      const l = lookFor(c(`m${i}`, { portrait: seen, voice: i % 2 ? 'male' : 'female' }));
      expect(l.mouth).toBe('neutral');
      // Sharp eyes come with a frown: not by chance.
      expect(l.eyes).not.toBe('Sharp');
    }
    expect(lookFor(c('a', { portrait: smiling })).mouth).toBe('smile');
    expect(lookFor(c('a', { portrait: smiling, words: { mouth: 'stern' } }))).toMatchObject({ mouth: 'stern', eyes: 'Sharp' });
    expect(lookFor(c('a', { portrait: grinning, words: { mouth: 'neutral' } })).mouth).toBe('neutral');
    expect(lookFor(c('a', { portrait: grinning, words: { mouth: 'smile' } })).mouth).toBe('grin');
    expect(lookFor(c('a', { portrait: seen, words: { mouth: 'smile' }, sheet: { mouth: 'stern', eyes: 'Big' } }))).toMatchObject({ mouth: 'stern', eyes: 'Big' });
    // A guess counts for less than the portrait.
    expect(lookFor(c('a', { portrait: grinning, words: { mouthGuess: 'stern' } }))).toMatchObject({ mouth: 'grin' });
    expect(lookFor(c('a', { portrait: seen, words: { mouthGuess: 'stern' } }))).toMatchObject({ mouth: 'stern', eyes: 'Sharp' });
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
  /** Everybody with a portrait of their own, as the loader hands them over. */
  const known = (id: string, portrait: Seen, more: Partial<Sources> = {}): Sources => c(id, { portrait, mark: JSON.stringify(portrait), ...more });
  const keptFrom = (...all: Record<string, Kept>[]): Map<string, Kept> => readKept(JSON.parse(JSON.stringify(Object.assign({}, ...all))));
  const wolf = (id: string, fur: string, more: Partial<Sources> = {}): Sources =>
    known(id, { faceless: true, topColor: fur }, { words: { being: { kind: 'animal', species: 'wolf' } }, ...more });

  it('never two alike, whoever comes first', () => {
    const twins = Array.from({ length: 12 }, (_, i) => known(`t${i}`, seen, { sheet: { hair: 'Bob', top: 'Hoodie' }, created: `2026-01-${10 + i}` }));
    const all = [...looksFor(twins).looks.values()];
    for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) expect(alike(all[i], all[j])).toBe(false);
  });
  it('a grey and a white wolf are two wolves, and both keep their fur', () => {
    const { looks } = looksFor([wolf('grey', '#8d8a92'), wolf('white', '#f1f0f4')]);
    expect(looks.get('grey')).toEqual({ being: { kind: 'animal', species: 'wolf', fur: '#8d8a92' } });
    expect(looks.get('white')).toEqual({ being: { kind: 'animal', species: 'wolf', fur: '#f1f0f4' } });
  });
  it('animals and robots who are alike get a scarf, not another colour', () => {
    const wolves = [...looksFor(Array.from({ length: 6 }, (_, i) => wolf(`w${i}`, '#8d8a92'))).looks.values()];
    for (const l of wolves) expect(l.being).toMatchObject({ fur: '#8d8a92' });
    expect(wolves.filter((l) => l.extras?.includes('Scarf'))).toHaveLength(5);
    const robots = [...looksFor(['r1', 'r2'].map((id) => known(id, { faceless: true, topColor: '#888888' }, { words: { being: { kind: 'robot' } } }))).looks.values()];
    for (const l of robots) expect(l.topColor).toBe('#888888');
    for (const all of [wolves, robots]) for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) expect(alike(all[i], all[j])).toBe(false);
    // The scarf is drawn.
    expect(drawCells(robots[0], [[['f', 'stand', 0]]]).data).not.toEqual(drawCells(robots[1], [[['f', 'stand', 0]]]).data);
  });
  it('an older companion who comes later changes nobody, and neither does one who leaves', () => {
    const sheet: Seen = { hair: 'Bob', top: 'Hoodie' };
    const first = known('b-first', seen, { sheet, created: '2026-05-01' }),
      older = known('a-older', seen, { sheet, created: '2024-01-01' });
    const one = looksFor([first]);
    const two = looksFor([older, first], { kept: keptFrom(one.fresh), shown: one.looks });
    expect(two.looks.get('b-first')).toEqual(one.looks.get('b-first'));
    expect(alike(two.looks.get('a-older')!, two.looks.get('b-first')!)).toBe(false);
    expect(Object.keys(two.fresh)).toEqual(['a-older']);
    // After a restart only what was saved is known.
    const left = looksFor([older], { kept: keptFrom(one.fresh, two.fresh) });
    expect(left.looks.get('a-older')).toEqual(two.looks.get('a-older'));
    expect(left.fresh).toEqual({});
  });
  it('another portrait may change its companion, the same one never does', () => {
    const a = known('a', seen),
      one = looksFor([a]);
    // The same picture, but this version of the app would read it in another way.
    expect(looksFor([{ ...a, portrait: { ...seen, hairColor: '#b8442e' } }], { kept: keptFrom(one.fresh) }).looks.get('a')).toEqual(one.looks.get('a'));
    const next = looksFor([known('a', { ...seen, hairColor: '#b8442e' })], { kept: keptFrom(one.fresh), shown: one.looks });
    expect(next.looks.get('a')?.hairColor).toBe('#b8442e');
    expect(Object.keys(next.fresh)).toEqual(['a']);
  });
  it('without a portrait a look is for the time being: not saved, the same while the app runs, and replaced once', () => {
    const waits = c('a'),
      one = looksFor([waits]);
    expect(one.fresh).toEqual({});
    expect(looksFor([waits, known('0', { ...seen, hairColor: one.looks.get('a')!.hairColor })], { shown: one.looks }).looks.get('a')).toEqual(one.looks.get('a'));
    const real = looksFor([known('a', seen)], { shown: one.looks });
    expect(real.looks.get('a')?.hairColor).toBe(seen.hairColor);
    expect(real.fresh.a.look).toEqual(real.looks.get('a'));
    // The portrait is away for a while: nothing changes.
    expect(looksFor([waits], { kept: keptFrom(real.fresh) }).looks.get('a')).toEqual(real.looks.get('a'));
  });
  it('a look saved before faces were read gets its mouth, once, and stays as it is otherwise', () => {
    const a = known('a', seen, { words: { mouth: 'stern' } }),
      { mouth: _, ...old } = { ...looksFor([a]).looks.get('a')!, eyes: 'Big', hair: 'Mohawk' };
    const next = looksFor([a, wolf('w', '#8d8a92')], { kept: keptFrom({ a: { look: old, portrait: a.mark! }, w: { look: { being: { kind: 'animal', species: 'wolf' } }, portrait: 'x' } }) });
    expect(next.looks.get('a')).toEqual({ ...old, mouth: 'stern' });
    expect(next.fresh.a).toEqual({ look: { ...old, mouth: 'stern' }, portrait: a.mark });
    expect(looksFor([a], { kept: keptFrom(next.fresh) }).fresh).toEqual({});
    // No portrait at hand: shown with a mouth, saved when there is one.
    const waits = looksFor([c('a')], { kept: keptFrom({ a: { look: old, portrait: 'x' } }) });
    expect(waits.looks.get('a')).toEqual({ ...old, mouth: 'neutral' });
    expect(waits.fresh).toEqual({});
  });
  it('Marv stays red, and nobody looks like him, Sui, Lyra or the player', () => {
    const marv = c(DEFAULT_CHARACTER_UUIDS.marv, { created: '2026-09-01' }),
      robot = known('robot', { faceless: true, topColor: '#9a2320' }, { words: { being: { kind: 'robot' } }, created: '2020-01-01' });
    const red = lookFor(marv);
    for (const party of [[robot, marv], [robot]]) {
      const { looks } = looksFor(party);
      expect(looks.get(marv.id) ?? red).toEqual(red);
      expect(looks.get('robot')).toMatchObject({ topColor: '#9a2320', extras: ['Scarf'] });
    }
    const sui = known('s', { ...seen, hairColor: '#dcdff0' }, { sheet: { hair: 'Long, straight', topColor: '#38456c' } }),
      lyra = known('l', { ...seen, hairColor: '#7a4b3a' }, { sheet: { hair: 'Long, wavy', topColor: '#795545' } });
    const { looks } = looksFor([sui, lyra]);
    expect(looks.get('s')).toMatchObject({ hair: 'Long, straight', hairColor: '#dcdff0' });
    expect(looks.get('s')!.topColor).not.toBe('#38456c');
    expect(looks.get('l')!.topColor).not.toBe('#795545');
    const same = lookFor(known('p', seen));
    expect(alike(looksFor([known('p', seen)], { others: [same] }).looks.get('p')!, same)).toBe(false);
  });
});

describe('the saved looks', () => {
  it('come back the way they were shown, person or not', () => {
    const party: Sources[] = Array.from({ length: 60 }, (_, i) => ({
      id: `id-${i}`,
      mark: 'm',
      portrait: i % 5 ? { hairColor: '#d0d0e3', topColor: '#2a2a3a', hairLength: 'long' } : { faceless: true, topColor: '#888888' },
      words: i % 5 ? null : { being: i % 2 ? { kind: 'robot' } : { kind: 'animal', species: 'fox' } },
    }));
    const { looks, fresh } = looksFor(party);
    const back = readKept(JSON.parse(JSON.stringify(fresh)));
    for (const [id, l] of looks) expect(JSON.stringify(back.get(id)?.look)).toBe(JSON.stringify(l));
    for (const row of Object.values(fresh)) expect(JSON.stringify(row).length).toBeLessThan(700);
  });
  it('odd rows are left out, the others stay', () => {
    for (const odd of [undefined, null, 'looks', 7, []]) expect(readKept(odd).size).toBe(0);
    const good = { look: { hair: 'Bob' }, portrait: 'x' };
    const kept = readKept({ a: good, b: null, c: { look: 'Bob', portrait: 'x' }, d: { look: {}, portrait: 'x' }, e: { look: { hair: 'Bob' } }, f: { look: { being: { kind: 'ghost' } }, portrait: 'x' }, g: { look: { being: { kind: 'animal', species: 'Wolf; 1' } }, portrait: 'x' }, h: { look: { hair: 'Bob', topColor: 'red', extras: ['Bomb', 'Scarf'] }, portrait: 'x' } });
    expect([...kept.keys()]).toEqual(['a', 'h']);
    expect(kept.get('h')!.look).toEqual({ hair: 'Bob', extras: ['Scarf'] });
  });
});
