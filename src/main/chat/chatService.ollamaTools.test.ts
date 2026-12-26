/**
 * sei#62: Ollama tool round trip on the chat surface, end to end through
 * sendChatMessage with the REAL Ollama provider and a mocked /api/chat.
 *
 * Report: Qwen3.5 9B on native Ollama, a turn that should have searched made
 * one /api/chat request and the reply said it had searched and visited. These
 * pin each stage: the tools ride the request, tool_calls are read (plain and
 * NDJSON-streamed bodies, the call in a non-final chunk with empty content),
 * the tool runs, the follow-up request carries its result, and the answer row
 * is marked as written from a lookup. A text-only "I looked it up" reply stays
 * one request with no lookup mark, so later turns do not read it as checked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { drainScopedWrites } from '../profile/scopeBarrier';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';

const { getCharacterSpy, patchCharacterSpy, fetchSpy, webRuns } = vi.hoisted(() => ({
  getCharacterSpy: vi.fn(),
  patchCharacterSpy: vi.fn(),
  fetchSpy: vi.fn(),
  webRuns: [] as Array<{ name: string; input: Record<string, unknown> }>,
}));
vi.mock('../analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../analytics')>()),
  capture: vi.fn(),
}));
vi.mock('./sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => {
    throw new Error('the Anthropic SDK must not be used on an Ollama turn');
  }),
}));
vi.mock('../llm', async (importOriginal) => {
  const { createOllamaProvider } = await import('../llm/ollama');
  return {
    ...(await importOriginal<typeof import('../llm')>()),
    activeLlmVision: vi.fn(async () => 'no'),
    buildLlmProvider: vi.fn(async () =>
      createOllamaProvider({ model: 'qwen3.5:9b', fetchImpl: fetchSpy as unknown as typeof fetch }),
    ),
  };
});
vi.mock('../characterStore', () => ({
  getCharacter: getCharacterSpy,
  patchCharacter: patchCharacterSpy,
}));
vi.mock('../configStore', () => ({
  loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })),
}));
vi.mock('../llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({
    lastProvider: 'fake',
    refs: new Map([['a', { url: 'https://example.org/news/today' }]]),
    beginTurn() {},
    async runTool(name: string, input: Record<string, unknown>) {
      webRuns.push({ name, input });
      if (name === 'search') return { content: `results for "${String(input.query)}":\na. Example News (example.org) - today's top story`, is_error: false };
      return { content: `[${String(input.ref)}] github.com - Add a monitor selector to WorldLink`, is_error: false };
    },
  }),
}));

import type { ChatDeps } from './chatService';
import { sendChatMessage, usesLocalOllama } from './chatService';
import { loadConfig } from '../configStore';
import { readAll as chatStoreRead } from './chatStore';
import { clearOllamaContextState } from '../llm/ollamaContext';
import { NO_TOOLS_MODELS } from '../llm/ollama';

const CHAR = '77777777-7777-4777-8777-777777777777';
const ISSUE_URL = 'https://github.com/sei-studio/sei/issues/61';
let dir: string;
let character: { id: string; name: string; persona: { source: string; expanded: string }; metadata: Record<string, unknown> };

const deps = (): ChatDeps => ({
  getLanState: () => ({ kind: 'closed' }),
  summon: vi.fn(async () => undefined),
  leaveGame: vi.fn(),
});

/** A recorded stream:false /api/chat body (Ollama's documented shape). */
function body(message: Record<string, unknown>, done_reason = 'stop'): string {
  return JSON.stringify({
    model: 'qwen3.5:9b',
    created_at: '2026-12-06T05:00:00.000Z',
    message: { role: 'assistant', content: '', ...message },
    done: true,
    done_reason,
    total_duration: 1_200_000_000,
    prompt_eval_count: 3100,
    eval_count: 24,
  });
}

