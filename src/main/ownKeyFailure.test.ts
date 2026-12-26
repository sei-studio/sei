/**
 * T823: an own-key failure reaches the renderer with its reason and provider,
 * from the REAL providers on the bodies vendors send, and surface_error keeps
 * the class it had. Then the key check on local stand-in answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { LlmProvider } from './llm/types';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
}));
vi.mock('./configStore', async (orig) => ({ ...(await orig<object>()), loadConfig: async () => ({}) }));

const { withProviderRefusals } = await import('./llm/index');
const { createOpenAICompatProvider } = await import('./llm/openaiCompat');
const { createGeminiProvider } = await import('./llm/gemini');
const { surfaceErrorClass } = await import('./surfaceErrorClass');
const { checkOwnKey, ownKeyVerdict } = await import('./llm/checkKey');
const { ownKeyFailureOf } = await import('../shared/ownKeyFailure');

const params = { maxTokens: 50, system: 'sys', messages: [{ role: 'user' as const, content: 'hi' }] };
const reply = (status: number, body: unknown) => async (): Promise<Response> =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const thrown = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

type Kind = 'openai' | 'grok' | 'openrouter' | 'gemini' | 'anthropic';
function provider(kind: Kind, status: number, body: unknown): LlmProvider {
  const fetchImpl = reply(status, body) as unknown as typeof fetch;
  if (kind === 'gemini') return createGeminiProvider({ apiKey: 'k', model: 'm', fetchImpl });
  if (kind !== 'anthropic') return createOpenAICompatProvider({ kind, apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', fetchImpl });
  return {
    backend: 'local',
    kind,
    call: async () => {
      throw Anthropic.APIError.generate(status, body as never, undefined, new Headers());
    },
  } as unknown as LlmProvider;
}

describe('own-key failures carry their reason', () => {
  it.each<[Kind, number, unknown, string | null, string]>([
    ['openai', 401, { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }, 'refused', 'auth'],
    ['anthropic', 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'refused', 'auth'],
    ['gemini', 400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 'refused', 'auth'],
    ['grok', 400, { error: 'Incorrect API key provided: ab***yz.' }, 'refused', 'auth'],
    // Not about the key: OpenRouter's moderation quotes the player's own words.
    ['openrouter', 403, { error: { message: 'requires moderation', metadata: { reasons: ['x'], flagged_input: 'my invalid api key' } } }, 'bad_request', 'auth'],
    ['openrouter', 404, { error: { message: 'No endpoints found that support tool use' } }, 'not_found', 'not_found'],
    ['openai', 400, { error: { message: 'Unsupported parameter' } }, 'bad_request', 'bad_request'],
    ['openai', 429, { error: { message: 'Rate limit reached' } }, 'rate_limited', 'rate_limited'],
    ['openai', 500, { error: { message: 'boom' } }, 'server_error', 'server_error'],
    ['openai', 402, { error: { message: 'Insufficient Balance' } }, 'no_credit', 'byok_quota'],
    ['openai', 404, { error: { message: 'no such model', code: 'model_not_found' } }, 'model', 'model_not_found'],
  ])('%s %i', async (kind, status, body, reason, cls) => {
    const before = surfaceErrorClass(await thrown(provider(kind, status, body).call(params)));
    const err = await thrown(withProviderRefusals(kind, provider(kind, status, body)).call(params));
    expect(ownKeyFailureOf(`Error invoking remote method 'chat:send': ${String(err)}`)?.reason ?? null).toBe(reason);
    expect(surfaceErrorClass(err)).toBe(cls);
    if (reason !== 'no_credit' && reason !== 'model') expect(before).toBe(cls);
  });

  it('a connection failure, a cancel and a cloud answer carry none', async () => {
    const failing = (err: Error, backend = 'local'): LlmProvider =>
      ({ backend, kind: 'openai', call: async () => { throw err; } }) as unknown as LlmProvider;
    const offline = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    const cancel = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    const cloud = Object.assign(new Error('401 {"error":"expired_jwt"}'), { status: 401 });
    expect(ownKeyFailureOf(await thrown(withProviderRefusals('openai', failing(offline)).call(params)))).toBeNull();
    expect(ownKeyFailureOf(await thrown(withProviderRefusals('openai', failing(cancel)).call(params)))).toBeNull();
    expect(ownKeyFailureOf(await thrown(withProviderRefusals('openai', failing(cloud, 'cloud-proxy')).call(params)))).toBeNull();
  });
});

describe('the key check', () => {
  let chat: () => Promise<Response>;
  let list: () => Promise<Response>;
  const seen: string[] = [];
  const hang = (signal?: AbortSignal | null) => new Promise<Response>((_, rej) => {
    signal?.addEventListener('abort', () => rej(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
  });
  beforeEach(() => {
    seen.length = 0;
    chat = reply(200, { choices: [{ message: { content: 'h' } }], usage: {} });
    list = reply(200, { data: [{ id: 'm' }] });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '');
      const r = /\/models(\?|$)/.test(String(url)) ? list : chat;
      return (r as unknown) === hang ? hang(init?.signal) : r();
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks with the typed key, without a saved one', async () => {
    expect(await checkOwnKey('openai', 'sk-typed')).toBe('ok');
    expect(new Set(seen)).toEqual(new Set(['Bearer sk-typed']));
  });

  it('no credit shows on the chat, though the list works', async () => {
    chat = reply(429, { error: { message: 'You exceeded your current quota, please check your plan and billing details.', code: 'insufficient_quota' } });
    expect(await checkOwnKey('openai', 'k')).toBe('no_credit');
  });

  it('a refused key', async () => {
    chat = list = reply(401, { error: { message: 'Incorrect API key provided' } });
    expect(await checkOwnKey('openai', 'k')).toBe('rejected');
  });

  it('no connection', async () => {
    chat = list = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    };
    expect(await checkOwnKey('openai', 'k')).toBe('unreachable');
  });

  it('a connection that hangs ends after ten seconds', async () => {
    vi.useFakeTimers();
    chat = list = hang as never;
    const run = checkOwnKey('openai', 'k');
    await vi.advanceTimersByTimeAsync(10_500);
    expect(await run).toBe('unreachable');
  });

  // The opposite failure: a key that works must get through an odd check.
  it.each([
    ['a list this key may not read', async () => { list = reply(403, { error: { message: 'Missing scopes: api.model.read' } }); }],
    ['no list at all', async () => { list = reply(404, {}); }],
    ['the default model is not theirs', async () => { chat = reply(404, { error: { code: 'model_not_found', message: 'x' } }); }],
    ['a rate limit', async () => { chat = reply(429, { error: { message: 'Rate limit reached' } }); }],
    ['a provider error', async () => { chat = list = reply(503, {}); }],
    ['one token is too few for this model', async () => { chat = reply(400, { error: { message: 'max_tokens is too low' } }); }],
  ])('lets them switch: %s', async (_name, set) => {
    await set();
    expect(await checkOwnKey('openai', 'k')).toBe('ok');
  });

  it('Gemini says "quota" for a per-minute limit too: only an empty or used-up key is no credit', async () => {
    const quota = (more: string) => reply(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `You exceeded your current quota, please check your plan and billing details. ${more}` } });
    chat = quota('Quota exceeded for metric: generate_content_free_tier_requests, limit: 10');
    expect(await checkOwnKey('gemini', 'k')).toBe('ok');
    chat = quota('Quota exceeded for metric: generate_content_free_tier_requests, limit: 0');
    expect(await checkOwnKey('gemini', 'k')).toBe('no_credit');
  });

  it('a slow model with a key that lists is fine; OpenRouter lists for anyone, so there it proves nothing', () => {
    expect(ownKeyVerdict('openai', 'timeout', null)).toBe('ok');
    expect(ownKeyVerdict('openrouter', 'timeout', null)).toBe('unreachable');
    expect(ownKeyVerdict('openai', 'timeout', 'unauthorized')).toBe('unreachable');
    expect(ownKeyVerdict('openai', 'timeout', 'http_404')).toBe('ok');
  });
});
