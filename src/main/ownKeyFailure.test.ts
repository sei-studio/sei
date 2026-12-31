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
const { testProvider } = await import('./llm/listModels');
const { _resetOpenAIRoutesForTests } = await import('../bot/brain/llm/openaiRoute.js');
const { ownKeyFailureOf } = await import('../shared/ownKeyFailure');

const params = { maxTokens: 50, system: 'sys', messages: [{ role: 'user' as const, content: 'hi' }] };
const reply = (status: number, body: unknown) => async (): Promise<Response> =>
  typeof body === 'string'
    ? new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
    : new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const thrown = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

type Kind = 'openai' | 'grok' | 'openrouter' | 'gemini' | 'anthropic' | 'qwen' | 'fireworks' | 'groq';
/** Bodies vendors document for one cause each; shared by the chat and key-check tables. */
const CLOUDFLARE = '<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>';
const LOGIN_PAGE = '<html><head><title>Hotel Wi-Fi</title></head><body>Sign in to continue</body></html>';
const GEMINI_MINUTE = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generate_content_free_tier_requests, limit: 10' } };
const XAI_SPENT = { code: 'Some resource has been exhausted', error: 'Your team 5f1 has either used all available credits or reached its monthly spending limit. To continue making API requests, please purchase more credits or raise your spending limit.' };
const XAI_NEW_TEAM = { code: 'The caller does not have permission to execute the specified operation', error: "Your newly created team doesn't have any credits or licenses yet. You can purchase those on https://console.x.ai." };
const OPENAI_BILLING = { error: { message: 'Your account is not active, please check your billing details on our website.', type: 'billing_not_active', code: 'billing_not_active' } };
const QWEN_ARREARS = { error: { code: 'Arrearage', message: 'Access denied, please make sure your account is in good standing.' } };
const QWEN_FREE_TIER = { error: { code: 'AllocationQuota.FreeTierOnly', message: "The free tier of the model has been exhausted. If you wish to continue access the model on a paid basis, please disable the 'use free tier only' mode." } };
const FIREWORKS_SUSPENDED = { error: { message: 'Account me-1 is suspended, possibly due to reaching the monthly spending limit or failure to pay past invoices.' } };
const ANTHROPIC_DISABLED = { type: 'error', error: { type: 'invalid_request_error', message: 'This organization has been disabled.' } };
const ANTHROPIC_MODEL = { type: 'error', error: { type: 'permission_error', message: 'Your API key does not have permission to use the specified resource.' } };
const GROQ_BLOCKED = { error: { message: 'The model `x` is blocked at the project level. Please have a project admin enable this model.', type: 'permissions_error', code: 'model_permission_blocked_project' } };
const OR_MODERATION = { error: { message: 'x requires moderation', metadata: { reasons: ['x'], flagged_input: 'my invalid api key' } } };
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
    // A per-minute limit in billing words: not an empty account.
    ['gemini', 429, GEMINI_MINUTE, 'rate_limited', 'rate_limited'],
    // Keys that pass the check and cannot answer: the real cause, at once.
    ['grok', 429, XAI_SPENT, 'no_credit', 'byok_quota'],
    ['grok', 403, XAI_NEW_TEAM, 'no_credit', 'byok_quota'],
    ['openai', 429, OPENAI_BILLING, 'no_credit', 'byok_quota'],
    ['openrouter', 403, { error: { message: 'Key limit exceeded (total limit). Manage it using https://openrouter.ai/settings/keys', code: 403 } }, 'no_credit', 'byok_quota'],
    ['qwen', 400, QWEN_ARREARS, 'no_credit', 'byok_quota'],
    ['fireworks', 412, FIREWORKS_SUSPENDED, 'no_credit', 'byok_quota'],
    ['anthropic', 402, { type: 'error', error: { type: 'billing_error', message: 'There is an issue with your billing.' } }, 'no_credit', 'byok_quota'],
    ['anthropic', 400, ANTHROPIC_DISABLED, 'refused', 'bad_request'],
    ['gemini', 403, { error: { code: 403, message: 'Your API key was reported as leaked. Please use another API key.', status: 'PERMISSION_DENIED' } }, 'refused', 'auth'],
    ['gemini', 403, { error: { code: 403, message: "Permission denied: Consumer 'api_key:AIza' has been suspended.", status: 'PERMISSION_DENIED' } }, 'refused', 'auth'],
    ['openai', 200, LOGIN_PAGE, 'web_page', 'bad_response'],
    ['gemini', 200, LOGIN_PAGE, 'web_page', 'bad_response'],
    ['openai', 403, CLOUDFLARE, 'web_page', 'auth'],
    // The model, not the key.
    ['anthropic', 403, ANTHROPIC_MODEL, 'not_found', 'auth'],
    ['groq', 403, GROQ_BLOCKED, 'not_found', 'auth'],
    ['qwen', 403, QWEN_FREE_TIER, 'not_found', 'auth'],
    ['openai', 401, { error: { message: 'key not allowed to access model. This key can only access models=[a]', type: 'key_model_access_denied', code: '401' } }, 'not_found', 'auth'],
  ])('%s %i', async (kind, status, body, reason, cls) => {
    const before = surfaceErrorClass(await thrown(provider(kind, status, body).call(params)));
    const err = await thrown(withProviderRefusals(kind, provider(kind, status, body)).call(params));
    expect(ownKeyFailureOf(`Error invoking remote method 'chat:send': ${String(err)}`)?.reason ?? null).toBe(reason);
    expect(surfaceErrorClass(err)).toBe(cls);
    if (reason !== 'no_credit' && reason !== 'model' && body !== GEMINI_MINUTE) expect(before).toBe(cls);
  });

  it('a login page does not pass for an empty reply on a streamed (call) turn', async () => {
    const p = withProviderRefusals('openai', provider('openai', 200, LOGIN_PAGE));
    expect(ownKeyFailureOf(await thrown(p.call({ ...params, onTextDelta: () => undefined })))?.reason).toBe('web_page');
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
  const answered = reply(200, { choices: [{ message: { content: 'h' } }], usage: {} });
  // OpenAI's default runs on /responses (T896), which is always asked to stream.
  const streamed = async (): Promise<Response> => {
    const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'h' }] }];
    const done = { type: 'response.completed', response: { status: 'completed', output, usage: {} } };
    return new Response(`data: ${JSON.stringify(done)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const hang = (signal?: AbortSignal | null) => new Promise<Response>((_, rej) => {
    signal?.addEventListener('abort', () => rej(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
  });
  beforeEach(() => {
    seen.length = 0;
    chat = answered;
    list = reply(200, { data: [{ id: 'm' }] });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '');
      const r = /\/models(\?|$)/.test(String(url)) ? list : chat === answered && String(url).endsWith('/responses') ? streamed : chat;
      return (r as unknown) === hang ? hang(init?.signal) : r();
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    _resetOpenAIRoutesForTests();
  });

  it('asks with the typed key, without a saved one', async () => {
    expect(await checkOwnKey('openai', 'sk-typed')).toBe('ok');
    expect(new Set(seen)).toEqual(new Set(['Bearer sk-typed']));
    // The chat request itself passed, not only the list.
    list = reply(403, {});
    expect(await checkOwnKey('openai', 'sk-typed')).toBe('ok');
    expect(await checkOwnKey('groq', 'sk-typed')).toBe('ok');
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

  describe('OpenAI and an organisation it has not verified', () => {
    const refused = (param: string | null) => reply(400, { error: { message: 'Your organization must be verified to stream this model.', param } });
    const whole = reply(200, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'h' }] }], usage: {} });
    const asked: unknown[] = [];
    const answers = (streaming: () => Promise<Response>, not: () => Promise<Response>) => {
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (/\/models(\?|$)/.test(String(url))) return list();
        const { stream } = JSON.parse(String(init?.body)) as { stream?: boolean };
        asked.push(stream);
        return stream ? streaming() : not();
      });
    };
    beforeEach(() => { asked.length = 0; _resetOpenAIRoutesForTests(); });

    it('is fine when the model answers without streaming', async () => {
      answers(refused('stream'), whole);
      expect(await testProvider('openai', '', 'k')).toMatchObject({ ok: true });
      expect(await checkOwnKey('openai', 'k')).toBe('ok');
      expect(asked).toEqual([true, false, false]);
    });

    it('is not "ok" when the model refuses every request', async () => {
      for (const param of ['stream', null]) {
        _resetOpenAIRoutesForTests();
        answers(refused(param), refused(param));
        expect(await checkOwnKey('openai', 'k'), String(param)).toBe('model_refused');
      }
      const noEffort = reply(400, { error: { message: 'no', param: 'reasoning.effort' } });
      answers(noEffort, noEffort);
      expect(await checkOwnKey('openai', 'k')).toBe('model_refused');
    });
  });

  // The review's working keys (T823): in, or a way in ("Switch anyway"), never a dead end.
  const listed = reply(200, { data: [{ id: 'm' }], models: [] });
  it.each<[string, Kind, () => Promise<Response>, () => Promise<Response>, string]>([
    ['Groq: the default model is blocked for the project', 'groq', reply(403, GROQ_BLOCKED), listed, 'ok'],
    ['xAI: no access to the default model', 'grok', reply(403, { error: 'The API key does not have access to this model.' }), listed, 'ok'],
    ["Qwen: the default model's free quota is used up", 'qwen', reply(403, QWEN_FREE_TIER), listed, 'ok'],
    ['Qwen: no access to the default model', 'qwen', reply(403, { error: { code: 'Model.AccessDenied', message: 'Model access denied.' } }), listed, 'ok'],
    ['Anthropic: no Haiku', 'anthropic', reply(403, ANTHROPIC_MODEL), listed, 'ok'],
    ['OpenRouter: moderation', 'openrouter', reply(403, OR_MODERATION), listed, 'ok'],
    ['a gateway that answers 401 for the model', 'openai', reply(401, { error: { message: 'key not allowed to access model' } }), listed, 'ok'],
    ['a 401 although the list works', 'openai', reply(401, { message: 'Unauthorized' }), listed, 'ok'],
    ['a firewall page for the chat only', 'openai', reply(403, CLOUDFLARE), listed, 'ok'],
    ['a firewall page for everything', 'openai', reply(403, CLOUDFLARE), reply(403, CLOUDFLARE), 'unreachable'],
    ['a login page for everything', 'openai', reply(200, LOGIN_PAGE), reply(200, LOGIN_PAGE), 'unreachable'],
    ['an Anthropic login page', 'anthropic', reply(200, LOGIN_PAGE), reply(200, LOGIN_PAGE), 'unreachable'],
    ['a 401 page', 'openai', reply(401, LOGIN_PAGE), reply(401, LOGIN_PAGE), 'maybe_rejected'],
    ['403 for the model and for the list', 'grok', reply(403, { error: 'no access' }), reply(403, { error: 'no access' }), 'unreachable'],
  ])('a working key is never a dead end: %s', async (_name, kind, c, l, verdict) => {
    chat = c;
    list = l;
    expect(await checkOwnKey(kind, 'k')).toBe(verdict);
  });

  it.each<[string, Kind, () => Promise<Response>, string]>([
    ['OpenAI', 'openai', reply(401, { error: { message: 'Incorrect API key provided' } }), 'rejected'],
    ['Mistral-style', 'openai', reply(401, { message: 'Unauthorized' }), 'rejected'],
    ['Anthropic', 'anthropic', reply(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), 'rejected'],
    ['Gemini, leaked', 'gemini', reply(403, { error: { code: 403, message: 'Your API key was reported as leaked. Please use another API key.', status: 'PERMISSION_DENIED' } }), 'rejected'],
    ['xAI, a team without credits', 'grok', reply(403, XAI_NEW_TEAM), 'no_credit'],
    ['xAI, credits used up', 'grok', reply(429, XAI_SPENT), 'no_credit'],
    ['OpenAI, billing off', 'openai', reply(429, OPENAI_BILLING), 'no_credit'],
  ])('a dead key still stops: %s', async (_name, kind, answer, verdict) => {
    chat = list = answer;
    expect(await checkOwnKey(kind, 'k')).toBe(verdict);
  });

  it('OpenRouter lists for anyone, so a refused key stays refused there', async () => {
    chat = reply(401, { error: { message: 'User not found.', code: 401 } });
    expect(await checkOwnKey('openrouter', 'k')).toBe('rejected');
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
