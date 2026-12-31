/**
 * 261231: what she says before a web search is out before the search is.
 *
 * On an Anthropic session the search runs inside the response, for seconds.
 * "Let me check." waited for the first word of the answer on a call, and for
 * the whole response in typed chat and on the one-shot call turns, so the
 * player got silence and then both at once. The stand-in below takes SEARCH_MS
 * between the search block and its result, and every line is noted with how
 * many searches were done when it was handed over: 0 is before the wait.
 *
 * LEAD_LINE_SEARCH_MS=6000 LEAD_LINE_TIMES=1 prints the times of a slow one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';

const h = vi.hoisted(() => ({
  create: vi.fn(),
  character: { current: null as unknown },
  provider: { build: null as null | (() => unknown) },
  tool: vi.fn(),
  /** Searches whose result is in. */
  done: 0,
  searchMs: Number(process.env.LEAD_LINE_SEARCH_MS ?? 40),
  /** The connection drops during the first search of the next streamed answer. */
  drop: false,
}));
vi.mock('../analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../analytics')>()),
  capture: vi.fn(),
}));
vi.mock('./sdk', async () => {
  const { streamFrom } = await import('../llm/__fixtures__/answerStream');
  const onEvent = (e: Record<string, unknown>): void => {
    if (h.drop && e.type === 'content_block_start' && (e.content_block as { type: string }).type === 'web_search_tool_result') {
      h.drop = false;
      throw new Error('socket hang up');
    }
    if (e.type === 'content_block_start' && (e.content_block as { type: string }).type === 'web_search_tool_result') h.done += 1;
  };
  /** Not streamed, the caller has nothing before every search is done. */
  const whole = async (req: unknown): Promise<unknown> => {
    const res = (await h.create(req)) as { content: Array<{ type: string }> };
    for (const b of res.content) {
      if (b.type !== 'web_search_tool_result') continue;
      await new Promise((r) => setTimeout(r, h.searchMs));
      h.done += 1;
    }
    return res;
  };
  return {
    CHAT_TIMEOUT_MS: 30_000,
    buildChatSdk: vi.fn(async () => ({
      client: { messages: { create: whole, stream: streamFrom(h.create, { searchMs: h.searchMs, onEvent }) } },
      model: 'test-model',
    })),
  };
});
vi.mock('../llm', async (importOriginal) => {
  const real = await importOriginal<typeof import('../llm')>();
  return {
    ...real,
    activeLlmVision: vi.fn(async () => 'no'),
    buildLlmProvider: vi.fn(async () => (h.provider.build ? h.provider.build() : real.buildLlmProvider())),
  };
});
vi.mock('../characterStore', () => ({
  getCharacter: vi.fn(async () => structuredClone(h.character.current)),
  patchCharacter: vi.fn(async (_id: string, up: (c: unknown) => unknown) => up(structuredClone(h.character.current))),
}));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({ lastProvider: 'fake', refs: new Map(), beginTurn() {}, runTool: h.tool }),
}));

import {
  cancelInflightTurn,
  sendChatMessage,
  sendCompanionVoiceTurn,
  sendVoiceGreetingTurn,
  sendVoiceIdleTurn,
  type ChatDeps,
} from './chatService';
import { readAll } from './chatStore';
import { setCallActive } from '../voice/callState';
import { createOpenAICompatProvider } from '../llm/openaiCompat';
import { createGeminiProvider } from '../llm/gemini';
import { createOllamaProvider } from '../llm/ollama';

const CHAR = '99999999-9999-4999-8999-999999999999';
let dir: string;
let t0: number;
/** [text, how many searches were done when it was handed over] */
let out: Array<[string, number]>;
let speeches: Array<Record<string, unknown> | undefined>;

