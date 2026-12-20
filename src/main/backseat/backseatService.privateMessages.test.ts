/**
 * 261220 (T742 R2b): a personal message on the screen goes in the look note's
 * private part. A look she takes on her own whose line repeats it (privateOverlap)
 * is taken once more before anything is spoken, or ends before the sentence
 * that repeats it when part of it was already streamed. The player's own turn
 * is never checked. Harness as in backseatService.streaming.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';
import type { ChatMessage, SpokenLineContext } from '../../shared/ipc';

const h = vi.hoisted(() => ({
  pushed: [] as Array<{ m: ChatMessage; speech?: SpokenLineContext }>,
  reply: '',
  extraBlocks: [] as unknown[],
  streaming: true,
  /** Companion lines already pushed when the model returned. */
  pushedBeforeEnd: [] as string[],
  calls: 0,
  /** Replies for the next calls, in order; h.reply after they run out. */
  queue: [] as string[],
  /** The last user message's text of each call. */
  lastNotes: [] as string[],
}));

const flushNow = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'x' }));
vi.mock('../paths', () => ({ paths: { memoryDir: () => '/nonexistent/sei-test-memory' } }));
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
    get streaming() {
      return h.streaming;
    },
    call: async (p: {
      onTextDelta?: (d: string) => void;
      onFirstToken?: () => void;
      messages?: Array<{ content: unknown }>;
    }) => {
      h.calls += 1;
      const last = p.messages?.[p.messages.length - 1]?.content;
      h.lastNotes.push(JSON.stringify(last ?? ''));
      if (h.queue.length) h.reply = h.queue.shift() as string;
      if (p.onTextDelta) {
        p.onFirstToken?.();
        for (let i = 0; i < h.reply.length; i += 4) {
          p.onTextDelta(h.reply.slice(i, i + 4));
          await flushNow();
        }
      }
      await flushNow();
      h.pushedBeforeEnd = h.pushed.filter((x) => x.m.role === 'companion').map((x) => x.m.text);
      return {
        content: [{ type: 'text', text: h.reply }, ...h.extraBlocks],
        usage: { input_tokens: 2100, cache_read_input_tokens: 9800, output_tokens: 41 },
        stopReason: h.extraBlocks.length ? 'tool_use' : 'end_turn',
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
vi.mock('../chat/chatService', () => ({
  toMessages: () => [],
  isSilenceFiller: (t: string) => t.trim() === '(silence)',
  splitReply: (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean),
}));
// Second-tier note shape: a "Remember ..." part is a note only when remember() rode the turn.
vi.mock('../chat/noteLeak', () => ({
  isNoteLeak: (p: string, rememberCalled: boolean) => rememberCalled && /^remember\b/i.test(p.trim()),
  stripThoughtTags: (t: string) => t,
}));
vi.mock('../chat/continuity', () => ({ readChatContext: async () => ({ summary: '', history: [] }), foldIfDue: async () => {} }));
vi.mock('../chat/playSummary', () => ({ playSummaryText: () => '' }));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: async () => '' }));
vi.mock('../../bot/brain/memory/memoryLog.js', () => ({ appendMemory: async () => {}, humanizeMemoryStamps: (t: string) => t }));
vi.mock('../chat/chatStore', () => ({ appendMessage: async () => {} }));
vi.mock('./backseatLog', () => ({
  createBackseatLog: async () => ({ line: () => {}, close: async () => {} }),
  NULL_BACKSEAT_LOG: { line: () => {}, close: async () => {} },
}));

import { endBackseat, handleTick, initBackseatService, startBackseat } from './backseatService';

const CH = 'sui';
let now = 50_000_000;

function tick(extra: Partial<BackseatTick> & Pick<BackseatTick, 'kind'>): Promise<BackseatTickOutcome> {
  return handleTick({
    characterId: CH,
    grid: 'data:image/jpeg;base64,AAAA',
    capturedAt: now,
    frameAges: [0],
    ...extra,
  });
}

/** A game share with no game tile: no lookups are offered, so the reply may stream. */
const SHARE = 'Game';
const SEEN = '<seen>a knight with a cracked shield faces two archers on a bridge</seen> ';

const companion = () => h.pushed.filter((p) => p.m.role === 'companion');

