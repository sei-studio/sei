/**
 * 261220 (speed): a Backseat reply is streamed, and each finished sentence is
 * pushed (and so spoken) while the model is still writing the rest. The last
 * sentence waits for the end of the turn, where the cap cut, the silence
 * marker and remember() still apply. HUD looks (which may pass with words then
 * "(silence)") are not streamed. The model is a stub that streams its reply in
 * small deltas and records which lines were already pushed when it finished.
 * Mocks as in the replyTiming test.
 *
 * Combined branch (vision + talk + help): every reply opens with the private
 * <seen> note, and only what follows a CLOSED note is streamed; a loud-moment
 * look may pass like a HUD look and is not streamed; a share that offers game
 * lookups (gameHelp.ts: a game, an unlisted window or a whole screen) keeps
 * the old path, so these tests share a browser window.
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
// 261220 (T742b): the privacy glance has its own tests (privacyGlance.test.ts,
// backseatService.privacy.test.ts); here it answers clear without a model call.
vi.mock('./privacyGlance', async (orig) => ({
  ...(await orig<typeof import('./privacyGlance')>()),
  runPrivacyGlance: async () => ({ verdict: 'clear', ms: 0 }),
}));
vi.mock('../llm', () => ({
  activeLlmVision: async () => 'yes',
  buildLlmProvider: async () => ({
    kind: 'anthropic',
    model: 'test',
    get streaming() {
      return h.streaming;
    },
    call: async (p: { onTextDelta?: (d: string) => void; onFirstToken?: () => void }) => {
      h.calls += 1;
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

describe('backseat sentence streaming (261220)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now += 10 * 60_000;
    vi.setSystemTime(now);
    h.pushed.length = 0;
    h.extraBlocks = [];
    h.streaming = true;
    h.pushedBeforeEnd = [];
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
    now += 60_000;
    vi.setSystemTime(now);
  });

  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  it('a spoken answer: finished sentences go out while the model writes, the last at the end, in order', async () => {
    h.reply = `${SEEN}That shield is about to break. Are you pushing left or holding? I would hold.`;
    expect(await tick({ kind: 'user', text: 'what do i do', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual(['That shield is about to break.', 'Are you pushing left or holding?']);
    const lines = companion();
    expect(lines.map((l) => l.m.text)).toEqual([
      'That shield is about to break.',
      'Are you pushing left or holding?',
      'I would hold.',
    ]);
    // One turn: the same tag, each line knows the one before, `more` until the last.
    const tags = new Set(lines.map((l) => l.speech?.turn));
    expect(tags.size).toBe(1);
    expect(lines[1].speech?.prev).toBe('That shield is about to break.');
    expect(lines[2].speech?.prev).toBe('Are you pushing left or holding?');
    expect(lines[0].speech?.more).toBe(true);
    expect(lines[1].speech?.more).toBe(true);
    expect(lines[2].speech?.more).toBeUndefined();
    // The first line's stamps stop at the first token (the reply was not done yet).
    const t = lines[0].speech?.replyTiming;
    expect(t?.firstTokenAt).toBeDefined();
    expect(t?.llmResponseAt).toBeUndefined();
    expect(lines[1].speech?.replyTiming).toBeUndefined();
  });

  it('a one-sentence reply is spoken once, at the end', async () => {
    h.reply = `${SEEN}Nice dodge, that was close.`;
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion().map((l) => l.m.text)).toEqual(['Nice dodge, that was close.']);
  });

  it('a HUD look is not streamed: words then (silence) are a pass and nothing is spoken', async () => {
    h.reply = `${SEEN}Their health dropped a bit there. Nothing new really. (silence)`;
    const calls = h.calls;
    await tick({ kind: 'jolt', joltReason: 'hud', eventBig: true, eventAt: now });
    await flushNow();
    expect(h.calls).toBe(calls + 1);
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion()).toEqual([]);
  });

  it('a sentence that is a note if remember() rides the turn waits, and is dropped when it does', async () => {
    h.reply = `${SEEN}Nice block there. Remember Sei likes parries. Okay go.`;
    h.extraBlocks = [{ type: 'tool_use', id: 't1', name: 'remember', input: { text: 'likes parries' } }];
    expect(await tick({ kind: 'user', text: 'did you see that', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual(['Nice block there.']);
    expect(companion().map((l) => l.m.text)).toEqual(['Nice block there.', 'Okay go.']);
  });

  it('the private look note is never streamed or spoken, even when it holds full sentences', async () => {
    h.reply =
      '<seen>Two archers on a bridge. A knight in front. His shield is cracked.</seen> That shield is about to break. I would hold.';
    expect(await tick({ kind: 'user', text: 'what now', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual(['That shield is about to break.']);
    const texts = companion().map((l) => l.m.text);
    expect(texts).toEqual(['That shield is about to break.', 'I would hold.']);
    expect(texts.join(' ')).not.toMatch(/seen|archers/i);
  });

  it('a reply with no look note streams nothing and is spoken whole at the end', async () => {
    h.reply = 'That shield is about to break. Are you pushing left? I would hold.';
    expect(await tick({ kind: 'user', text: 'what now', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion().map((l) => l.m.text).join(' ')).toBe('That shield is about to break. Are you pushing left? I would hold.');
  });

  it('a note the cap cut before it closed streams nothing and says nothing', async () => {
    h.reply = '<seen>Two archers on a bridge. A knight in front. His shield is';
    await tick({ kind: 'user', text: 'what now', mic: { ttsGapMs: null } });
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion()).toEqual([]);
  });

  it('a loud-moment look is not streamed: words then (silence) are a pass (talk)', async () => {
    h.reply = `${SEEN}Another arrow hit the shield. Same fight as before. (silence)`;
    const calls = h.calls;
    await tick({ kind: 'jolt', joltReason: 'gain', eventGain: true, eventAt: now });
    await flushNow();
    expect(h.calls).toBe(calls + 1);
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion()).toEqual([]);
  });

  it('a provider that does not stream keeps the old path', async () => {
    h.streaming = false;
    h.reply = `${SEEN}That shield is about to break. I would hold.`;
    expect(await tick({ kind: 'user', text: 'what now', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion().map((l) => l.m.text)).toEqual(['That shield is about to break. I would hold.']);
  });
});
