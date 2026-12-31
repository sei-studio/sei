/**
 * 261221 (T759): dead BYOK defaults. These run the REAL providers on fake HTTP
 * bodies (the exact answers Google and OpenAI send) through the BYOK wrapper
 * every surface calls (withProviderRefusals), then through the classifier,
 * plus the retired-id mapping at provider build time.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
}));

const cfg = vi.hoisted(() => ({ value: { provider: 'gemini', provider_config: {} as Record<string, unknown> } }));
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

const { withProviderRefusals, buildLocalProviderFor, resolveLocalModel } = await import('./llm/index');
const { typedError } = await import('./llm/listModels');
const { surfaceErrorClass } = await import('./surfaceErrorClass');
const { createOpenAICompatProvider } = await import('./llm/openaiCompat');
const { createGeminiProvider } = await import('./llm/gemini');
const { isModelUnavailableMessage } = await import('../shared/modelUnavailable');
const { DEFAULT_MODELS } = await import('../shared/llmCatalog');
const { _resetRetiredModelLogForTests } = await import('../bot/brain/llm/modelRetirement.js');
const { classifyTurnFailure } = await import('./backseat/turnFailure');

const params = { maxTokens: 50, system: 'sys', messages: [{ role: 'user' as const, content: 'hi' }] };

function httpFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

async function errorOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

/** Google's answer to gemini-2.5-flash, verbatim (probe 261221). */
const GEMINI_RETIRED = {
  error: {
    code: 404,
    message:
      'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements. We recommend you to use the Interactions API (https://aistudio.google.com/docs/interactions).',
    status: 'NOT_FOUND',
  },
};
const GEMINI_UNKNOWN = {
  error: {
    code: 404,
    message:
      'models/gemini-1.5-flash is not found for API version v1beta, or is not supported for countTokens. Call ModelService.ListModels to see the list of available models and their supported methods.',
    status: 'NOT_FOUND',
  },
};
const OPENAI_MISSING = {
  error: {
    message: 'The model `gpt-9-imaginary` does not exist or you do not have access to it.',
    type: 'invalid_request_error',
    param: null,
    code: 'model_not_found',
  },
};

const gemini = (status: number, body: unknown, model = 'gemini-x'): Promise<unknown> =>
  errorOf(
    withProviderRefusals('gemini', createGeminiProvider({ apiKey: 'k', model, fetchImpl: httpFetch(status, body) })).call(params),
  );
