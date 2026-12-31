/**
 * 261227: an own Anthropic key answers with the model picked in Playtime.
 * Sei cloud keeps the companion model whatever is stored, and a call that
 * names its own model (the background helpers) keeps that one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const s = vi.hoisted(() => ({
  backend: 'local' as 'local' | 'cloud-proxy',
  sdkBackend: 'local' as 'local' | 'cloud-proxy',
  cfg: {} as Record<string, unknown>,
  sent: [] as Array<Record<string, unknown>>,
}));
vi.mock('../chat/sdk', () => ({
  CHAT_MODEL: 'claude-haiku-5-5',
  CHAT_TIMEOUT_MS: 30_000,
  LOCAL_NO_API_KEY: 'LOCAL_NO_API_KEY',
  buildChatSdk: async () => ({
    client: {
      messages: {
        create: async (req: Record<string, unknown>) => {
          s.sent.push(req);
          return { content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } };
        },
      },
    },
    model: 'claude-haiku-5-5',
    backend: s.sdkBackend,
  }),
}));
vi.mock('../apiKeyStore', () => ({
  getAiBackendKind: async () => s.backend,
  hasApiKey: async () => true,
  loadApiKey: async () => 'k',
}));
vi.mock('../configStore', () => ({ loadConfig: async () => s.cfg }));
vi.mock('../usage/llmUsageLedger', () => ({ withUsageMeter: (p: unknown) => p }));

import { buildLlmProvider } from './index';

const pick = (model?: string) => {
  s.cfg = { provider: 'anthropic', provider_config: model ? { anthropic: { model } } : {} };
};
const say = async (extra: Record<string, unknown> = {}) => {
  const llm = await buildLlmProvider();
  await llm.call({ maxTokens: 200, messages: [{ role: 'user', content: 'hey' }], ...extra } as never);
  return { llm, req: s.sent.at(-1)! };
};

beforeEach(() => {
  s.backend = s.sdkBackend = 'local';
  s.sent.length = 0;
});

describe('the picked Claude model', () => {
  it('answers on an own key, with the rules of that model', async () => {
    pick('claude-opus-5-6');
    const { llm, req } = await say();
    expect(llm.model).toBe('claude-opus-5-6');
    expect(req).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'low' } });
    expect(req).not.toHaveProperty('thinking');
  });

  it('nothing picked: the companion model, the request it always was', async () => {
    pick();
    const { req } = await say();
    expect(req).toEqual({ model: 'claude-haiku-5-5', max_tokens: 200, messages: [{ role: 'user', content: 'hey' }], thinking: { type: 'disabled' } });
  });

  it('a helper call that names its model keeps it and its request', async () => {
    pick('claude-opus-5-6');
    expect((await say({ model: 'claude-haiku-5-5' })).req).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 200, thinking: { type: 'disabled' } });
    // Sonnet 5 compaction: byte for byte what it was.
    expect((await say({ model: 'claude-sonnet-5' })).req).toEqual({ model: 'claude-sonnet-5', max_tokens: 200, messages: [{ role: 'user', content: 'hey' }] });
  });

  it('Sei cloud ignores it, also when the switch lands in the middle of a build', async () => {
    pick('claude-opus-5-6');
    s.backend = s.sdkBackend = 'cloud-proxy';
    expect((await say()).req).toMatchObject({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' } });
    s.backend = 'local';
    expect((await say()).req).toMatchObject({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' } });
  });

  it('a stored model Anthropic no longer serves answers with the default', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const old of ['claude-sonnet-4-5-20250929', 'claude-sonnet-4-20250514', 'claude-opus-4-1-20250805', 'claude-3-5-sonnet-20241022', 'claude-3-haiku-20240307']) {
      pick(old);
      expect((await say()).req.model, old).toBe('claude-haiku-5-5');
    }
    for (const live of ['claude-sonnet-4-6', 'claude-opus-4-5-20251101', 'claude-opus-4-8', 'claude-haiku-4-5-20251001', 'claude-sonnet-5']) {
      pick(live);
      expect((await say()).req.model, live).toBe(live);
    }
  });
});

/**
 * Every helper that asks for a structured answer or a summary, not for a line
 * of hers. Read from the source: a new one without a model would quietly run
 * on the person's most expensive pick.
 */
describe('background helpers name the cheap model', () => {
  const HELPERS: Array<[string, RegExp]> = [
    ['chess/chessProfile.ts', /llm\.call\(\{\s*model: COMPANION_MODEL/],
    ['draw/guessLines.ts', /llm\.call\(\{\s*model: COMPANION_MODEL/],
    ['games/dontstarve/survivorPick.ts', /llm\.call\(\{\s*model: COMPANION_MODEL/],
    ['games/stardew/appearance.ts', /llm\.call\(\{\s*model: COMPANION_MODEL/],
    ['playerEndNextStep.ts', /provider!\.call\(\{\s*model: COMPANION_MODEL/],
    ['uniqueGeneration.ts', /provider\.call\(\{\s*model: COMPANION_MODEL/],
    ['backseat/backseatService.ts', /llm\.call\(\{\s*model: COMPANION_MODEL[^\n]*\n\s*maxTokens: req\.maxTokens/],
  ];
  it.each(HELPERS)('%s', async (file, re) => {
    const { readFile } = await import('node:fs/promises');
    expect(await readFile(new URL(`../${file}`, import.meta.url), 'utf8')).toMatch(re);
  });
});
