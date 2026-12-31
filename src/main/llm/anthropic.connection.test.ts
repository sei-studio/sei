/**
 * 261231: a typed message is sent as a stream (onBeforeSearch), and the SDK
 * stops asking again, and stops its timer, once the response headers are in.
 * The real SDK against a local server: what goes wrong after the headers is
 * asked once more, as it was when the whole answer came in one piece.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../chat/sdk', () => ({ buildChatSdk: async () => ({ client: h.client, model: 'claude-haiku-4-5' }) }));
import { createAnthropicProvider } from './anthropic';

const message = (content: unknown[]) => ({
  id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content, stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
});
const event = (e: { type: string } & Record<string, unknown>): string => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const start = event({ type: 'message_start', message: message([]) });
const lead =
  start +
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'let me check' } }) +
  event({ type: 'content_block_stop', index: 0 }) +
  event({ type: 'content_block_start', index: 1, content_block: { type: 'server_tool_use', id: 's', name: 'web_search', input: {} } });

/** What the server does with a streamed request, after the headers. */
let after: (res: http.ServerResponse) => void;
let asked: string[];
let server: http.Server;

beforeEach(async () => {
  asked = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const streamed = (JSON.parse(body) as { stream?: boolean }).stream === true;
      asked.push(streamed ? 'stream' : 'whole');
      if (streamed) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        after(res);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...message([{ type: 'text', text: 'hi' }]), stop_reason: 'end_turn' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  h.client = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const ask = async (extra: Record<string, unknown> = {}) =>
  (await createAnthropicProvider('local' as never)).call({
    maxTokens: 200,
    messages: [{ role: 'user', content: 'hey' }],
    tools: [{ type: 'web_search_20250305', name: 'web_search' }],
    timeoutMs: 400,
    onBeforeSearch: () => {},
    ...extra,
  } as never);

const soon = (f: () => void): void => { setTimeout(f, 30); };
const broken: Array<[string, (res: http.ServerResponse) => void]> = [
  ['"overloaded" is the first event', (res) => { res.end(event({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })); }],
  ['the connection closes', (res) => soon(() => res.end())],
  ['the connection drops', (res) => soon(() => res.destroy())],
  ['nothing comes', () => {}],
];

it.each(broken)('headers, then %s before any event: asked once more', async (_n, how) => {
  after = how;
  expect((await ask()).text).toBe('hi');
  expect(asked).toEqual(['stream', 'whole']);
});

it.each(broken)('%s after the line is out: asked again only if the caller can leave the line out', async (_n, how) => {
  after = (res) => { res.write(lead); soon(() => how(res)); };
  const onBeforeSearch = vi.fn();
  await expect(ask({ onBeforeSearch })).rejects.toBeInstanceOf(Error);
  expect(asked).toEqual(['stream']);
  expect(onBeforeSearch).toHaveBeenCalledTimes(1);

  const onAskAgain = vi.fn();
  expect((await ask({ onBeforeSearch, onAskAgain })).text).toBe('hi');
  expect(onAskAgain).toHaveBeenCalledTimes(1);
  expect(asked).toEqual(['stream', 'stream', 'whole']);
});

it('the caller cancelling before the first event is a cancel, and nothing is asked again', async () => {
  const ctrl = new AbortController();
  after = () => soon(() => ctrl.abort());
  await expect(ask({ signal: ctrl.signal, timeoutMs: 5000 })).rejects.toBeInstanceOf(Error);
  expect(asked).toEqual(['stream']);
});
