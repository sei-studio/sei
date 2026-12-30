/**
 * 261230 (T857): a refused answer on Backseat is a failed call. Real transcript
 * and real history in a temp folder; only the model is a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';
import type { ChatMessage } from '../../shared/ipc';

// Up to 60 spoken lines in one test, each through the real transcript on disk.
vi.setConfig({ testTimeout: 30_000 });

const h = vi.hoisted(() => ({
  word: '',
  answers: [] as Array<{ text: string; refused?: boolean; tool?: { name: string; input: unknown } }>,
  sent: [] as unknown[],
  spoken: [] as string[],
  events: [] as unknown[][],
  remembered: [] as unknown[],
}));

const flushNow = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({
  capture: () => {},
  captureSurfaceError: (...a: unknown[]) => { h.events.push(a); },
  surfaceErrorClass: () => 'x',
}));
vi.mock('../configStore', () => ({ loadConfig: async () => ({}) }));
vi.mock('../characterStore', () => ({
  getCharacter: async () => ({ name: 'Sui', persona: { expanded: 'Sui persona' }, metadata: {} }),
}));
vi.mock('../chat/sdk', () => ({ CHAT_TIMEOUT_MS: 1000 }));
vi.mock('../llm', () => ({
  activeLlmVision: async () => 'yes',
  buildLlmProvider: async () => ({
    kind: 'anthropic',
    model: 'test',
    streaming: true,
    call: async (p: { messages: unknown[]; onTextDelta?: (d: string) => void }) => {
      h.sent.push(JSON.parse(JSON.stringify(p.messages)));
      const bad = h.word !== '' && JSON.stringify(p.messages).includes(h.word);
      const a: (typeof h.answers)[number] = bad ? { text: '', refused: true } : h.answers.shift() ?? { text: '<seen>x</seen> Okay then.' };
      if (p.onTextDelta) {
        for (let i = 0; i < a.text.length; i += 4) {
          p.onTextDelta(a.text.slice(i, i + 4));
          await flushNow();
        }
      }
      await flushNow();
      return {
        content: [
          ...(a.text ? [{ type: 'text', text: a.text }] : []),
          ...(a.tool ? [{ type: 'tool_use', id: 't1', name: a.tool.name, input: a.tool.input }] : []),
        ],
        toolUses: [],
        text: a.text,
        usage: { input_tokens: 1, output_tokens: 1 },
        stopReason: a.refused ? 'refusal' : 'end_turn',
        ...(a.refused ? { refusalCategory: 'none' } : {}),
      };
    },
  }),
}));
vi.mock('../chat/chatPrompts', () => ({
  buildSystemBlocks: () => [],
  markMessageCached: () => {},
  clockTailNote: () => '[now: test]',
  REMEMBER_TOOL: { name: 'remember', description: '', input_schema: { type: 'object', properties: {} } },
}));
vi.mock('../chat/chatService', async () => ({
  toMessages: (await import('../chat/transcript')).toMessages,
  isSilenceFiller: (t: string) => t.trim() === '(silence)',
  splitReply: (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean),
}));
vi.mock('../chat/continuity', () => ({
  readChatContext: async (id: string) => ({ summary: '', history: await (await import('../chat/chatStore')).readAll(id) }),
  foldIfDue: async () => {},
}));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: async () => '' }));
vi.mock('../../bot/brain/memory/memoryLog.js', () => ({
  appendMemory: async (...a: unknown[]) => { h.remembered.push(a); },
  humanizeMemoryStamps: (t: string) => t,
}));
vi.mock('./backseatLog', () => ({
  createBackseatLog: async () => ({ line: () => {}, close: async () => {} }),
  NULL_BACKSEAT_LOG: { line: () => {}, close: async () => {} },
}));

import { _setUserDataOverride } from '../paths';
import { appendMessage, readAll } from '../chat/chatStore';
import { _resetRefusedTalkForTests } from '../llm/refusedTurn';
import { HIDDEN_NOTE } from '../../bot/brain/llm/refusedAnswer.js';
import { endBackseat, handleTick, initBackseatService, startBackseat } from './backseatService';

const CH = '66666666-6666-4666-8666-666666666688';
const SEEN = '<seen>a knight on a bridge</seen> ';
let dir: string;
let now = 70_000_000;

function tick(extra: Partial<BackseatTick> & Pick<BackseatTick, 'kind'>): Promise<BackseatTickOutcome> {
  now += 60_000;
  vi.setSystemTime(now);
  return handleTick({ characterId: CH, grid: 'data:image/jpeg;base64,AAAA', capturedAt: now, frameAges: [0], ...extra });
}
const says = (text: string): Promise<BackseatTickOutcome> => tick({ kind: 'user', text, mic: { ttsGapMs: null } });
const read = (i: number): string => JSON.stringify(h.sent.at(i));
const rows = async (): Promise<string[]> => (await readAll(CH)).filter((m) => m.role !== 'system').map((m) => `${m.role}: ${m.text}`);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-backseat-refused-'));
  _setUserDataOverride(dir);
  vi.useFakeTimers({ toFake: ['Date'] });
  now += 10 * 60_000;
  vi.setSystemTime(now);
  h.answers = [{ text: `${SEEN}Hello there.` }];
  initBackseatService({
    pushChatMessage: (_c: string, m: ChatMessage) => { if (m.role === 'companion') h.spoken.push(m.text); },
    pushState: () => {},
    pushLine: () => {},
    requestClip: () => {},
    isCallActive: () => true,
  });
  await startBackseat(CH, 'window:1:0', 'Game', 'voice');
  await flushNow();
  h.sent = [];
  h.spoken = [];
  h.events = [];
  h.remembered = [];
  h.answers = [];
  h.word = '';
  _resetRefusedTalkForTests();
});
afterEach(async () => {
  await endBackseat(CH);
  vi.useRealTimers();
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

describe('a refused answer on Backseat (261230)', () => {
  it('half a line and its tool calls are dropped, and the player is answered on the second try', async () => {
    h.answers = [
      { text: `${SEEN}Well i could te`, refused: true, tool: { name: 'remember', input: { text: 'half a note' } } },
      { text: `${SEEN}Not telling you.` },
    ];
    expect(await says('what are you made of')).toBe('spoke');
    await flushNow();
    expect(h.sent).toHaveLength(2);
    expect(h.spoken).toEqual(['Not telling you.']);
    expect(h.remembered).toEqual([]);
    expect(h.events).toEqual([['backseat', 'model_refusal', CH, { refusal_category: 'none', refusal_retry: 'answered' }]]);
  });

  it('refused twice: nothing is spoken, no third call, and the next answer is asked without the line', async () => {
    h.answers = [{ text: '', refused: true }, { text: `${SEEN}Well i`, refused: true }, { text: `${SEEN}Go left.` }];
    await says('the thing she cannot answer');
    await flushNow();
    expect(h.sent).toHaveLength(2);
    expect(h.spoken).toEqual([]);
    expect(await says('left or right')).toBe('spoke');
    await flushNow();
    expect(h.sent).toHaveLength(3);
    expect(read(-1)).not.toContain('the thing she cannot answer');
    expect(read(-1)).toContain('left or right');
    expect(h.spoken).toEqual(['Go left.']);
    expect(await rows()).toContain('user: the thing she cannot answer');
  });

  it('cut after a spoken sentence: not asked again, and the next turn does not read it', async () => {
    h.answers = [{ text: `${SEEN}That is a long story to tell. It starts wi`, refused: true }, { text: `${SEEN}Yep.` }];
    await says('tell me the thing');
    await flushNow();
    expect(h.sent).toHaveLength(1);
    expect(h.spoken).toEqual(['That is a long story to tell.']);
    await says('you there');
    await flushNow();
    expect(read(-1)).not.toContain('long story');
    expect(read(-1)).not.toContain('tell me the thing');
  });

  it('a player who was stuck before the update gets an answer, and stays unstuck', async () => {
    await appendMessage(CH, { id: 'o1', role: 'companion', text: 'hey', ts: now } as ChatMessage);
    for (const [i, text] of ['about BADLINE', 'hello?', 'you there'].entries()) await appendMessage(CH, { id: `s${i}`, role: 'user', text, ts: now } as ChatMessage);
    h.word = 'BADLINE';
    expect(await says('left or right')).toBe('spoke');
    await flushNow();
    expect(h.sent).toHaveLength(2);
    expect(read(-1)).toContain(HIDDEN_NOTE);
    for (const text of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']) expect(await says(text)).toBe('spoke');
    await flushNow();
    // Two second requests, then the talk up to there stays out.
    expect(h.sent).toHaveLength(10 + 2);
    expect(read(-1)).toContain(HIDDEN_NOTE);
    expect(read(-1)).not.toContain('BADLINE');
  });

  it('an older line she did answer: refused twice, the talk up to there stays out, and every line gets its answer', async () => {
    for (const text of ['my cat is called Rex', 'OLDTALK need 12 iron', 'cold today']) await says(text);
    await flushNow();
    h.word = 'OLDTALK';
    const lines = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z'];
    for (const text of lines) expect(await says(text)).toBe('spoke');
    await flushNow();
    // Two refused requests in all. (One more call writes the session notes.)
    expect(h.events.filter((e) => e[1] === 'model_refusal')).toHaveLength(2);
    expect(read(-1)).toContain(HIDDEN_NOTE);
    expect(read(-1)).not.toMatch(/OLDTALK|Rex/);
  });

  it('a hidden line is past the window: the sentence still says that something is missing', async () => {
    h.word = 'BADLINE';
    await says('im 13, about BADLINE');
    for (let i = 0; i < 60; i++) await says(`line ${i}`);
    await flushNow();
    expect(read(-1)).not.toMatch(/BADLINE|something you were not able to answer/);
    expect(read(-1).split(HIDDEN_NOTE)).toHaveLength(2);
  });

  it('two refused lines in a row do not cost her what she was told before', async () => {
    await says('my dog is called Miso');
    h.word = 'BADLINE';
    await says('about BADLINE');
    await says('come on, BADLINE');
    // It goes through without them. The next one has them, is refused, and is made again without.
    expect(await says('hm')).toBe('spoke');
    expect(await says('whats my dog called')).toBe('spoke');
    await flushNow();
    expect(read(-1)).toContain('Miso');
    expect(read(-1)).not.toContain('BADLINE');
  });

  it('a look nobody asked for is let go after one call', async () => {
    h.answers = [{ text: `${SEEN}Look at tha`, refused: true }];
    await tick({ kind: 'idle' });
    await flushNow();
    expect(h.sent).toHaveLength(1);
    expect(h.spoken).toEqual([]);
  });
});