const openai = (status: number, body: unknown): Promise<unknown> =>
  errorOf(
    withProviderRefusals(
      'openai',
      createOpenAICompatProvider({ kind: 'openai', apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', fetchImpl: httpFetch(status, body) }),
    ).call(params),
  );

beforeEach(() => {
  cfg.value = { provider: 'gemini', provider_config: {} };
  _resetRetiredModelLogForTests();
});

describe('model unavailable: tagged and classified (T759)', () => {
  it("Gemini 404 'no longer available to new users' -> MODEL_NOT_FOUND[gemini], model_not_found", async () => {
    const err = await gemini(404, GEMINI_RETIRED);
    expect((err as Error).message).toMatch(/^MODEL_NOT_FOUND\[gemini\]: /);
    expect((err as { code?: string }).code).toBe('MODEL_NOT_FOUND');
    expect(surfaceErrorClass(err)).toBe('model_not_found');
    expect(isModelUnavailableMessage(err)).toBe(true);
    // The raw provider answer stays reachable for logs.
    expect(String(((err as { cause?: Error }).cause as Error).message)).toMatch(/no longer available/);
    expect(typedError(err)).toBe('model_not_found');
  });

  it('the untagged raw answer also classifies as model_not_found (was not_found)', () => {
    const raw = new Error(`gemini API 404: ${JSON.stringify(GEMINI_RETIRED)}`);
    expect(surfaceErrorClass(raw)).toBe('model_not_found');
    // Body cut at 500 chars mid-JSON: the wording still carries it.
    const cut = new Error(`gemini API 404: ${JSON.stringify(GEMINI_RETIRED).slice(0, 120)}`);
    expect(surfaceErrorClass(cut)).toBe('model_not_found');
  });

  it("Gemini 404 'models/x is not found' and OpenAI model_not_found are tagged too", async () => {
    expect(surfaceErrorClass(await gemini(404, GEMINI_UNKNOWN))).toBe('model_not_found');
    const o = await openai(404, OPENAI_MISSING);
    expect((o as Error).message).toMatch(/^MODEL_NOT_FOUND\[openai\]: /);
    expect(surfaceErrorClass(o)).toBe('model_not_found');
  });

  it('other 404s and 400s are not tagged', async () => {
    // OpenRouter-style image refusal (backseat no_vision) and a bare 404.
    const img = await openai(404, { error: { message: 'No endpoints found that support image input', code: 404 } });
    expect(isModelUnavailableMessage(img)).toBe(false);
    const bare = await gemini(404, 'Not Found');
    expect(isModelUnavailableMessage(bare)).toBe(false);
    expect(surfaceErrorClass(bare)).toBe('not_found');
    const bad = await openai(400, {
      error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model.", code: 'unsupported_parameter' },
    });
    expect(isModelUnavailableMessage(bad)).toBe(false);
    expect(surfaceErrorClass(bad)).toBe('bad_request');
  });

  it('backseat reads it as model_missing (hard)', async () => {
    const err = await gemini(404, GEMINI_RETIRED);
    expect(classifyTurnFailure(err, { cloud: false, kind: 'gemini' })).toEqual({ reason: 'model_missing', hard: true });
  });
});

describe('retired Gemini ids map to the live default at build time (T759)', () => {
  it('the default itself is no longer a retired id', () => {
    expect(DEFAULT_MODELS.gemini).toBe('gemini-3.5-flash-lite');
  });

  it('a stored gemini-2.5-flash runs the default, the stored config is untouched', async () => {
    cfg.value = { provider: 'gemini', provider_config: { gemini: { model: 'gemini-2.5-flash' } } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const p = await buildLocalProviderFor('gemini');
    expect(p.model).toBe('gemini-3.5-flash-lite');
    expect(resolveLocalModel(cfg.value as never, 'gemini')).toBe('gemini-3.5-flash-lite');
    expect(cfg.value.provider_config.gemini).toEqual({ model: 'gemini-2.5-flash' });
    // Logged once per id, not per (per-call) provider build.
    await buildLocalProviderFor('gemini');
    expect(warn.mock.calls.filter((c) => /retired/.test(String(c[0])))).toHaveLength(1);
    warn.mockRestore();
  });

  it.each([
    ['gemini-2.5-pro', 'gemini-3.5-flash-lite'],
    ['gemini-1.5-pro-latest', 'gemini-3.5-flash-lite'],
    ['models/gemini-2.5-flash', 'gemini-3.5-flash-lite'],
    ['gemini-2.0-flash', 'gemini-3.1-flash-lite'],
    ['gemini-2.5-flash-lite', 'gemini-2.5-flash-lite'],
  ])(
    '%s -> %s',
    async (id, want) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-31T12:00:00Z'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      cfg.value = { provider: 'gemini', provider_config: { gemini: { model: id } } };
      expect((await buildLocalProviderFor('gemini')).model).toBe(want);
      clock.mockRestore();
    },
  );

  it('live ids and other providers are left alone', async () => {
    cfg.value = { provider: 'gemini', provider_config: { gemini: { model: 'gemini-3.6-flash' } } };
    expect((await buildLocalProviderFor('gemini')).model).toBe('gemini-3.6-flash');
    cfg.value = { provider: 'openai', provider_config: { openai: { model: 'gemini-2.5-flash' } } };
    expect(resolveLocalModel(cfg.value as never, 'openai')).toBe('gemini-2.5-flash');
  });
});

describe('OpenAI reasoning models: request shape (T759)', () => {
  async function bodyFor(kind: 'openai' | 'openrouter' | 'grok', model: string, stream: boolean) {
    let sent: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body);
      if (stream) {
        const sse =
          'data: {"choices":[{"delta":{"content":"hi there\\nPlayer: fake line"}}]}\n\n' +
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hi there\nPlayer: fake line' }, finish_reason: 'stop' }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const p = createOpenAICompatProvider({ kind, apiKey: 'k', baseUrl: 'http://x/v1', model, fetchImpl });
    const deltas: string[] = [];
    const res = await p.call({
      ...params,
      maxTokens: 200,
      stopSequences: ['\nPlayer:'],
      ...(stream ? { onTextDelta: (d: string) => void deltas.push(d) } : {}),
    });
    return { sent, res, deltas };
  }

  it('gpt-5-mini: max_completion_tokens + minimal effort, no max_tokens, no stop; stop applied client-side', async () => {
    for (const stream of [false, true]) {
      const { sent, res, deltas } = await bodyFor('openai', 'gpt-5-mini', stream);
      expect(sent.max_tokens).toBeUndefined();
      expect(sent.stop).toBeUndefined();
      expect(sent.reasoning_effort).toBe('minimal');
      expect(sent.max_completion_tokens).toBe(200 + 1024);
      expect(res.text).toBe('hi there');
      if (stream) expect(deltas.join('')).toBe('hi there');
    }
  });

  it('o4-mini and gpt-6 lines get low effort', async () => {
    expect((await bodyFor('openai', 'o4-mini', false)).sent.reasoning_effort).toBe('low');
    expect((await bodyFor('openai', 'gpt-5.4', false)).sent.reasoning_effort).toBe('low');
    expect((await bodyFor('openai', 'gpt-6-luna', false)).sent.max_completion_tokens).toBe(200 + 4096);
  });

  it('gpt-4o, gpt-5-chat-latest and other providers keep max_tokens + stop', async () => {
    for (const [kind, model] of [
      ['openai', 'gpt-4o'],
      ['openai', 'gpt-4.1-mini'],
      ['openai', 'gpt-5-chat-latest'],
      ['openrouter', 'openai/gpt-5-mini'],
    ] as const) {
      const { sent } = await bodyFor(kind, model, false);
      expect(sent.max_tokens).toBe(200);
      expect(sent.stop).toEqual(['\nPlayer:']);
      expect(sent.reasoning_effort).toBeUndefined();
      expect(sent.max_completion_tokens).toBeUndefined();
    }
  });

  // 261222 (T776): grok-4 used to be pinned here with `stop`, which xAI 400s
  // on its reasoning models. Grok keeps max_tokens and drops stop.
  it('grok keeps max_tokens but never sends stop', async () => {
    const { sent } = await bodyFor('grok', 'grok-4', false);
    expect(sent.max_tokens).toBe(200);
    expect(sent.stop).toBeUndefined();
    expect(sent.reasoning_effort).toBeUndefined();
    expect(sent.max_completion_tokens).toBeUndefined();
  });
});
