/**
 * 261231 (issue #65): the main process side of own-key OpenAI models that need
 * /v1/responses for tool calls (chat, calls, Backseat, games). Real fetch, a
 * local stand-in; the rules themselves are tested in
 * bot/brain/llm/openaiRoute.test.js. No OpenAI endpoint is called.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenAICompatProvider } from './openaiCompat';
import { _resetOpenAIRoutesForTests } from '../../bot/brain/llm/openaiRoute.js';
import { responseEvents, startFakeOpenAI } from '../../bot/brain/llm/__fixtures__/fakeOpenAI.js';
import { surfaceErrorClass } from '../surfaceErrorClass';
import { costUsd, normalizeUsage, priceFor } from '../../shared/llmUsage';
import type { LlmCallParams } from './types';

const OPENAI = 'https://api.openai.com/v1';
let fake: Awaited<ReturnType<typeof startFakeOpenAI>>;
beforeAll(async () => { fake = await startFakeOpenAI(); });
afterAll(() => fake.close());
beforeEach(() => {
  fake.reset();
  _resetOpenAIRoutesForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const tools = [
  { name: 'say', description: 'Speak', input_schema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'move', description: 'Play a move', input_schema: { type: 'object', properties: { text: { type: 'string' } } } },
];
const base = { system: 'You are Sui.', tools, messages: [{ role: 'user', content: 'hello' }], maxTokens: 200 } as unknown as LlmCallParams;
const make = (model: string, over: { baseUrl?: string; apiKey?: string } = {}) =>
  createOpenAICompatProvider({
    kind: 'openai', apiKey: over.apiKey ?? 'sk-good', baseUrl: over.baseUrl ?? OPENAI, model, fetchImpl: fake.fetchImpl as unknown as typeof fetch,
  });
const bodies = (): Array<Record<string, never>> => fake.requests.map((r: { body: Record<string, never> }) => r.body);
const paths = (): string[] => fake.requests.map((r: { path: string }) => r.path);

describe('own-key OpenAI models on /v1/responses', () => {
  it.each(['gpt-5.4-mini', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'])('%s: tool, tool result with a picture, forced tool, no tools', async (model) => {
    const llm = make(model);
    const first = await llm.call(base);
    expect(first.toolUses).toMatchObject([{ name: 'say', input: { text: 'on my way' } }]);
    expect(first.stopReason).toBe('tool_use');
    const second = await llm.call({
      ...base,
      messages: [
        ...base.messages,
        { role: 'assistant', content: [{ type: 'tool_use', id: first.toolUses[0].id, name: 'say', input: first.toolUses[0].input }] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: first.toolUses[0].id, content: 'spoken' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
        ] },
      ] as LlmCallParams['messages'],
    });
    expect(second.text).toContain('one two');
    const forced = await llm.call({ ...base, toolChoice: { type: 'tool', name: 'move' } } as LlmCallParams);
    expect(forced.toolUses).toMatchObject([{ name: 'move' }]);
    expect(bodies()[2].tool_choice).toEqual({ type: 'function', name: 'move' });
    expect((await llm.call({ ...base, tools: undefined, maxTokens: 1 })).toolUses).toEqual([]);
    expect(paths()).toEqual(Array(4).fill('/v1/responses'));
    expect(bodies().every((b) => (b.store as unknown) === false && !('stop' in b))).toBe(true);
  });

  it('streams the text, and applies stop sequences without losing the call and the usage behind them', async () => {
    fake.respond = () => ({ events: responseEvents([{ text: 'one two\nAlex: three' }, { tool: 'say', args: '{"text":"hey"}' }]) });
    let heard = '';
    const onFirstToken = vi.fn();
    const r = await make('gpt-6.2-sol').call({ ...base, stopSequences: ['\nAlex:'], onTextDelta: (d: string) => { heard += d; }, onFirstToken } as LlmCallParams);
    expect(heard).toBe('one two');
    expect(r.text).toBe('one two');
    expect(onFirstToken).toHaveBeenCalledTimes(1);
    expect(r.toolUses).toMatchObject([{ name: 'say', input: { text: 'hey' } }]);
    expect(r.usage).toEqual({ input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 60, cache_creation_input_tokens: 30 });
    const usd = costUsd(normalizeUsage(r.usage)!, priceFor('openai', 'gpt-6.2-sol')!);
    expect(usd).toBeCloseTo((10 * 2 + 20 * 10 + 60 * 0.1 + 30 * 2.5) / 1e6, 10);
  });

  it('failures keep their classes', async () => {
    const cls = (p: Promise<unknown>) => p.then(() => 'answered', surfaceErrorClass);
    const answer = (status: number, error: unknown) => () => ({ status, body: { error } });
    const cases: Array<[string, () => unknown]> = [
      ['quota', answer(429, { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' })],
      ['rate', answer(429, { message: 'Rate limit reached', code: 'rate_limit_exceeded' })],
      ['server', answer(503, { message: 'overloaded' })],
      ['page', () => ({ status: 200, body: '<html>Sign in to the network</html>' })],
      ['broken', () => ({ events: responseEvents([{ text: 'half' }]).slice(0, -2) })],
    ];
    for (const [name, respond] of cases) {
      // The same answer to a model on each endpoint has to read the same.
      fake.respond = respond;
      const now = await cls(make('gpt-6.2-sol').call(base));
      if (name === 'broken') expect(now).toBe('network');
      else expect(now, name).toBe(await cls(make('gpt-5-mini').call(base)));
    }
    fake.respond = null;
    expect(await cls(make('gpt-6.2-sol', { apiKey: 'sk-bad' }).call(base))).toBe(await cls(make('gpt-5-mini', { apiKey: 'sk-bad' }).call(base)));
    expect(await cls(make('gpt-6.9-gone').call(base))).toBe(await cls(make('gpt-4o-gone').call(base)));
  });

  it('times out as a timeout, cancels as a cancel', async () => {
    fake.respond = () => ({ events: responseEvents([{ text: 'x' }]).slice(0, 2), end: 'stall' });
    await expect(make('gpt-6.2-sol').call({ ...base, timeoutMs: 150 })).rejects.toMatchObject({ code: 'LLM_TIMEOUT' });
    const c = new AbortController();
    const cut = expect(make('gpt-6.2-sol').call({ ...base, signal: c.signal })).rejects.toMatchObject({ name: 'AbortError' });
    // Both requests have arrived, so neither turns up in the next test.
    await vi.waitFor(() => expect(fake.requests).toHaveLength(2), { timeout: 4000 });
    c.abort();
    await cut;
  });

  it('a streamed request to a model we took for an older one is changed once', async () => {
    fake.models['chat-latest'] = { efforts: ['low'], chatTools: 'never' };
    const llm = make('chat-latest');
    await llm.call({ ...base, onTextDelta: () => {} } as LlmCallParams);
    await llm.call(base);
    expect(paths()).toEqual(['/v1/chat/completions', '/v1/responses', '/v1/responses']);
  });

  it.each([['gpt-6.2-sol', '/v1/responses'], ['gpt-5.2', '/v1/chat/completions']])(
    'an unverified organisation gets %s in one piece: the sinks see the same turn', async (model, path) => {
      const run = async (over: object) => {
        const seen: string[] = [];
        const r = await make(model).call({
          ...base, ...over, onTextDelta: (d: string) => { seen.push(d); }, onFirstToken: () => { seen.push('<first>'); },
        } as unknown as LlmCallParams);
        return { r: { ...r, toolUses: r.toolUses.map((u) => [u.name, u.input]), content: null }, seen: seen.join('') };
      };
      const text = { tools: undefined, stopSequences: ['\nAlex:'] };
      const [tool, line] = [await run({}), await run(text)];
      expect(line.seen).toBe('<first>one two');
      _resetOpenAIRoutesForTests();
      fake.requests = [];
      fake.noStream = true;
      expect(await run({})).toEqual(tool);
      expect(await run(text)).toEqual(line);
      expect(bodies().map((b) => b.stream === (true as never))).toEqual([true, false, false]);
      expect(new Set(paths())).toEqual(new Set([path]));
    });

  it('a gateway never gets /responses', async () => {
    const llm = make('openai/gpt-5.4-mini', { baseUrl: 'https://gateway.test/v1' });
    expect((await llm.call(base)).toolUses).toHaveLength(1);
    expect(bodies().map((b) => b.reasoning_effort)).toEqual(['low', 'none']);
    expect(new Set(paths())).toEqual(new Set(['/v1/chat/completions']));
  });
});
