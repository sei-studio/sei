/**
 * 261226 (T815, review round 2): what the added thinking room must not cost.
 * Each case is a model or server that worked before the room existed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lazyAnalytics', () => ({ loadAnalytics: async () => ({ capture: () => {} }) }));

import { createOpenAICompatProvider } from './openaiCompat';
import { createGeminiProvider } from './gemini';
import { createOllamaProvider } from './ollama';
import { normalizeOpenAIUsage } from './messageMappers';
import { createLlmProvider } from '../../bot/brain/llm/index.js';
import { resetThinkingState, thinkingKey } from '../../bot/brain/llm/thinkingBudget.js';
import type { ProviderKind } from '../../shared/llmCatalog';

type Body = Record<string, any>;
const json = (status: number, payload: unknown): Response => new Response(JSON.stringify(payload), { status });
const turn = { maxTokens: 200, messages: [{ role: 'user' as const, content: 'hey' }] };
const answer = (content: string, finish: string, reasoning = 0, extra: Body = {}): Response =>
  json(200, {
    choices: [{ message: { content, ...(reasoning ? { reasoning: 'x' } : {}), ...extra }, finish_reason: finish }],
    usage: { prompt_tokens: 3000, completion_tokens: (content ? 50 : 0) + reasoning, completion_tokens_details: { reasoning_tokens: reasoning } },
  });

/** Chat requests go to `chat`, model-info requests to `info`. */
function fetcher(chat: (b: Body, n: number) => Response | Promise<Response>, info: () => Response = () => json(404, {})) {
  const sent: Body[] = [];
  let infos = 0;
  const f = (async (_u: string, init: { method: string; body?: string }) => {
    if (init.method === 'GET') {
      infos += 1;
      return info();
    }
    const b = JSON.parse(init.body!) as Body;
    sent.push(b);
    return chat(b, sent.length);
  }) as unknown as typeof fetch;
  return { f, sent, infos: () => infos };
}
const compat = (f: typeof fetch, kind: ProviderKind = 'groq', model = 'openai/gpt-oss-120b', baseUrl = 'https://x.test/v1', apiKey = 'k') =>
  createOpenAICompatProvider({ kind, apiKey, baseUrl, model, fetchImpl: f });
const mustThink = (): Response =>
  json(200, { data: { reasoning: { mandatory: true, supported_efforts: ['low', 'high'], default_effort: 'high' } } });
const OR = 'https://openrouter.ai/api/v1';

/** An SSE body from [delay ms, event] pairs that honours the abort signal. */
function stream(events: Array<[number, unknown]>, signal: AbortSignal): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(c) {
        signal.addEventListener('abort', () => { try { c.error(Object.assign(new Error('aborted'), { name: 'AbortError' })); } catch { /* closed */ } });
        for (const [ms, e] of events) {
          if (ms) await new Promise((r) => setTimeout(r, ms));
          if (signal.aborted) return;
          c.enqueue(enc.encode(typeof e === 'string' ? `${e}\n\n` : `data: ${JSON.stringify(e)}\n\n`));
        }
        try { c.close(); } catch { /* aborted */ }
      },
    }),
    { status: 200 },
  );
}
const streaming = (events: Array<[number, unknown]>): typeof fetch =>
  (async (_u: string, init: { method: string; signal: AbortSignal }) =>
    init.method === 'GET' ? json(404, {}) : stream(events, init.signal)) as unknown as typeof fetch;
const text = (s: string): unknown => ({ choices: [{ delta: { content: s } }] });

