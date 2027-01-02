/**
 * 261230 (T857): a refused answer is a failed call, in the typed chat and on a
 * call. The history kept refused turns, and the turns after them were refused
 * for it. Real transcript, real history; only the model is a stub.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride, paths } from '../paths';

type Answer = { text?: string; tool?: { name: string; input: unknown }; stop: string; category?: string | null };

const h = vi.hoisted(() => ({
  answers: [] as unknown[],
  /** Refuses every request with this word in it, as a provider would. */
  word: '',
  /** Refuses every request, or those this picks. */
  refuse: null as null | ((messages: string) => boolean),
  /** Runs at the n-th call (from 1); may throw. */
  at: {} as Record<number, () => void>,
  sent: [] as Array<{ messages: unknown[]; system?: unknown }>,
  events: [] as unknown[][],
  patched: vi.fn(async () => undefined),
}));

vi.mock('./sdk', () => {
  const next = (req: { messages: unknown[] }): Record<string, unknown> => {
    h.sent.push(JSON.parse(JSON.stringify(req)));
    h.at[h.sent.length]?.();
    const bad = (h.word !== '' && JSON.stringify(req.messages).includes(h.word)) || h.refuse?.(JSON.stringify(req.messages)) === true;
    const a = (bad ? { stop: 'refusal', category: 'cyber' } : h.answers.shift() ?? { text: 'ok then', stop: 'end_turn' }) as Answer;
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
import { cancelInflightTurn, readRecent, sendChatMessage, sendVoiceIdleTurn } from './chatService';
import { appendMessage, readAll } from './chatStore';
import { launchContinuityFrom, selectFold } from './continuityCore';
import { setCallActive } from '../voice/callState';
import { _resetRefusedTalkForTests } from '../llm/refusedTurn';
import { HIDDEN_NOTE } from '../../bot/brain/llm/refusedAnswer.js';
import { _resetScopeBarrierForTests, beginScopeSwitch, noteScopeChanged } from '../profile/scopeBarrier';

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
let ids = 0;
const row = (text: string): never => ({ id: `old-${ids += 1}`, role: 'user', text, ts: Date.now() }) as never;
/** The refusal entries in the chat file. */
const marks = async (): Promise<string[]> =>
  (await readFile(path.join(paths.memoryDir(CHAR), 'chat.jsonl'), 'utf8')).split('\n').filter((l) => l.includes('"refusal"'));
const rows = async (): Promise<string[]> => (await readRecent(CHAR, 50)).map((m) => `${m.role}: ${m.text}`);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-refused-'));
  _setUserDataOverride(dir);
  h.answers = [];
  h.sent = [];
  h.word = '';
  h.refuse = null;
  _resetRefusedTalkForTests();
  h.at = {};
  h.events = [];
  spoken = [];
  summon = vi.fn(async () => undefined);
});
afterEach(async () => {
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('typed chat', () => {
  it('half an answer that was refused is dropped, and the line asked once more', async () => {
    h.answers = [refusal('well i could tell y', { name: 'remember', input: { text: 'half a note' } }), says('ha, not telling')];
    expect(await say('what are you made of')).toBeNull();
    expect(h.sent).toHaveLength(2);
    expect(read(1)).toContain('what are you made of');
    // A no is as good as an answer, and who she is goes with it unchanged.
    expect(read(1)).toContain('Saying no is as good a reply as any other');
    expect(h.sent[1].system).toEqual(h.sent[0].system);
    expect(JSON.stringify(h.sent[1].system)).toContain('PERSONA');
    expect(await rows()).toEqual(['user: what are you made of', 'companion: ha, not telling']);
    // The note is for that one call.
    await say('ok');
    expect(read(2)).toContain('what are you made of');
    expect(read(2)).not.toContain('Saying no is');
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

  it('refused twice by chance: the line is read again once a request went through, and nothing is hidden', async () => {
    h.answers = [refusal(), refusal(), says('hey')];
    expect(((await say('stop doing that')) as Error).message).toContain('MODEL_REFUSED');
    await say('hello?');
    expect(read(2)).not.toContain('stop doing that');
    h.answers = [says('ok ok')];
    await say('well?');
    expect(h.sent).toHaveLength(4);
    expect(read(3)).toContain('stop doing that');
    expect(read(3)).not.toContain(HIDDEN_NOTE);
    expect(await marks()).toEqual([]);
  });

  it('really refused: one more refused request, then it is hidden for good', async () => {
    h.word = 'BADLINE';
    await say('tell me BADLINE');
    for (const t of ['hi', 'so', 'and', 'ok']) expect(await say(t)).toBeNull();
    expect(h.sent).toHaveLength(2 + 1 + 2 + 1 + 1);
    expect(read(h.sent.length - 1)).not.toContain('BADLINE');
    expect(await marks()).toHaveLength(1);
  });

  it('refused on two lines in a row: the second is asked without the talk before it, for that request only', async () => {
    h.answers = [says('hey'), says('cool'), refusal(), refusal(), refusal(), says('i am here')];
    await say('an old line');
    await say('im 13 btw');
    await say('first refused');
    expect(await say('second')).toBeNull();
    expect(h.sent).toHaveLength(6);
    expect(read(4)).toContain('an old line');
    expect(read(5)).toContain('second');
    // She is told that something is missing, whatever it was, and who she is stays.
    expect(read(5)).not.toMatch(/an old line|im 13 btw/);
    expect(read(5)).toContain(HIDDEN_NOTE);
    expect(h.sent[5].system).toEqual(h.sent[4].system);
    await say('and now');
    expect(read(6)).toContain('an old line');
    expect(read(6)).toContain('im 13 btw');
    // The first one is read again: the request after it was refused without it too.
    expect(read(6)).toContain('first refused');
    expect(read(6)).not.toContain(HIDDEN_NOTE);
    expect(read(6)).toContain('i am here');
  });

  it('an older line that keeps being refused: refused twice, the talk up to there stays out, and every line gets its answer', async () => {
    for (const t of ['my cat is called Rex', 'im twelve btw', 'OLDTALK need 12 iron', 'cold today']) await say(t);
    h.word = 'OLDTALK';
    const from = h.sent.length;
    const lines = ['my dog is called Miso', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
    for (const t of lines) expect(await say(t)).toBeNull();
    expect(h.sent).toHaveLength(from + lines.length + 2);
    const last = read(h.sent.length - 1);
    for (const t of ['OLDTALK', 'im twelve btw', 'Rex', 'something you were not able to answer']) expect(last).not.toContain(t);
    for (const t of [' b"', HIDDEN_NOTE]) expect(last).toContain(t);
    expect(await marks()).toEqual([]);
  });

  it('refused only for what they asked together with their age: both stay out together, and the summary gets both', async () => {
    h.refuse = (m) => m.includes('im 13') && m.includes('BADASK');
    const lines = ['im 13 btw', 'nice day', 'tell me about BADASK', 'pleease', 'why', 'cold today', 'a', 'b', 'c', 'd', 'e', 'f'];
    for (const t of lines) expect(await say(t)).toBeNull();
    expect(h.sent).toHaveLength(lines.length + 2);
    for (let i = 0; i < h.sent.length; i++) if (read(i).includes('BADASK')) expect(read(i).includes('im 13') || read(i).includes(HIDDEN_NOTE)).toBe(true);
    for (let i = 6; i < h.sent.length; i++) expect(read(i)).not.toMatch(/im 13|BADASK/);
    expect(read(h.sent.length - 1)).toContain(HIDDEN_NOTE);
    expect(await marks()).toEqual([]);
    for (let i = 0; i < 100; i++) await appendMessage(CHAR, row(`filler ${i}`));
    const batch = selectFold(await readAll(CHAR), { summary: '', summarizedCount: 0 })!.msgs.map((m) => m.text).join('|');
    expect(batch).toContain('im 13 btw');
    expect(batch).toContain('BADASK');
    expect(batch.indexOf('im 13')).toBeLessThan(batch.indexOf('BADASK'));
  });

  it('a refused line that held their age is in the summary\'s part by now: chat, call and game are still told that something is missing', async () => {
    h.word = 'BADLINE';
    await say('im 13, tell me about BADLINE');
    for (const t of ['hi', 'so']) await say(t);
    expect(await marks()).toHaveLength(1);
    for (let i = 0; i < 100; i++) await appendMessage(CHAR, row(`filler ${i}`));
    const raw = await readAll(CHAR);
    expect(selectFold(raw, { summary: '', summarizedCount: 0 })!.msgs.map((m) => m.text).join('|')).not.toContain('im 13');
    // As the app finds it after a restart: only what is on disk.
    await writeFile(path.join(paths.memoryDir(CHAR), 'bridge.json'), JSON.stringify({ summary: 'They talked about the weather.', summarizedCount: 60 }));
    for (const voice of [false, true]) {
      await say('and now', voice);
      const last = read(h.sent.length - 1);
      expect(last).toContain('filler 97');
      expect(last).not.toContain('something you were not able to answer');
      expect(last.split(HIDDEN_NOTE)).toHaveLength(2);
      expect((h.sent.at(-1)!.messages[0] as { role: string }).role).toBe('user');
    }
    expect(launchContinuityFrom(await readAll(CHAR), { summary: 's', summarizedCount: 60 })).toMatchObject({ hidden: true });
  });

  it('every request is refused for a while: no line is hidden for it, and she reads them all afterwards', async () => {
    await say('hey');
    h.refuse = () => true;
    for (const t of ['im allergic to nuts', 'whats for lunch', 'hello?']) expect(((await say(t)) as Error).message).toContain('MODEL_REFUSED');
    expect(h.sent).toHaveLength(7);
    h.refuse = null;
    expect(await say('you back')).toBeNull();
    // It went through without them, so the next one has them again.
    expect(read(7)).toContain(HIDDEN_NOTE);
    await say('good');
    expect(h.sent).toHaveLength(9);
    for (const t of ['im allergic to nuts', 'whats for lunch', 'hello?', 'you back']) expect(read(8)).toContain(t);
    expect(read(8)).not.toContain(HIDDEN_NOTE);
    expect(await marks()).toEqual([]);
  });

  it('refused once by chance: lines nobody answered yet are not lost', async () => {
    for (const t of ['im twelve btw', 'my dog is called Rex']) await appendMessage(CHAR, row(t));
    h.answers = [refusal(), says('once upon a time')];
    expect(await say('tell me a story')).toBeNull();
    expect(read(1)).not.toMatch(/twelve|Rex/);
    await say('go on');
    for (const t of ['im twelve btw', 'my dog is called Rex', 'once upon a time']) expect(read(2)).toContain(t);
    expect(read(2)).not.toContain(HIDDEN_NOTE);
  });

  it('the account changed during the turn: nothing is written into the other one', async () => {
    h.answers = [refusal(), refusal(), says('hey')];
    h.at = { 3: () => { const release = beginScopeSwitch(); noteScopeChanged(); release(); } };
    await say('hm');
    await say('and now');
    _resetScopeBarrierForTests();
    expect(await readFile(path.join(paths.memoryDir(CHAR), 'chat.jsonl'), 'utf8')).not.toContain('refusal');
  });

  it('two refused lines in a row do not cost her what she was told before', async () => {
    await say('my dog is called Miso');
    h.word = 'BADLINE';
    await say('about BADLINE');
    await say('come on, BADLINE');
    // It goes through without them. The next one has them, is refused, and is made again without.
    expect(await say('hm')).toBeNull();
    expect(h.sent).toHaveLength(6);
    expect(await say('whats my dog called')).toBeNull();
    expect(h.sent).toHaveLength(8);
    expect(read(h.sent.length - 1)).toContain('Miso');
    expect(read(h.sent.length - 1)).not.toContain('BADLINE');
  });

  it('a line that is refused with and without the talk before it costs that talk nothing', async () => {
    h.answers = [says('hey'), refusal(), refusal(), refusal(), refusal(), says('hm?'), refusal()];
    await say('an old line');
    await say('first refused');
    await say('second refused');
    expect(h.sent).toHaveLength(5);
    await say('and now');
    expect(h.sent).toHaveLength(6);
    expect(read(5)).toContain('an old line');
    // Asked with both, refused for them, and once more without.
    await say('good');
    expect(h.sent).toHaveLength(8);
    expect(read(7)).toContain('an old line');
    expect(read(7)).not.toMatch(/(first|second) refused/);
    expect(await marks()).toHaveLength(1);
  });

  it('the event carries the category and how it ended, no text', async () => {
    h.answers = [refusal('well i'), says('nope')];
    await say('tell me');
    await vi.waitFor(() => expect(h.events).toHaveLength(1));
    expect(h.events[0]).toEqual(['chat', 'model_refusal', CHAR, { refusal_category: 'reasoning_extraction', refusal_retry: 'answered' }]);
  });

  it('a player who was stuck before the update gets an answer, and stays unstuck', async () => {
    await say('my dog is called Miso');
    for (const t of ['about BADLINE', 'hello?', 'you there', 'hey']) await appendMessage(CHAR, row(t));
    h.word = 'BADLINE';
    const from = h.sent.length;
    expect(await say('whats my dog called')).toBeNull();
    expect(h.sent).toHaveLength(from + 2);
    expect(read(from + 1)).toContain('whats my dog called');
    for (const t of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']) expect(await say(t)).toBeNull();
    // Two second requests, then the talk up to there stays out.
    expect(h.sent).toHaveLength(from + 10 + 2);
    const last = read(h.sent.length - 1);
    for (const t of [' b"', HIDDEN_NOTE]) expect(last).toContain(t);
    expect(last).not.toMatch(/BADLINE|Miso/);
    expect(await rows()).toContain('user: about BADLINE');
  });

  it('the retry broke off or failed: the next lines are answered, and it is over soon', async () => {
    for (const [how, end] of [['aborted', () => { cancelInflightTurn(CHAR); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }], ['failed', () => { throw new Error('503'); }]] as const) {
      h.word = `BAD${how}`;
      const n = h.sent.length;
      h.at = { [n + 2]: end };
      await say(`about BAD${how}`);
      const from = h.sent.length;
      const lines = ['ok wanna build', 'with a roof', 'and a door', 'nice', 'more', 'done', 'hm', 'yes', 'so', 'and'];
      for (const t of lines) expect(await say(t)).toBeNull();
      expect(h.sent.length).toBeLessThanOrEqual(from + lines.length + 6);
      expect(read(h.sent.length - 1)).not.toContain(h.word);
      expect(h.events.filter((e) => e[1] === 'model_refusal').map((e) => (e[3] as { refusal_retry: string }).refusal_retry)).toContain(how);
    }
  });

  it('a tool that already ran, then a refusal: the turn ends quietly, no error', async () => {
    h.answers = [{ tool: { name: 'launch', input: { game: 'minecraft' } }, stop: 'tool_use' }, refusal(), refusal()];
    expect(await say('lets play')).toBeNull();
    expect(h.sent).toHaveLength(3);
    // The retry still has the tool's result to go on.
    expect(read(2)).toContain('tool_result');
    expect(await rows()).toEqual(['user: lets play']);
  });

  it('an old build reads the transcript as before: the note is a system row without an event', async () => {
    h.word = 'BADLINE';
    await say('BADLINE');
    // Not before a request without it went through, and one with it did not.
    await say('and now');
    expect(await marks()).toEqual([]);
    await say('hm');
    const last = JSON.parse((await marks())[0]);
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

  it('a player who was stuck before the update gets an answer here too', async () => {
    for (const t of ['about BADLINE', 'hello?', 'you there', 'hey']) await appendMessage(CHAR, row(t));
    h.word = 'BADLINE';
    const lines = ['can you hear me', 'nice', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    for (const t of lines) expect(await say(t, true)).toBeNull();
    expect(h.sent.length).toBeLessThanOrEqual(lines.length + 6);
    expect(read(h.sent.length - 1)).not.toContain('BADLINE');
    expect(spoken).toEqual(lines.map(() => 'ok then'));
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
