/**
 * 261226 (T815): an own-key companion went silent when hidden thinking used up
 * the reply's token limit (gpt-6-luna over OpenRouter, HTTP 200, no text,
 * finish_reason length). Stub servers that behave the way the real APIs are
 * documented to: they think unless told otherwise, charge it to the limit and
 * refuse settings they do not know.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const captured: Array<{ event: string; props: Record<string, unknown> }> = [];
vi.mock('../lazyAnalytics', () => ({
  loadAnalytics: async () => ({
    capture: (event: string, props: Record<string, unknown>) => captured.push({ event, props }),
  }),
}));

import { createOpenAICompatProvider } from './openaiCompat';
import { createGeminiProvider } from './gemini';
import { createOllamaProvider } from './ollama';
import { testCallParams } from './listModels';
import { resetThinkingState } from '../../bot/brain/llm/thinkingBudget.js';
import type { ProviderKind } from '../../shared/llmCatalog';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' },
}));

type Body = Record<string, unknown>;

const json = (status: number, payload: unknown): Response => new Response(JSON.stringify(payload), { status });

/** An SSE answer: thinking deltas, then text, then finish + usage. */
function sse(text: string, thinking: number, finish: string, usage: unknown): Response {
  const ev = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
  const out = [
    ...(thinking > 0 ? [ev({ choices: [{ delta: { reasoning: 'hidden' } }] })] : []),
    ...(text ? text.match(/.{1,12}/gs)!.map((c) => ev({ choices: [{ delta: { content: c } }] })) : []),
    ev({ choices: [{ delta: {}, finish_reason: finish }], usage }),
    'data: [DONE]\n\n',
  ];
  return new Response(out.join(''), { status: 200 });
}

interface Server {
  fetchImpl: typeof fetch;
  /** Chat request bodies, in order (model-info requests excluded). */
  sent: Body[];
  infos: string[];
}

/**
 * A /chat/completions server. `think(body)` = thinking tokens this request
 * costs; `counts` = whether they are charged to max_tokens.
 */