beforeEach(() => {
  resetThinkingState();
  vi.useRealTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('1. servers that count the requested limit', () => {
  it('a model that thinks and still answers keeps the plain limit', async () => {
    const s = fetcher(() => answer('hi', 'stop', 60));
    for (let i = 0; i < 3; i++) await compat(s.f).call(turn);
    expect(s.sent.map((b) => b.max_tokens)).toEqual([200, 200, 200]);
  });

  it('the 1-token connection test in Settings teaches nothing', async () => {
    const s = fetcher((b) => (b.max_tokens === 1 ? answer('', 'length', 1) : answer('hi', 'stop', 60)));
    await compat(s.f).call({ ...turn, maxTokens: 1, retryEmpty: false });
    await compat(s.f).call(turn);
    expect(s.sent.map((b) => b.max_tokens)).toEqual([1, 200]);
  });

  it.each([
    [413, 'Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9200, please reduce your message size'],
    [429, 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 4000, Requested 4500. Try again in 3s.'],
  ])('HTTP %i because of the room: sent again without it, and remembered', async (status, message) => {
    const s = fetcher(
      (b) => (b.max_tokens > 2000 ? json(status, { error: { message } }) : answer('hi', 'stop', 60)),
      mustThink,
    );
    const p = compat(s.f, 'openrouter', 'x/thinker', OR);
    expect((await p.call(turn)).text).toBe('hi');
    expect((await p.call(turn)).text).toBe('hi');
    expect(s.sent.map((b) => b.max_tokens)).toEqual([4296, 200, 200]);
    expect(s.sent[2].reasoning).toEqual({ effort: 'low' });
  });

  it('a 429 about requests is passed on as it is', async () => {
    const s = fetcher(() => json(429, { error: { message: 'Rate limit reached on requests per minute (RPM). Need more tokens? Upgrade today.' } }), mustThink);
    await expect(compat(s.f, 'openrouter', 'x/thinker', OR).call(turn)).rejects.toThrow('429');
    expect(s.sent).toHaveLength(1);
  });
});

describe('2. a stream past the visible budget', () => {
  const tool = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'remember', arguments: '{"a":1}' } }] } }] };
  const end = { choices: [{ delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 3000, completion_tokens: 700 } };

  it('keeps the tool call and the usage that come after the text', async () => {
    const heard: string[] = [];
    const f = streaming([...Array.from({ length: 30 }, () => [0, text('word word word word word word ')] as [number, unknown]), [5, tool], [0, end]]);
    const r = await compat(f, 'openai', 'gpt-5-mini').call({ ...turn, onTextDelta: (d) => void heard.push(d) });
    expect(r.toolUses).toMatchObject([{ name: 'remember', input: { a: 1 } }]);
    expect(r.usage).toMatchObject({ input_tokens: 3000, output_tokens: 700 });
    expect(heard.join('').length).toBeLessThanOrEqual(800);
    expect(heard.join('').trim()).toBe(r.text);
  });

  // The chunk shapes are from a real gpt-6-luna reply through OpenRouter
  // (261227): text, then the call's arguments in pieces, finish `tool_calls`
  // twice, usage in the last chunk. Only the text is made longer.
  it('long text and then a tool call in one reply: all of the text, the whole call, one request', async () => {
    const line = 'and then we put the third tower next to the gate, because you said two looked lonely. ';
    const story = line.repeat(20).trim();
    const chunk = (delta: Body, finish: string | null = null, extra: Body = {}): Body =>
      ({ object: 'chat.completion.chunk', provider: 'OpenAI', choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: finish }], ...extra });
    const args = (piece: string, head: Body = {}): Body => chunk({ content: null, tool_calls: [{ index: 0, ...head, function: { ...(head.id ? { name: 'remember' } : {}), arguments: piece } }] });
    const usage = { prompt_tokens: 5161, completion_tokens: 520, total_tokens: 5681, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } };
    const events = [
      ': OPENROUTER PROCESSING',
      ...story.match(/\S+\s*/g)!.map((w) => chunk({ content: w })),
      args('', { id: 'call_1', type: 'function' }),
      ...['', '{"', 'text', '":"', 'Robin is afraid', ' of lava caves', '."', '}'].map((x) => args(x)),
      chunk({ content: '', reasoning: null }, 'tool_calls'),
      chunk({ content: '' }, 'tool_calls', { usage }),
      'data: [DONE]',
    ].map((e) => [0, e] as [number, unknown]);
    const limits: unknown[] = [];
    const f = (async (_u: string, init: { method: string; body?: string; signal: AbortSignal }) => {
      if (init.method === 'GET') return mustThink();
      limits.push((JSON.parse(init.body!) as Body).max_tokens);
      return stream(events, init.signal);
    }) as unknown as typeof fetch;
    const heard: string[] = [];
    const r = await compat(f, 'openrouter', 'x/t', OR).call({ ...turn, onTextDelta: (d) => void heard.push(d) });
    expect(story.length).toBeGreaterThan(1600);
    expect(limits).toEqual([4296]);
    expect(r.text).toBe(story);
    expect(heard.join('')).toBe(story);
    expect(r.toolUses).toMatchObject([{ id: 'call_1', name: 'remember', input: { text: 'Robin is afraid of lava caves.' } }]);
    expect(r.usage).toMatchObject({ input_tokens: 5161, output_tokens: 520 });

    // The game bot reads the same reply in one piece.
    const cfg = { anthropic: { timeout_ms: 5000 }, llm: { provider: 'openrouter', providers: { openrouter: { api_key: 'k', model: 'x/t' } } } };
    const whole = fetcher(() => answer(story, 'tool_calls', 0, { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'remember', arguments: '{"text":"Robin is afraid of lava caves."}' } }] }), mustThink);
    const b = await createLlmProvider(cfg as never, { fetchImpl: whole.f } as never).call({ systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'hey' }], maxTokens: 200 });
    expect(whole.sent).toHaveLength(1);
    expect(b.text).toBe(story);
    expect(b.toolUses).toMatchObject([{ name: 'remember', input: { text: 'Robin is afraid of lava caves.' } }]);
  });

  it('does not read on for long', async () => {
    vi.useFakeTimers();
    const f = streaming([[0, text('word '.repeat(200))], ...Array.from({ length: 100 }, () => [1000, text('more ')] as [number, unknown])]);
    const done = compat(f, 'openai', 'gpt-5-mini').call({ ...turn, onTextDelta: () => {} });
    let r: Awaited<typeof done> | null = null;
    void done.then((x) => { r = x; });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(r).not.toBeNull();
    expect(r!.stopReason).toBe('max_tokens');
    expect(r!.text.length).toBeLessThanOrEqual(800);
  });
});

