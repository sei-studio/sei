/**
 * Draw! forced restart counts only real guesses (T775, 261222).
 *
 * The engine wipes the character's picture after AUTO_CLEAR_WRONG_GUESSES (6)
 * wrong guesses at one attempt. It used to count every non-winning player
 * line, so a hint request and "did you sleep well?" pushed the picture to the
 * wipe (7 of 8 held-out turns in the 261222 nightly), and the off-topic
 * question then got "starting over" instead of an answer. Now the model
 * judges which lines were guesses (guessLines.ts) and only those count; the
 * lines that arrive with the wipe are handed to the fresh thread to answer.
 *
 * Same module seams as drawService.intro.test.ts, with a scripted provider:
 * the first call of a drawing thread draws five strokes, later calls talk.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Params = {
  tools?: Array<{ name: string }>;
  messages: Array<{ role: string; content: unknown }>;
  onContentBlock?: (b: unknown) => void;
};

const { cfg, judge, calls } = vi.hoisted(() => ({
  cfg: { current: {} as Record<string, unknown> },
  judge: { fn: (lines: string[]): number[] => lines.map((_, i) => i + 1) },
  calls: { judged: [] as string[][], drawOpeners: [] as string[] },
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/sei-test', isPackaged: true },
}));
vi.mock('../chat/usageLimit', () => ({ raiseUsageLimitPopup: vi.fn(async () => null) }));
vi.mock('../voice/callState', () => ({ isCallActive: () => false }));
vi.mock('../configStore', () => ({
  loadConfig: vi.fn(async () => cfg.current),
  updateConfig: vi.fn(async (mutate: (c: Record<string, unknown>) => Record<string, unknown>) => {
    cfg.current = mutate(cfg.current);
    return cfg.current;
  }),
}));
vi.mock('../characterStore', () => ({
  getCharacter: vi.fn(async () => ({ id: 'c', name: 'Lyra', persona: { source: '', expanded: '' }, metadata: {} })),
}));
vi.mock('../chat/sdk', () => ({ CHAT_TIMEOUT_MS: 20_000 }));
vi.mock('../chat/chatPrompts', () => ({
  buildSystemBlocks: vi.fn(() => []),
  clockNow: () => 'clock',
  REMEMBER_TOOL: { name: 'remember' },
}));
vi.mock('../chat/continuity', () => ({
  readChatContext: vi.fn(async () => ({ summary: '', history: [] })),
  foldIfDue: vi.fn(async () => {}),
}));
vi.mock('../chat/playSummary', () => ({ playSummaryText: vi.fn(() => 'played') }));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: vi.fn(async () => '') }));
vi.mock('../chat/chatService', () => ({ splitReply: (text: string) => [text] }));
vi.mock('../chat/chatStore', () => ({ appendMessage: vi.fn(async () => {}) }));
vi.mock('../../bot/brain/memory/memoryLog.js', () => ({
  appendMemory: vi.fn(async () => 0),
  humanizeMemoryStamps: (s: string) => s,
}));
vi.mock('../analytics', () => ({
  capture: vi.fn(),
  captureSurfaceError: vi.fn(),
  surfaceErrorClass: () => 'other',
}));
vi.mock('../llm', () => {
  let pen = 0;
  const textOf = (content: unknown): string =>
    typeof content === 'string'
      ? content
      : (content as Array<{ type: string; text?: string }>).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const provider = {
    kind: 'anthropic',
    backend: 'local',
    model: 'test',
    vision: 'yes',
    streaming: true,
    call: async (p: Params) => {
      if (p.tools?.[0]?.name === 'mark_guesses') {
        const lines = textOf(p.messages[0].content)
          .split('\n')
          .slice(1)
          .map((l) => l.replace(/^\d+\. /, ''));
        calls.judged.push(lines);
        const input = { guesses: judge.fn(lines) };
        return { content: [], toolUses: [{ id: 'j', name: 'mark_guesses', input }], text: '', usage: {}, stopReason: 'tool_use' };
      }
      if (p.messages.length === 1) {
        // A fresh drawing thread: draw five strokes.
        calls.drawOpeners.push(textOf(p.messages[0].content));
        const blocks = Array.from({ length: 5 }, (_, i) => ({
          type: 'tool_use',
          id: `pen${++pen}`,
          name: 'pen',
          input: { intent: `part ${i}`, points: [{ x: 100 + i * 60, y: 100 }, { x: 160 + i * 60, y: 400 }], style: 'straight', closed: false },
        }));
        for (const b of blocks) p.onContentBlock?.(b);
        return { content: blocks, toolUses: blocks, text: '', usage: {}, stopReason: 'tool_use' };
      }
      // Later hops just talk, with the speaker tag the model sometimes copies.
      const t = { type: 'text', text: 'Lyra: keep looking, it is all there' };
      p.onContentBlock?.(t);
      return { content: [t], toolUses: [], text: t.text, usage: {}, stopReason: 'end_turn' };
    },
  };
  return {
    activeLlmVision: vi.fn(async () => 'yes'),
    buildLlmProvider: vi.fn(async () => provider),
    providerTimeoutMs: (_p: unknown, ms: number) => ms,
  };
});

import { initDrawService, openDraw, startDraw, playerChat, receiveSnapshot, endDraw, stripSpeakerTag, __test } from './drawService';
import type { DrawGameState } from '../../shared/drawIpc';

const CHAR = 'char-autoclear';
let pushed: DrawGameState[];
const last = (): DrawGameState => pushed[pushed.length - 1];

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Let the drawing runner finish every hop it has work for. */
async function idle(): Promise<void> {
  const s = __test.sessions.get(CHAR) as unknown as { draw: { running: boolean; pendingPlayerChat: string[] } };
  await new Promise((r) => setTimeout(r, 10));
  await until(() => !s.draw.running && s.draw.pendingPlayerChat.length === 0);
}

