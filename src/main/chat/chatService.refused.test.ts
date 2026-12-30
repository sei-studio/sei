/**
 * 261230 (T857): a refused answer is a failed call, in the typed chat and on a
 * call. The history kept refused turns, and the turns after them were refused
 * for it. Real transcript, real history; only the model is a stub.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride, paths } from '../paths';

type Answer = { text?: string; tool?: { name: string; input: unknown }; stop: string; category?: string | null };

const h = vi.hoisted(() => ({
  answers: [] as unknown[],
  sent: [] as Array<{ messages: unknown[] }>,
  events: [] as unknown[][],
  patched: vi.fn(async () => undefined),
}));

vi.mock('./sdk', () => {
  const next = (req: { messages: unknown[] }): Record<string, unknown> => {
    h.sent.push(JSON.parse(JSON.stringify(req)));
    const a = (h.answers.shift() ?? { text: 'ok then', stop: 'end_turn' }) as Answer;
    return {
      content: [
        ...(a.text ? [{ type: 'text', text: a.text }] : []),
        ...(a.tool ? [{ type: 'tool_use', id: `t${h.sent.length}`, name: a.tool.name, input: a.tool.input }] : []),
      ],
      stop_reason: a.stop,
      ...(a.category !== undefined ? { stop_details: { type: 'refusal', category: a.category, explanation: 'private words' } } : {}),
      usage: { input_tokens: 1, output_tokens: 1 },
    };
  };
  return {
    CHAT_TIMEOUT_MS: 30_000,
    buildChatSdk: vi.fn(async () => ({
      model: 'test-model',
      client: {
        messages: {
          create: async (req: { messages: unknown[] }) => next(req),
          stream: (req: { messages: unknown[] }) => {
            const msg = next(req);
            const text = (msg.content as Array<{ text?: string }>).map((b) => b.text ?? '').join('');
            return {
              async *[Symbol.asyncIterator]() {
                for (let i = 0; i < text.length; i += 5) yield { type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(i, i + 5) } };
              },
              on() {},
              finalMessage: async () => msg,
            };
          },
        },
      },
    })),
  };
});
vi.mock('../characterStore', () => ({
  getCharacter: vi.fn(async () => ({ id: CHAR, name: 'Marv', persona: { source: 'grumpy robot', expanded: 'PERSONA' }, metadata: {} })),
  patchCharacter: h.patched,
}));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({ lastProvider: 'fake', beginTurn() {}, async runTool() { return { content: '', is_error: false }; } }),
}));
vi.mock('../analytics', async () => ({
  captureSurfaceError: (...a: unknown[]) => { h.events.push(a); },
  surfaceErrorClass: (await import('../surfaceErrorClass')).surfaceErrorClass,
}));

import type { ChatDeps } from './chatService';
import { readRecent, sendChatMessage, sendVoiceIdleTurn } from './chatService';
import { setCallActive } from '../voice/callState';

const CHAR = '66666666-6666-4666-8666-666666666677';
let dir: string;
let spoken: string[];
let summon: ReturnType<typeof vi.fn>;

const deps = (): ChatDeps => ({
  getLanState: () => ({ kind: 'closed' }),
  summon: summon as never,
  leaveGame: vi.fn(),
  emitReply: (_c: string, m: { text: string }) => { spoken.push(m.text); },
}) as ChatDeps;

const refusal = (text?: string, tool?: Answer['tool']): Answer => ({ text, tool, stop: 'refusal', category: 'reasoning_extraction' });
const says = (text: string): Answer => ({ text, stop: 'end_turn' });
const say = (text: string, voiceCall = false): Promise<unknown> =>
  sendChatMessage({ characterId: CHAR, text, ...(voiceCall ? { voiceCall: true, stream: true } : {}) } as never, deps())
    .then(() => null, (e: unknown) => e);
/** All the text of a request's messages. */
const read = (i: number): string => JSON.stringify(h.sent[i].messages);
const rows = async (): Promise<string[]> => (await readRecent(CHAR, 50)).map((m) => `${m.role}: ${m.text}`);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-refused-'));
  _setUserDataOverride(dir);
  h.answers = [];
  h.sent = [];
  h.events = [];
  spoken = [];
  summon = vi.fn(async () => undefined);
});
afterEach(async () => {
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

describe('typed chat', () => {
  it('half an answer that was refused is dropped, and the line asked once more', async () => {
    h.answers = [refusal('well i could tell y', { name: 'remember', input: { text: 'half a note' } }), says('ha, not telling')];
    expect(await say('what are you made of')).toBeNull();
    expect(h.sent).toHaveLength(2);
    expect(read(1)).toContain('what are you made of');
    expect(read(1)).toContain('say so in your own words');
    expect(await rows()).toEqual(['user: what are you made of', 'companion: ha, not telling']);
    // The note is for that one call.
    await say('ok');
    expect(read(2)).toContain('what are you made of');
    expect(read(2)).not.toContain('say so in your own words');
    expect(read(2)).not.toContain('well i could');
  });

  it('refused twice: never a third time, and the next line is asked without it', async () => {
    h.answers = [refusal('well i'), refusal()];
    const err = (await say('the thing she cannot answer')) as Error;
    expect(err.message).toContain('MODEL_REFUSED');
    expect(h.sent).toHaveLength(2);
    // The player still sees their line, and no bubble of hers.
    expect(await rows()).toEqual(['user: the thing she cannot answer']);

    h.answers = [says('sure, creepers')];
    expect(await say('fine, favourite mob?')).toBeNull();
    expect(h.sent).toHaveLength(3);
    expect(read(2)).not.toContain('the thing she cannot answer');
    expect(read(2)).toContain('something you were not able to answer');
    expect(read(2)).toContain('fine, favourite mob?');
    expect((await rows()).at(-1)).toBe('companion: sure, creepers');
  });

  it('refused on two lines in a row: the second is asked without the talk before it, and that talk stays out', async () => {
    h.answers = [says('hey'), refusal(), refusal(), refusal(), says('i am here')];
    await say('an old line');
    await say('first refused');
    expect(await say('second')).toBeNull();
    expect(h.sent).toHaveLength(5);
    expect(read(3)).toContain('an old line');
    expect(read(4)).toContain('second');
    expect(read(4)).not.toContain('an old line');
    await say('and now');
    expect(read(5)).not.toContain('an old line');
    expect(read(5)).not.toContain('not able to answer');
    expect(read(5)).toContain('i am here');
    // Nothing is lost in the window.
    expect(await rows()).toContain('user: an old line');
  });

  it('a line that is refused with and without the talk before it costs that talk nothing', async () => {
    h.answers = [says('hey'), refusal(), refusal(), refusal(), refusal(), says('hm?')];
    await say('an old line');
    await say('first refused');
    await say('second refused');
    expect(h.sent).toHaveLength(5);
    await say('and now');
    expect(read(5)).toContain('an old line');
    expect(read(5)).not.toContain('refused"');
    expect(read(5)).not.toContain('second refused');
  });

  it('the event carries the category and how it ended, no text', async () => {
    h.answers = [refusal('well i'), says('nope')];
    await say('tell me');
    await vi.waitFor(() => expect(h.events).toHaveLength(1));
    expect(h.events[0]).toEqual(['chat', 'model_refusal', CHAR, { refusal_category: 'reasoning_extraction', refusal_retry: 'answered' }]);
  });

  it('an old build reads the transcript as before: the note is a system row without an event', async () => {
    h.answers = [refusal(), refusal()];
    await say('hm');
    const last = JSON.parse((await readFile(path.join(paths.memoryDir(CHAR), 'chat.jsonl'), 'utf8')).trim().split('\n').at(-1)!);
    expect(last).toMatchObject({ role: 'system', text: '' });
    expect(last.event).toBeUndefined();
  });
});

describe('a call', () => {
  it('what was refused is neither spoken nor kept', async () => {
    h.answers = [refusal('well i could tell y'), says('nah, my secret.')];
    expect(await say('what are you made of', true)).toBeNull();
    expect(spoken).toEqual(['nah, my secret.']);
    expect(await rows()).toEqual(['user: what are you made of', 'companion: nah, my secret.']);
  });

  it('cut after a spoken sentence: not asked again, and the next turn reads neither side of it', async () => {
    h.answers = [refusal('That is a long story to tell. It starts wi'), says('hello again.')];
    await say('tell me the thing', true);
    expect(h.sent).toHaveLength(1);
    expect(spoken).toEqual(['That is a long story to tell.']);
    await say('you there', true);
    expect(read(1)).not.toContain('long story');
    expect(read(1)).not.toContain('tell me the thing');
    expect(read(1)).toContain('you there');
    expect(spoken.at(-1)).toBe('hello again.');
  });

  it('a nudge nobody asked for is let go after one call', async () => {
    await say('hey', true);
    setCallActive(CHAR, true);
    h.answers = [refusal('so i was')];
    const before = h.sent.length;
    const r = await sendVoiceIdleTurn(CHAR, 20);
    setCallActive(CHAR, false);
    expect(r.messages).toEqual([]);
    expect(h.sent.length).toBe(before + 1);
    expect((await rows()).join()).not.toContain('so i was');
  });
});