describe('3. where the visible text is cut', () => {
  const zh = '我会一直在这里陪着你，'.repeat(100);
  const cfg = (kind: string, model: string) => ({ anthropic: { timeout_ms: 5000 }, llm: { provider: kind, providers: { [kind]: { api_key: 'k', model } } } });
  const botReq = { systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'hey' }], maxTokens: 200 };

  it('Chinese stays near 200 tokens, streamed or not, in the app and the bot', async () => {
    const s = fetcher(() => answer(zh, 'length', 60), mustThink);
    expect((await compat(s.f, 'openrouter', 'x/t', OR).call(turn)).text).toHaveLength(200);
    expect((await createLlmProvider(cfg('openrouter', 'x/t'), { fetchImpl: s.f }).call(botReq)).text).toHaveLength(200);
    const heard: string[] = [];
    const f = streaming([[0, text(zh.slice(0, 150))], [0, text(zh.slice(150))], [0, { choices: [{ delta: {}, finish_reason: 'length' }] }]]);
    const r = await compat(f, 'openai', 'gpt-5-mini').call({ ...turn, onTextDelta: (d) => void heard.push(d) });
    expect(r.text).toHaveLength(200);
    expect(heard.join('')).toBe(r.text);
  });

  it('Gemini and Ollama, app and bot', async () => {
    const g = fetcher(
      () => json(200, { candidates: [{ content: { parts: [{ text: zh }] }, finishReason: 'MAX_TOKENS' }] }),
      () => json(200, { thinking: true }),
    );
    expect((await createGeminiProvider({ apiKey: 'k', model: 'gemini-3.8-flash', fetchImpl: g.f }).call(turn)).text).toHaveLength(200);
    expect((await createLlmProvider(cfg('gemini', 'gemini-3.8-flash'), { fetchImpl: g.f }).call(botReq)).text).toHaveLength(200);
    const o = (async (url: string, init?: { body?: string }) => {
      if (!url.endsWith('/api/chat')) return json(200, {});
      const roomy = JSON.parse(init!.body!).options.num_predict > 1000;
      return json(200, { message: { content: roomy ? zh : '', thinking: 'hm' }, done: true, done_reason: 'length' });
    }) as unknown as typeof fetch;
    expect((await createOllamaProvider({ model: 'm', fetchImpl: o }).call(turn)).text).toHaveLength(200);
    expect((await createLlmProvider(cfg('ollama', 'm2'), { fetchImpl: o }).call(botReq)).text).toHaveLength(200);
  });

  it('never splits an emoji', async () => {
    const s = fetcher(() => answer('a' + '😀'.repeat(300), 'length', 60), mustThink);
    const r = await compat(s.f, 'openrouter', 'x/t', OR).call(turn);
    expect(r.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(r.text.length).toBeGreaterThan(150);
  });

  it('an answer that finished on its own is never cut', async () => {
    const doc = JSON.stringify({ lines: Array.from({ length: 60 }, (_, i) => `line number ${i}`) });
    expect(doc.length).toBeGreaterThan(900);
    const s = fetcher(() => answer(doc, 'stop', 60), mustThink);
    expect((await compat(s.f, 'openrouter', 'x/t', OR).call(turn)).text).toBe(doc);
    const heard: string[] = [];
    const f = streaming([[0, text(doc.slice(0, 700))], [0, text(doc.slice(700))], [0, { choices: [{ delta: {}, finish_reason: 'stop' }] }]]);
    const r = await compat(f, 'openai', 'gpt-5-mini').call({ ...turn, onTextDelta: (d) => void heard.push(d) });
    expect(r.text).toBe(doc);
    expect(heard.join('')).toBe(doc);
  });
});

