/**
 * 261231 (T898): the main process side of the retired own-key models: what a
 * saved id runs as in chat and calls, what the game process is handed, what
 * the model list and surface_error say.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
}));
const cfg = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./configStore', async (orig) => ({
  ...(await orig<typeof import('./configStore')>()),
  loadConfig: async () => cfg.value,
}));
vi.mock('./apiKeyStore', async (orig) => ({
  ...(await orig<typeof import('./apiKeyStore')>()),
  hasApiKey: async () => true,
  loadApiKey: async () => 'test-key',
  getAiBackendKind: async () => 'local',
}));

const { buildLocalProviderFor, resolveLocalModel } = await import('./llm/index');
const { listProviderModels } = await import('./llm/listModels');
const { buildLlmInitSection } = await import('./llmInitSection');
const { surfaceModelProps } = await import('./analyticsContext');
const { buildRequestBody } = await import('./llm/openaiCompat');
const { DEFAULT_MODELS } = await import('../shared/llmCatalog');

const GATEWAY = 'https://gateway.test/v1';
const saved = (provider: string, model: string, base_url?: string) =>
  ({ provider, provider_config: { [provider]: { model, ...(base_url ? { base_url } : {}) } } }) as never;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T12:00:00Z') });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a saved retired model', () => {
  it.each([
    ['openai', 'gpt-5-mini', 'gpt-6-luna'],
    ['openai', 'gpt-5', 'gpt-6.1-terra'],
    ['openai', 'gpt-4o-mini', 'gpt-4o-mini'],
    ['groq', 'llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    ['cerebras', 'llama-3.3-70b', 'gpt-oss-120b'],
  ] as const)('%s %s runs %s in chat, in games and in the reports; a custom address keeps it', async (kind, from, to) => {
    cfg.value = saved(kind, from);
    expect((await buildLocalProviderFor(kind)).model).toBe(to);
    expect(resolveLocalModel(cfg.value as never, kind)).toBe(to);
    expect(buildLlmInitSection(cfg.value as never, 'k').model).toBe(to);
    expect(surfaceModelProps('local', true, cfg.value as never, DEFAULT_MODELS).model_remapped).toBe(from !== to);
    cfg.value = saved(kind, from, GATEWAY);
    expect((await buildLocalProviderFor(kind)).model).toBe(from);
    expect(resolveLocalModel(cfg.value as never, kind)).toBe(from);
    expect(buildLlmInitSection(cfg.value as never, 'k')).toMatchObject({ model: from, base_url: GATEWAY });
    expect(surfaceModelProps('local', true, cfg.value as never, DEFAULT_MODELS).model_remapped).toBe(false);
  });

  it('Anthropic: an address left in the config is not used, so it does not keep a retired model either', () => {
    cfg.value = saved('anthropic', 'claude-3-haiku-20240307', GATEWAY);
    expect(resolveLocalModel(cfg.value as never, 'anthropic')).toBe('claude-haiku-5-5');
    expect(buildLlmInitSection(cfg.value as never, 'k').model).toBe('claude-haiku-5-5');
    expect(surfaceModelProps('local', true, cfg.value as never, DEFAULT_MODELS).model_remapped).toBe(true);
  });

  it('gpt-4o-mini moves on its shutdown date', async () => {
    vi.setSystemTime(new Date('2027-01-14T00:00:00Z'));
    cfg.value = saved('openai', 'gpt-4o-mini');
    expect((await buildLocalProviderFor('openai')).model).toBe('gpt-6-luna');
  });

  it('Gemini: the list leaves out what a new key is refused, retired or not', async () => {
    const ids = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ models: ids.map((id) => ({ name: `models/${id}` })) })));
    cfg.value = saved('gemini', 'gemini-2.5-flash-lite');
    expect((await listProviderModels('gemini')).models.map((m) => m.id)).toEqual(['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']);
  });

  it('is not offered in the model list, except on a custom address', async () => {
    const data = { data: [{ id: 'gpt-5-mini' }, { id: 'gpt-4o' }, { id: 'gpt-6-luna' }] };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(data)));
    cfg.value = saved('openai', 'gpt-6-luna');
    expect((await listProviderModels('openai')).models.map((m) => m.id)).toEqual(['gpt-4o', 'gpt-6-luna']);
    cfg.value = saved('openai', 'gpt-6-luna', GATEWAY);
    expect((await listProviderModels('openai')).models).toHaveLength(3);
  });
});

it('a default that always thinks: low effort, room for it, the visible text still capped', async () => {
  const p = { maxTokens: 20, system: 's', messages: [{ role: 'user' as const, content: 'hi' }], stopSequences: ['\nPlayer:'] };
  for (const kind of ['groq', 'cerebras', 'together', 'fireworks'] as const) {
    expect(buildRequestBody(kind, DEFAULT_MODELS[kind], p, false)).toMatchObject({ reasoning_effort: 'low', max_tokens: 20 + 2048, stop: ['\nPlayer:'] });
  }
  expect(buildRequestBody('groq', 'qwen/qwen3.8-27b', p, false)).toMatchObject({ max_tokens: 20 });
  const { createOpenAICompatProvider } = await import('./llm/openaiCompat');
  const events = [{ reasoning: 'hidden' }, ...Array(60).fill({ content: 'word ' })].map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  const fetchImpl = (async () => new Response(events.join(''))) as never;
  let seen = '';
  const llm = createOpenAICompatProvider({ kind: 'groq', apiKey: 'k', baseUrl: 'http://x/v1', model: DEFAULT_MODELS.groq, fetchImpl });
  await llm.call({ ...p, onTextDelta: (d: string) => void (seen += d) });
  expect(seen).toBe('word '.repeat(16)); // 20 tokens, about 80 characters
});
