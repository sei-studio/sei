/**
 * T742 r3: a look whose pictures carry a private-window cover gets one extra
 * sentence (PRIVATE_COVER_NOTE) after its note, and only that look pays for
 * it. Mocks as in the session-notes test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';
import type { ChatMessage } from '../../shared/ipc';

type Msg = { role: string; content: unknown };
const h = vi.hoisted(() => ({ looks: [] as Msg[][] }));

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'x' }));
vi.mock('../paths', () => ({ paths: { memoryDir: () => '/nonexistent/sei-test-memory' } }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({ preferred_name: 'Ren' }) }));
vi.mock('../characterStore', () => ({
  getCharacter: async () => ({ name: 'Sui', persona: { expanded: 'Sui persona' }, metadata: {} }),
}));
vi.mock('../chat/sdk', () => ({ CHAT_TIMEOUT_MS: 1000 }));
vi.mock('../llm', () => ({
  activeLlmVision: async () => 'yes',
  buildLlmProvider: async () => ({
    kind: 'anthropic',
    model: 'test',
    call: async (req: { system: unknown; messages: Msg[] }) => {
      if (typeof req.system === 'string' && req.system.includes('running notes')) {
        return { content: [{ type: 'text', text: '' }], usage: {}, stopReason: 'end_turn' };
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
    { role: 'assistant', content: rows.map((r) => r.text).join('\n') || 'ok' },
  ],
  isSilenceFiller: (t: string) => t.trim() === '(silence)',
  splitReply: (t: string) => [t],
}));
vi.mock('../chat/noteLeak', () => ({ isNoteLeak: () => false, stripThoughtTags: (t: string) => t }));
vi.mock('../chat/continuity', () => ({
  readChatContext: async () => ({ summary: '', history: [] }),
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
import { PRIVATE_COVER_NOTE } from './backseatPrompts';

const CH = 'sui';
let now = 9_000_000;

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

function tick(extra: Partial<BackseatTick> & Pick<BackseatTick, 'kind'>): Promise<BackseatTickOutcome> {
  return handleTick({ characterId: CH, grid: 'data:image/jpeg;base64,AAAA', capturedAt: now, frameAges: [0], ...extra });
}

const tailText = (msgs: Msg[]): string => {
  const c = msgs[msgs.length - 1].content as Array<{ type: string; text?: string }>;
  return c.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
};

describe('backseat private-window cover note (T742 r3)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now += 60 * 60_000;
    vi.setSystemTime(now);
    h.looks.length = 0;
    initBackseatService({ pushChatMessage: () => {}, pushState: () => {}, pushLine: () => {}, requestClip: () => {} });
  });

  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  it('a covered look carries the note; an uncovered one does not', async () => {
    await startBackseat(CH, 'screen:1:0', 'Entire screen', 'voice');
    await tick({ kind: 'start', privateCovered: true });
    await flush();
    expect(h.looks).toHaveLength(1);
    expect(tailText(h.looks[0])).toContain(PRIVATE_COVER_NOTE);

    now += 30_000;
    vi.setSystemTime(now);
    await tick({ kind: 'idle' });
    await flush();
    expect(h.looks).toHaveLength(2);
    expect(tailText(h.looks[1])).not.toContain('grey box');
  });

  it('the note is plain model text: no em dash', () => {
    expect(PRIVATE_COVER_NOTE).not.toMatch(/—/);
  });
});