function server(o: {
  info?: unknown;
  infoStatus?: number;
  infoNever?: boolean;
  think: (b: Body) => number;
  counts?: boolean;
  reply?: string;
  refuse?: (b: Body) => string | null;
}): Server {
  const sent: Body[] = [];
  const infos: string[] = [];
  const reply = o.reply ?? "yes, still here with you";
  const fetchImpl = (async (url: string, init: { method: string; body?: string; signal?: AbortSignal }) => {
    if (init.method === 'GET') {
      infos.push(url);
      if (o.infoNever) return new Promise(() => {});
      return json(o.infoStatus ?? (o.info ? 200 : 404), o.info ?? {});
    }
    if (init.signal?.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    const b = JSON.parse(init.body!) as Body;
    sent.push(b);
    const bad = o.refuse?.(b);
    if (bad) return json(400, { error: { message: bad, code: 400 } });
    const limit = Number(b.max_completion_tokens ?? b.max_tokens);
    const need = o.think(b);
    const counts = o.counts ?? true;
    const thought = counts ? Math.min(need, limit) : need;
    const left = counts ? limit - thought : limit;
    const words = Math.ceil(reply.length / 4);
    const text = left <= 0 ? '' : reply.slice(0, left * 4);
    const usage = {
      prompt_tokens: 100,
      completion_tokens: thought + Math.min(words, Math.max(left, 0)),
      completion_tokens_details: { reasoning_tokens: thought },
    };
    const finish = words > left ? 'length' : 'stop';
    if (b.stream) return sse(text, thought, finish, usage);
    return json(200, {
      choices: [{ message: { content: text || null, ...(thought ? { reasoning: 'hidden' } : {}) }, finish_reason: finish }],
      usage,
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, sent, infos };
}

const OR = 'https://openrouter.ai/api/v1';
const provider = (s: Server, kind: ProviderKind = 'openrouter', model = 'openai/gpt-6-luna', baseUrl = OR) =>
  createOpenAICompatProvider({ kind, apiKey: 'k', baseUrl, model, fetchImpl: s.fetchImpl });

const turn = { maxTokens: 200, messages: [{ role: 'user' as const, content: 'are you still there?' }] };
const effortOf = (b: Body): string | undefined => (b.reasoning as { effort?: string } | undefined)?.effort;

/** OpenRouter's own answer for the model (fetched 261226). */
const LUNA = {
  data: {
    id: 'openai/gpt-6-luna',
    top_provider: { max_completion_tokens: 128000 },
    reasoning: {
      mandatory: false,
      default_enabled: true,
      supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'],
      default_effort: 'medium',
    },
  },
};
const lunaThinks = (b: Body): number => (effortOf(b) === 'none' ? 0 : 300);

beforeEach(() => {
  resetThinkingState();
  captured.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('OpenRouter', () => {
  it('turns thinking off where the model allows it: one request, a reply, same limit', async () => {
    const s = server({ info: LUNA, think: lunaThinks });
    const deltas: string[] = [];
    const res = await provider(s).call({ ...turn, onTextDelta: (d) => void deltas.push(d) });
    expect(res.text).toBe("yes, still here with you");
    expect(deltas.join('')).toBe(res.text);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ max_tokens: 200, reasoning: { effort: 'none' } });
    expect(s.infos).toEqual([`${OR}/model/openai/gpt-6-luna`]);
  });

  it('asks for the model info once per app run, also across provider instances', async () => {
    const s = server({ info: LUNA, think: lunaThinks });
    await provider(s).call(turn);
    await provider(s).call(turn);
    expect(s.infos).toHaveLength(1);
  });

  it('a model that must think: lowest effort, room on top, visible text kept at the budget', async () => {
    const info = {
      data: { reasoning: { mandatory: true, default_enabled: true, supported_efforts: ['high', 'medium', 'low'], default_effort: 'high' } },
    };
    const ramble = 'word '.repeat(5000); // runs into the larger limit
    const s = server({ info, think: (b) => (effortOf(b) === 'low' ? 900 : 5000), reply: ramble });
    const deltas: string[] = [];
    const res = await provider(s, 'openrouter', 'google/gemini-3.8-flash').call({ ...turn, onTextDelta: (d) => void deltas.push(d) });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ max_tokens: 4296, reasoning: { effort: 'low' } });
    expect(deltas.join('')).toHaveLength(800);
    expect(res.text.length).toBeLessThanOrEqual(800);
    expect(res.stopReason).toBe('max_tokens');
    const blocking = await provider(s, 'openrouter', 'google/gemini-3.8-flash').call(turn);
    expect(blocking.text.length).toBeLessThanOrEqual(800);
    expect(blocking.stopReason).toBe('max_tokens');
  });

  it('a model without thinking gets exactly the request it always got', async () => {
    const s = server({ info: { data: { reasoning: null } }, think: () => 0 });
    await provider(s, 'openrouter', 'meta-llama/llama-3.3-70b-instruct').call(turn);
    expect(s.sent).toEqual([
      { model: 'meta-llama/llama-3.3-70b-instruct', max_tokens: 200, messages: [{ role: 'user', content: turn.messages[0].content }] },
    ]);
  });

  it('thinking that is not charged to the limit adds no room afterwards (Grok over OpenRouter)', async () => {
    const info = { data: { reasoning: { mandatory: true, supported_efforts: ['high', 'low'], default_effort: 'high' } } };
    const s = server({ info, think: () => 6000, counts: false });
    const p = provider(s, 'openrouter', 'x-ai/grok-4.7');
    await p.call(turn);
    await p.call(turn);
    expect(s.sent[1]).toMatchObject({ max_tokens: 200, reasoning: { effort: 'low' } });
  });

  it('model info that is down or slow never blocks or fails a turn; the second try still answers', async () => {
    for (const o of [{ infoStatus: 500 }, { infoNever: true }]) {
      resetThinkingState();
      const s = server({ ...o, think: () => 300 });
      const t0 = Date.now();
      const res = await provider(s).call(turn);
      expect(Date.now() - t0).toBeLessThan(3000);
      expect(res.text).toBe("yes, still here with you");
      expect(s.sent.map((b) => b.max_tokens)).toEqual([200, 4296]);
      // It learned: the next turn has the room from the start, one request.
      await provider(s).call(turn);
      expect(s.sent).toHaveLength(3);
      expect(s.sent[2].max_tokens).toBe(4296);
    }
  });
});

describe('the one extra try', () => {
  const custom = (s: Server) => provider(s, 'openai', 'my-local-thinker', 'http://10.0.0.2:8000/v1');

  it('adds up the usage of both tries and reports it once', async () => {
    const s = server({ think: () => 300 });
    const res = await custom(s).call(turn);
    expect(s.infos).toEqual([]);
    expect(res.usage).toMatchObject({ input_tokens: 200, output_tokens: 200 + 306 });
    await vi.waitFor(() => expect(captured).toHaveLength(1));
    expect(captured[0]).toEqual({
      event: 'llm_empty_at_limit',
      props: { provider_kind: 'openai', empty_model_family: 'other', max_tokens: 200, room: 4096, recovered: true },
    });
  });

  it('never a third time', async () => {
    const s = server({ think: () => 1e6 });
    const res = await custom(s).call(turn);
    expect(res.text).toBe('');
    expect(s.sent).toHaveLength(2);
  });

  it('not when the player moved on during the first try', async () => {
    const s = server({ think: () => 300 });
    const ctl = new AbortController();
    const slow = (async (u: string, i: RequestInit) => {
      const r = await (s.fetchImpl as unknown as (u: string, i: RequestInit) => Promise<Response>)(u, i);
      ctl.abort();
      return r;
    }) as unknown as typeof fetch;
    const p = createOpenAICompatProvider({ kind: 'openai', apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', fetchImpl: slow });
    await p.call({ ...turn, signal: ctl.signal }).catch(() => {});
    expect(s.sent).toHaveLength(1);
  });

  it('a cancel during the second try is a cancel, not an empty reply', async () => {
    const ctl = new AbortController();
    let n = 0;
    const s = server({ think: () => 300 });
    const f = (async (u: string, i: RequestInit) => {
      if (++n === 2) ctl.abort();
      return (s.fetchImpl as unknown as (u: string, i: RequestInit) => Promise<Response>)(u, i);
    }) as unknown as typeof fetch;
    const p = createOpenAICompatProvider({ kind: 'openai', apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', fetchImpl: f });
    await expect(p.call({ ...turn, signal: ctl.signal })).rejects.toThrow(/abort/i);
  });

  it('not for a chosen silence, a cut-off line or a tool call', async () => {
    const answers = [
      { message: { content: '' }, finish_reason: 'stop' },
      { message: { content: 'half a li' }, finish_reason: 'length' },
      { message: { content: null, tool_calls: [{ id: 'c', function: { name: 'remember', arguments: '{}' } }] }, finish_reason: 'length' },
    ];
    for (const a of answers) {
      const f = vi.fn(async () => json(200, { choices: [a] }));
      const p = createOpenAICompatProvider({ kind: 'mistral', apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', fetchImpl: f as unknown as typeof fetch });
      await p.call(turn);
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it('not for the Settings connection test', async () => {
    const s = server({ think: () => 300 });
    await custom(s).call(testCallParams('openai'));
    expect(s.sent).toHaveLength(1);
  });

  it('a server that refuses the larger limit leaves the first answer, no error', async () => {
    const s = server({ think: () => 300, refuse: (b) => (Number(b.max_tokens) > 2048 ? 'max_tokens is too large' : null) });
    const res = await custom(s).call(turn);
    expect(res.text).toBe('');
  });
});

describe('a refused setting never breaks a call', () => {
  it('OpenRouter model that refuses `reasoning`: sent again without it, remembered', async () => {
    const s = server({ info: LUNA, think: () => 0, refuse: (b) => (b.reasoning ? 'Reasoning cannot be disabled' : null) });
    const p = provider(s);
    expect((await p.call(turn)).text).toBe("yes, still here with you");
    expect((await p.call(turn)).text).toBe("yes, still here with you");
    expect(s.sent.map((b) => 'reasoning' in b)).toEqual([true, false, false]);
  });

  it('Qwen: enable_thinking off by default, dropped for a model that refuses it', async () => {
    const s = server({ think: () => 0, refuse: (b) => ('enable_thinking' in b ? 'parameter.enable_thinking must be true' : null) });
    const p = provider(s, 'qwen', 'qwen3.7-max', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
    expect((await p.call(turn)).text).not.toBe('');
    await p.call(turn);
    expect(s.sent.map((b) => b.enable_thinking)).toEqual([false, undefined, undefined]);
  });

  it('OpenAI: reasoning_effort refused by a newer model keeps max_completion_tokens', async () => {
    const s = server({ think: () => 200, refuse: (b) => ('reasoning_effort' in b ? 'Unsupported value: reasoning_effort' : null) });
    const res = await provider(s, 'openai', 'gpt-9', 'https://api.openai.com/v1').call(turn);
    expect(res.text).not.toBe('');
    expect(s.sent[1]).toMatchObject({ max_completion_tokens: 4296 });
    expect(s.sent[1]).not.toHaveProperty('max_tokens');
  });

  it('any other error is reported after at most the plain request, and nothing is remembered', async () => {
    let broken = true;
    const s = server({ info: LUNA, think: lunaThinks, refuse: () => (broken ? 'context too long' : null) });
    const p = provider(s);
    await expect(p.call(turn)).rejects.toThrow('openrouter API 400');
    expect(s.sent).toHaveLength(2);
    broken = false;
    await p.call(turn);
    expect(effortOf(s.sent[2])).toBe('none');
  });

  it('OpenRouter balance too low for the added room: the same request without it', async () => {
    const info = { data: { reasoning: { mandatory: true, supported_efforts: ['low'], default_effort: 'low' } } };
    const s = server({ info, think: () => 50 });
    const f = (async (u: string, i: RequestInit) => {
      const limit = i.body ? Number(JSON.parse(String(i.body)).max_tokens) : 0;
      if (limit > 1000) return json(402, { error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 4296 tokens, but can only afford 700.' } });
      return (s.fetchImpl as unknown as (u: string, i: RequestInit) => Promise<Response>)(u, i);
    }) as unknown as typeof fetch;
    const res = await createOpenAICompatProvider({ kind: 'openrouter', apiKey: 'k', baseUrl: OR, model: 'x-ai/grok-4.7', fetchImpl: f }).call(turn);
    expect(res.text).toBe("yes, still here with you");
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ max_tokens: 200, reasoning: { effort: 'low' } });
  });

  it('a key without credit is final on the first answer', async () => {
    const s = server({ info: LUNA, think: lunaThinks, refuse: () => 'insufficient_quota' });
    await expect(provider(s).call(turn)).rejects.toThrow('insufficient_quota');
    expect(s.sent).toHaveLength(1);
  });
});

describe('Grok on its own API', () => {
  const X = 'https://api.x.ai/v1';
  it('sends the lowest effort xAI lists for the model, and never `stop`', async () => {
    const s = server({ info: { id: 'grok-4.7', capabilities: { reasoning_effort: ['low', 'medium', 'high', 'xhigh'] } }, think: () => 900, counts: false });
    await provider(s, 'grok', 'grok-4.7', X).call({ ...turn, stopSequences: ['\nPlayer:'] });
    expect(s.infos).toEqual([`${X}/models/grok-4.7`]);
    expect(s.sent[0]).toMatchObject({ max_tokens: 200, reasoning_effort: 'low' });
    expect(s.sent[0]).not.toHaveProperty('stop');
  });

  it('sends no effort when xAI lists none (grok-4)', async () => {
    const s = server({ info: { id: 'grok-4' }, think: () => 0, counts: false });
    await provider(s, 'grok', 'grok-4', X).call(turn);
    expect(s.sent[0]).toEqual({ model: 'grok-4', max_tokens: 200, messages: [{ role: 'user', content: turn.messages[0].content }] });
  });
});

describe('Gemini', () => {
  function gemini(o: { thinking?: boolean; levels: string[]; think: number; refuseText?: string }) {
    const sent: Array<{ maxOutputTokens: number; thinkingConfig?: Record<string, unknown> }> = [];
    const fetchImpl = (async (_u: string, init: { method: string; body?: string }) => {
      if (init.method === 'GET') return json(200, { name: 'models/x', thinking: o.thinking, outputTokenLimit: 65536 });
      const g = JSON.parse(init.body!).generationConfig;
      sent.push(g);
      const lvl = g.thinkingConfig ? JSON.stringify(g.thinkingConfig) : 'default';
      if (o.refuseText) return json(400, { error: { code: 400, message: o.refuseText } });
      if (!o.levels.includes(lvl)) return json(400, { error: { code: 400, message: 'Thinking level is not supported for this model.' } });
      const thought = Math.min(o.think, g.maxOutputTokens);
      const empty = thought >= g.maxOutputTokens;
      return json(200, {
        candidates: [{ content: { parts: empty ? [] : [{ text: 'yes, right here' }] }, finishReason: empty ? 'MAX_TOKENS' : 'STOP' }],
        usageMetadata: { promptTokenCount: 50, cachedContentTokenCount: 20, candidatesTokenCount: empty ? 0 : 5, thoughtsTokenCount: thought },
      });
    }) as unknown as typeof fetch;
    return { sent, fetchImpl };
  }
  const call = (g: { fetchImpl: typeof fetch }, model: string) => createGeminiProvider({ apiKey: 'k', model, fetchImpl: g.fetchImpl }).call(turn);

  it('takes the lowest level the model accepts, with room, and remembers it', async () => {
    const g = gemini({ thinking: true, levels: ['{"thinkingLevel":"LOW"}', 'default'], think: 700 });
    expect((await call(g, 'gemini-3.8-flash')).text).toBe('yes, right here');
    expect((await call(g, 'gemini-3.8-flash')).text).toBe('yes, right here');
    expect(g.sent).toEqual([
      { maxOutputTokens: 1224, thinkingConfig: { thinkingLevel: 'MINIMAL' } },
      { maxOutputTokens: 4296, thinkingConfig: { thinkingLevel: 'LOW' } },
      { maxOutputTokens: 4296, thinkingConfig: { thinkingLevel: 'LOW' } },
    ]);
  });

  it('2.x uses a budget of 0; a model that cannot stop thinking gets room only', async () => {
    const flash = gemini({ thinking: true, levels: ['{"thinkingBudget":0}', 'default'], think: 0 });
    await call(flash, 'gemini-2.5-flash-lite');
    expect(flash.sent).toEqual([{ maxOutputTokens: 200, thinkingConfig: { thinkingBudget: 0 } }]);
    const pro = gemini({ thinking: true, levels: ['default'], think: 900 });
    expect((await call(pro, 'gemini-2.5-pro')).text).not.toBe('');
    expect(pro.sent.at(-1)).toEqual({ maxOutputTokens: 4296 });
  });

  it('a model that does not think, and a bad key, behave as before', async () => {
    const plain = gemini({ thinking: false, levels: ['default'], think: 0 });
    await call(plain, 'gemini-x');
    expect(plain.sent).toEqual([{ maxOutputTokens: 200 }]);
    const bad = gemini({ thinking: true, levels: [], think: 0, refuseText: 'API key not valid. Please pass a valid API key.' });
    await expect(call(bad, 'gemini-3.8-flash')).rejects.toThrow('gemini API 400: ');
    expect(bad.sent).toHaveLength(1);
  });

  it('counts thinking as output and cached input once', async () => {
    const g = gemini({ thinking: true, levels: ['{"thinkingLevel":"MINIMAL"}'], think: 40 });
    expect((await call(g, 'gemini-3.5-flash-lite')).usage).toMatchObject({ input_tokens: 30, output_tokens: 45, cache_read_input_tokens: 20 });
  });
});

describe('Ollama', () => {
  it('a model that thinks despite think:false gets a second try, then starts with room', async () => {
    const sent: Array<{ think: unknown; options: { num_predict: number } }> = [];
    const fetchImpl = (async (url: string, init?: { body?: string }) => {
      if (!url.endsWith('/api/chat')) return json(200, url.endsWith('/api/show') ? { model_info: {} } : { models: [] });
      const b = JSON.parse(init!.body!);
      sent.push(b);
      const empty = b.options.num_predict <= 400;
      return json(200, {
        message: { role: 'assistant', content: empty ? '' : 'still here', thinking: 'hm '.repeat(50) },
        done: true,
        done_reason: empty ? 'length' : 'stop',
        eval_count: empty ? b.options.num_predict : 420,
      });
    }) as unknown as typeof fetch;
    const p = createOllamaProvider({ model: 'gpt-oss:20b', fetchImpl });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await p.call(turn)).text).toBe('still here');
    await p.call(turn);
    expect(sent.map((b) => b.options.num_predict)).toEqual([200, 2248, 2248]);
    expect(sent.every((b) => b.think === false)).toBe(true);
  });
});
