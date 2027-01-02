/**
 * T815: replies that hidden thinking left empty, on own keys
 * (bot/brain/llm/thinkingRoom.js), through main's adapters. The stand-in server
 * thinks like the real ones are documented to: before the first word, charged
 * to the token limit, HTTP 200 with no text when it runs out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenAICompatProvider } from './openaiCompat';
import { createGeminiProvider } from './gemini';
import { testCallParams } from './listModels';
import { emptyAnswerClass } from './emptyAnswer';
import { backseatMaxTokens } from '../backseat/backseatPrompts';
import { surfaceModelProps } from '../analyticsContext';
import { resetThinkingRoom } from '../../bot/brain/llm/thinkingRoom.js';
import type { ProviderKind } from '../../shared/llmCatalog';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
}));

type Body = Record<string, any>;
const OR = 'https://openrouter.ai/api/v1';
const GATEWAY = 'https://gateway.example/v1';
const LINE = 'yes, still here with you';
const json = (status: number, payload: unknown): Response => new Response(JSON.stringify(payload), { status });
const ev = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
/** One part every `everyMs`; an abort ends the body with an error, as in a real fetch. */
const inChunks = (parts: string[], everyMs: number, signal?: AbortSignal): Response =>
  new Response(new ReadableStream({
    async start(c) {
      signal?.addEventListener('abort', () => c.error(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
      for (const p of parts) {
        await new Promise((r) => setTimeout(r, everyMs));
        try { c.enqueue(new TextEncoder().encode(p)); } catch { return; }
      }
      if (!signal?.aborted) c.close();
    },
  }));

/** `think`: thinking tokens per request, in order (the last one repeats). `refuse`: an answer instead of a reply. */
function server(o: { think: number[]; info?: unknown; reply?: string; refuse?: (b: Body, n: number, signal?: AbortSignal) => Response | null | Promise<Response | null> }) {
  const raw: string[] = [];
  const infos: string[] = [];
  const fetchImpl = (async (url: string, init: { body?: string; signal?: AbortSignal }) => {
    if (!init.body) {
      infos.push(url);
      return o.info ? json(200, { data: o.info }) : json(500, {});
    }
    raw.push(init.body);
    const b = JSON.parse(init.body) as Body;
    const bad = await o.refuse?.(b, raw.length, init.signal);
    if (init.signal?.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    if (bad) return bad;
    const limit = Number(b.max_completion_tokens ?? b.max_tokens ?? b.max_output_tokens ?? b.generationConfig?.maxOutputTokens);
    const thought = Math.min(o.think[Math.min(raw.length, o.think.length) - 1], limit);
    const reply = (o.reply ?? LINE).slice(0, (limit - thought) * 4);
    const cut = reply.length < (o.reply ?? LINE).length;
    const words = Math.ceil(reply.length / 4);
    if (b.generationConfig) {
      return json(200, {
        candidates: [{ content: { parts: reply ? [{ text: reply }] : [] }, finishReason: cut ? 'MAX_TOKENS' : 'STOP' }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: words, thoughtsTokenCount: thought },
      });
    }
    if (b.input) {
      const usage = { input_tokens: 100, output_tokens: thought + words };
      return new Response([
        ...(reply ? [ev({ type: 'response.output_text.delta', delta: reply })] : []),
        ev(cut
          ? { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage } }
          : { type: 'response.completed', response: { status: 'completed', usage } }),
      ].join(''));
    }
    const usage = { prompt_tokens: 100, completion_tokens: thought + words };
    const finish = cut ? 'length' : 'stop';
    if (!b.stream) return json(200, { choices: [{ message: { content: reply || null }, finish_reason: finish }], usage });
    return new Response([
      ...(thought ? [ev({ choices: [{ delta: { reasoning: 'hidden' } }] })] : []),
      ...(reply.match(/.{1,12}/gs) ?? []).map((c) => ev({ choices: [{ delta: { content: c } }] })),
      ev({ choices: [{ delta: {}, finish_reason: finish }], usage }),
    ].join(''));
  }) as unknown as typeof fetch;
  return { fetchImpl, raw, infos, limits: () => raw.map((r) => { const b = JSON.parse(r); return b.max_completion_tokens ?? b.max_tokens ?? b.max_output_tokens ?? b.generationConfig.maxOutputTokens; }) };
}
type Server = ReturnType<typeof server>;

const compat = (s: Server, kind: ProviderKind, model: string, baseUrl: string) =>
  createOpenAICompatProvider({ kind, apiKey: 'k', baseUrl, model, fetchImpl: s.fetchImpl });
const gemini = (s: Server, model: string) => createGeminiProvider({ apiKey: 'k', model, fetchImpl: s.fetchImpl });
const turn = { maxTokens: 200, messages: [{ role: 'user' as const, content: 'are you still there?' }] };
/** OpenRouter's own info for three models (fetched 2027-01-02). */
const info = (id: string, reasoning: unknown) => ({ id, reasoning });
const FLASH = info('deepseek/deepseek-v4.1-flash', { mandatory: false, default_enabled: true, supported_efforts: ['max', 'high', 'low', 'none'], default_effort: 'high' });
const LUNA = info('openai/gpt-6-luna', { mandatory: false, default_enabled: true, supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'], default_effort: 'medium' });
const MINIMAX = info('minimax/minimax-m2.7', { mandatory: true });
/** Let the model info that loads beside the first turn arrive. */
const loaded = async (s: Server, p: { call: (t: typeof turn) => Promise<unknown> }): Promise<void> => {
  await p.call(turn);
  await new Promise((r) => setTimeout(r, 5));
  s.raw.length = 0;
};

beforeEach(() => {
  resetThinkingRoom();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe('the Backseat report: DeepSeek behind the OpenAI entry (a custom address)', () => {
  it.each(['idle', 'start', 'user'] as const)('a %s look gets its line with one request', async (tick) => {
    // Streamed and not: Backseat streams only on some calls.
    for (const onTextDelta of [undefined, () => {}]) {
      const s = server({ think: [300] });
      const res = await compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY).call({ ...turn, maxTokens: backseatMaxTokens(tick), onTextDelta });
      expect(emptyAnswerClass(res)).toBeNull();
      expect(res.text).toBe(LINE);
      expect(s.limits()).toEqual([backseatMaxTokens(tick) + 4096]);
    }
  });
});

describe('models that get room from the start', () => {
  it('OpenRouter: what its model info calls a thinking model, at low where listed', async () => {
    for (const [m, extra] of [[FLASH, { reasoning: { effort: 'low' } }], [MINIMAX, {}]] as const) {
      const s = server({ think: [30], info: m });
      const p = compat(s, 'openrouter', m.id, OR);
      await loaded(s, p);
      await p.call(turn);
      expect(JSON.parse(s.raw[0])).toEqual({ model: m.id, max_tokens: 4296, messages: [{ role: 'user', content: turn.messages[0].content }], ...extra });
      expect(s.infos).toEqual([`${OR}/model/${m.id}`]);
    }
  });

  it.each(['gemini-4-helium', 'gemini-helium', 'gemini-4-hydrogen'])('Gemini: %s, its thinking left as it is', async (model) => {
    const s = server({ think: [300] });
    expect((await gemini(s, model).call(turn)).text).toBe(LINE);
    expect(JSON.parse(s.raw[0]).generationConfig).toEqual({ maxOutputTokens: 4296 });
  });

  it('but not on a long limit', async () => {
    const s = server({ think: [300] });
    await compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY).call({ ...turn, maxTokens: 4000 });
    expect(s.limits()).toEqual([4000]);
  });

  it('a run-away answer still ends at the caller limit, streamed or not', async () => {
    const s = server({ think: [30], reply: 'word '.repeat(6000) });
    const p = compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY);
    let heard = '';
    for (const res of [await p.call(turn), await p.call({ ...turn, onTextDelta: (d) => void (heard += d) }), await gemini(s, 'gemini-4-helium').call(turn)]) {
      expect(res.text.length).toBeGreaterThan(700);
      expect(res.text.length).toBeLessThanOrEqual(800);
      expect(res.stopReason).toBe('max_tokens');
    }
    expect(heard.length).toBeLessThanOrEqual(800);
  });

  it('a run-away stream is not waited for, and its unfinished tool call is not run', async () => {
    const say = (d: unknown): string => ev({ choices: [{ delta: d }] });
    const parts = [say({ content: 'word '.repeat(300) }), ...Array.from({ length: 50 }, () => say({ tool_calls: [{ index: 0, id: 'c', function: { name: 'launch', arguments: '{' } }] }))];
    vi.useFakeTimers();
    const s = server({ think: [0], refuse: (_b, _n, signal) => inChunks(parts, 1000, signal) });
    const call = compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY).call({ ...turn, onTextDelta: () => {} });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await call).toMatchObject({ toolUses: [], stopReason: 'max_tokens' });
  });

  it('thinking alone does not extend the time limit', async () => {
    vi.useFakeTimers();
    const s = server({ think: [0], refuse: (_b, _n, signal) => inChunks(Array(60).fill(ev({ choices: [{ delta: { reasoning_content: 'hm' } }] })), 1000, signal) });
    const call = compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY).call({ ...turn, timeoutMs: 20_000, onTextDelta: () => {} }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(21_000);
    expect((await call).code).toBe('LLM_TIMEOUT');
  });

  it.each([
    [400, 'max_tokens is too large'],
    [402, 'You requested up to 4296 tokens, but can only afford 900'],
    [413, 'Request too large'],
    [429, 'Rate limit reached on tokens per minute (TPM): Limit 8000'],
  ])('HTTP %i to the larger size: the old request at once, and no room for a while', async (status, message) => {
    const s = server({ think: [30], refuse: (b) => (b.max_tokens > 1000 ? json(status, { error: { message } }) : null) });
    const p = compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY);
    expect((await p.call(turn)).text).toBe(LINE);
    await p.call(turn);
    expect(s.limits()).toEqual([4296, 200, 200]);
  });

  it('any other refusal is reported as it was, without a repeat', async () => {
    for (const status of [401, 429, 500]) {
      const s = server({ think: [30], refuse: () => json(status, { error: { message: 'no' } }) });
      await expect(compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY).call(turn)).rejects.toThrow(`openai API ${status}: `);
      expect(s.raw).toHaveLength(1);
    }
  });
});

