/**
 * 261220 (T727): own-key quota / billing refusals get their own surface_error
 * class (`byok_quota`) instead of the Sei cloud `payment_required`. These run
 * the REAL providers on fake HTTP bodies (the shapes Gemini, OpenAI and
 * OpenRouter send) and real Anthropic SDK errors through the same BYOK
 * wrapper every surface calls (buildLocalProviderFor -> withProviderRefusals),
 * then through the classifier.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { LlmProvider } from './llm/types';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
}));

const sdk = vi.hoisted(() => ({ backend: 'local' as 'local' | 'cloud-proxy' | undefined, answer: {} as unknown }));
vi.mock('./chat/sdk', async (orig) => ({
  ...(await orig<typeof import('./chat/sdk')>()),
  buildChatSdk: async () => ({ client: { messages: { create: async () => sdk.answer } }, model: 'm', backend: sdk.backend }),
}));

const { withProviderRefusals } = await import('./llm/index');
const { createAnthropicProvider } = await import('./llm/anthropic');
const { typedError } = await import('./llm/listModels');
const { surfaceErrorClass } = await import('./surfaceErrorClass');
const { createOpenAICompatProvider } = await import('./llm/openaiCompat');
const { createGeminiProvider } = await import('./llm/gemini');
const { byokQuotaVerdict } = await import('../bot/brain/llm/quotaRefusal.js');
const { byokQuotaKindFromMessage } = await import('../shared/byokQuota');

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

function failing(kind: string, err: unknown, backend: 'local' | 'cloud-proxy' = 'local'): LlmProvider {
  return {
    backend,
    kind,
    model: 'm',
    vision: 'unknown',
    streaming: false,
    call: async () => {
      throw err;
    },
  } as unknown as LlmProvider;
}

const gemini = (status: number, body: unknown): Promise<unknown> =>
  errorOf(
    withProviderRefusals('gemini', createGeminiProvider({ apiKey: 'k', model: 'gemini-x', fetchImpl: httpFetch(status, body) })).call(
      params,
    ),
  );
const compat = (kind: 'openai' | 'openrouter' | 'deepseek', status: number, body: unknown): Promise<unknown> =>
  errorOf(
    withProviderRefusals(
      kind,
      createOpenAICompatProvider({ kind, apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', fetchImpl: httpFetch(status, body) }),
    ).call(params),
  );
const sdkErr = (status: number, body: unknown): unknown =>
  Anthropic.APIError.generate(status, body as never, undefined, new Headers());

const GEMINI_QUOTA = {
  error: {
    code: 429,
    message:
      'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-2.5-pro',
    status: 'RESOURCE_EXHAUSTED',
  },
};

beforeEach(() => {
  sdk.backend = 'local';
});

describe('byok_quota: own-key quota refusals (T727)', () => {
  it('Gemini 429 "check your plan and billing details" -> byok_quota, tagged with the provider', async () => {
    const err = await gemini(429, GEMINI_QUOTA);
    expect(surfaceErrorClass(err)).toBe('byok_quota');
    expect((err as Error).message).toMatch(/^BYOK_QUOTA\[gemini\]: /);
    expect(byokQuotaKindFromMessage(err)).toBe('gemini');
  });

  it('OpenAI 429 insufficient_quota -> byok_quota', async () => {
    const body = {
      error: {
        message: 'You exceeded your current quota, please check your plan and billing details.',
        type: 'insufficient_quota',
        code: 'insufficient_quota',
      },
    };
    const err = await compat('openai', 429, body);
    expect(surfaceErrorClass(err)).toBe('byok_quota');
    expect(byokQuotaKindFromMessage(err)).toBe('openai');
  });

  it('OpenRouter / DeepSeek 402 -> byok_quota', async () => {
    const or = await compat('openrouter', 402, {
      error: { message: 'This request requires more credits, or fewer max_tokens.', code: 402 },
    });
    expect(surfaceErrorClass(or)).toBe('byok_quota');
    const ds = await compat('deepseek', 402, { error: { message: 'Insufficient Balance', type: 'unknown_error' } });
    expect(surfaceErrorClass(ds)).toBe('byok_quota');
  });

  it('Anthropic BYOK "credit balance is too low" -> byok_quota', async () => {
    const raw = sdkErr(400, {
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
      },
    });
    const err = await errorOf(withProviderRefusals('anthropic', failing('anthropic', raw)).call(params as never));
    expect(surfaceErrorClass(err)).toBe('byok_quota');
    expect(byokQuotaKindFromMessage(err)).toBe('anthropic');
    expect((err as { cause?: unknown }).cause).toBe(raw);
  });

  it('a plain 429 with no billing words stays rate_limited', async () => {
    const openai429 = await compat('openai', 429, {
      error: { message: 'Rate limit reached for gpt-4o on tokens per min (TPM): Limit 30000.', code: 'rate_limit_exceeded' },
    });
    expect(surfaceErrorClass(openai429)).toBe('rate_limited');
    const gemini429 = await gemini(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED' } });
    expect(surfaceErrorClass(gemini429)).toBe('rate_limited');
    const anthropic429 = sdkErr(429, {
      type: 'error',
      error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' },
    });
    const wrapped = await errorOf(withProviderRefusals('anthropic', failing('anthropic', anthropic429)).call(params as never));
    expect(wrapped).toBe(anthropic429);
    expect(surfaceErrorClass(wrapped)).toBe('rate_limited');
  });

  it('a Sei cloud 402 is never relabelled: it stays payment_required', async () => {
    // The cloud provider is not wrapped at all (buildLlmProvider).
    const cloud402 = sdkErr(402, { type: 'error', error: { type: 'payment_required' } });
    expect(surfaceErrorClass(cloud402)).toBe('payment_required');
    // Even behind the BYOK wrapper (a provider labelled local), the proxy's
    // own 402 shapes and an Anthropic bare 402 are never an own-key quota.
    for (const err of [
      cloud402,
      sdkErr(402, { error: 'payment_required' }),
      Object.assign(new Error('402 {"type":"error","error":{"type":"payment_required"}}'), { status: 402 }),
      Object.assign(new Error('402 status code (no body)'), { status: 402 }),
    ]) {
      const passed = await errorOf(withProviderRefusals('anthropic', failing('anthropic', err)).call(params as never));
      expect(passed).toBe(err);
      expect(surfaceErrorClass(passed)).toBe('payment_required');
    }
  });

  it('a provider whose client is the Sei proxy is never wrapped, whatever it answers', async () => {
    // Wording that WOULD be an own-key quota on a local client.
    const credit = sdkErr(400, {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' },
    });
    const cloudProvider = failing('anthropic', credit, 'cloud-proxy');
    expect(withProviderRefusals('anthropic', cloudProvider)).toBe(cloudProvider);
    await expect(withProviderRefusals('anthropic', cloudProvider).call(params as never)).rejects.toBe(credit);
  });

  it('the Anthropic provider carries the backend of the client actually built', async () => {
    sdk.backend = 'cloud-proxy';
    // Built for 'local', but the config read inside buildChatSdk said cloud.
    expect((await createAnthropicProvider('local')).backend).toBe('cloud-proxy');
    sdk.backend = 'local';
    expect((await createAnthropicProvider('local')).backend).toBe('local');
    sdk.backend = undefined;
    expect((await createAnthropicProvider('cloud-proxy')).backend).toBe('cloud-proxy');
  });

  it('T823: a login page the SDK hands back as text is a failure, not an empty reply', async () => {
    sdk.answer = '<html><body>Sign in</body></html>';
    const err = await errorOf(withProviderRefusals('anthropic', await createAnthropicProvider('local')).call(params));
    sdk.answer = {};
    expect(String(err)).toMatch(/OWN_KEY_FAILED\[anthropic:web_page\]/);
    expect(surfaceErrorClass(err)).toBe('bad_response');
  });

  it('ChatGPT-plan and Ollama answers keep their own handling', async () => {
    const chatgpt = Object.assign(new Error('CHATGPT_USAGE_LIMIT: ChatGPT plan usage limit reached'), { code: 'CHATGPT_USAGE_LIMIT' });
    await expect(withProviderRefusals('chatgpt', failing('chatgpt', chatgpt)).call(params as never)).rejects.toBe(chatgpt);
  });

  it('the Playtime key test reads a quota refusal as its own token', () => {
    expect(typedError(new Error(`gemini API 429: ${JSON.stringify(GEMINI_QUOTA)}`))).toBe('byok_quota');
    // Gemini's per-minute limit in the same words is a rate limit.
    expect(typedError(new Error('gemini API 429: {"error":{"message":"You exceeded your current quota, please check your plan and billing details."}}'))).toBe('http_429');
    expect(typedError(new Error('openai API 429: {"error":{"message":"Rate limit reached","code":"rate_limit_exceeded"}}'))).toBe('http_429');
  });
});

describe('byokQuotaVerdict (bot terminal stop uses only `hard`)', () => {
  it('hard: insufficient_quota, credit balance, 402, Gemini limit: 0', () => {
    expect(byokQuotaVerdict(new Error('openai API 429: {"error":{"code":"insufficient_quota"}}'))).toBe('hard');
    expect(byokQuotaVerdict(new Error('400 {"error":{"message":"Your credit balance is too low"}}'))).toBe('hard');
    expect(byokQuotaVerdict(new Error('openrouter API 402: {"error":{"message":"requires more credits"}}'))).toBe('hard');
    expect(byokQuotaVerdict(new Error(`gemini API 429: ${JSON.stringify(GEMINI_QUOTA)}`))).toBe('hard');
  });
  it('soft: a Gemini quota 429 that may be a per-minute limit', () => {
    const msg = 'gemini API 429: {"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}';
    expect(byokQuotaVerdict(new Error(msg))).toBe('soft');
  });
  it('null: plain rate limits, auth, server errors, aborts, region refusals', () => {
    expect(byokQuotaVerdict(new Error('openai API 429: Rate limit reached'))).toBeNull();
    expect(byokQuotaVerdict(new Error('openai API 401: invalid_api_key'))).toBeNull();
    expect(byokQuotaVerdict(new Error('openai API 503: billing service unavailable'))).toBeNull();
    expect(byokQuotaVerdict(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))).toBeNull();
    expect(
      byokQuotaVerdict(new Error('gemini API 400: {"error":{"message":"User location is not supported for the API use. Enable billing."}}')),
    ).toBeNull();
  });
});
