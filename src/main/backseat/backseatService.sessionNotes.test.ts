/**
 * 261220 (backseat q6, memory angle): a share's rows that leave the verbatim
 * window are kept as session notes at the head of the window (sessionNotes.ts).
 * Pins the wiring in runTurn: rows evicted by a re-anchor go to one background
 * fold, the next look carries the folded notes plus the player's own words,
 * and a short share with one window title gets no block and no fold.
 * Mocks as in the typed/quiet tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';
import type { ChatMessage } from '../../shared/ipc';

type Msg = { role: string; content: unknown };
const h = vi.hoisted(() => ({
  history: [] as ChatMessage[],
  looks: [] as Msg[][],
  folds: [] as Array<{ system: string; user: string }>,
}));

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'x' }));
vi.mock('../paths', () => ({ paths: { memoryDir: () => '/nonexistent/sei-test-memory' } }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({ preferred_name: 'Ren' }) }));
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
    call: async (req: { system: unknown; messages: Msg[] }) => {
      if (typeof req.system === 'string' && req.system.includes('running notes')) {
        h.folds.push({ system: req.system, user: String(req.messages[0].content) });
        return { content: [{ type: 'text', text: 'Names: the knight is Garrow (your guess).' }], usage: {}, stopReason: 'end_turn' };
      }
      h.looks.push(req.messages.map((m) => ({ ...m })));
      return { content: [{ type: 'text', text: 'screen line.' }], usage: {}, stopReason: 'end_turn' };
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
  toMessages: (rows: ChatMessage[]) => [
    { role: 'user', content: '[Session transcript begins here.]' },
    { role: 'assistant', content: rows.map((r) => r.text).join('\n') },
  ],
  isSilenceFiller: (t: string) => t.trim() === '(silence)',
  splitReply: (t: string) => [t],
}));
vi.mock('../chat/noteLeak', () => ({ isNoteLeak: () => false, stripThoughtTags: (t: string) => t }));
vi.mock('../chat/continuity', () => ({
  readChatContext: async () => ({ summary: '', history: h.history.slice() }),
  foldIfDue: async () => {},
}));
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
let now = 9_000_000;

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

function tick(extra: Partial<BackseatTick> & Pick<BackseatTick, 'kind'>): Promise<BackseatTickOutcome> {
  return handleTick({ characterId: CH, grid: 'data:image/jpeg;base64,AAAA', capturedAt: now, frameAges: [0], ...extra });
}

const firstText = (msgs: Msg[]): string => {
  const c = msgs[0].content;
  return Array.isArray(c) ? (c as Array<{ text?: string }>).map((b) => b.text ?? '').join('') : String(c);
};
const tailText = (msgs: Msg[]): string => {
  const c = msgs[msgs.length - 1].content as Array<{ type: string; text?: string }>;
  return c.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
};

describe('backseat session notes (261220)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now += 60 * 60_000;
    vi.setSystemTime(now);
    h.history.length = 0;
    h.looks.length = 0;
    h.folds.length = 0;
    initBackseatService({ pushChatMessage: () => {}, pushState: () => {}, pushLine: () => {}, requestClip: () => {} });
  });

  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  it('a short share with one window title gets no notes and no fold', async () => {
    await startBackseat(CH, 'window:1:0', 'Elden Ring', 'voice');
    const start = now;
    for (let i = 0; i < 5; i++) h.history.push({ id: `c${i}`, role: 'companion', text: `line ${i}`, ts: start + i * 1000 });
    now += 60_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', shareLabel: 'Elden Ring' })).toBe('spoke');
    await flush();
    expect(h.folds).toHaveLength(0);
    expect(firstText(h.looks[0])).toBe('[Session transcript begins here.]');
    expect(tailText(h.looks[0])).not.toContain('minute');
  });

  it('rows that leave the window are folded, and the next look leads with the notes', async () => {
    h.history.push({ id: 'old', role: 'companion', text: 'from before the share', ts: now - 60_000 });
    await startBackseat(CH, 'window:1:0', 'Elden Ring', 'voice');
    const start = now;
    h.history.push({ id: 'u0', role: 'user', text: 'my brother Theo bet me ten bucks', ts: start + 1000 });
    for (let i = 1; i < 26; i++) h.history.push({ id: `c${i}`, role: 'companion', text: `line ${i}`, ts: start + i * 20_000 });
    now = start + 9 * 60_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', shareLabel: 'Elden Ring' })).toBe('spoke');
    await flush();

    // First look: the evicted rows are shown verbatim while the fold runs.
    const first = firstText(h.looks[0]);
    expect(first).toContain('Your notes from earlier in this screen share');
    expect(first).toContain('What Ren said earlier, in their words:\nminute 0, on "Elden Ring", Ren: my brother Theo bet me ten bucks');
    expect(first).toContain('You: line 1\n');
    expect(first).not.toContain('from before the share');
    expect(first.endsWith('[Session transcript begins here.]')).toBe(true);
    expect(tailText(h.looks[0])).toContain('This is minute 9 of the screen share.');

    // One fold over this share's evicted rows only.
    expect(h.folds).toHaveLength(1);
    expect(h.folds[0].user).toContain('Ren: my brother Theo bet me ten bucks');
    expect(h.folds[0].user).not.toContain('from before the share');

    // Next look: the folded notes replace her verbatim lines; the player's words stay.
    now += 20_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', shareLabel: 'Elden Ring' })).toBe('spoke');
    await flush();
    const second = firstText(h.looks[1]);
    expect(second).toContain('Notes:\nNames: the knight is Garrow (your guess).');
    expect(second).toContain('Ren: my brother Theo bet me ten bucks');
    expect(second).not.toContain('You: line 1\n');
    expect(h.folds).toHaveLength(1);
  });

  it('a window title change alone starts the timeline, without a fold', async () => {
    await startBackseat(CH, 'window:1:0', 'Elden Ring', 'voice');
    h.history.push({ id: 'c1', role: 'companion', text: 'hello', ts: now + 1000 });
    now += 3 * 60_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', shareLabel: 'Stardew Valley' })).toBe('spoke');
    await flush();
    expect(h.folds).toHaveLength(0);
    expect(firstText(h.looks[0])).toContain('minute 0: "Elden Ring"; minute 3: "Stardew Valley" (current)');
  });
});
