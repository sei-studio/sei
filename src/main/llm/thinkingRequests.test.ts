/**
 * T815: what each provider is asked for on a 200-token turn, in the app and in
 * the game bot. The rule: room for thinking is added, thinking is never taken
 * away. With `none`, gpt-6-luna hung up unasked in 6 of 40 turns (261227).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lazyAnalytics', () => ({ loadAnalytics: async () => ({ capture: () => {} }) }));

import { createOpenAICompatProvider } from './openaiCompat';
import { createGeminiProvider } from './gemini';
import { createOllamaProvider } from './ollama';
import { testCallParams } from './listModels';
import { OPENAI_COMPAT_BASE_URLS } from '../../shared/llmCatalog';
import { createLlmProvider } from '../../bot/brain/llm/index.js';
import { resetThinkingState } from '../../bot/brain/llm/thinkingBudget.js';
import type { ProviderKind } from '../../shared/llmCatalog';

type Body = Record<string, any>;
const json = (status: number, payload: unknown): Response => new Response(JSON.stringify(payload), { status });
const or = (reasoning: unknown): Body => ({ data: { reasoning } });
const xai = (...reasoning_effort: string[]): Body => ({ capabilities: { reasoning_effort } });
const ALL = ['high', 'medium', 'low'];

/** Gemini 2.x is not here: those ids are replaced by a 3.x one (modelRetirement.js); emptyThinking.test.ts has it.
 *  kind, model, the provider's model info (null = it has none), the fields sent, what dev sent before T815 */
const CASES: Array<[string, ProviderKind, string, Body | null, Body, Body]> = [
  ['OpenRouter, may be off, has low', 'openrouter', 'openai/gpt-6-luna', or({ mandatory: false, default_enabled: true, supported_efforts: [...ALL, 'none'], default_effort: 'medium' }),
    { max_tokens: 4296, reasoning: { effort: 'low' } }, { max_tokens: 200 }],
  ['OpenRouter, may be off, no low', 'openrouter', 'tencent/hy4-flash', or({ mandatory: false, default_enabled: true, supported_efforts: ['high', 'none'], default_effort: 'high' }),
    { max_tokens: 4296 }, { max_tokens: 200 }],
  ['OpenRouter, may be off, no levels', 'openrouter', 'x/switch', or({ mandatory: false, default_enabled: true }),
    { max_tokens: 4296 }, { max_tokens: 200 }],
  ['OpenRouter, must think, has minimal and low', 'openrouter', 'openai/gpt-5-mini', or({ mandatory: true, supported_efforts: [...ALL, 'minimal'], default_effort: 'medium' }),
    { max_tokens: 4296, reasoning: { effort: 'low' } }, { max_tokens: 200 }],
  ['OpenRouter, must think, no low', 'openrouter', 'x/deep', or({ mandatory: true, supported_efforts: ['high'], default_effort: 'high' }),
    { max_tokens: 4296 }, { max_tokens: 200 }],
  ['OpenRouter, default is already minimal', 'openrouter', 'google/g-lite', or({ mandatory: false, default_enabled: true, supported_efforts: [...ALL, 'minimal'], default_effort: 'minimal' }),
    { max_tokens: 4296 }, { max_tokens: 200 }],
  ['OpenRouter, off by default', 'openrouter', 'x/quiet', or({ mandatory: false, default_enabled: false, supported_efforts: ALL, default_effort: 'none' }),
    { max_tokens: 200 }, { max_tokens: 200 }],
  ['OpenRouter, does not think', 'openrouter', 'meta/llama', or(null), { max_tokens: 200 }, { max_tokens: 200 }],
  ['xAI, has none and low', 'grok', 'grok-4.7', xai('none', 'low', 'high'), { max_tokens: 4296, reasoning_effort: 'low' }, { max_tokens: 200 }],
  ['xAI, no low', 'grok', 'grok-x', xai('none', 'high'), { max_tokens: 4296 }, { max_tokens: 200 }],
  ['xAI, says nothing (grok-4)', 'grok', 'grok-4', { id: 'grok-4' }, { max_tokens: 200 }, { max_tokens: 200 }],
  ['Gemini 3', 'gemini', 'gemini-3.8-flash', { thinking: true, outputTokenLimit: 65536 }, { maxOutputTokens: 4296 }, { maxOutputTokens: 200 }],
  ['Gemini, does not think', 'gemini', 'gemini-x', { thinking: false }, { maxOutputTokens: 200 }, { maxOutputTokens: 200 }],
  ['Ollama (dev turned it off)', 'ollama', 'qwen3', null, { num_predict: 200, think: false }, { num_predict: 200, think: false }],
  ['DeepSeek (dev turned it off)', 'deepseek', 'deepseek-v4-flash', null, { max_tokens: 200, thinking: { type: 'disabled' } }, { max_tokens: 200, thinking: { type: 'disabled' } }],
  ['OpenAI gpt-5-mini (dev set it)', 'openai', 'gpt-5-mini', null, { max_completion_tokens: 1224, reasoning_effort: 'minimal' }, { max_completion_tokens: 1224, reasoning_effort: 'minimal' }],
  ['OpenAI gpt-6 (dev set it)', 'openai', 'gpt-6-luna', null, { max_completion_tokens: 4296, reasoning_effort: 'low' }, { max_completion_tokens: 4296, reasoning_effort: 'low' }],
  ['OpenAI gpt-4o', 'openai', 'gpt-4o', null, { max_tokens: 200 }, { max_tokens: 200 }],
  ...(['qwen', 'groq', 'mistral', 'together', 'fireworks', 'cerebras', 'perplexity'] as ProviderKind[]).map(
    (k): [string, ProviderKind, string, null, Body, Body] => [`${k} (does not say)`, k, 'some/model', null, { max_tokens: 200 }, { max_tokens: 200 }],
  ),
];

