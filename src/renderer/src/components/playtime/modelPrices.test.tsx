/** 261227: the price of each Claude model stands in the picker, and the picked one's in words below it. */
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../../lib/ipcClient', () => ({ sei: fakeSei }));

import { flatRender } from '../../lib/flatRender.testutil';
import { modelPriceText } from '../../lib/modelPrices';
import { BrainSection } from './MyKeysTab';
import { ModelSelect } from './PlaytimeParts';

const NOTE = /^Your companions talk with the model you pick/;
async function note(provider: string, model?: string): Promise<string | undefined> {
  Object.assign(fakeSei, { hasApiKey: async () => true, track: () => undefined });
  const cfg = { provider, provider_config: model ? { [provider]: { model } } : {} };
  const page = flatRender(() => BrainSection({ cfg: cfg as never, persist: async () => true }));
  await page.settle();
  expect(page.find(ModelSelect)!.provider).toBe(provider);
  return page
    .findAll('p' as unknown as React.FunctionComponent<{ children?: unknown }>)
    .map((p) => String(p.children))
    .find((x) => NOTE.test(x));
}

describe('prices of Claude models', () => {
  it('next to each choice', () => {
    expect(modelPriceText('anthropic', 'claude-opus-5-6')).toBe(' \u00b7 $4 / $20');
    expect(modelPriceText('anthropic', 'claude-haiku-5-5')).toBe(' \u00b7 $0.10 / $0.50');
    expect(modelPriceText('anthropic', 'claude-new-9')).toBe('');
    expect(modelPriceText('openai', 'gpt-5-mini')).toBe('');
  });

  it('in words for the picked one, the default when nothing is picked', async () => {
    expect(await note('anthropic', 'claude-opus-5-6')).toContain('$4 per million tokens read and $20 per million written');
    expect(await note('anthropic')).toContain('$0.10 per million tokens read and $0.50 per million written');
  });

  it('no invented price for a model we do not know, and nothing for other providers', async () => {
    expect(await note('anthropic', 'claude-new-9')).toBe('Your companions talk with the model you pick, and Anthropic charges your key for it.');
    expect(await note('openai')).toBeUndefined();
  });
});
