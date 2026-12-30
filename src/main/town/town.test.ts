/** The town's service (T845): reports that overtake each other, and what a turn costs. */
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Character } from '../../shared/characterSchema';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';
import { partyCards } from './partyCards';
import { initTown, townForTurn, townShown, townView } from './town';

vi.mock('../lazyAnalytics', () => ({ loadAnalytics: async () => ({ capture() {} }) }));

let dir: string;
beforeEach(async () => { vi.stubEnv('VITE_SEI_ISLAND', '1'); dir = await mkdtemp(path.join(tmpdir(), 'sei-town-')); _setUserDataOverride(dir); });
afterEach(async () => { initTown(null); await drainScopedWrites(); _setUserDataOverride(null); vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });

describe('what the island reports', () => {
  /** Each question for the config waits until it is let go. */
  const waiting: (() => void)[] = [];
  const cfg = { home_view: 'island' as const, preferred_name: 'Mika', added_default_ids: [], added_world_ids: [] };
  beforeEach(async () => {
    waiting.length = 0;
    initTown({ party: async () => [{ id: 'sui', name: 'Sui' }], config: () => new Promise((r) => waiting.push(() => r(cfg))), doingOf: () => null, changed() {}, gesture() {} });
    await townShown(true);
  });
  const look = async (): Promise<string> => (await townForTurn('sui', cfg, { inGame: false }))!.run({ do: 'look' }, { asked: true, surface: 'chat' }).text;

  it('an open town that closed while it was still loading stays closed', async () => {
    const open = townView({ seen: 'open', playerAt: 'bridge' });
    await townView({ seen: 'closed', playerAt: null });
    waiting.shift()!();
    await open;
    expect(await look()).toMatch(/^You look around\. You are (?!.*the player)/);
  });
  it('the last report counts, whichever is ready first', async () => {
    const first = townView({ seen: 'open', playerAt: 'bridge' }), second = townView({ seen: 'open', playerAt: 'jetty' });
    waiting[1]();
    await second;
    waiting[0]();
    // The older one still gets an answer: how the town is now.
    expect(await first).toMatchObject({ figures: { sui: {} } });
    expect(await look()).toMatch(/The figure of the player is on the jetty\.|on the jetty with the player\./);
  });
});

describe('who is in the party', () => {
  const file = (id: string): string => path.join(dir, `${id}.json`);
  const put = (id: string, name: string): Promise<void> => writeFile(file(id), JSON.stringify({ id, name }));
  it('reads a character again only when its file changed, whoever wrote it', async () => {
    const read = vi.fn(async (id: string) => (id === 'odd' ? Promise.reject(new Error('broken')) : ({ id, name: (JSON.parse(await (await import('node:fs/promises')).readFile(file(id), 'utf8')) as { name: string }).name, persona: 'long' }) as unknown as Character));
    let at = dir;
    const cards = partyCards({ dir: () => at, read });
    const names = async (): Promise<string[]> => (await cards()).map((c) => c.name).sort();
    for (let i = 0; i < 100; i++) await put(`c${i}`, `C${i}`);
    await put('odd', '-'); await put('index', '-');
    expect(await names()).toHaveLength(100);
    expect(read).toHaveBeenCalledTimes(101);
    await names(); await names();
    expect(read).toHaveBeenCalledTimes(101);
    await put('c7', 'Somebody else');
    expect(await names()).toContain('Somebody else');
    expect(read).toHaveBeenCalledTimes(102);
    await rm(file('c8')); await put('new', 'New');
    expect(await names()).toEqual(expect.arrayContaining(['New']));
    expect(await names()).not.toContain('C8');
    expect(read).toHaveBeenCalledTimes(103);
    expect(Object.keys((await cards())[0])).not.toContain('persona');
    at = path.join(dir, 'another account');
    expect(await names()).toEqual([]);
  });
  it('a file that cannot be read for a moment is not somebody who is gone', async () => {
    let fails: string | null = null;
    const read = vi.fn(async (id: string) => {
      if (id === fails) throw Object.assign(new Error('held'), { code: 'EBUSY' });
      return { id, name: (JSON.parse(await readFile(file(id), 'utf8')) as { name: string }).name } as Character;
    });
    const cards = partyCards({ dir: () => dir, read });
    const names = async (): Promise<string[]> => (await cards()).map((c) => c.name).sort();
    await put('a', 'Ann'); await put('b', 'Ben');
    // Never read before: nobody knows the name, but nobody takes it for deleted either. And it is tried again.
    fails = 'b';
    expect([await names(), cards.unread()]).toEqual([['Ann'], ['b']]);
    fails = null;
    expect([await names(), cards.unread()]).toEqual([['Ann', 'Ben'], []]);
    // Known before: the card from then stays.
    fails = 'b';
    await put('b', 'Benjamin');
    expect([await names(), cards.unread()]).toEqual([['Ann', 'Ben'], []]);
    fails = null;
    expect(await names()).toEqual(['Ann', 'Benjamin']);
    await rm(file('b'));
    expect([await names(), cards.unread()]).toEqual([['Ann'], []]);
  });
  it('a folder that cannot be read leaves the party as it was, or says that it does not know', async () => {
    const at = path.join(dir, 'c');
    await mkdir(at);
    await writeFile(path.join(at, 'a.json'), '{}');
    const cards = partyCards({ dir: () => at, read: async (id) => ({ id, name: 'Ann' }) as Character });
    await cards();
    await rename(at, `${at}2`);
    // A file in its place: ENOTDIR, not "there is none".
    await writeFile(at, '');
    expect(await cards()).toHaveLength(1);
    await expect(partyCards({ dir: () => at, read: async () => null })()).rejects.toThrow();
  });
});
