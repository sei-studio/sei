/**
 * 261215 (T696, O5): a Backseat reply to the player's SPOKEN line carries
 * main's reply_latency stamps on its first line (SpokenLineContext
 * .replyTiming): when the tick arrived, when the request went out, when the
 * (non-streamed) response came back, when the line was pushed, and what the
 * request uploaded and used. Observation only: the turn itself is unchanged.
 * The model is a stub that takes a fixed time on the (fake) wall clock.
 * Mocks as in the typed/quiet/inflight tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';
import type { ChatMessage, SpokenLineContext } from '../../shared/ipc';

const h = vi.hoisted(() => ({
  pushed: [] as Array<{ m: ChatMessage; speech?: SpokenLineContext }>,
  modelMs: 0,
  rowMs: 0,
  reply: 'first line. second line.',
}));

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
    call: async () => {
      // The model's time on the wall clock the stamps are taken from.
      vi.setSystemTime(Date.now() + h.modelMs);
      return {
        content: [{ type: 'text', text: h.reply }],
        usage: { input_tokens: 2100, cache_read_input_tokens: 9800, output_tokens: 41 },
        stopReason: 'end_turn',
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
  splitReply: (t: string) => t.split(/(?<=\.)\s+/),
}));
vi.mock('../chat/noteLeak', () => ({ isNoteLeak: () => false, stripThoughtTags: (t: string) => t }));
vi.mock('../chat/continuity', () => ({ readChatContext: async () => ({ summary: '', history: [] }), foldIfDue: async () => {} }));
vi.mock('../chat/playSummary', () => ({ playSummaryText: () => '' }));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: async () => '' }));
vi.mock('../../bot/brain/memory/memoryLog.js', () => ({ appendMemory: async () => {}, humanizeMemoryStamps: (t: string) => t }));
vi.mock('../chat/chatStore', () => ({
  appendMessage: async () => {
    // A chat row write takes this long (the first line's is inside line_sent).
    vi.setSystemTime(Date.now() + h.rowMs);
  },
}));
vi.mock('./backseatLog', () => ({
  createBackseatLog: async () => ({ line: () => {}, close: async () => {} }),
  NULL_BACKSEAT_LOG: { line: () => {}, close: async () => {} },
}));

import { endBackseat, handleTick, initBackseatService, startBackseat } from './backseatService';

const CH = 'sui';
let now = 9_000_000;
/** Base64 bodies standing in for the grid JPEGs (sizes are what is checked). */
const GRID = 'A'.repeat(120_000);
const NOW_IMG = 'B'.repeat(40_000);

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

function tick(extra: Partial<BackseatTick> & Pick<BackseatTick, 'kind'>): Promise<BackseatTickOutcome> {
  return handleTick({
    characterId: CH,
    grid: `data:image/jpeg;base64,${GRID}`,
    capturedAt: now,
    frameAges: [0],
    ...extra,
  });
}

const companion = () => h.pushed.filter((p) => p.m.role === 'companion');

describe('backseat reply_latency stamps (261215, T696)', () => {
  let onCall = true;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now += 10 * 60_000;
    vi.setSystemTime(now);
    h.pushed.length = 0;
    h.modelMs = 0;
    h.rowMs = 0;
    onCall = true;
    initBackseatService({
      pushChatMessage: (_c, m, speech) => {
        h.pushed.push({ m, speech });
      },
      pushState: () => {},
      pushLine: () => {},
      requestClip: () => {},
      isCallActive: () => onCall,
    });
  });

  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  it('a spoken line: the first reply line carries ordered stamps, upload size and usage; later lines carry none', async () => {
    await startBackseat(CH, 'window:1:0', 'Game', 'voice');
    await flush();
    h.pushed.length = 0;
    now += 60_000;
    vi.setSystemTime(now);
    h.modelMs = 1800;
    h.rowMs = 25;
    const sentAt = Date.now();
    expect(
      await tick({ kind: 'user', text: 'what is that', mic: { ttsGapMs: null }, gridNow: `data:image/jpeg;base64,${NOW_IMG}` }),
    ).toBe('spoke');
    await flush();
    const lines = companion();
    expect(lines.map((l) => l.m.text)).toEqual(['first line.', 'second line.']);
    const timing = lines[0].speech?.replyTiming;
    expect(timing).toBeDefined();
    expect(lines[1].speech?.replyTiming).toBeUndefined();
    const t = timing!;
    expect(t.tickAt).toBe(sentAt);
    // tick -> request: main's setup (the player's row is written first: 25 ms here).
    expect(t.llmStartAt! - t.tickAt!).toBe(25);
    // request -> response: the whole (non-streamed) reply.
    expect(t.llmResponseAt! - t.llmStartAt!).toBe(1800);
    // response -> push: the first line's own row write.
    expect(t.lineSentAt! - t.llmResponseAt!).toBe(25);
    expect(t.firstTokenAt).toBeUndefined();
    // The grid plus the "right now" image: base64 characters uploaded.
    expect(t.imageCount).toBe(2);
    expect(t.imageBytes).toBe(GRID.length + NOW_IMG.length);
    expect(t).toMatchObject({ inputTokens: 2100, cacheReadTokens: 9800, outputTokens: 41 });
  });

  it('typed lines, screen looks and a share outside a call carry no stamps', async () => {
    await startBackseat(CH, 'window:1:0', 'Game', 'voice');
    await flush();
    expect(await tick({ kind: 'start' })).toBe('spoke');
    await flush();
    expect(companion().length).toBeGreaterThan(0);
    expect(companion().every((l) => l.speech?.replyTiming === undefined)).toBe(true);
    h.pushed.length = 0;
    now += 60_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'user', text: 'typed one', lineId: '3f2b8c1e-9a4d-4e6f-8b2a-1c0d9e8f7a6b' })).toBe('spoke');
    await flush();
    expect(companion().length).toBeGreaterThan(0);
    expect(companion().every((l) => l.speech?.replyTiming === undefined)).toBe(true);
    h.pushed.length = 0;
    now += 60_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flush();
    expect(companion().length).toBeGreaterThan(0);
    expect(companion().every((l) => l.speech?.replyTiming === undefined)).toBe(true);
    // Off a call there is no speech context at all.
    onCall = false;
    h.pushed.length = 0;
    now += 60_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'user', text: 'spoken', mic: { ttsGapMs: null } })).toBe('spoke');
    await flush();
    expect(companion().every((l) => l.speech === undefined)).toBe(true);
  });
});
