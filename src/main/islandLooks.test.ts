/** T845: the figures of the town, as they were first shown. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('./cloud/syncQueue', () => ({ enqueueDelete: vi.fn(), enqueueUpsert: vi.fn() }));
vi.mock('./seilink/host/seilinkHost', () => ({ onSeilinkCharacterRemoved: vi.fn() }));

import { CharacterSchema } from '../shared/characterSchema';
import { deleteCharacter } from './characterStore';
import { loadConfig, saveConfigFromRenderer, updateConfig } from './configStore';
import { keepIslandLooks } from './islandLooks';
import { _setUserDataOverride, paths, setActiveScope } from './paths';

const A = '11111111-1111-4111-8111-111111111111',
  B = '22222222-2222-4222-8222-222222222222',
  GONE = '33333333-3333-4333-8333-333333333333';
const row = (hair: string): { look: object; portrait: string } => ({ look: { hair, topColor: '#4f8fd8' }, portrait: 'abc' });

let tmp: string;
async function people(...ids: string[]): Promise<void> {
  await mkdir(paths.charactersDir(), { recursive: true });
  for (const id of ids)
    await writeFile(paths.characterPath(id), JSON.stringify(CharacterSchema.parse({ id, name: 'C', is_default: true, persona: { source: 'x', expanded: '' }, created: '2026-01-01T00:00:00.000Z' })));
  await writeFile(paths.indexPath(), JSON.stringify({ version: 1, order: ids }));
}
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-looks-'));
  _setUserDataOverride(tmp);
});
afterEach(async () => {
  _setUserDataOverride(null);
  setActiveScope('local');
  await rm(tmp, { recursive: true, force: true });
});

describe('the looks of companions', () => {
  it('are kept next to the ones that were there, without anything else', async () => {
    await people(A, B);
    await keepIslandLooks({ [A]: row('Bob') });
    await keepIslandLooks({ [B]: row('Afro') });
    expect((await loadConfig()).island_looks).toEqual({ [A]: row('Bob'), [B]: row('Afro') });
  });
  it('leaves out what makes no sense, what is too big, and who is not here', async () => {
    await people(A, B);
    await updateConfig((c) => ({ ...c, island_looks: { [GONE]: row('Bob') } }));
    await keepIslandLooks('a look');
    await keepIslandLooks({ [B]: 'Bob' });
    expect((await loadConfig()).island_looks).toEqual({ [GONE]: row('Bob') });
    await keepIslandLooks({ [A]: row('Bob'), [B]: { look: { hair: 'x'.repeat(5000) }, portrait: 'a' }, [GONE]: row('Afro') });
    expect((await loadConfig()).island_looks).toEqual({ [A]: row('Bob') });
  });
  it('stay when a file only could not be read', async () => {
    await people(A, B);
    await keepIslandLooks({ [A]: row('Bob'), [B]: row('Afro') });
    await writeFile(paths.characterPath(B), '{ half');
    await keepIslandLooks({ [A]: row('Bun') });
    expect((await loadConfig()).island_looks).toEqual({ [A]: row('Bun'), [B]: row('Afro') });
  });
  it('belong to one profile, and a save from the settings screen does not touch them', async () => {
    await people(A);
    const before = await loadConfig();
    await keepIslandLooks({ [A]: row('Bob') });
    await saveConfigFromRenderer({ ...before, preferred_name: 'Ann' });
    expect(await loadConfig()).toMatchObject({ preferred_name: 'Ann', island_looks: { [A]: row('Bob') } });
    setActiveScope('44444444-4444-4444-8444-444444444444');
    expect((await loadConfig()).island_looks).toBeUndefined();
  });
  it('go with the companion', async () => {
    await people(A, B);
    await keepIslandLooks({ [A]: row('Bob'), [B]: row('Afro') });
    await deleteCharacter(A);
    expect((await loadConfig()).island_looks).toEqual({ [B]: row('Afro') });
  });
  it('a broken value costs nothing else', async () => {
    await mkdir(path.dirname(paths.configPath()), { recursive: true });
    await writeFile(paths.configPath(), JSON.stringify({ preferred_name: 'Ann', island_looks: 'all of them' }));
    const cfg = await loadConfig();
    expect(cfg.preferred_name).toBe('Ann');
    expect(cfg.island_looks).toBeUndefined();
  });
});
