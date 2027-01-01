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
  it('stays two sentences after a long time away, who came first', () => {
    const l = line(home('a'), { kind: 'land', land: 'meadow', stage: 3 }, { kind: 'grown', spot: 'home:0', plant: 'oak', stage: 1 }, { kind: 'moved_in', who: 'b' });
    expect(l).toBe('Ben moved in. There is new land by the island.');
    expect(line({ kind: 'grown', spot: 'home:0', plant: 'oak', stage: 1 })).toBe('The plants have grown.');
  });
  it('tells an idea of the guild that is done once, however often it is in the news', () => {
    expect(line({ kind: 'quest', id: 1 }, { kind: 'quest', id: 1 })).toBe("One of the guild's ideas is done.");
    expect(line({ kind: 'quest', id: 1 }, { kind: 'quest', id: 2 })).toBe("2 of the guild's ideas are done.");
  });
  it('is silent about what no page shows, about nothing and about who is gone', () => {
    const unseen: News[] = [
      { kind: 'welcome', coins: 40, known: 3 }, { kind: 'basket', coins: 12, seeds: 1 }, { kind: 'part', part: 'barrel', why: 'age' }, { kind: 'gift', who: 'b', part: 'barrel' },
    ];
    for (const n of unseen) expect(line(n), n.kind).toBeNull();
    expect(line(...unseen, home('a'))).toBe('Ann changed their house.');
    expect([line(), line(home('gone'))]).toEqual([null, null]);
  });
  it('says what is wrong with the file, and when an older copy took its place', () => {
    expect(problemLine('broken', t)).toContain('The old file was kept.');
    expect(problemLine('restored', t)).toBe('The island was restored from an earlier day, so the newest things may be missing.');
    expect(problemLine(null, t)).toBeNull();
  });
});
