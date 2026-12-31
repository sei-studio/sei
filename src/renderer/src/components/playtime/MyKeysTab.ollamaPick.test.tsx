/** T891: an Ollama model picked during a game that cannot play is explained where it was picked. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../../lib/ipcClient', () => ({ sei: fakeSei }));

import { flatRender } from '../../lib/flatRender.testutil';
import { BrainSection } from './MyKeysTab';
import { ModelSelect } from './PlaytimeParts';

const picked = vi.fn();
beforeEach(() => {
  picked.mockReset();
  Object.assign(fakeSei, { hasApiKey: async () => false, llmOllamaPicked: picked, track: () => undefined });
});

async function pick(provider: string, models: string[]): Promise<string> {
  const page = flatRender(() => BrainSection({ cfg: { provider } as never, persist: async () => true }));
  await page.settle();
  for (const m of models) (page.find(ModelSelect)!.onPick as (id: string) => void)(m);
  await page.settle();
  return (page.findAll('p' as never) as { children?: unknown }[]).map((x) => String(x.children)).join('\n');
}

describe('picking an Ollama model', () => {
  it('says why the running game did not take it', async () => {
    picked.mockResolvedValue('OLLAMA_MODEL_NO_TOOLS');
    expect(await pick('ollama', ['gemma3:4b'])).toContain("gemma3:4b can't use tools");
  });
  it('a good one after it: nothing to say', async () => {
    picked.mockResolvedValueOnce('OLLAMA_MODEL_NO_TOOLS').mockResolvedValue(null);
    expect(await pick('ollama', ['gemma3:4b', 'qwen3:4b'])).not.toContain("can't use tools");
  });
  it('another provider is not asked', async () => {
    await pick('openai', ['gpt-5-mini']);
    expect(picked).not.toHaveBeenCalled();
  });
});
