/**
 * T823: "Change key" on API key. A bad key used to replace the working one
 * unchecked, and every message after that failed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakeSei = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('../../lib/ipcClient', () => ({ sei: fakeSei }));

import { flatRender, type FlatRender } from '../../lib/flatRender.testutil';
import { Button } from '../Button';
import { TextField } from '../TextField';
import { BrainSection } from './MyKeysTab';

let key: string;
let verdict: string;
let gate: Promise<void> | null;

beforeEach(() => {
  key = 'sk-old';
  verdict = 'ok';
  gate = null;
  Object.assign(fakeSei, {
    hasApiKey: async () => key !== '',
    saveApiKey: async (k: string) => void (key = k),
    llmCheckKey: async () => {
      if (gate) await gate;
      return verdict;
    },
    track: () => undefined,
  });
});

const press = async (page: FlatRender, label: string): Promise<void> => {
  const b = page.findAll(Button).find((x) => x.children === label);
  if (!b) throw new Error(`no button "${label}"`);
  (b.onClick as unknown as () => void)();
  await page.settle();
};
const labels = (page: FlatRender): unknown[] => page.findAll(Button).map((b) => b.children);

async function typeKey(value: string): Promise<FlatRender> {
  const page = flatRender(() => BrainSection({ cfg: { provider: 'openai' } as never, persist: async () => true }));
  await page.settle();
  await press(page, 'Change key');
  page.find(TextField)!.onChange(value);
  await page.settle();
  return page;
}

describe('Change key on API key', () => {
  it('a refused key does not replace the saved one', async () => {
    verdict = 'rejected';
    const page = await typeKey('sk-bad');
    await press(page, 'Save');
    expect(key).toBe('sk-old');
    expect(page.find(TextField)!.value).toBe('sk-bad');
    expect(labels(page)).not.toContain('Save anyway');
  });

  it.each(['no_credit', 'unreachable', 'maybe_rejected', 'model_refused'])('%s: the old key stays, and "Save anyway" takes the new one', async (v) => {
    verdict = v;
    const page = await typeKey('sk-new');
    await press(page, 'Save');
    expect(key).toBe('sk-old');
    await press(page, 'Save anyway');
    expect(key).toBe('sk-new');
  });

  it('a good key replaces it', async () => {
    const page = await typeKey('sk-new');
    await press(page, 'Save');
    expect(key).toBe('sk-new');
  });

  it('Cancel during the check keeps the old key', async () => {
    let release = (): void => undefined;
    gate = new Promise((r) => (release = r));
    const page = await typeKey('sk-new');
    await press(page, 'Save');
    await press(page, 'Cancel');
    release();
    await page.settle();
    expect(key).toBe('sk-old');
  });
});
