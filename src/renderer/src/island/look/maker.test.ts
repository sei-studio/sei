/** "Your look": what each choice does, and that every option has a name in every language. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DICTIONARIES } from '../../lib/i18n';
import { drawOne } from '../figure/sheet';
import { EXAMPLES } from '../figure/examples';
import { isWhole, readLook, TOP } from '../figure/look';
import { choose, CROPS, rowsOf, START, surprise, TABS, withExtra, type Row } from './maker';

const all = TABS.flatMap((tab) => rowsOf(tab.id, START));
/** Numbers from 0 to 1, the same ones each run. */
const dice = (seed: number) => (): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const picture = (l: Parameters<typeof drawOne>[0], dir: 'f' | 'b' = 'f'): string => Buffer.from(drawOne(l, dir).data).toString('base64');

describe('Your look', () => {
  it('starts as the figure the town shows for a new player', () => {
    expect(picture(START)).toBe(picture(EXAMPLES.kai));
    expect(picture(START, 'b')).toBe(picture(EXAMPLES.kai, 'b'));
  });
  it('every row says what is chosen, exactly once', () => {
    for (const row of all) {
      const on: { on: boolean }[] = row.kind === 'tiles' ? row.choices : row.colours;
      expect(on.filter((c) => c.on), row.label).toHaveLength(1);
    }
  });
  it('every choice shows: no two pictures of a tab are the same', () => {
    for (const row of all) {
      if (row.kind !== 'tiles') continue;
      const seen = new Map<string, string>();
      for (const c of row.choices) {
        const p = picture(c.show ?? c.look);
        expect(seen.get(p), `${row.label}: ${c.id}`).toBeUndefined();
        seen.set(p, c.id);
      }
    }
  }, 30_000);
  it('small extras fill enough of their picture to be told apart, whatever the hair', () => {
    const row = rowsOf('extras', { ...START, hair: 'Long, wavy', hat: 'Beanie' })[0] as Extract<Row, { kind: 'tiles' }>;
    const tile = (c: (typeof row.choices)[number]): string[] => {
      const { x, y, w, h } = CROPS[c.crop],
        p = drawOne(c.show ?? c.look, 'f');
      return Array.from({ length: w * h }, (_, i) => p.data.slice(((y + Math.floor(i / w)) * 32 + x + (i % w)) * 4).slice(0, 4).join());
    };
    const small = row.choices.filter((c) => ['Freckles', 'Plaster', 'Earrings', 'Hearing aid', 'Stubble'].includes(c.id)).map((c) => ({ id: c.id, px: tile(c) }));
    for (const a of small) for (const b of small) if (a !== b) expect(a.px.filter((v, i) => v !== b.px[i]).length / a.px.length, `${a.id}, ${b.id}`).toBeGreaterThan(0.03);
  }, 30_000);
  it('a choice changes only its own field', () => {
    const hair = rowsOf('hair', START)[0] as Extract<Row, { kind: 'tiles' }>;
    const afro = hair.choices.find((c) => c.id === 'Afro')!;
    expect(choose(hair, afro, START)).toEqual({ ...START, hair: 'Afro' });
  });
  it('extras add up, one of a kind, and a second click takes one off', () => {
    let look = withExtra(withExtra(START, 'Scarf'), 'Round glasses');
    expect(look.extras).toEqual(['Scarf', 'Round glasses']);
    look = withExtra(look, 'Dark glasses');
    expect(look.extras).toEqual(['Scarf', 'Dark glasses']);
    expect(withExtra(look, 'Scarf').extras).toEqual(['Dark glasses']);
    expect(withExtra(look, 'None').extras).toEqual([]);
    const row = rowsOf('extras', look)[0] as Extract<Row, { kind: 'tiles' }>;
    expect(row.choices.filter((c) => c.on).map((c) => c.id)).toEqual(['Dark glasses', 'Scarf']);
    expect(choose(row, row.choices.find((c) => c.id === 'Scarf')!, look).extras).toEqual(['Dark glasses']);
  });
  it('offers no trousers under an outfit that hides them', () => {
    for (const { name } of TOP) {
      const rows = rowsOf('bottom', { ...START, top: name });
      expect(rows.length === 0, name).toBe(isWhole(name));
    }
  });
  it('a look by chance is complete, saves and loads as it is, and is not always the same', () => {
    const rnd = dice(7);
    const looks = Array.from({ length: 60 }, () => surprise(rnd));
    for (const l of looks) {
      expect(readLook(JSON.parse(JSON.stringify(l)))).toEqual(l);
      expect(Object.keys(l).sort()).toEqual(Object.keys(START).sort());
      expect(l.topColor).not.toBe(l.bottomColor);
    }
    expect(new Set(looks.map((l) => l.hair)).size).toBeGreaterThan(15);
    expect(() => surprise(() => 1)).not.toThrow();
  });
  it('a saved look from another version, or a broken one, still draws', () => {
    expect(readLook(null)).toBeNull();
    expect(readLook({ hair: 7, topColor: 'red', skin: 'javascript:', extras: 'Scarf' })).toBeNull();
    const odd = readLook({ hair: 'Hair of 2031', topColor: '#4f8fd8', extras: ['Scarf', 'Jetpack', 3] })!;
    expect(odd).toEqual({ hair: 'Hair of 2031', topColor: '#4f8fd8', extras: ['Scarf'] });
    expect(() => drawOne(odd)).not.toThrow();
  });
  it('every name is in every dictionary', () => {
    const words = new Set<string>(TABS.map((x) => x.label));
    for (const row of all) {
      words.add(row.label);
      if (row.kind === 'colours') words.add(row.each);
      else for (const c of row.choices) words.add(c.label);
    }
    const source = readFileSync(fileURLToPath(new URL('./YourLook.tsx', import.meta.url)), 'utf8');
    for (const m of source.matchAll(/\bt\('([^']+)'\)/g)) words.add(m[1]);
    expect(words.size).toBeGreaterThan(140);
    for (const [lang, dict] of Object.entries(DICTIONARIES)) expect([...words].filter((w) => !(w in dict)), lang).toEqual([]);
  });
});