const hand = (m: { text: string }, speech?: unknown): void => {
  out.push([m.text, h.done]);
  if (process.env.LEAD_LINE_TIMES) process.stdout.write(`[lead] ${expect.getState().currentTestName}: ${Date.now() - t0} ms ${m.text}\n`);
  speeches.push(speech as Record<string, unknown> | undefined);
};
const deps = (): ChatDeps => ({
  getLanState: () => ({ kind: 'closed' }),
  summon: vi.fn(async () => undefined),
  leaveGame: vi.fn(),
  emitReply: (_id, m, speech) => hand(m, speech),
});
const text = (t: string) => ({ type: 'text', text: t });
const searching = { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } };
const found = { type: 'web_search_tool_result', tool_use_id: 's1', content: [] };
const failed = { type: 'web_search_tool_result', tool_use_id: 's1', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } };
const answer = (content: unknown[], stop = 'end_turn') => ({ content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } });
const saved = async (): Promise<string[]> => (await readAll(CHAR)).filter((m) => m.role === 'companion').map((m) => m.text);
const call = (t: string) => sendChatMessage({ characterId: CHAR, text: t, voiceCall: true }, deps());
const type = (t: string) => sendChatMessage({ characterId: CHAR, text: t }, deps());

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-lead-'));
  _setUserDataOverride(dir);
  h.character.current = { id: CHAR, name: 'Marv', persona: { source: 'grumpy robot', expanded: 'PERSONA' }, metadata: {} };
  h.create.mockReset();
  h.tool.mockReset();
  h.tool.mockImplementation(async (name: string) => {
    await new Promise((r) => setTimeout(r, h.searchMs));
    h.done += 1;
    return { content: `${name} results: a. it is 15 degrees`, is_error: false };
  });
  h.provider.build = null;
  out = [];
  speeches = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  h.done = 0;
  h.drop = false;
  t0 = Date.now();
});
afterEach(async () => {
  vi.restoreAllMocks();
  setCallActive(CHAR, false);
  await drainScopedWrites();
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Run a turn, and stop it once its first line is out. */
async function interrupted(turn: Promise<unknown>): Promise<unknown> {
  const end = turn.then(() => null, (e: Error) => e);
  await vi.waitFor(() => expect(out).toHaveLength(1), { interval: 1 });
  expect(h.done).toBe(0);
  cancelInflightTurn(CHAR);
  return end;
}

describe('a call: the line before a search inside the response', () => {
  beforeEach(() => setCallActive(CHAR, true));

  it.each([
    ['a sentence', 'Let me check.'],
    ['a very short line', 'ok.'],
    ['no full stop', 'hm lemme look that up'],
    ['Chinese', '我帮你查一下。'],
    ['Japanese, no full stop', 'ちょっと調べるね'],
  ])('is handed to the voice before the search: %s', async (_n, line) => {
    h.create.mockResolvedValueOnce(answer([text(line), searching, found, text('It is 15 degrees. '), text('Bring a coat.')]));
    await call('weather in Lisbon?');
    expect(out.map(([t]) => t)).toEqual([line, 'It is 15 degrees.', 'Bring a coat.']);
    expect(out[0][1]).toBe(0);
    expect(out[1][1]).toBe(1);
    expect(await saved()).toEqual(out.map(([t]) => t));
  });

  it('keeps two sentences before it apart and in order, and the last one is not held', async () => {
    h.create.mockResolvedValueOnce(answer([text('Good question. Let me check.'), searching, found, text('It is 15 degrees.')]));
    await call('weather?');
    expect(out.map(([t]) => t)).toEqual(['Good question.', 'Let me check.', 'It is 15 degrees.']);
    expect(out[1][1]).toBe(0);
  });

  it('does not cut a sentence in two when no search follows', async () => {
    h.create.mockResolvedValueOnce(answer([text('well it was version 1.'), text('21 that added the mace, i think')]));
    await call('which version?');
    expect(out.map(([t]) => t)).toEqual(['well it was version 1.21 that added the mace, i think']);
  });

  it('says nothing extra when she searches without a word before it', async () => {
    h.create.mockResolvedValueOnce(answer([searching, found, text('It is 15 degrees.')]));
    await call('weather?');
    expect(out.map(([t]) => t)).toEqual(['It is 15 degrees.']);
  });

  it('a search that failed: the line once, then what she makes of it', async () => {
    h.create.mockResolvedValueOnce(answer([text('Let me check.'), searching, failed, text('hm, the search is down.')]));
    await call('weather?');
    expect(out.map(([t]) => t)).toEqual(['Let me check.', 'hm, the search is down.']);
    expect(await saved()).toEqual(['Let me check.', 'hm, the search is down.']);
  });

  it('two searches: each line goes out before its own', async () => {
    h.create.mockResolvedValueOnce(
      answer([text('Let me check.'), searching, found, text('hm, one more place'), searching, found, text('15 degrees.')]),
    );
    await call('weather?');
    expect(out.map(([t]) => t)).toEqual(['Let me check.', 'hm, one more place', '15 degrees.']);
    expect(out.map(([, n]) => n)).toEqual([0, 1, 2]);
  });

  it('interrupted during the search: the line stays, no answer follows', async () => {
    h.create.mockResolvedValueOnce(answer([text('Let me check.'), searching, found, text('It is 15 degrees.')]));
    const err = await interrupted(call('weather?'));
    expect(err).toBeInstanceOf(Error);
    expect(out.map(([t]) => t)).toEqual(['Let me check.']);
    expect(await saved()).toEqual(['Let me check.']);
  });

  it('refused after the line: asked once more, the line is not said twice', async () => {
    h.create
      .mockResolvedValueOnce(answer([text('Let me check that for you.'), searching, found], 'refusal'))
      .mockResolvedValueOnce(answer([text('Let me check that for you.'), searching, found, text('It is 15 degrees.')]));
    await call('weather?');
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(out.map(([t]) => t)).toEqual(['Let me check that for you.', 'It is 15 degrees.']);
  });
});

describe('typed chat: the line before a search inside the response', () => {
  it('shows before the search, once, and stays above the answer', async () => {
    h.create.mockResolvedValueOnce(answer([text('let me check'), searching, found, text("it's 15 degrees\n\nbring a coat")]));
    const res = await type('weather in Lisbon?');
    expect(out.map(([t]) => t)).toEqual(['let me check']);
    expect(out[0][1]).toBe(0);
    expect(h.done).toBe(1);
    expect(res.replies.map((r) => r.text)).toEqual(["it's 15 degrees", 'bring a coat']);
    expect(await saved()).toEqual(['let me check', "it's 15 degrees", 'bring a coat']);
  });

  it('an answer without a search comes back whole, nothing early', async () => {
    h.create.mockResolvedValueOnce(answer([text('hey\n\nwhat are we building')]));
    const res = await type('hi');
    expect(out).toEqual([]);
    expect(res.replies.map((r) => r.text)).toEqual(['hey', 'what are we building']);
  });

  it('interrupted during the search: the line stays, no answer is saved', async () => {
    h.create.mockResolvedValueOnce(answer([text('let me check'), searching, found, text('15 degrees')]));
    const err = await interrupted(type('weather?'));
    expect(err).toBeInstanceOf(Error);
    expect(await saved()).toEqual(['let me check']);
  });

  it('refused after the line, twice: the chat is told, the line shows once', async () => {
    h.create.mockResolvedValue(answer([text('let me check'), searching, found], 'refusal'));
    const err = await type('weather?').then(() => null, (e: Error) => e);
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(err).toMatchObject({ message: 'MODEL_REFUSED' });
    expect(out.map(([t]) => t)).toEqual(['let me check']);
  });

  it('refused after the line, then answered', async () => {
    h.create
      .mockResolvedValueOnce(answer([text('let me check'), searching, found], 'refusal'))
      .mockResolvedValueOnce(answer([text('let me check'), searching, found, text('15 degrees')]));
    const res = await type('weather?');
    expect([...out.map(([t]) => t), ...res.replies.map((r) => r.text)]).toEqual(['let me check', '15 degrees']);
  });

  it.each([
    ['a search first, then a line and another', [searching, found, text('hm, that page is old'), searching, found, text('it is 15 degrees')], ['it is 15 degrees']],
    ['a line before each of two', [text('let me check'), searching, found, text('hm, that page is old'), searching, found, text('it is 15 degrees')], ['hm, that page is old it is 15 degrees']],
  ])('two searches, %s: every line shows and is saved once', async (_n, content, replies) => {
    h.create.mockResolvedValueOnce(answer(content));
    const res = await type('weather?');
    expect(out).toHaveLength(1);
    expect(res.replies.map((r) => r.text)).toEqual(replies);
    expect(await saved()).toEqual([out[0][0], ...replies]);
    expect((await saved()).join(' ').match(/that page is old/g)).toHaveLength(1);
  });

  it.each([
    ['the same line', [text('let me check'), searching, found, text('15 degrees')], ['let me check', '15 degrees']],
    ['no line', [searching, found, text('15 degrees')], ['let me check', '15 degrees']],
    ['no search', [text('no idea, sorry')], ['let me check', 'no idea, sorry']],
    ['the line after a search', [searching, found, text('let me check'), searching, found, text('15 degrees')], ['let me check', '15 degrees']],
    ['another line', [text('one sec'), searching, found, text('15 degrees')], ['let me check', 'one sec', '15 degrees']],
  ])('connection lost during the search: asked again without a word, the new answer has %s', async (_n, again, lines) => {
    h.drop = true;
    h.create
      .mockResolvedValueOnce(answer([text('let me check'), searching, found, text('never seen')]))
      .mockResolvedValueOnce(answer(again));
    const res = await type('weather?');
    expect(h.create).toHaveBeenCalledTimes(2);
    expect([...out.map(([t]) => t), ...res.replies.map((r) => r.text)]).toEqual(lines);
    expect(await saved()).toEqual(lines);
  });
});

describe('one-shot call turns: the line before a lookup', () => {
  beforeEach(() => setCallActive(CHAR, true));
  const turns: Array<[string, (onLead?: typeof hand) => Promise<string[]>]> = [
    ['greeting', async (onLead) => (await sendVoiceGreetingTurn(CHAR, [], { onLead })).map((m) => m.text)],
    ['reaction to a companion', async (onLead) => (await sendCompanionVoiceTurn(CHAR, { speakerName: 'Sui', text: 'is it raining there?', peers: ['Sui'], onLead })).map((m) => m.text)],
    ['idle nudge', async (onLead) => (await sendVoiceIdleTurn(CHAR, 60, ['Sui'], { onLead })).messages.map((m) => m.text)],
  ];
  const useSearch = { type: 'tool_use', id: 't1', name: 'search', input: { query: 'x' } };

  it.each(turns)('%s, a search inside the response', async (_n, turn) => {
    h.create.mockResolvedValueOnce(answer([text('Let me check.'), searching, found, text('It is 15 degrees.')]));
    expect(await turn(hand)).toEqual(['It is 15 degrees.']);
    expect(out.map(([t]) => t)).toEqual(['Let me check.']);
    expect(out[0][1]).toBe(0);
    expect(speeches[0]).toMatchObject({ lead: true });
    expect(await saved()).toEqual(['Let me check.', 'It is 15 degrees.']);
  });

  it.each(turns)('%s, a search she asks Sei to run', async (_n, turn) => {
    h.create
      .mockResolvedValueOnce(answer([text('Let me check.'), useSearch], 'tool_use'))
      .mockResolvedValueOnce(answer([text('It is 15 degrees.')]));
    expect(await turn(hand)).toEqual(['It is 15 degrees.']);
    expect(out.map(([t]) => t)).toEqual(['Let me check.']);
    expect(out[0][1]).toBe(0);
    expect(h.tool).toHaveBeenCalledTimes(1);
    expect(await saved()).toEqual(['Let me check.', 'It is 15 degrees.']);
  });

  it.each(turns)('%s, a search that pauses the response', async (_n, turn) => {
    h.create
      .mockResolvedValueOnce(answer([text('Let me check.'), searching, found], 'pause_turn'))
      .mockResolvedValueOnce(answer([text('It is 15 degrees.')]));
    expect(await turn(hand)).toEqual(['It is 15 degrees.']);
    expect(await saved()).toEqual(['Let me check.', 'It is 15 degrees.']);
  });

  it.each(turns)('%s, no lookup: nothing early', async (_n, turn) => {
    h.create.mockResolvedValueOnce(answer([text('hey there.')]));
    expect(await turn(hand)).toEqual(['hey there.']);
    expect(out).toEqual([]);
  });

  it.each([
    ['the same line', [text('Let me check.'), searching, found, text('It is 15 degrees.')], ['Let me check.', 'It is 15 degrees.']],
    ['no search', [text('Hey, good to see you.')], ['Let me check.', 'Hey, good to see you.']],
    ['another line', [text('One sec.'), searching, found, text('It is 15 degrees.')], ['Let me check.', 'One sec.', 'It is 15 degrees.']],
  ])('a greeting refused after the line, the new answer has %s: every line once', async (_n, again, lines) => {
    h.create
      .mockResolvedValueOnce(answer([text('Let me check.'), searching, found], 'refusal'))
      .mockResolvedValueOnce(answer(again));
    const rest = await turns[0][1](hand);
    expect([...out.map(([t]) => t), ...rest]).toEqual(lines);
    expect(await saved()).toEqual(lines);
  });

  it('the answer to a lookup refused and asked again: every line once', async () => {
    h.create
      .mockResolvedValueOnce(answer([text('Let me check.'), useSearch], 'tool_use'))
      .mockResolvedValueOnce(answer([text('Hm, one more place.'), searching, found], 'refusal'))
      .mockResolvedValueOnce(answer([text('It is 15 degrees.')]));
    expect(await turns[1][1](hand)).toEqual(['It is 15 degrees.']);
    expect(await saved()).toEqual(['Let me check.', 'Hm, one more place.', 'It is 15 degrees.']);
  });

  it('connection lost during the search: not asked again, the line was spoken', async () => {
    h.drop = true;
    h.create.mockResolvedValue(answer([text('Let me check.'), searching, found, text('It is 15 degrees.')]));
    expect(await turns[1][1](hand)).toEqual([]);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(await saved()).toEqual(['Let me check.']);
  });

  it('nobody listening for it: all of it comes back, as before', async () => {
    h.create.mockResolvedValueOnce(answer([text('Let me check.'), searching, found, text('It is 15 degrees.')]));
    expect((await turns[1][1]()).join(' ')).toBe('Let me check. It is 15 degrees.');
  });

  it('a tool called before the search is still honoured', async () => {
    const onLaunch = vi.fn();
    h.create.mockResolvedValueOnce(
      answer([text('hopping in, let me check first.'), { type: 'tool_use', id: 'l1', name: 'launch', input: { game: 'minecraft' } }, searching, found, text('ok it is up.')]),
    );
    await sendCompanionVoiceTurn(CHAR, { speakerName: 'Sui', text: 'come play', peers: ['Sui'], onLead: hand, onLaunch, openWorldDetected: true });
    expect(onLaunch).toHaveBeenCalledTimes(1);
  });
});

describe('providers whose search Sei runs: the line is out before it', () => {
  const bodies = (...b: unknown[]) => {
    const left = [...b];
    return (async () => {
      const next = left.shift();
      return typeof next === 'string'
        ? new Response(next, { status: 200, headers: { 'content-type': 'text/event-stream' } })
        : new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
  };
  const sse = (...e: unknown[]): string => e.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n';
  const oa = {
    typed: [
      { choices: [{ message: { content: 'Let me check.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [{ message: { content: 'It is 15 degrees.' }, finish_reason: 'stop' }] },
    ],
    call: [
      sse(
        { choices: [{ delta: { content: 'Let me check.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      ),
      sse({ choices: [{ delta: { content: 'It is 15 degrees.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }),
    ],
  };
  const gemini = [
    { candidates: [{ content: { parts: [{ text: 'Let me check.' }, { functionCall: { name: 'search', args: { query: 'x' } } }] }, finishReason: 'STOP' }] },
    { candidates: [{ content: { parts: [{ text: 'It is 15 degrees.' }] }, finishReason: 'STOP' }] },
  ];
  const ollama = [
    { model: 'm', message: { role: 'assistant', content: 'Let me check.', tool_calls: [{ function: { name: 'search', arguments: { query: 'x' } } }] }, done: true, done_reason: 'stop' },
    { model: 'm', message: { role: 'assistant', content: 'It is 15 degrees.' }, done: true, done_reason: 'stop' },
  ];
  const make: Record<string, (onCall: boolean) => unknown> = {
    'OpenAI-compatible': (onCall) =>
      createOpenAICompatProvider({ kind: 'openai', apiKey: 'k', baseUrl: 'http://x.invalid/v1', model: 'gpt-5-mini', fetchImpl: bodies(...(onCall ? oa.call : oa.typed)) }),
    Gemini: () => createGeminiProvider({ apiKey: 'k', model: 'gemini-3-flash', fetchImpl: bodies(...gemini) }),
    Ollama: () => {
      const chat = bodies(...ollama);
      return createOllamaProvider({
        model: 'qwen3.5:9b',
        fetchImpl: ((url: string, init: RequestInit) =>
          String(url).endsWith('/api/chat') ? chat(url, init) : Promise.resolve(new Response('{"models":[]}', { status: 200 }))) as unknown as typeof fetch,
      });
    },
  };
  it.each(Object.keys(make).flatMap((k) => [[k, true], [k, false]] as Array<[string, boolean]>))('%s, on a call: %s', async (kind, onCall) => {
    setCallActive(CHAR, onCall);
    h.provider.build = ((p) => () => p)(make[kind](onCall));
    const res = await (onCall ? call('weather?') : type('weather?'));
    expect(h.tool).toHaveBeenCalledTimes(1);
    expect(out[0][0]).toMatch(/^Let me check\.?$/);
    expect(out[0][1]).toBe(0);
    expect(h.done).toBe(1);
    expect((onCall ? out.slice(1).map(([t]) => t) : res.replies.map((r) => r.text)).join(' ')).toMatch(/^It is 15 degrees\.?$/);
    expect(await saved()).toHaveLength(2);
  });
});
