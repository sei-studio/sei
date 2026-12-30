/** The one line over the town (T845): short however much there is, and in every language. */
import { describe, expect, it } from 'vitest';
import type { News } from '@shared/grow';
import { newsLine, problemLine } from './newsLine';

const t = (key: string, vars: Record<string, string | number> = {}): string => key.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
const NAMES: Record<string, string> = { a: 'Ann', b: 'Ben', c: 'Cleo' };
const line = (...news: News[]): string | null => newsLine(news, (id) => NAMES[id] ?? null, t);
const home = (who: string): News => ({ kind: 'home', who, slot: 'yard', part: 'barrel' });

describe('the news line', () => {
  it('says who changed something, by name, up to two', () => {
    expect(line(home('a'))).toBe('Ann changed their house.');
    expect(line(home('a'), home('a'), home('b'))).toBe('Ann and Ben changed their houses.');
    expect(line(home('a'), home('b'), home('c'))).toBe('Ann and 2 others changed their houses.');
  });
  it('stays two sentences after a long time away, the present first', () => {
    const l = line(home('a'), { kind: 'land', land: 'meadow', stage: 3 }, { kind: 'grown', spot: 'home:0', plant: 'oak', stage: 1 }, { kind: 'quest', id: 1 }, { kind: 'gift', who: 'b', part: 'barrel' }, { kind: 'basket', coins: 40, seeds: 0 });
    expect(l).toBe('Ben brought you a present. There is new land by the island.');
  });
  it('speaks of coins only when there is nothing else, and is silent about nothing and about who is gone', () => {
    expect(line({ kind: 'basket', coins: 12, seeds: 1 })).toBe('The basket has 12 coins for you.');
    expect(line({ kind: 'basket', coins: 12, seeds: 1 }, home('a'))).toBe('Ann changed their house.');
    expect([line(), line(home('gone')), line({ kind: 'basket', coins: 0, seeds: 0 })]).toEqual([null, null, null]);
  });
  it('says what is wrong with the file, and when an older copy took its place', () => {
    expect(problemLine('broken', t)).toContain('The old file was kept.');
    expect(problemLine('restored', t)).toBe('The island was restored from an earlier day, so the newest things may be missing.');
    expect(problemLine(null, t)).toBeNull();
  });
});