/** The same turn as Ollama streams it: NDJSON, tool_calls in a non-final chunk. */
function streamedToolCallBody(name: string, args: Record<string, unknown>): string {
  const at = '2026-12-06T05:00:00.000Z';
  return [
    { model: 'qwen3.5:9b', created_at: at, message: { role: 'assistant', content: '' }, done: false },
    { model: 'qwen3.5:9b', created_at: at, message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: false },
    { model: 'qwen3.5:9b', created_at: at, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 3100, eval_count: 31 },
  ]
    .map((c) => JSON.stringify(c))
    .join('\n');
}

function respond(text: string): Response {
  return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) } as unknown as Response;
}

type ChatReq = { messages: Array<Record<string, unknown>>; tools?: Array<{ function: { name: string } }>; stream: boolean };

/** Queue /api/chat answers; /api/ps reports nothing loaded. */
function ollamaAnswers(...bodies: string[]): ChatReq[] {
  const reqs: ChatReq[] = [];
  fetchSpy.mockImplementation(async (url: string, init?: { body?: string }) => {
    if (url.endsWith('/api/ps')) return respond(JSON.stringify({ models: [] }));
    if (url.endsWith('/api/chat')) {
      reqs.push(JSON.parse(String(init?.body)));
      const next = bodies.shift();
      if (next === undefined) throw new Error('unexpected extra /api/chat request');
      return respond(next);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return reqs;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-ollama-'));
  _setUserDataOverride(dir);
  character = { id: CHAR, name: 'Marv', persona: { source: 'grumpy robot', expanded: 'PERSONA' }, metadata: {} };
  getCharacterSpy.mockImplementation(async () => structuredClone(character));
  patchCharacterSpy.mockReset();
  patchCharacterSpy.mockImplementation(async (_id: string, updater: (c: typeof character) => typeof character) => {
    character = updater(structuredClone(character));
    return structuredClone(character);
  });
  fetchSpy.mockReset();
  webRuns.length = 0;
  clearOllamaContextState();
  NO_TOOLS_MODELS.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await drainScopedWrites();
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

describe('sendChatMessage on Ollama: the web tool round trip (sei#62)', () => {
  it('sends search and visit, runs a visit tool_call, and sends the result in a second request', async () => {
    const reqs = ollamaAnswers(
      body({ content: 'one sec, opening it', tool_calls: [{ function: { name: 'visit', arguments: { ref: ISSUE_URL } } }] }),
      body({ content: 'it asks for a monitor picker in WorldLink' }),
    );
    const res = await sendChatMessage({ characterId: CHAR, text: `open ${ISSUE_URL} and tell me what it asks for` }, deps());

    // Stage 1: tools ride the native request, non-streaming.
    expect(reqs[0].stream).toBe(false);
    expect(reqs[0].tools?.map((t) => t.function.name)).toEqual(expect.arrayContaining(['search', 'visit']));
    // Stage 2 + 3: the call was read and run.
    expect(webRuns).toEqual([{ name: 'visit', input: { ref: ISSUE_URL } }]);
    // Stage 4: the follow-up request carries the assistant tool call and the tool result.
    expect(reqs).toHaveLength(2);
    const tail = reqs[1].messages.slice(-2);
    expect(tail[0]).toMatchObject({ role: 'assistant', tool_calls: [{ function: { name: 'visit', arguments: { ref: ISSUE_URL } } }] });
    expect(tail[1]).toMatchObject({ role: 'tool', tool_name: 'visit' });
    expect(String(tail[1].content)).toContain('monitor selector');
    // The answer row is marked as written from the page that came back.
    expect(res.replies.map((r) => r.text).join(' ')).toContain('monitor picker');
    const rows = await chatStoreRead(CHAR);
    const answer = rows.find((r) => r.role === 'companion' && r.text.includes('monitor picker'));
    expect(answer?.lookup).toEqual({ queries: [], pages: [ISSUE_URL] });
    // The lead line went out before the lookup and carries no mark.
    const lead = rows.find((r) => r.role === 'companion' && r.text.includes('opening it'));
    expect(lead?.lookup).toBeUndefined();
  });

  it('reads tool_calls from a streamed NDJSON body (non-final chunk, empty content), runs the tool and continues', async () => {
    const reqs = ollamaAnswers(
      streamedToolCallBody('search', { query: 'top news headlines today' }),
      body({ content: 'big one today is the example story' }),
    );
    const res = await sendChatMessage({ characterId: CHAR, text: 'what are the headlines right now?' }, deps());

    expect(webRuns).toEqual([{ name: 'search', input: { query: 'top news headlines today' } }]);
    expect(reqs).toHaveLength(2);
    const last = reqs[1].messages[reqs[1].messages.length - 1];
    expect(last).toMatchObject({ role: 'tool', tool_name: 'search' });
    expect(res.replies.map((r) => r.text).join(' ')).toContain('example story');
    const rows = await chatStoreRead(CHAR);
    expect(rows.find((r) => r.role === 'companion')?.lookup).toEqual({ queries: ['top news headlines today'] });
  });

  it('runs a tool call Ollama left in the reply text as <tool_call> markup, without showing the markup', async () => {
    const reqs = ollamaAnswers(
      body({ content: `lemme look\n<tool_call>\n{"name": "visit", "arguments": {"ref": "${ISSUE_URL}"}}\n</tool_call>` }),
      body({ content: 'they want a monitor picker' }),
    );
    const res = await sendChatMessage({ characterId: CHAR, text: `what does ${ISSUE_URL} ask for` }, deps());
    expect(webRuns).toEqual([{ name: 'visit', input: { ref: ISSUE_URL } }]);
    expect(reqs).toHaveLength(2);
    const rows = await chatStoreRead(CHAR);
    expect(rows.some((r) => r.text.includes('tool_call'))).toBe(false);
    expect(res.replies.map((r) => r.text).join(' ')).toContain('monitor picker');
  });

  it('a text-only "I looked it up" reply is one request, runs nothing, and is not marked as a lookup', async () => {
    const reqs = ollamaAnswers(body({ content: 'i checked, it is a chat UI fix' }));
    await sendChatMessage({ characterId: CHAR, text: `open ${ISSUE_URL}` }, deps());
    expect(reqs).toHaveLength(1);
    expect(webRuns).toEqual([]);
    const rows = await chatStoreRead(CHAR);
    const reply = rows.find((r) => r.role === 'companion');
    expect(reply?.lookup).toBeUndefined();

    // Next turn: that line is in history with no lookup marker in front of
    // it, and the system prompt tells the model only marked lines were looked up.
    const next = ollamaAnswers(body({ content: 'honestly i did not check that' }));
    await sendChatMessage({ characterId: CHAR, text: 'are you sure?' }, deps());
    const msgs = next[0].messages;
    const history = JSON.stringify(msgs.slice(1));
    expect(history).toContain('chat UI fix');
    expect(history).not.toContain('came back here]');
    const system = String(msgs[0].content);
    expect(system).toContain('your line right after that note is what you found');
    expect(system).not.toContain('came back here]');
  });

  it('a real lookup from an earlier turn is marked in the next request', async () => {
    ollamaAnswers(
      body({ content: '', tool_calls: [{ function: { name: 'visit', arguments: { ref: ISSUE_URL } } }] }),
      body({ content: 'it wants a monitor picker' }),
    );
    await sendChatMessage({ characterId: CHAR, text: `open ${ISSUE_URL}` }, deps());
    const next = ollamaAnswers(body({ content: 'yep' }));
    await sendChatMessage({ characterId: CHAR, text: 'sure?' }, deps());
    const flat = JSON.stringify(next[0].messages);
    expect(flat).toContain(`[the page you opened (${ISSUE_URL}) came back here]`);
  });

  it('logs stage and outcome only, never the prompt or the page', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    ollamaAnswers(
      body({ content: '', tool_calls: [{ function: { name: 'search', arguments: { query: 'secret topic xyz' } } }] }),
      body({ content: 'found it' }),
    );
    await sendChatMessage({ characterId: CHAR, text: 'private question abc' }, deps());
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => /ollama call model=qwen3\.5:9b tools_offered=\d+ tools_sent=\d+ tool_calls=1 /.test(l))).toBe(true);
    expect(lines.some((l) => l.includes('web tools') && l.includes('ok=1 failed=0'))).toBe(true);
    expect(lines.some((l) => l.includes('continuation') && l.includes('hop=1'))).toBe(true);
    const all = lines.join('\n');
    expect(all).not.toContain('private question abc');
    expect(all).not.toContain('secret topic xyz');
    expect(all).not.toContain("today's top story");
  });
});

describe('sei#64: the clock rides the tail on a local Ollama turn', () => {
  it('keeps the system prompt identical across turns minutes apart and stamps only the latest message', async () => {
    const cfg = vi.mocked(loadConfig);
    cfg.mockImplementation(async () => ({ preferred_name: 'Player', ai_backend_kind: 'local', provider: 'ollama' }) as never);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-22T10:00:00'));
      const reqs = ollamaAnswers(body({ content: 'hey' }), body({ content: 'nice' }));
      await sendChatMessage({ characterId: CHAR, text: 'hi there' }, deps());
      vi.setSystemTime(new Date('2026-12-22T10:07:00'));
      await sendChatMessage({ characterId: CHAR, text: 'how was your day' }, deps());

      expect(reqs).toHaveLength(2);
      const sys = (r: ChatReq) => String(r.messages[0].content);
      expect(reqs[0].messages[0].role).toBe('system');
      // Same system text both turns, so Ollama can reuse the cached prefix past it.
      expect(sys(reqs[1])).toBe(sys(reqs[0]));
      expect(sys(reqs[0])).toContain('The current date and time is the "now" stamp at the end of the latest message.');
      expect(sys(reqs[0])).not.toMatch(/The current date and time is \w{3} \d/);
      const lastUser = (r: ChatReq) => String(r.messages[r.messages.length - 1].content);
      expect(lastUser(reqs[0])).toMatch(/hi there\n\n\[now: \w{3} 22 Dec 2026, 10:00\]\n\[They are fine[^\n]*\]$/);
      expect(lastUser(reqs[1])).toMatch(/how was your day\n\n\[now: \w{3} 22 Dec 2026, 10:07\]\n\[They are fine[^\n]*\]$/);
      // The earlier turn goes back without its stamp: history stays byte-stable.
      expect(reqs[1].messages.slice(1, -1).map((m) => String(m.content)).join('\n')).not.toContain('[now:');
    } finally {
      vi.useRealTimers();
      cfg.mockImplementation(async () => ({ preferred_name: 'Player' }) as never);
    }
  });

  it('offers quit_game only while she is in a game or waiting to join one', async () => {
    const reqs = ollamaAnswers(body({ content: 'hey' }), body({ content: 'ok' }));
    await sendChatMessage({ characterId: CHAR, text: 'hi' }, deps());
    await sendChatMessage({ characterId: CHAR, text: 'actually never mind' }, { ...deps(), waitingForWorld: () => true });
    const names = (r: ChatReq) => (r.tools ?? []).map((t) => t.function.name);
    expect(names(reqs[0])).not.toContain('quit_game');
    expect(names(reqs[0])).toEqual(expect.arrayContaining(['launch', 'remember', 'search', 'visit']));
    expect(names(reqs[1])).toContain('quit_game');
  });

  it('only for a local Ollama backend', () => {
    expect(usesLocalOllama({ provider: 'ollama' })).toBe(true);
    expect(usesLocalOllama({ ai_backend_kind: 'local', provider: 'ollama' })).toBe(true);
    expect(usesLocalOllama({ ai_backend_kind: 'cloud-proxy', provider: 'ollama' })).toBe(false);
    expect(usesLocalOllama({ ai_backend_kind: 'local', provider: 'anthropic' })).toBe(false);
    expect(usesLocalOllama({})).toBe(false);
  });
});