describe('4. Gemini refusals without a reason', () => {
  const vague = { error: { code: 400, message: 'Request contains an invalid argument.', status: 'INVALID_ARGUMENT' } };
  it('falls back, in the app and the bot', async () => {
    const mk = () => fetcher(
      (b) => (b.generationConfig.thinkingConfig ? json(400, vague) : json(200, { candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }] })),
      () => json(200, { thinking: true }),
    );
    expect((await createGeminiProvider({ apiKey: 'k', model: 'gemini-3.8-flash', fetchImpl: mk().f }).call(turn)).text).toBe('hi');
    resetThinkingState();
    const p = createLlmProvider({ anthropic: {}, llm: { provider: 'gemini', providers: { gemini: { api_key: 'k', model: 'gemini-3.8-flash' } } } }, { fetchImpl: mk().f });
    expect((await p.call({ systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'x' }], maxTokens: 200 })).text).toBe('hi');
  });

  it.each(['API key not valid. Please pass a valid API key.', 'API key expired. Please renew the API key.', 'User location is not supported for the API use.'])(
    'final: %s',
    async (message) => {
      const s = fetcher(() => json(400, { error: { code: 400, message } }), () => json(200, { thinking: true }));
      await expect(createGeminiProvider({ apiKey: 'k', model: 'gemini-3.8-flash', fetchImpl: s.f }).call(turn)).rejects.toThrow('400');
      expect(s.sent).toHaveLength(1);
    },
  );
});

describe('5 and 6. the second try', () => {
  it.each([413, 429, 500, 503])('HTTP %i there keeps the first answer and its usage', async (status) => {
    const s = fetcher((_b, n) => (n === 1 ? answer('', 'length', 200) : json(status, { error: { message: 'busy' } })));
    const r = await compat(s.f).call(turn);
    expect(r.text).toBe('');
    expect(r.usage).toMatchObject({ input_tokens: 3000, output_tokens: 200 });
    expect(s.sent).toHaveLength(2);
  });

  it('is not made when no larger limit is left', async () => {
    const full = fetcher(() => answer('', 'length', 200), () =>
      json(200, { data: { top_provider: { max_completion_tokens: 200 }, reasoning: { mandatory: true, supported_efforts: ['low'] } } }));
    await compat(full.f, 'openrouter', 'x/small', OR).call(turn);
    expect(full.sent).toHaveLength(1);
    // The larger limit was refused on an earlier turn.
    const s = fetcher((b) => (b.max_tokens > 1000 ? json(400, { error: { message: 'max_tokens too large' } }) : answer('', 'length', 200)));
    await compat(s.f).call(turn);
    const before = s.sent.length;
    await compat(s.f).call(turn);
    await compat(s.f).call(turn);
    expect(s.sent.length - before).toBeLessThanOrEqual(3);
    expect(s.sent.at(-1)!.max_tokens).toBe(200);
  });
});