async function say(text: string): Promise<void> {
  await playerChat(CHAR, text);
  await idle();
}

beforeEach(async () => {
  pushed = [];
  cfg.current = { preferred_name: 'Mika' };
  calls.judged = [];
  calls.drawOpeners = [];
  judge.fn = (lines) => lines.map((_, i) => i + 1);
  initDrawService({
    pushState: (st: DrawGameState) => pushed.push(st),
    pushAiStroke: vi.fn(),
    pushSnapshotRequest: ({ requestId }: { requestId: string }) => {
      queueMicrotask(() => receiveSnapshot(requestId, 'data:image/png;base64,AAAA'));
    },
    pushChatMessage: vi.fn(),
    isSummoned: () => false,
  });
  await openDraw(CHAR);
  const st = await startDraw(CHAR, 3); // first game: the character draws first
  expect(st.drawer).toBe('ai');
  await until(() => calls.drawOpeners.length === 1);
  await idle();
});

afterEach(async () => {
  await endDraw(CHAR);
  __test.sessions.clear();
});

describe('Draw! forced restart (AUTO_CLEAR_WRONG_GUESSES)', () => {
  it('a hint request and an off-topic question do not count toward the wipe', async () => {
    // Only the lines that name something are guesses.
    judge.fn = (lines) => lines.flatMap((l, i) => (/hint|sleep/.test(l) ? [] : [i + 1]));
    const clearSeq = last().clearSeq;
    for (const g of ['a blorp', 'is it a zindle?', 'quorbat']) await say(g);
    await say('i have no idea, can you give me a hint?');
    await say('maybe a frimp');
    await say('unrelated but did you sleep well last night?');
    // Six lines, four guesses: no wipe, and the judge saw all six once.
    expect(calls.judged).toHaveLength(1);
    expect(calls.judged[0]).toHaveLength(6);
    expect(last().clearSeq).toBe(clearSeq);
    expect(calls.drawOpeners).toHaveLength(1);

    // Two more real guesses make six: the game wipes, and only the new
    // lines were judged.
    await say('a grelk');
    expect(last().clearSeq).toBe(clearSeq);
    await say('a vompus');
    expect(calls.judged.slice(1).flat()).toEqual(['a grelk', 'a vompus']);
    expect(last().clearSeq).toBe(clearSeq + 1);
    // The fresh thread opens on the restart AND on the line that came with it.
    expect(calls.drawOpeners).toHaveLength(2);
    const opener = calls.drawOpeners[1];
    expect(opener).toContain('the game wiped the canvas for you');
    expect(opener).toContain('Mika just said: "a vompus"');
  });

  it('still wipes after six real wrong guesses', async () => {
    const clearSeq = last().clearSeq;
    for (const g of ['a blorp', 'zindle', 'quorbat', 'a frimp', 'grelk']) await say(g);
    expect(last().clearSeq).toBe(clearSeq);
    // Five lines can never be six guesses, so nothing was asked yet.
    expect(calls.judged).toHaveLength(0);
    await say('vompus?');
    expect(calls.judged).toHaveLength(1);
    expect(last().clearSeq).toBe(clearSeq + 1);
  });

  it('strips the character\'s own speaker tag from its chat lines', async () => {
    await say('a blorp');
    const aiLines = last().chat.filter((m) => m.from === 'ai' && !m.system).map((m) => m.text);
    expect(aiLines).toContain('keep looking, it is all there');
    expect(aiLines.some((t) => /^lyra\s*:/i.test(t))).toBe(false);
  });
});

describe('stripSpeakerTag', () => {
  it('removes a leading tag with the character\'s own name, any case', () => {
    expect(stripSpeakerTag('Ha-rin: come on, I am trying', 'Ha-rin')).toBe('come on, I am trying');
    expect(stripSpeakerTag('  huimin : still a few more', 'Huimin')).toBe('still a few more');
    expect(stripSpeakerTag('Mr. Bean (v2): hi', 'Mr. Bean (v2)')).toBe('hi');
  });

  it('leaves everything else alone', () => {
    expect(stripSpeakerTag('Mika: that is your line, not mine', 'Lyra')).toBe('Mika: that is your line, not mine');
    expect(stripSpeakerTag('Ok new idea: a snail shell', 'Lyra')).toBe('Ok new idea: a snail shell');
    expect(stripSpeakerTag('I think Lyra: the sequel is better', 'Lyra')).toBe('I think Lyra: the sequel is better');
    expect(stripSpeakerTag('Lyra is drawing: guess', 'Lyra')).toBe('Lyra is drawing: guess');
  });
});
