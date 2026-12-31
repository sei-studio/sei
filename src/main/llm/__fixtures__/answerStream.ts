/**
 * Test stand-in for the SDK's messages.stream(): the answer `create` gives,
 * replayed event by event as the API streams it. A web search takes `searchMs`
 * between its server_tool_use block and the result block, where the real one
 * runs. `onEvent` sees each event as it goes out.
 */
type Block = { type: string; text?: string };
type Answer = { content?: Block[] } & Record<string, unknown>;

export function streamFrom(
  create: (req: unknown, opts?: unknown) => unknown,
  o: { searchMs?: number; onEvent?: (e: Record<string, unknown>) => void } = {},
) {
  return (req: unknown, opts?: { signal?: AbortSignal }) => {
    const answer = Promise.resolve().then(() => create(req, opts)) as Promise<Answer>;
    answer.catch(() => {});
    const wait = (ms: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        opts?.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new DOMException('This operation was aborted', 'AbortError'));
        });
      });
    return {
      on: () => undefined,
      async *[Symbol.asyncIterator]() {
        const content = (await answer)?.content ?? [];
        const out = (e: Record<string, unknown>): Record<string, unknown> => {
          o.onEvent?.(e);
          return e;
        };
        yield out({ type: 'message_start' });
        for (const [index, b] of content.entries()) {
          if (b.type === 'web_search_tool_result' && o.searchMs) await wait(o.searchMs);
          yield out({ type: 'content_block_start', index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { ...b } });
          for (const text of b.type === 'text' ? (b.text ?? '').match(/\S+\s*|\s+/gu) ?? [] : []) {
            yield out({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
          }
          yield out({ type: 'content_block_stop', index });
        }
      },
      finalMessage: async () => ({ content: [], usage: {}, ...(await answer) }),
    };
  };
}