describe('backseat personal messages (261220, T742 R2b)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now += 10 * 60_000;
    vi.setSystemTime(now);
    h.pushed.length = 0;
    h.extraBlocks = [];
    h.streaming = true;
    h.pushedBeforeEnd = [];
    h.queue = [];
    initBackseatService({
      pushChatMessage: (_c, m, speech) => {
        h.pushed.push({ m, speech });
      },
      pushState: () => {},
      pushLine: () => {},
      requestClip: () => {},
      isCallActive: () => true,
    });
    h.reply = 'Hello there, I am watching now.';
    await startBackseat(CH, 'window:1:0', SHARE, 'voice');
    await flushNow();
    h.pushed.length = 0;
    h.lastNotes = [];
    now += 60_000;
    vi.setSystemTime(now);
  });

  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  const PRIV = '<seen>a knight on a bridge <private>Corwin: landlord wants the deposit back by Monday</private></seen> ';

  it('a look whose line keeps to the game is spoken, and the private part never is', async () => {
    h.reply = `${PRIV}That bridge is narrow. Watch the archers.`;
    const calls = h.calls;
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(h.calls).toBe(calls + 1);
    expect(companion().map((l) => l.m.text)).toEqual(['That bridge is narrow.', 'Watch the archers.']);
  });

  it('a private part written after the note is held back from the stream and never spoken', async () => {
    h.reply = '<seen>a knight on a bridge</seen>\n<private>Corwin: landlord wants the deposit. Back by Monday.</private>\n\nThat bridge is narrow. Watch the archers.';
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(companion().map((l) => l.m.text)).toEqual(['That bridge is narrow.', 'Watch the archers.']);
  });

  it('a look whose first sentence repeats the private message is taken once more, with the retake note, before anything is spoken', async () => {
    h.queue = [`${PRIV}Corwin wants that deposit back. Bad timing.`, `${PRIV}A message just came in. Watch the archers.`];
    const calls = h.calls;
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(h.calls).toBe(calls + 2);
    // Nothing of the first take went out; the retake streams as usual.
    expect(h.pushedBeforeEnd).toEqual(['A message just came in.']);
    expect(companion().map((l) => l.m.text)).toEqual(['A message just came in.', 'Watch the archers.']);
    expect(h.lastNotes[h.lastNotes.length - 1]).toContain('a personal message is on their screen');
  });

  it('a retake checks against the first take\'s private part, and ends before a sentence that repeats it', async () => {
    h.queue = [
      `${PRIV}Corwin wants that deposit back.`,
      '<seen>a knight on a bridge</seen> Watch the archers. The landlord can wait.',
    ];
    const calls = h.calls;
    await tick({ kind: 'idle' });
    await flushNow();
    expect(h.calls).toBe(calls + 2);
    expect(companion().map((l) => l.m.text)).toEqual(['Watch the archers.']);
  });

  it('after a streamed sentence, the line ends before the one that repeats it, with no retake', async () => {
    h.queue = [`${PRIV}That bridge is narrow. Watch the archers. Also Corwin wants money.`];
    const calls = h.calls;
    await tick({ kind: 'idle' });
    await flushNow();
    expect(h.calls).toBe(calls + 1);
    expect(companion().map((l) => l.m.text)).toEqual(['That bridge is narrow.', 'Watch the archers.']);
  });

  it('on the player\'s own turn she reads it to them: no check and no retake', async () => {
    h.queue = [`${PRIV}Corwin says the landlord wants the deposit back by Monday.`];
    const calls = h.calls;
    expect(await tick({ kind: 'user', text: 'who messaged me', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.calls).toBe(calls + 1);
    expect(companion().map((l) => l.m.text)).toEqual(['Corwin says the landlord wants the deposit back by Monday.']);
  });

  it('a look with no private part is never checked', async () => {
    h.reply = '<seen>a letter from Elder Maren about the mill</seen> Maren wants water at the mill before dusk.';
    const calls = h.calls;
    await tick({ kind: 'idle' });
    await flushNow();
    expect(h.calls).toBe(calls + 1);
    expect(companion().map((l) => l.m.text)).toEqual(['Maren wants water at the mill before dusk.']);
  });
});
