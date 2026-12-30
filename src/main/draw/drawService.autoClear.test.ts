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
  signal?: AbortSignal;
};

const { cfg, judge, script, calls } = vi.hoisted(() => ({
  cfg: { current: {} as Record<string, unknown> },
  judge: {
    fn: (lines: string[]): number[] => lines.map((_, i) => i + 1),
    /** Throw instead of answering. */
    fail: false,
    /** Hold the call open until release(); records an abort meanwhile. */
    hold: false,
    release: null as null | (() => void),
    aborted: false,
  },
  /** Later drawing hops: 'pen' makes one a tool-continuation hop. */
  script: { hops: [] as string[] },
  calls: { judged: [] as string[][], drawOpeners: [] as string[], drawHops: 0 },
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
        if (judge.hold) {
          await new Promise<void>((resolve) => {
            judge.release = resolve;
            p.signal?.addEventListener('abort', () => {
              judge.aborted = true;
            });
          });
          if (p.signal?.aborted) throw new Error('aborted');
        }
        if (judge.fail) throw new Error('offline');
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
      calls.drawHops += 1;
      const hop = script.hops.shift();
      if (hop === 'refuse') return { content: [], toolUses: [], text: '', usage: {}, stopReason: 'refusal' };
      if (hop === 'pen') {
        const b = {
          type: 'tool_use',
          id: `pen${++pen}`,
          name: 'pen',
          input: { intent: 'more', points: [{ x: 500, y: 500 }, { x: 600, y: 600 }], style: 'straight', closed: false },
        };
        p.onContentBlock?.(b);
        return { content: [b], toolUses: [b], text: '', usage: {}, stopReason: 'tool_use' };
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
import { capture, captureSurfaceError } from '../analytics';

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
  calls.drawHops = 0;
  script.hops = [];
  judge.fn = (lines) => lines.map((_, i) => i + 1);
  judge.fail = false;
  judge.hold = false;
  judge.release = null;
  judge.aborted = false;
  vi.mocked(capture).mockClear();
  vi.mocked(captureSurfaceError).mockClear();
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

  it('a refusal in the middle of the drawing is counted (261227)', async () => {
    script.hops = ['refuse'];
    await say('a blorp');
    expect(vi.mocked(captureSurfaceError)).toHaveBeenCalledWith('draw', 'model_refusal', CHAR, { refusal_category: 'none' });
  });

  it('strips the character\'s own speaker tag from its chat lines', async () => {
    await say('a blorp');
    const aiLines = last().chat.filter((m) => m.from === 'ai' && !m.system).map((m) => m.text);
    expect(aiLines).toContain('keep looking, it is all there');
    expect(aiLines.some((t) => /^lyra\s*:/i.test(t))).toBe(false);
  });
});

// 261222 review follow-ups: a failed check is not retried every hop, a line
// that lands mid-check keeps its place, and turn end / close abort the check
// without touching the next turn's runner.
describe('the guess check itself', () => {
  type Sess = { word: string; draw: { running: boolean; done: boolean; attemptLines: Array<{ text: string; guess: boolean | null }> } };
  const sess = (): Sess => __test.sessions.get(CHAR) as unknown as Sess;

  it('after a failed check: no wipe, no retry on later hops, a retry once a new line arrives', async () => {
    judge.fail = true;
    const clearSeq = last().clearSeq;
    for (const g of ['a blorp', 'zindle', 'quorbat', 'a frimp', 'grelk']) await say(g);
    // The sixth line's hop asks, fails, and then draws a stroke, which makes
    // a tool-continuation hop (the picture is still in progress); that hop
    // must not ask again.
    script.hops = ['pen'];
    sess().draw.done = false;
    const hopsBefore = calls.drawHops;
    await say('vompus');
    expect(calls.drawHops - hopsBefore).toBe(2);
    expect(calls.judged).toHaveLength(1);
    expect(last().clearSeq).toBe(clearSeq);
    expect(sess().draw.attemptLines.every((l) => l.guess === null)).toBe(true);
    // Beta analytics: the failure is counted with its class and provider kind.
    await until(() => vi.mocked(captureSurfaceError).mock.calls.length > 0);
    expect(captureSurfaceError).toHaveBeenCalledWith('draw', 'guess_check_other', CHAR);
    expect(capture).toHaveBeenCalledWith(
      'draw_guess_check',
      expect.objectContaining({ ok: false, error_class: 'other', provider_kind: 'anthropic', lines_asked: 6 }),
    );

    // A new line: asked again, all seven unjudged lines at once.
    judge.fail = false;
    await say('a snorkel');
    expect(calls.judged).toHaveLength(2);
    expect(calls.judged[1]).toHaveLength(7);
    expect(last().clearSeq).toBe(clearSeq + 1);
    expect(capture).toHaveBeenCalledWith('draw_guess_check', expect.objectContaining({ ok: true, guesses: 7 }));
  });

  it('a line that arrives while the check runs is judged later, not mixed into the running answer', async () => {
    judge.fn = (lines) => (lines.length === 6 ? [1, 2, 3, 4] : lines.map((_, i) => i + 1));
    for (const g of ['a blorp', 'zindle', 'quorbat', 'a frimp', 'hint please']) await say(g);
    judge.hold = true;
    await playerChat(CHAR, 'how was your day?');
    await until(() => judge.release !== null);
    await playerChat(CHAR, 'a grelk'); // lands mid-check
    judge.hold = false;
    judge.release?.();
    await idle();
    // 4 of the first 6 were guesses; "a grelk" stayed unjudged (4 + 1 < 6).
    expect(calls.judged).toHaveLength(1);
    expect(sess().draw.attemptLines.map((l) => l.guess)).toEqual([true, true, true, true, false, false, null]);
    await say('a vompus');
    expect(calls.judged[1]).toEqual(['a grelk', 'a vompus']);
  });

  it('the turn ending mid-check aborts it, and the late call leaves the next turn\'s runner alone', async () => {
    for (const g of ['a blorp', 'zindle', 'quorbat', 'a frimp', 'grelk']) await say(g);
    judge.hold = true;
    await playerChat(CHAR, 'vompus');
    await until(() => judge.release !== null);
    const s = sess();
    const old = s.draw;
    expect(old.running).toBe(true);
    // The player gets it: the turn ends, which tears the check down.
    await playerChat(CHAR, s.word);
    expect(judge.aborted).toBe(true);
    // Stand in for the next turn's runner before the aborted call settles.
    const next = { ...old, running: true };
    s.draw = next;
    judge.release?.();
    await new Promise((r) => setTimeout(r, 30));
    expect(old.running).toBe(false);
    expect(next.running).toBe(true);
    // No wipe came out of the dead check.
    expect(calls.judged).toHaveLength(1);
    expect(old.attemptLines.every((l) => l.guess === null)).toBe(true);
  });

  it('closing the game mid-check aborts it', async () => {
    for (const g of ['a blorp', 'zindle', 'quorbat', 'a frimp', 'grelk']) await say(g);
    judge.hold = true;
    await playerChat(CHAR, 'vompus');
    await until(() => judge.release !== null);
    await endDraw(CHAR);
    expect(judge.aborted).toBe(true);
    judge.release?.();
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.drawOpeners).toHaveLength(1);
    // An abort is not a failure: nothing is reported.
    expect(captureSurfaceError).not.toHaveBeenCalled();
    expect(vi.mocked(capture).mock.calls.some(([e]) => e === 'draw_guess_check')).toBe(false);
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