// These pass on the code before T815 too: that is the point.
describe('every other model: the request is byte for byte what it was', () => {
  const chat = (model: string, more: Body): string => JSON.stringify({ model, ...more, messages: [{ role: 'user', content: 'are you still there?' }] });
  it.each<[ProviderKind, string, string, unknown, string]>([
    ['openrouter', 'openai/gpt-6-luna', OR, LUNA, chat('openai/gpt-6-luna', { max_tokens: 200 })],
    ['openrouter', 'anthropic/claude-haiku-4.5', OR, info('anthropic/claude-haiku-4.5', { mandatory: false, default_enabled: false }), chat('anthropic/claude-haiku-4.5', { max_tokens: 200 })],
    ['openrouter', 'anthropic/claude-sonnet-5.6', OR, info('anthropic/claude-sonnet-5.6', { default_enabled: true, supported_efforts: ['low'], default_effort: 'medium' }), chat('anthropic/claude-sonnet-5.6', { max_tokens: 200 })],
    ['openrouter', 'x-ai/grok-4.7', OR, info('x-ai/grok-4.7', { mandatory: true, supported_efforts: ['low'], default_effort: 'high' }), chat('x-ai/grok-4.7', { max_tokens: 200 })],
    ['openrouter', 'google/gemini-3.5-flash-lite', OR, info('google/gemini-3.5-flash-lite', { default_enabled: true, default_effort: 'minimal' }), chat('google/gemini-3.5-flash-lite', { max_tokens: 200 })],
    ['openrouter', 'minimax/minimax-m3', OR, info('minimax/minimax-m3', { mandatory: false }), chat('minimax/minimax-m3', { max_tokens: 200 })],
    ['openrouter', 'openrouter/auto', OR, info('openrouter/auto', undefined), chat('openrouter/auto', { max_tokens: 200 })],
    ['openai', 'gpt-4.1', 'https://api.openai.com/v1', null, chat('gpt-4.1', { max_tokens: 200 })],
    ['openai', 'gpt-5-mini', 'https://api.openai.com/v1', null, chat('gpt-5-mini', { max_completion_tokens: 1224, reasoning_effort: 'minimal' })],
    ['openai', 'deepseek-chat', GATEWAY, null, chat('deepseek-chat', { max_tokens: 200 })],
    ['grok', 'grok-4', 'https://api.x.ai/v1', null, chat('grok-4', { max_tokens: 200 })],
    ['groq', 'openai/gpt-oss-120b', 'https://api.groq.com/openai/v1', null, chat('openai/gpt-oss-120b', { max_tokens: 2248, reasoning_effort: 'low' })],
    ['qwen', 'qwen-plus', GATEWAY, null, chat('qwen-plus', { max_tokens: 200 })],
    ['deepseek', 'deepseek-v4-flash', 'https://api.deepseek.com', null, JSON.stringify({ ...JSON.parse(chat('deepseek-v4-flash', { max_tokens: 200 })), thinking: { type: 'disabled' } })],
  ])('%s %s', async (kind, model, baseUrl, modelInfo, body) => {
    const s = server({ think: [30], info: modelInfo ?? undefined });
    const p = compat(s, kind, model, baseUrl);
    await p.call(turn);
    await new Promise((r) => setTimeout(r, 5));
    await p.call(turn);
    expect(s.raw).toEqual([body, body]);
  });

  it('gpt-6-luna on OpenAI itself, and the Gemini default', async () => {
    const s = server({ think: [30] });
    await compat(s, 'openai', 'gpt-6-luna', 'https://api.openai.com/v1').call(turn);
    await gemini(s, 'gemini-3.5-flash-lite').call(turn);
    expect(JSON.parse(s.raw[0])).toMatchObject({ max_output_tokens: 1224, reasoning: { effort: 'none' } });
    expect(JSON.parse(s.raw[1])).toEqual({ contents: [{ role: 'user', parts: [{ text: 'are you still there?' }] }], generationConfig: { maxOutputTokens: 200 } });
    expect(s.raw).toHaveLength(2);
  });
});

