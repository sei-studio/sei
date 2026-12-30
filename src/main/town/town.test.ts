/** The town's service (T845): reports that overtake each other, and what a turn costs. */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Character } from '../../shared/characterSchema';
import { _setUserDataOverride } from '../paths';
import { beginScopeSwitch, drainScopedWrites } from '../profile/scopeBarrier';
import { growLook, initGrow } from './grow';
import { partyCards } from './partyCards';
import { growsFor, initTown, townForget, townForgetIn, townForTurn, townOrder, townShown, townView, type TownWorld } from './town';
import { readTown } from './townStore';
import type { Seen } from '../../shared/townDay';

/** Files somebody else holds open right now, and copies that fail. */
const disk = vi.hoisted(() => ({ locked: new Set<string>(), noCopy: false }));
vi.mock('node:fs/promises', async (real) => {
  const fs = await real<typeof import('node:fs/promises')>();
  const busy = (): Error => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
  const readFile = ((f: string, ...o: []) => (disk.locked.has(f) ? Promise.reject(busy()) : fs.readFile(f, ...o))) as typeof fs.readFile;
  const copyFile = ((...o: Parameters<typeof fs.copyFile>) => (disk.noCopy ? Promise.reject(busy()) : fs.copyFile(...o))) as typeof fs.copyFile;
  return { ...fs, readFile, copyFile, default: { ...fs, readFile, copyFile } };
});
vi.mock('../lazyAnalytics', () => ({ loadAnalytics: async () => ({ capture() {} }) }));

let dir: string;
beforeEach(async () => { vi.stubEnv('VITE_SEI_ISLAND', '1'); dir = await mkdtemp(path.join(tmpdir(), 'sei-town-')); _setUserDataOverride(dir); });
afterEach(async () => { disk.locked.clear(); disk.noCopy = false; initTown(null); await drainScopedWrites(); _setUserDataOverride(null); vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });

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
});

