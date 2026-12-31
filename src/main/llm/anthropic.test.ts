/**
 * 261008: Haiku 5 defaults to adaptive thinking, which eats the 200-token
 * chat/voice budget. The Anthropic adapter disables it for Haiku 5 unless the
 * caller asked for thinking, and leaves every other model's request alone.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const create = vi.fn(async (_req: unknown, _opts?: unknown) => ({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }));
const stream = vi.fn((_req: unknown, _opts?: unknown) => ({
  async *[Symbol.asyncIterator]() {},
  on: () => undefined,
  finalMessage: async () => ({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }),
}));
let sdkModel = 'claude-haiku-4-5';
vi.mock('../chat/sdk', () => ({
  buildChatSdk: async () => ({ client: { messages: { create, stream } }, model: sdkModel }),
}));

import { streamFrom } from './__fixtures__/answerStream';
import { applyModelDefaults, createAnthropicProvider } from './anthropic';

describe('applyModelDefaults', () => {
  it('disables thinking on Haiku 5 when the caller did not set it', () => {
    expect(applyModelDefaults({ model: 'claude-haiku-5-5' }).thinking).toEqual({ type: 'disabled' });
  });

  it('keeps a thinking setting the caller passed', () => {
    const p = applyModelDefaults({ model: 'claude-haiku-5-5', thinking: { type: 'adaptive' } });
    expect(p.thinking).toEqual({ type: 'adaptive' });
  });

  it('leaves Haiku 4.5 and Sonnet 5 requests unchanged', () => {
    expect(applyModelDefaults({ model: 'claude-haiku-4-5' })).toEqual({ model: 'claude-haiku-4-5' });
    expect(applyModelDefaults({ model: 'claude-sonnet-5' })).toEqual({ model: 'claude-sonnet-5' });
  });
});

describe('createAnthropicProvider request shape', () => {
  beforeEach(() => {
    create.mockClear();
    stream.mockClear();
  });

  it('sends thinking disabled when the session model is Haiku 5', async () => {
    sdkModel = 'claude-haiku-5-5';
    const provider = await createAnthropicProvider('cloud' as never);
    await provider.call({ maxTokens: 200, messages: [{ role: 'user', content: 'hey' }] } as never);
    expect(create.mock.calls[0][0]).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 200, thinking: { type: 'disabled' } });
  });

  it('sends no thinking field for Haiku 4.5', async () => {
    sdkModel = 'claude-haiku-4-5';
    const provider = await createAnthropicProvider('cloud' as never);
    await provider.call({ maxTokens: 200, messages: [{ role: 'user', content: 'hey' }] } as never);
    expect(create.mock.calls[0][0]).not.toHaveProperty('thinking');
  });

  it('applies to a per-call Haiku 5 model override too', async () => {
    sdkModel = 'claude-haiku-4-5';
    const provider = await createAnthropicProvider('cloud' as never);
    await provider.call({ model: 'claude-haiku-5-5', maxTokens: 300, messages: [{ role: 'user', content: 'hey' }] } as never);
    expect(create.mock.calls[0][0]).toMatchObject({ thinking: { type: 'disabled' } });
  });

  it('sends thinking disabled on the streaming path (Draw!, Backseat lookups)', async () => {
    sdkModel = 'claude-haiku-5-5';
    const provider = await createAnthropicProvider('cloud' as never);
    await provider.call({ maxTokens: 160, messages: [{ role: 'user', content: 'hey' }], onContentBlock: () => {} } as never);
    expect(stream.mock.calls[0][0]).toMatchObject({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' } });
  });

  it('never sends a fixed thinking budget or sampling params to Haiku 5', async () => {
    sdkModel = 'claude-haiku-5-5';
    const provider = await createAnthropicProvider('cloud' as never);
    await provider.call({
      maxTokens: 300,
      messages: [{ role: 'user', content: 'hey' }],
      anthropicExtra: { thinking: { type: 'enabled', budget_tokens: 1024 }, temperature: 0 },
    } as never);
    const req = create.mock.calls[0][0] as Record<string, unknown>;
    expect(req.thinking).toEqual({ type: 'disabled' });
    expect(req).not.toHaveProperty('temperature');
  });
});

describe('createAnthropicProvider prompt-size guard (261013)', () => {
  beforeEach(() => {
    create.mockClear();
  });
  const turns = (n: number, words: number) => {
    const out: Array<{ role: string; content: string }> = [];
    for (let i = 0; i < n; i++) out.push({ role: i % 2 ? 'assistant' : 'user', content: `t${i} ` + 'abcd '.repeat(words) });
    out.push({ role: 'user', content: 'latest' });
    return out;
  };

  it('passes a request over the 100k tier through untouched', async () => {
    sdkModel = 'claude-haiku-5-5';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const provider = await createAnthropicProvider('cloud' as never);
    const messages = turns(10, 20_000);
    await provider.call({ maxTokens: 200, messages } as never);
    expect((create.mock.calls[0][0] as { messages: unknown }).messages).toBe(messages);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/sent untouched/));
    warn.mockRestore();
  });

  it('trims only past the context safety net, oldest first', async () => {
    sdkModel = 'claude-haiku-5-5';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const provider = await createAnthropicProvider('cloud' as never);
    const messages = turns(24, 20_000);
    await provider.call({ maxTokens: 200, messages } as never);
    const sent = (create.mock.calls[0][0] as { messages: Array<{ role: string; content: string }> }).messages;
    expect(sent.length).toBeLessThan(messages.length);
    expect(sent[0].role).toBe('user');
    expect(sent[0].content.startsWith('[Earlier turns')).toBe(true);
    expect(sent.at(-1)).toBe(messages.at(-1));
    warn.mockRestore();
  });
});

describe('onBeforeSearch: what she wrote before a web search (261231)', () => {
  const tools = [{ type: 'web_search_20250305', name: 'web_search' }];
  const text = (t: string) => ({ type: 'text', text: t });
  const searching = { type: 'server_tool_use', id: 's', name: 'web_search', input: {} };
  const found = { type: 'web_search_tool_result', tool_use_id: 's', content: [] };
  const answer = (...content: unknown[]) => ({ content, stop_reason: 'end_turn' });
  let log: string[];
  /** One call; `log` has every event of the stream and every onBeforeSearch, in order. */
  const ask = async (extra: Record<string, unknown> = {}) => {
    const provider = await createAnthropicProvider('cloud' as never);
    return provider.call({
      maxTokens: 200,
      messages: [{ role: 'user', content: 'hey' }],
      tools,
      onBeforeSearch: async (t: string, at: number) => { log.push(`said ${t} @${at}`); },
      ...extra,
    } as never);
  };
  /** Streams `answer`, or breaks off at the block `breakAt`. */
  const streams = (a: { content: unknown[] }, breakAt?: number, breakWith: () => Promise<never> = async () => { throw new Error('socket hang up'); }) =>
    stream.mockImplementationOnce(((_req: unknown, opts: { signal: AbortSignal }) => {
      const src = streamFrom(() => a, {})(_req, opts);
      return {
        ...src,
        async *[Symbol.asyncIterator]() {
          for await (const ev of src) {
            const e = ev as { type: string; index?: number; content_block?: { type: string } };
            if (breakAt !== undefined && e.index === breakAt) {
              await Promise.race([breakWith(), new Promise((_r, no) => opts.signal.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))))]);
            }
            if (e.type === 'content_block_start') log.push(e.content_block!.type);
            yield ev;
          }
        },
      };
    }) as never);

  beforeEach(() => {
    sdkModel = 'claude-haiku-4-5';
    log = [];
    create.mockClear();
    stream.mockClear();
  });

  it('comes when the search starts, with the place of the search in the answer', async () => {
    streams(answer(text('let me '), text('check. '), searching, found, text('sunny'), searching, found, text('and warm')));
    const res = await ask();
    expect(log).toEqual([
      'text', 'text', 'server_tool_use', 'said let me check. @2', 'web_search_tool_result',
      'text', 'server_tool_use', 'said sunny @5', 'web_search_tool_result', 'text',
    ]);
    expect((res.content as Array<{ type: string }>)[2].type).toBe('server_tool_use');
    expect(create).not.toHaveBeenCalled();
  });

  it('does not come without text before the search, nor without a search', async () => {
    streams(answer(searching, found, text('sunny')));
    await ask();
    streams(answer(text('hey'), { type: 'tool_use', id: 't', name: 'remember', input: {} }));
    await ask();
    expect(log.filter((l) => l.startsWith('said'))).toEqual([]);
  });

  it('leaves a request that offers no search as it was: not streamed', async () => {
    await ask({ tools: [{ name: 'search', input_schema: { type: 'object' } }] });
    expect(create).toHaveBeenCalledTimes(1);
    expect(stream).not.toHaveBeenCalled();
  });

  it('asks once more when the answer broke off with nothing said yet', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    streams(answer(text('hey'), text('there')), 1);
    expect((await ask()).text).toBe('hi');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('does not ask again once the line is out: it would be said twice', async () => {
    streams(answer(text('let me check'), searching, found, text('sunny')), 2);
    await expect(ask()).rejects.toThrow('socket hang up');
    expect(log).toContain('said let me check @1');
    expect(create).not.toHaveBeenCalled();
  });

  it('a search that never ends is a timeout, not a cancel', async () => {
    streams(answer(text('let me check'), searching, found), 2, () => new Promise(() => {}));
    await expect(ask({ timeoutMs: 40 })).rejects.toMatchObject({ name: 'APIConnectionTimeoutError' });
    expect(create).not.toHaveBeenCalled();
  });

  it('the caller cancelling during the search is a cancel, and nothing is asked again', async () => {
    const ctrl = new AbortController();
    streams(answer(text('hey'), text('you')), 1, async () => { setTimeout(() => ctrl.abort(), 1); return new Promise(() => {}); });
    await expect(ask({ signal: ctrl.signal, timeoutMs: 5000 })).rejects.toMatchObject({ name: 'AbortError' });
    expect(create).not.toHaveBeenCalled();
  });
});
