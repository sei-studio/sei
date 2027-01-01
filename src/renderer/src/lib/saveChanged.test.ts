import { beforeEach, expect, it, vi } from 'vitest';
import type { UserConfig } from '@shared/characterSchema';

const saveConfig = vi.hoisted(() => vi.fn(async (..._: unknown[]) => {}));
vi.mock('./ipcClient', () => ({ sei: { saveConfig } }));
import { changedFields, saveChanged } from './saveChanged';

const cfg = (o: object): UserConfig => ({ provider: 'anthropic', island_look: { hair: 'Bob' }, ...o }) as never;
beforeEach(() => saveConfig.mockClear());

it('names the fields that changed, also those inside an object and those that were emptied', () => {
  expect(changedFields(cfg({}), cfg({}))).toEqual([]);
  expect(changedFields(cfg({}), cfg({ provider: 'openai', island_look: { hair: 'Bob' } }))).toEqual(['provider']);
  expect(changedFields(cfg({}), cfg({ island_look: { hair: 'Afro' } }))).toEqual(['island_look']);
  expect(changedFields(cfg({ preferred_name: 'Ann' }), cfg({ preferred_name: undefined }))).toEqual(['preferred_name']);
});
it('sends the copy with their names, so the rest of an old copy is never written', async () => {
  await saveChanged(cfg({}), cfg({ provider: 'openai' }));
  expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openai' }), ['provider']);
});