describe('7 to 10', () => {
  it('7. model info without thinking details is remembered, not asked for again', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const s = fetcher(() => answer('hi', 'stop'), () => json(200, { id: 'grok-4' }));
    const p = compat(s.f, 'grok', 'grok-4', 'https://api.x.ai/v1');
    await p.call(turn);
    now += 10 * 60_000;
    await p.call(turn);
    expect(s.infos()).toBe(1);
  });

  it('8. a refusal that came from something else does not switch the setting off for good', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const s = fetcher((_b, n) => (n === 1 ? json(400, { error: { message: 'Provider returned error' } }) : answer('hi', 'stop')), mustThink);
    const p = compat(s.f, 'openrouter', 'x/t', OR);
    await p.call(turn);
    now += 60 * 60_000;
    await p.call(turn);
    expect(s.sent.at(-1)!.reasoning).toEqual({ effort: 'low' });
  });

  it('9. hidden thinking has a total time limit; a slow answer does not', async () => {
    vi.useFakeTimers();
    const think: [number, unknown] = [1000, { choices: [{ delta: { reasoning: 'hm' } }] }];
    let err: unknown = null;
    void compat(streaming(Array.from({ length: 200 }, () => think))).call({ ...turn, timeoutMs: 30_000, onTextDelta: () => {} }).catch((e) => { err = e; });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(String(err)).toContain('LLM_TIMEOUT');
    let card: { text: string } | null = null;
    void compat(streaming([...Array.from({ length: 50 }, () => think), [0, text('a card')]]))
      .call({ ...turn, timeoutMs: 30_000, longThinking: true, onTextDelta: () => {} }).then((r) => { card = r; });
    await vi.advanceTimersByTimeAsync(55_000);
    expect(card!.text).toBe('a card');
    let ok: { text: string } | null = null;
    void compat(streaming([think, ...Array.from({ length: 50 }, () => [1000, text('a ')] as [number, unknown])]))
      .call({ ...turn, timeoutMs: 30_000, onTextDelta: () => {} }).then((r) => { ok = r; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ok!.text).toHaveLength(99);
  });

  it("10. xAI's reasoning tokens beside completion_tokens are counted as output", () => {
    const xai = { prompt_tokens: 32, completion_tokens: 9, total_tokens: 151, completion_tokens_details: { reasoning_tokens: 110 } };
    expect(normalizeOpenAIUsage(xai).output_tokens).toBe(119);
    const openai = { prompt_tokens: 32, completion_tokens: 119, total_tokens: 151, completion_tokens_details: { reasoning_tokens: 110 } };
    expect(normalizeOpenAIUsage(openai).output_tokens).toBe(119);
  });
});