describe('the second try', () => {
  const qwen = (s: Server) => compat(s, 'qwen', 'qwen-plus', GATEWAY);

  it.each<[string, (s: Server) => ReturnType<typeof compat>, number[]]>([
    ['a model that says nothing about thinking', qwen, [200, 4296]],
    ['gpt-6-luna over OpenRouter', (s) => compat(s, 'openrouter', 'openai/gpt-6-luna', OR), [200, 4296]],
    ['gpt-6-luna on OpenAI itself', (s) => compat(s, 'openai', 'gpt-6-luna', 'https://api.openai.com/v1'), [1224, 5320]],
    ['gpt-5-mini', (s) => compat(s, 'openai', 'gpt-5-mini', 'https://api.openai.com/v1'), [1224, 5320]],
    ['the Gemini default', (s) => gemini(s, 'gemini-3.5-flash-lite'), [200, 4296]],
    ['a model that had room already', (s) => compat(s, 'openai', 'deepseek-v4.1-flash', GATEWAY), [4296, 8392]],
  ])('%s: one line, both tries counted, only the limit changed', async (_n, make, limits) => {
    const s = server({ think: [99_999, 250], info: LUNA });
    let heard = '';
    const res = await make(s).call({ ...turn, onTextDelta: (d) => void (heard += d) });
    expect([res.text, heard]).toEqual([LINE, LINE]);
    expect(s.limits()).toEqual(limits);
    expect(s.raw[1].replace(String(limits[1]), String(limits[0]))).toBe(s.raw[0]);
    expect(res.usage).toMatchObject({ input_tokens: 200, output_tokens: limits[0] + 250 + 6 });
    expect(res.secondTry).toBeUndefined();
  });

  it('is the last one: still empty stays the empty answer every surface knows', async () => {
    const s = server({ think: [99_999] });
    const res = await qwen(s).call(turn);
    expect(s.raw).toHaveLength(2);
    expect(emptyAnswerClass(res)).toBe('empty_at_limit');
    expect(res).toMatchObject({ content: [], toolUses: [], secondTry: 'empty', usage: { output_tokens: 200 + 4296 } });
  });

  it.each([400, 401, 402, 429, 503])('HTTP %i to it: the first answer and its cost stand', async (status) => {
    const s = server({ think: [99_999], refuse: (_b, n) => (n === 2 ? json(status, { error: { message: 'no' } }) : null) });
    expect(await qwen(s).call(turn)).toMatchObject({ secondTry: 'failed', stopReason: 'max_tokens', usage: { output_tokens: 200 } });
    expect(s.raw).toHaveLength(2);
  });

  it('not after words, a tool call, a chosen silence or the key test', async () => {
    const reply = (message: unknown, finish: string) => server({ think: [0], refuse: () => json(200, { choices: [{ message, finish_reason: finish }] }) });
    const call = { id: 'c', type: 'function', function: { name: 'launch', arguments: '{}' } };
    for (const [s, p] of [
      [reply({ content: 'so what I' }, 'length'), turn],
      [reply({ content: null, tool_calls: [call] }, 'length'), turn],
      [reply({ content: '' }, 'stop'), turn],
      [reply({ content: '' }, 'length'), testCallParams('qwen')],
    ] as const) {
      await qwen(s).call(p);
      expect(s.raw).toHaveLength(1);
    }
  });

  it('not once the player went on, and a cancel during it is a cancel', async () => {
    for (const at of [1, 2]) {
      const ctrl = new AbortController();
      const s = server({ think: [99_999], refuse: (_b, n) => { if (n === at) ctrl.abort(); return null; } });
      await expect(qwen(s).call({ ...turn, signal: ctrl.signal })).rejects.toThrow(/abort/);
      expect(s.raw).toHaveLength(at);
    }
  });

  it('gets what is left of the time limit, or is not sent', async () => {
    vi.useFakeTimers();
    const slow = (ms: number, n2: number) => server({ think: [99_999], refuse: async (_b, n) => { await new Promise((r) => setTimeout(r, n === 2 ? n2 : ms)); return null; } });
    const late = slow(18_000, 0);
    const a = qwen(late).call({ ...turn, timeoutMs: 20_000 });
    await vi.advanceTimersByTimeAsync(18_000);
    expect((await a).stopReason).toBe('max_tokens');
    expect(late.raw).toHaveLength(1);

    const s = server({ think: [99_999] });
    const orig = s.fetchImpl;
    s.fetchImpl = ((u: string, i: RequestInit) => (s.raw.length === 1
      ? new Promise((_, rej) => i.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
      : new Promise((r) => setTimeout(r, 8_000)).then(() => orig(u as never, i)))) as never;
    const b = qwen(s).call({ ...turn, timeoutMs: 20_000 });
    let done = false;
    void b.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(19_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await b).toMatchObject({ secondTry: 'failed' });
  });

  it('a second try that breaks off while she speaks is a broken answer, not silence', async () => {
    const s = server({ think: [99_999], refuse: (_b, n) => (n === 2 ? new Response(new ReadableStream({
      pull(c) {
        if (!(this as { sent?: boolean }).sent) { (this as { sent?: boolean }).sent = true; c.enqueue(new TextEncoder().encode(ev({ choices: [{ delta: { content: 'so I was' } }] }))); } else c.error(new Error('terminated'));
      },
    })) : null) });
    let heard = '';
    await expect(qwen(s).call({ ...turn, onTextDelta: (d) => void (heard += d) })).rejects.toThrow('terminated');
    expect(heard).toBe('so I was');
    expect(s.raw).toHaveLength(2);
  });
});

describe('surface_error model_id on OpenRouter', () => {
  const id = (model: string) => surfaceModelProps('local', true, { provider: 'openrouter', provider_config: { openrouter: { model } } }, { openrouter: 'anthropic/claude-haiku-4.5' }).model_id;
  it('is the id once the public catalogue knows it, never one it does not', async () => {
    expect(id(FLASH.id)).toBe('custom');
    for (const model of [FLASH.id, 'jane-doe/my-secret-model', `${FLASH.id}@preset/jane`]) {
      const s = server({ think: [30], info: FLASH });
      await loaded(s, compat(s, 'openrouter', model, OR));
    }
    expect(id(FLASH.id)).toBe(FLASH.id);
    expect(id('jane-doe/my-secret-model')).toBe('custom');
    expect(id(`${FLASH.id}@preset/jane`)).toBe('custom');
  });
});
