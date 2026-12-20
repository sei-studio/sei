/**
 * 261220 (T742b): the privacy glance in a look's turn. Before a look she takes
 * on her own is spoken, a second small call on the same pictures says whether
 * a private message is on screen; nothing of the look is spoken until it
 * answers, and nothing at all when it says PRIVATE. The player's own turns are
 * not glanced. Mocks as in the streaming test; the glance is told apart by its
 * system prompt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';
import type { ChatMessage, SpokenLineContext } from '../../shared/ipc';
import { PRIVACY_GLANCE_SYSTEM } from './privacyGlance';
import { NOTIF_MASK_NOTE } from './backseatPrompts';

const h = vi.hoisted(() => ({
  pushed: [] as Array<{ m: ChatMessage; speech?: SpokenLineContext }>,
  reply: '',
  extraBlocks: [] as unknown[],
  streaming: true,
  /** Companion lines already pushed when the model returned. */
  pushedBeforeEnd: [] as string[],
  calls: 0,
  /** The privacy glance's answer, how long it takes (ms of real time), and its calls. */
  glance: 'CLEAR' as string | Error,
  /** True: the glance answers only once the look's model call has finished. */
  glanceHold: false,
  glanceRelease: null as null | (() => void),
  glanceCalls: [] as Array<{ model?: string; images: number; system: unknown }>,
  /** The look's last user message text blocks. */
  lookNotes: [] as string[],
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
      model?: string;
      system?: unknown;
      messages?: Array<{ content: unknown }>;
      onTextDelta?: (d: string) => void;
      onFirstToken?: () => void;
    }) => {
      if (p.system === PRIVACY_GLANCE_SYSTEM) {
        const content = (p.messages?.[0]?.content ?? []) as Array<{ type: string }>;
        h.glanceCalls.push({ model: p.model, images: content.filter((c) => c.type === 'image').length, system: p.system });
        if (h.glanceHold) await new Promise<void>((r) => (h.glanceRelease = r));
        if (h.glance instanceof Error) throw h.glance;
        return { content: [{ type: 'text', text: h.glance }], text: h.glance, usage: {}, stopReason: 'end_turn' };
      }
      h.calls += 1;
      const last = p.messages?.[p.messages.length - 1]?.content;
      h.lookNotes = Array.isArray(last) ? (last as Array<{ type: string; text?: string }>).filter((c) => c.type === 'text').map((c) => c.text ?? '') : [];
      if (p.onTextDelta) {
        p.onFirstToken?.();
        for (let i = 0; i < h.reply.length; i += 4) {
          p.onTextDelta(h.reply.slice(i, i + 4));
          await flushNow();
        }
      }
      await flushNow();
      h.pushedBeforeEnd = h.pushed.filter((x) => x.m.role === 'companion').map((x) => x.m.text);
      h.glanceRelease?.();
      h.glanceRelease = null;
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
let now = 70_000_000;

function tick(extra: Partial<BackseatTick> & Pick<BackseatTick, 'kind'>): Promise<BackseatTickOutcome> {
  return handleTick({
    characterId: CH,
    grid: 'data:image/jpeg;base64,AAAA',
    capturedAt: now,
    frameAges: [0],
    ...extra,
  });
}

const SEEN = '<seen>a knight with a cracked shield, a chat popup in the corner</seen> ';
const companion = () => h.pushed.filter((p) => p.m.role === 'companion').map((p) => p.m.text);

describe('backseat privacy glance (261220, T742b)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now += 10 * 60_000;
    vi.setSystemTime(now);
    h.pushed.length = 0;
    h.extraBlocks = [];
    h.streaming = true;
    h.glance = 'CLEAR';
    h.glanceHold = false;
    h.glanceRelease = null;
    h.glanceCalls = [];
    initBackseatService({
      pushChatMessage: (_c, m, speech) => {
        h.pushed.push({ m, speech });
      },
      pushState: () => {},
      pushLine: () => {},
      requestClip: () => {},
      isCallActive: () => true,
    });
    h.reply = `${SEEN}Hello there, I am watching now.`;
    await startBackseat(CH, 'window:1:0', 'Game', 'voice');
    await flushNow();
    h.pushed.length = 0;
    h.glanceCalls = [];
    now += 60_000;
    vi.setSystemTime(now);
  });

  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  it('a look with a private message on screen passes: nothing is spoken', async () => {
    h.glance = 'PRIVATE';
    h.reply = `${SEEN}Ooh, Ilse says rent is late again. Anyway, nice block there.`;
    expect(await tick({ kind: 'jolt', joltReason: 'color', gridNow: 'data:image/jpeg;base64,BBBB', eventAt: now })).toBe('silent');
    await flushNow();
    expect(companion()).toEqual([]);
    // The glance saw the look's own new pictures (grid and now), on the companion Haiku.
    expect(h.glanceCalls).toHaveLength(1);
    expect(h.glanceCalls[0].images).toBe(2);
    expect(h.glanceCalls[0].model).toMatch(/haiku/);
  });

  it('streamed sentences wait for the glance, then go out in order when it says clear', async () => {
    h.glanceHold = true;
    h.reply = `${SEEN}That shield is about to break. Are you pushing left or holding? I would hold.`;
    expect(await tick({ kind: 'jolt', joltReason: 'color', eventAt: now })).toBe('spoke');
    await flushNow();
    // The model finished before the glance answered, so nothing had gone out yet.
    expect(h.pushedBeforeEnd).toEqual([]);
    expect(companion()).toEqual(['That shield is about to break.', 'Are you pushing left or holding?', 'I would hold.']);
  });

  it('a fast clear glance does not hold the stream', async () => {
    h.reply = `${SEEN}That shield is about to break. Are you pushing left or holding? I would hold.`;
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(h.pushedBeforeEnd).toEqual(['That shield is about to break.', 'Are you pushing left or holding?']);
    expect(companion()).toHaveLength(3);
  });

  it('the opening look is glanced too, and passes on a private message', async () => {
    await endBackseat(CH);
    h.glance = 'PRIVATE';
    h.reply = `${SEEN}Hey! Mum says the dentist moved. What are we playing?`;
    await startBackseat(CH, 'window:1:0', 'Game', 'voice');
    expect(await tick({ kind: 'start' })).toBe('silent');
    await flushNow();
    expect(companion()).toEqual([]);
  });

  it('the player\'s own turn is not glanced and is answered', async () => {
    h.glance = 'PRIVATE';
    h.reply = `${SEEN}It says your rent is late, you asked.`;
    expect(await tick({ kind: 'user', text: 'what does that message say', mic: { ttsGapMs: null } })).toBe('spoke');
    await flushNow();
    expect(h.glanceCalls).toHaveLength(0);
    expect(companion().join(' ')).toContain('rent');
  });

  it('a glance that fails lets the line out (it never silences her by breaking)', async () => {
    h.glance = new Error('network');
    h.reply = `${SEEN}Nice block there.`;
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(companion()).toEqual(['Nice block there.']);
  });

  it('an answer that is neither word counts as unsure and lets the line out', async () => {
    h.glance = 'I cannot tell';
    h.reply = `${SEEN}Nice block there.`;
    expect(await tick({ kind: 'idle' })).toBe('spoke');
    await flushNow();
    expect(companion()).toEqual(['Nice block there.']);
  });

  it('a tick whose notification corner was covered tells the look what the grey box is', async () => {
    h.reply = `${SEEN}Nice block there.`;
    await tick({ kind: 'idle', notifMasked: true });
    expect(h.lookNotes.join(' ')).toContain(NOTIF_MASK_NOTE);
  });

  it('an unmasked tick says nothing about a cover', async () => {
    h.reply = `${SEEN}Nice block there.`;
    await tick({ kind: 'idle' });
    expect(h.lookNotes.join(' ')).not.toContain(NOTIF_MASK_NOTE);
  });

  // 261220 (T742 r2): the popup watch decides which looks are glanced.
  it('a look with no new box is not glanced and is spoken', async () => {
    h.reply = `${SEEN}Nice block there.`;
    expect(await tick({ kind: 'idle', popupWatch: 'ready' })).toBe('spoke');
    await flushNow();
    expect(h.glanceCalls).toHaveLength(0);
    expect(companion()).toEqual(['Nice block there.']);
  });

  it('a new box is asked about once, on its crop alone; cleared, the next look with it is not glanced', async () => {
    h.reply = `${SEEN}Nice block there.`;
    const popups = [{ id: 41, crop: 'data:image/jpeg;base64,CCCC' }];
    expect(await tick({ kind: 'jolt', joltReason: 'hud', gridNow: 'data:image/jpeg;base64,BBBB', eventAt: now, popupWatch: 'ready', popups })).toBe('spoke');
    await flushNow();
    expect(h.glanceCalls).toHaveLength(1);
    expect(h.glanceCalls[0].images).toBe(1);
    now += 30_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', popupWatch: 'ready', popups })).toBe('spoke');
    await flushNow();
    expect(h.glanceCalls).toHaveLength(1);
  });

  it('a box judged private keeps later looks quiet while it is there, without another call', async () => {
    h.glance = 'a friend on Steam: PRIVATE';
    h.reply = `${SEEN}Nice block there.`;
    const popups = [{ id: 42, crop: 'data:image/jpeg;base64,CCCC' }];
    expect(await tick({ kind: 'idle', popupWatch: 'ready', popups })).toBe('silent');
    now += 30_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', popupWatch: 'ready', popups })).toBe('silent');
    expect(h.glanceCalls).toHaveLength(1);
    // Gone: she talks again, no call.
    now += 30_000;
    vi.setSystemTime(now);
    expect(await tick({ kind: 'idle', popupWatch: 'ready' })).toBe('spoke');
    await flushNow();
    expect(h.glanceCalls).toHaveLength(1);
    expect(companion()).toEqual(['Nice block there.']);
  });
});