describe('the file', () => {
  const cfg = { home_view: 'island' as const, preferred_name: 'Mika', added_default_ids: [], added_world_ids: [] };
  const MIN = 60_000;
  const minute = (): number => Math.floor(Date.now() / MIN);
  let here: { id: string; name: string; created: string }[];
  let file: string;
  const world = (o: Partial<TownWorld> = {}): TownWorld => ({ party: async () => [...here], config: async () => cfg, doingOf: () => null, changed() {}, gesture() {}, ...o });
  /** What somebody had there before. */
  const old = (): Record<string, unknown> => ({
    v: 1,
    beings: { sui: { at: 'jetty', sit: false, order: { do: 'go', by: 'player', touched: Date.now() }, lastTalk: Date.now() - MIN, free: null, news: [{ kind: 'together', place: 'campfire', sat: true, with: ['pip'], at: Date.now() - 5 * MIN }] }, pip: { at: 'bridge', news: [{ kind: 'no_way', place: 'jetty', at: Date.now() }] } },
    days: [],
    note: { sui: Array.from({ length: 50 }, (_, i): Seen => [1 + i, 0, 0, minute() - 5000 + i * 90]), pip: [[3, 0, 0, minute() - 60]] },
  });
  /** The island was open for a moment, and is saved. */
  const visit = async (): Promise<void> => { await townShown(true); await townView({ seen: 'open', playerAt: 'yourHouse' }); await townShown(false); await drainScopedWrites(); };
  beforeEach(async () => {
    // At night they sleep. Only the date stands still, not the timers.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 10, 14) });
    here = [{ id: 'sui', name: 'Sui', created: '1' }, { id: 'pip', name: 'Pip', created: '2' }];
    file = path.join(dir, 'town', 'town.json');
    const { paths } = await import('../paths');
    file = paths.townPath();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(old()));
    initTown(world());
  });
  afterEach(() => { vi.useRealTimers(); });

  it('one that cannot be read is not written over, and comes together with what happened meanwhile', async () => {
    const before = await readFile(file, 'utf8');
    disk.locked.add(file);
    await townShown(true);
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    expect(await townOrder({ characterId: 'pip', do: 'go', place: 'bigTree' })).toBe(true);
    await townShown(false); await drainScopedWrites();
    disk.locked.clear();
    expect(await readFile(file, 'utf8')).toBe(before);
    await visit();
    const now = await readTown(file);
    // What he did on the screen while nothing could be read is there too.
    expect(now.note.pip.length).toBeGreaterThan(1);
    expect(now.note.pip[0]).toEqual((JSON.parse(before) as { note: { pip: Seen[] } }).note.pip[0]);
    expect(now.note.sui.slice(0, 50)).toEqual((JSON.parse(before) as { note: { sui: Seen[] } }).note.sui);
    expect(now.beings.sui).toMatchObject({ at: 'jetty', order: { do: 'go', by: 'player' }, news: [{ kind: 'together', place: 'campfire' }] });
    expect(now.beings.pip).toMatchObject({ at: 'bigTree', order: { do: 'go', by: 'player' } });
    expect(await readdir(path.dirname(file))).toEqual(['town.json']);
  }, 20_000);
  it('it is asked again without anybody doing anything', async () => {
    disk.locked.add(file);
    await townShown(true);
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    disk.locked.clear();
    await vi.waitFor(async () => expect((await readTown(file)).note.pip?.length).toBeGreaterThan(1), { timeout: 15_000, interval: 200 });
  }, 20_000);
  it('one that is locked for a moment only is simply read', async () => {
    disk.locked.add(file);
    setTimeout(() => disk.locked.clear(), 60);
    await visit();
    expect((await readTown(file)).note.pip.length).toBeGreaterThan(1);
  });
  it('one from a newer Sei is left alone', async () => {
    const text = JSON.stringify({ ...old(), v: 2, more: 'x' });
    await writeFile(file, text);
    await visit(); await visit();
    expect(await readFile(file, 'utf8')).toBe(text);
    expect(await readdir(path.dirname(file))).toEqual(['town.json']);
  });
  it('a broken one is kept beside the new one, and stays where it is when it cannot be', async () => {
    await writeFile(file, '{"v":1,"note"');
    disk.noCopy = true;
    await visit();
    expect(await readFile(file, 'utf8')).toBe('{"v":1,"note"');
    disk.noCopy = false;
    await visit();
    expect(await readFile(path.join(path.dirname(file), 'town.broken.json'), 'utf8')).toBe('{"v":1,"note"');
    expect((await readTown(file)).problem).toBeNull();
    expect((await readTown(file)).note.sui.length).toBeGreaterThan(0);
  });

  it('nothing is left of a deleted companion, also when somebody asked who is there just before', async () => {
    await townShown(true);
    await townView({ seen: 'open', playerAt: 'yourHouse' });
    await townShown(false);
    const asked: ((all: typeof here) => void)[] = [];
    initTown(world({ party: () => new Promise((r) => asked.push(r)) }));
    await townShown(true);
    const slow = townView({ seen: 'open', playerAt: 'yourHouse' });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const before = [...here];
    here = here.filter((c) => c.id !== 'pip');
    const gone = townForget('pip', true);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    // The later question is answered first.
    asked[1]([...here]);
    await gone;
    asked[0](before);
    await slow;
    await townShown(false); await drainScopedWrites();
    const { beings, note } = await readTown(file);
    expect([Object.keys(beings), Object.keys(note)]).toEqual([['sui'], ['sui']]);
    expect(JSON.stringify(beings)).not.toContain('pip');
  });
  it('nor when the file could not be read then, or belongs to another profile', async () => {
    disk.locked.add(file);
    await townShown(true);
    here = here.filter((c) => c.id !== 'pip');
    await townForget('pip', true);
    disk.locked.clear();
    await townShown(false); await drainScopedWrites();
    expect(Object.keys((await readTown(file)).note)).toEqual(['sui']);
    const other = path.join(dir, 'other', 'town', 'town.json');
    await mkdir(path.dirname(other), { recursive: true });
    await writeFile(other, JSON.stringify(old()));
    await townForgetIn(other, ['pip', 'nobody']);
    const { beings, note } = await readTown(other);
    expect([Object.keys(beings), Object.keys(note)]).toEqual([['sui'], ['sui']]);
  });
  // The other places are tried for real: characterStore.test.ts, reconcileLocalOwnership.test.ts, localImport.test.ts.
  it('taking one off the list or out of the library says so to the town', async () => {
    const src = async (f: string): Promise<string> => readFile(path.join(__dirname, '..', f), 'utf8');
    const ipc = await src('ipc.ts');
    const handler = (channel: string): string => ipc.split(`ipcMain.handle(IpcChannel.chars.${channel},`)[1].split('ipcMain.handle(')[0];
    // A default is only taken off the list; one's own goes through deleteCharacter.
    expect(handler('delete').match(/townForget\(id, true\)/g)).toHaveLength(1);
    expect(handler('removeFromLibrary')).toContain('townForget(id, true)');
    expect(handler('resetMemory')).toMatch(/townForget\(id\)/);
  });

  it('growth that was still being written when somebody else signed in is not theirs', async () => {
    const facts = async (f: string): Promise<string[]> => (await readTown(f)).days.flatMap((d) => d.facts.map((x) => x.need));
    let onReport = (): void => {};
    const people = async (): Promise<{ id: string; housed: boolean; look: null; about: string }[]> => here.map((c) => ({ id: c.id, housed: true, look: null, about: '' }));
    initGrow({ ...growsFor(people), rows: async () => [], told() {}, report: () => onReport() });
    try {
      await townShown(true);
      await growLook();
      await visit(); await townShown(true); await townShown(false); await drainScopedWrites();
      expect(await facts(file)).toContain('part:mailbox');
      // The next one signs in after the file was written and before anybody is told.
      const { paths } = await import('../paths');
      const next = path.join(dir, 'next');
      let moved = false;
      onReport = () => { if (moved) return; moved = true; beginScopeSwitch()(); _setUserDataOverride(next); };
      await rm(paths.growthPath());
      await townShown(true);
      await growLook();
      expect(moved).toBe(true);
      await townView({ seen: 'open', playerAt: 'yourHouse' }); await townShown(false); await drainScopedWrites();
      const theirs = paths.townPath();
      expect(theirs).not.toBe(file);
      expect((await readTown(theirs)).days).toHaveLength(1);
      expect(await facts(theirs)).toEqual([]);
    } finally { initGrow(null); }
  });
  it('the first look of a day leaves room for everything else', async () => {
    vi.setSystemTime(new Date(2026, 5, 10, 20));
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1));
    let beats = 0, on = true;
    const beat = (): void => { beats++; if (on) setImmediate(beat); };
    try {
      await rm(file);
      initTown(world());
      await townShown(true);
      setImmediate(beat);
      await townView({ seen: 'open', playerAt: 'yourHouse' });
      // Every fourth piece: the clock here says that each takes a millisecond.
      expect(beats).toBeGreaterThan(20);
    } finally { on = false; vi.restoreAllMocks(); }
  });
});