/** The fields about tokens and thinking; anything else about thinking would show as a rest. */
function asked(b: Body): Body {
  const { model: _m, messages: _s, contents: _c, tools: _t, stream: _st, keep_alive: _k, options, generationConfig, ...rest } = b;
  return { ...rest, ...(generationConfig ?? {}), ...(options ? { num_predict: options.num_predict } : {}) };
}

function server(info: Body | null) {
  const sent: Body[] = [];
  const f = (async (url: string, init?: { method?: string; body?: string }) => {
    if (/\/api\/(show|ps|tags|version)/.test(url)) return json(200, { model_info: {}, models: [] });
    if (init?.method === 'GET') return json(info ? 200 : 404, info ?? {});
    sent.push(asked(JSON.parse(init!.body!)));
    if (url.endsWith('/api/chat')) return json(200, { message: { content: 'hi' }, done: true, done_reason: 'stop' });
    if (url.includes(':generateContent')) return json(200, { candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }] });
    return json(200, { choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } });
  }) as unknown as typeof fetch;
  return { f, sent };
}
const app = (kind: ProviderKind, model: string, fetchImpl: typeof fetch) =>
  kind === 'gemini' ? createGeminiProvider({ apiKey: 'k', model, fetchImpl })
  : kind === 'ollama' ? createOllamaProvider({ model, fetchImpl })
  : createOpenAICompatProvider({ kind, apiKey: 'k', baseUrl: OPENAI_COMPAT_BASE_URLS[kind]!, model, fetchImpl });

beforeEach(() => {
  resetThinkingState();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the request of a 200-token turn', () => {
  it.each(CASES)('%s', async (_name, kind, model, info, want) => {
    const s = server(info);
    await app(kind, model, s.f).call({ maxTokens: 200, messages: [{ role: 'user', content: 'hey' }] });
    expect(s.sent).toEqual([want]);

    resetThinkingState();
    const b = server(info);
    const cfg = { anthropic: { timeout_ms: 5000 }, llm: { provider: kind, ollama: { model }, providers: { [kind]: { api_key: 'k', model } } } };
    await createLlmProvider(cfg as never, { fetchImpl: b.f } as never).call({ systemBlocks: [], tools: [], messages: [{ role: 'user', content: 'hey' }], maxTokens: 200 });
    expect(b.sent).toEqual([want]);
  });

  it('only adds room and `low`: nothing else differs from before', () => {
    for (const [name, , , , want, before] of CASES) {
      const added = Object.fromEntries(Object.entries(want).filter(([k, v]) => JSON.stringify(before[k]) !== JSON.stringify(v)));
      for (const [k, v] of Object.entries(added)) {
        if (/tokens/i.test(k)) expect(v, name).toBeGreaterThan(before[k]);
        else expect(JSON.stringify(v).toLowerCase(), name).toMatch(/^("low"|\{"effort":"low"\})$/);
      }
    }
  });

  it('the 1-token test in Settings stays at one token, also for a model that thinks', async () => {
    for (const [, kind, model, info] of CASES.slice(0, 12)) {
      resetThinkingState();
      const s = server(info);
      await app(kind, model, s.f).call(testCallParams(kind));
      expect(s.sent, model).toEqual([kind === 'gemini' ? { maxOutputTokens: 1 } : { max_tokens: 1 }]);
    }
  });
});
