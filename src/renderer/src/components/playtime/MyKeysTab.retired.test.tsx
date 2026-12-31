/** T898: the model shown is the one that runs, not a saved id its provider has shut down. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../../lib/ipcClient', () => ({ sei: fakeSei }));

import { flatRender } from '../../lib/flatRender.testutil';
import { BrainSection } from './MyKeysTab';
import { ModelSelect } from './PlaytimeParts';
import { errorCopyText, ownKeyErrorReason } from '../../lib/errors';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T12:00:00Z') });
  Object.assign(fakeSei, { hasApiKey: async () => true, track: () => undefined });
});
afterEach(() => vi.useRealTimers());

async function shown(provider: string, entry?: Record<string, string>): Promise<unknown> {
  const cfg = { provider, provider_config: entry ? { [provider]: entry } : {} } as never;
  const page = flatRender(() => BrainSection({ cfg, persist: async () => true }));
  await page.settle();
  return page.find(ModelSelect)!.value;
}

describe('the model shown in My keys', () => {
  it('follows the retired-model mapping', async () => {
    expect(await shown('openai')).toBe('gpt-6-luna');
    expect(await shown('openai', { model: 'gpt-5-mini' })).toBe('gpt-6.1-terra');
    expect(await shown('gemini', { model: 'gemini-2.5-flash' })).toBe('gemini-3.5-flash-lite');
    expect(await shown('openai', { model: 'gpt-4o-mini' })).toBe('gpt-4o-mini');
  });
  it('keeps the saved id on a custom address', async () => {
    expect(await shown('openai', { model: 'gpt-5-mini', base_url: 'https://gateway.test/v1' })).toBe('gpt-5-mini');
  });
});

it('a game that stopped on a missing model says so and where to pick another', () => {
  expect(errorCopyText('MODEL_NOT_FOUND', (s) => s)).toBe("The model picked in Playtime isn't available. Pick another model there.");
  expect(ownKeyErrorReason('MODEL_NOT_FOUND')).toBe('model');
});