describe('second review', () => {
  const hour = 60 * 60_000;
  const clock = (): { now: number } => {
    const c = { now: Date.now() };
    vi.spyOn(Date, 'now').mockImplementation(() => c.now);
    return c;
  };
  const settle = <T,>(p: Promise<T>): { v?: T; err?: unknown } => {
    const r: { v?: T; err?: unknown } = {};
    p.then((v) => { r.v = v; }, (e) => { r.err = e; });
    return r;
  };

  it.each(['deepseek', 'openrouter'] as const)('N1. %s: keep-alives of a queued request extend the timer', async (kind) => {
    vi.useFakeTimers();
    const f = streaming([...Array.from({ length: 80 }, () => [1000, ': keep-alive'] as [number, unknown]), [0, text('hello')]]);
    const r = settle(compat(f, kind, 'm').call({ ...turn, timeoutMs: 30_000, onTextDelta: () => {} }));
    await vi.advanceTimersByTimeAsync(85_000);
    expect(r.err).toBeUndefined();
    expect(r.v?.text).toBe('hello');
  });

  describe('N2. a second try that never answers', () => {
    const hang = (signal: AbortSignal): Promise<Response> =>
      new Promise((_, no) => signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const slow = (): { f: typeof fetch; n: () => number } => {
      let n = 0;
      const f = (async (_u: string, i: { method: string; signal: AbortSignal }) => {
        if (i.method === 'GET') return json(404, {});
        n += 1;
        return n === 1 ? answer('', 'length', 200) : hang(i.signal);
      }) as unknown as typeof fetch;
      return { f, n: () => n };
    };
    const bot = (f: typeof fetch) =>
      createLlmProvider({ anthropic: { timeout_ms: 5000 }, llm: { provider: 'groq', providers: { groq: { api_key: 'k', model: 'm' } } } }, { fetchImpl: f });
    const botReq = { systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'x' }], maxTokens: 200 };

    it('keeps the first answer and its usage, in the app and the bot', async () => {
      vi.useFakeTimers();
      const app = settle(compat(slow().f).call(turn));
      const game = settle(bot(slow().f).call(botReq));
      await vi.advanceTimersByTimeAsync(35_000);
      expect(app.err).toBeUndefined();
      expect(app.v).toMatchObject({ text: '', stopReason: 'max_tokens', usage: { input_tokens: 3000, output_tokens: 200 } });
      expect(game.err).toBeUndefined();
      expect(game.v).toMatchObject({ text: '', usage: { prompt_tokens: 3000 } });
    });

    it('a cancel during it stops at once', async () => {
      vi.useFakeTimers();
      for (const run of [(f: typeof fetch, signal: AbortSignal) => compat(f).call({ ...turn, signal }), (f: typeof fetch, signal: AbortSignal) => bot(f).call({ ...botReq, signal })]) {
        const s = slow();
        const ctl = new AbortController();
        const r = settle(run(s.f, ctl.signal) as Promise<unknown>);
        await vi.advanceTimersByTimeAsync(100);
        expect(s.n()).toBe(2);
        ctl.abort();
        await vi.advanceTimersByTimeAsync(1);
        expect((r.err as Error).name).toBe('AbortError');
      }
    });
  });

  const tpm = { error: { message: 'Rate limit reached on tokens per minute (TPM): Limit 8000' } };

  it('N3. a refused size is remembered even when the smaller request is refused too', async () => {
    let busy = true;
    const s = fetcher((b) => (busy || b.max_tokens > 1000 ? json(429, tpm) : answer('hi', 'stop', 60)), mustThink);
    const p = compat(s.f, 'openrouter', 'x/t', OR);
    await expect(p.call(turn)).rejects.toThrow('429');
    busy = false;
    expect((await p.call(turn)).text).toBe('hi');
    expect(s.sent.map((b) => b.max_tokens)).toEqual([4296, 200, 200]);
  });

  it('N4. a tool call that is still incomplete at the 8 s cut is dropped, a whole one and the usage stay', async () => {
    vi.useFakeTimers();
    const call = (index: number, name: string, args: string): unknown => ({ choices: [{ delta: { tool_calls: [{ index, id: `c${index}`, function: { name, arguments: args } }] } }] });
    const f = streaming([
      [0, text('word '.repeat(200))],
      [0, { ...(call(0, 'remember', '{"a":1}') as object), usage: { prompt_tokens: 3000, completion_tokens: 400 } }],
      [7000, call(1, 'remember', '{"text":"she li')],
      [500, call(2, 'play', '')],
      [2000, call(1, 'remember', 'kes tea"}')],
    ]);
    const r = settle(compat(f, 'openai', 'gpt-5-mini').call({ ...turn, onTextDelta: () => {} }));
    await vi.advanceTimersByTimeAsync(12_000);
    expect(r.v?.toolUses).toMatchObject([{ name: 'remember', input: { a: 1 } }]);
    expect(r.v?.toolUses).toHaveLength(1);
    expect(r.v?.usage).toMatchObject({ input_tokens: 3000, output_tokens: 400 });
  });

  it('N5. Cyrillic counts half a token a letter; Japanese and Korean stay at one', async () => {
    const cut = async (reply: string): Promise<number> => {
      const s = fetcher(() => answer(reply, 'length', 60), mustThink);
      return (await compat(s.f, 'openrouter', 'x/t', OR).call(turn)).text.length;
    };
    expect(await cut('привет'.repeat(200))).toBe(400);
    expect(await cut('こんにちは'.repeat(200))).toBe(200);
    expect(await cut('안녕하세요'.repeat(200))).toBe(200);
  });

  it('N5. a long card is not cut at 8 s', async () => {
    vi.useFakeTimers();
    const f = streaming([...Array.from({ length: 24 }, () => [1000, text('一二三四五六七八九十'.repeat(5))] as [number, unknown]), [0, { choices: [{ delta: {}, finish_reason: 'stop' }] }]]);
    const r = settle(compat(f, 'openai', 'gpt-5-mini').call({ ...turn, longThinking: true, onTextDelta: () => {} }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(r.v?.text).toHaveLength(1200);
  });

  it('N6. a refused setting is asked for again later', async () => {
    const c = clock();
    const info = (): Response => json(200, { data: { reasoning: { default_enabled: true, supported_efforts: ['none', 'low'] } } });
    const s = fetcher((b, n) => (n === 1 ? json(400, { error: { message: 'Provider returned error' } }) : b.reasoning || b.max_tokens > 1000 ? answer('hi', 'stop') : answer('', 'length', 200)), info);
    const p = compat(s.f, 'openrouter', 'x/t', OR);
    await p.call(turn);
    await p.call(turn);
    c.now += hour;
    await p.call(turn);
    expect(s.sent.map((b) => b.reasoning?.effort)).toEqual(['low', undefined, undefined, 'low']);
    expect(s.sent.every((b) => b.max_tokens === 4296)).toBe(true);
  });

  it('N7. a new key starts fresh, and no key is kept or logged', async () => {
    const s = fetcher((b) => (b.max_tokens > 1000 ? json(413, tpm) : answer('hi', 'stop', 60)), mustThink);
    await compat(s.f, 'openrouter', 'x/t', OR, 'sk-first').call(turn);
    await compat(s.f, 'openrouter', 'x/t', OR, 'sk-first').call(turn);
    await compat(s.f, 'openrouter', 'x/t', OR, 'sk-second').call(turn);
    expect(s.sent.map((b) => b.max_tokens)).toEqual([4296, 200, 200, 4296, 200]);
    expect(thinkingKey('groq', 'u', 'm', 'sk-first')).not.toContain('sk-first');
    expect(JSON.stringify([vi.mocked(console.warn).mock.calls, vi.mocked(console.log).mock.calls])).not.toContain('sk-');
  });

  it('N7. a top-up works at once: a balance refusal is not remembered', async () => {
    let poor = true;
    const s = fetcher((b) => (poor && b.max_tokens > 1000 ? json(402, { error: { message: 'requires more credits, or fewer max_tokens. You can only afford 700.' } }) : answer('hi', 'stop', 60)), mustThink);
    const p = compat(s.f, 'openrouter', 'x/t', OR);
    await p.call(turn);
    poor = false;
    await p.call(turn);
    expect(s.sent.map((b) => b.max_tokens)).toEqual([4296, 200, 4296]);
  });

  it('R1. a balance that only pays for normal requests keeps the first answer; an empty one shows on the next turn', async () => {
    const afford = (n: number): Response => json(402, { error: { code: 402, message: `This request requires more credits, or fewer max_tokens. You can only afford ${n}.` } });
    const cfg = { anthropic: { timeout_ms: 5000 }, llm: { provider: 'openrouter', providers: { openrouter: { api_key: 'k', model: 'x/t' } } } };
    const req = { systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'x' }], maxTokens: 1024 };
    for (const mk of [
      (f: typeof fetch) => () => createLlmProvider(cfg, { fetchImpl: f }).call(req),
      (f: typeof fetch) => () => compat(f, 'openrouter', 'x/t', OR).call({ ...turn, maxTokens: 1024 }),
    ]) {
      resetThinkingState();
      let left = 1500;
      const s = fetcher((b) => (b.max_tokens > left ? afford(left) : answer('', 'length', 1024)), mustThink);
      const go = mk(s.f);
      expect(await go()).toMatchObject({ text: '' });
      expect(s.sent.map((b) => b.max_tokens)).toEqual([5120, 1024, 5120]);
      left = 0;
      await expect(go()).rejects.toThrow('402');
    }
  });

  it('R3. a second try cut off while speaking returns what was said', async () => {
    let n = 0;
    const f = (async (_u: string, i: { method: string; signal: AbortSignal }) => {
      if (i.method === 'GET') return json(404, {});
      n += 1;
      if (n === 1) return stream([[0, { choices: [{ delta: { reasoning: 'hm' }, finish_reason: 'length' }] }]], i.signal);
      let sent = false;
      return new Response(new ReadableStream({
        pull(c) {
          if (sent) return c.error(new TypeError('terminated'));
          sent = true;
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(text('I am here. And'))}\n\n`));
        },
      }), { status: 200 });
    }) as unknown as typeof fetch;
    const heard: string[] = [];
    const r = await compat(f).call({ ...turn, onTextDelta: (d) => void heard.push(d) });
    expect(heard.join('')).toBe('I am here. And');
    expect(r).toMatchObject({ text: 'I am here. And', stopReason: 'max_tokens' });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('answered');
  });

  it('N8. a Gemini prompt that is too long is final on the first request', async () => {
    const s = fetcher(() => json(400, { error: { code: 400, message: 'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).' } }), () => json(200, { thinking: true }));
    await expect(createGeminiProvider({ apiKey: 'k', model: 'gemini-3.8-flash', fetchImpl: s.f }).call(turn)).rejects.toThrow('input token count');
    expect(s.sent).toHaveLength(1);
  });
});
