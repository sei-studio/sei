/**
 * T888: the interrupt button on a call during Draw!.
 *
 * The game is not told of the press. Every line it sends to the call says when
 * what it answers happened (SpokenLineContext.causedAt), and the renderer
 * leaves out one from before the press (useVoiceStore.leaving.test.ts).
 * `heard()` is what is then played, `shown()` the game chat on screen.
 *
 * Same module seams as drawService.autoClear.test.ts; each model call waits
 * for its `answer`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Block = { type: string; text?: string; id?: string; name?: string; input?: object };
interface Ask {
  prompt: string;
  answer: (...content: Block[]) => void;
  fail: () => void;
}
const { asks } = vi.hoisted(() => ({ asks: [] as Ask[] }));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/sei-test', isPackaged: true },
}));
vi.mock('../chat/usageLimit', () => ({ raiseUsageLimitPopup: vi.fn(async () => null) }));
vi.mock('../voice/callState', () => ({ isCallActive: () => true }));
vi.mock('../configStore', () => ({
  // Not the intro game: the player draws first.
  loadConfig: vi.fn(async () => ({ preferred_name: 'Mika', draw_intro_done: true })),
  updateConfig: vi.fn(async () => ({})),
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
vi.mock('../chat/chatService', () => ({ splitReply: (text: string) => (text ? [text] : []) }));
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
  const provider = {
    kind: 'anthropic',
    backend: 'local',
    model: 'test',
    vision: 'yes',
    streaming: true,
    call: (p: { messages: unknown[]; onContentBlock?: (b: unknown) => void }) =>
      new Promise((resolve, reject) => {
        asks.push({
          prompt: JSON.stringify(p.messages),
          answer: (...content) => {
            for (const b of content) p.onContentBlock?.(b);
            const toolUses = content.filter((b) => b.type === 'tool_use');
            resolve({ content, toolUses, text: '', usage: {}, stopReason: toolUses.length ? 'tool_use' : 'end_turn' });
          },
          fail: () => reject(new Error('offline')),
        });
      }),
  };
  return {
    activeLlmVision: vi.fn(async () => 'yes'),
    buildLlmProvider: vi.fn(async () => provider),
    providerTimeoutMs: (_p: unknown, ms: number) => ms,
  };
});

import { initDrawService, openDraw, startDraw, pickDrawWord, playerChat, playerStroke, receiveSnapshot, endDraw, __test } from './drawService';
import type { DrawAiStroke } from '../../shared/drawIpc';

const CHAR = 'char-interrupt';
let sent: Array<{ text: string; causedAt?: number }>;
let strokes: DrawAiStroke[];
let looks = 0;
let pressed: number;

const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const line = (text: string): Block => ({ type: 'text', text });
let pens = 0;
const pen = (): Block => ({
  type: 'tool_use',
  id: `pen${++pens}`,
  name: 'pen',
  input: { intent: 'a part', points: [{ x: 100, y: 100 }, { x: 300, y: 300 }], style: 'straight', closed: false },
});

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await wait(5);
  }
}
async function ask(n: number): Promise<Ask> {
  await until(() => asks.length >= n);
  return asks[n - 1];
}
async function press(): Promise<void> {
  await wait(3);
  pressed = Date.now();
  await wait(3);
}
const heard = (): string[] => sent.filter((l) => l.causedAt === undefined || l.causedAt > pressed).map((l) => l.text);
const session = () => __test.sessions.get(CHAR)!;
const shown = (): string[] => session().chat.filter((m) => m.from === 'ai' && !m.system).map((m) => m.text);

/** The player draws; her looks at it are taken by hand (`look`). */
async function playerDraws(): Promise<void> {
  const st = await startDraw(CHAR, 2);
  pickDrawWord(CHAR, st.wordChoices![0]);
  clearInterval(session().poll!);
}
function look(): void {
  playerStroke(CHAR, { id: `s${++looks}`, points: [{ x: looks, y: 1 }, { x: 90, y: 90 }] });
  void __test.dispatchGuess(session());
}
/** She draws (the second turn of a round). */
async function sheDraws(): Promise<void> {
  await playerDraws();
  look();
  (await ask(1)).answer(line(session().word));
  (await ask(2)).answer();
  await until(() => session().drawer === 'ai', 8000);
  await ask(3);
  asks.splice(0, 2);
  sent.length = 0;
}

beforeEach(async () => {
  asks.length = 0;
  sent = [];
  strokes = [];
  pressed = 0;
  initDrawService({
    pushState: () => {},
    pushAiStroke: (s) => void strokes.push(s),
    pushSnapshotRequest: ({ requestId }) => queueMicrotask(() => receiveSnapshot(requestId, `data:image/png;base64,${'A'.repeat(4 * ++looks)}`)),
    pushChatMessage: (_id, msg, speech) => void sent.push({ text: msg.text, causedAt: speech?.causedAt }),
    isSummoned: () => false,
  });
  await openDraw(CHAR);
});
afterEach(async () => {
  await endDraw(CHAR);
  __test.sessions.clear();
});

describe('while the player draws', () => {
  it('a guess that was under way is not played, only shown; one about the next look is played', async () => {
    await playerDraws();
    look();
    const first = await ask(1);
    await press();
    first.answer(line('a zindle?'));
    await until(() => shown().length === 1);
    expect(heard()).toEqual([]);
    look();
    (await ask(2)).answer(line('oh, a blorp'));
    await until(() => shown().length === 2);
    expect(shown()).toEqual(['a zindle?', 'oh, a blorp']);
    expect(heard()).toEqual(['oh, a blorp']);
  });

  it('an answer to something from before the press stays quiet, also when she turns to it later or again', async () => {
    await playerDraws();
    look();
    const first = await ask(1);
    await playerChat(CHAR, 'any idea?');
    await press();
    first.answer(line('a zindle?'));
    await until(() => shown().length === 1);
    look();
    const second = await ask(2);
    expect(second.prompt).toContain('any idea?');
    second.fail();
    await until(() => !session().guess.inFlight);
    look();
    const third = await ask(3);
    expect(third.prompt).toContain('any idea?');
    third.answer(line('none at all'));
    await until(() => shown().length === 2);
    expect(heard()).toEqual([]);
  });

  it('what the player says after it is answered', async () => {
    await playerDraws();
    await playerChat(CHAR, 'any idea?');
    await press();
    await playerChat(CHAR, 'it is an animal');
    look();
    (await ask(1)).answer(line('then a zindle'));
    await until(() => shown().length === 1);
    expect(heard()).toEqual(['then a zindle']);
  });
});

describe('while she draws', () => {
  it('what she says in that drawing is not played, the drawing goes on, and a guess after it is answered', async () => {
    await sheDraws();
    const first = await ask(1);
    await press();
    first.answer(line('watch this'), pen());
    (await ask(2)).answer(line('and now the tail'), pen());
    (await ask(3)).answer(line('done'));
    await until(() => shown().includes('done'));
    expect(shown().slice(-3)).toEqual(['watch this', 'and now the tail', 'done']);
    expect(heard()).toEqual([]);
    expect(strokes).toHaveLength(2);
    await playerChat(CHAR, 'a frimp?');
    (await ask(4)).answer(line('nope'));
    await until(() => shown().includes('nope'));
    expect(heard()).toEqual(['nope']);
  }, 20_000);

  it('a guess in the middle of a drawing is answered', async () => {
    await sheDraws();
    const first = await ask(1);
    await press();
    await playerChat(CHAR, 'a frimp?');
    first.answer(line('watch this'), pen());
    (await ask(2)).answer(line('nope'));
    await until(() => shown().includes('nope'));
    expect(heard()).toEqual(['nope']);
  }, 20_000);

  it('when she comes back to it on her own after the press, that is new', async () => {
    await sheDraws();
    (await ask(1)).answer(line('there'), pen());
    (await ask(2)).answer();
    await until(() => !session().draw.running);
    await press();
    session().draw.lastActivityAt = 0;
    (await ask(3)).answer(line('need a hint?'));
    await until(() => shown().includes('need a hint?'));
    expect(heard()).toEqual(['need a hint?']);
  }, 20_000);
});

describe('at the end of a turn', () => {
  it.each([[false, []], [true, ['ha, got it']]])('her words on it, turn over after the press: %s', async (late, played) => {
    await playerDraws();
    look();
    const guess = await ask(1);
    if (late) await press();
    guess.answer(line(session().word));
    const end = await ask(2);
    sent.length = 0;
    if (!late) await press();
    end.answer(line('ha, got it'));
    await until(() => shown().includes('ha, got it'));
    expect(heard()).toEqual(played);
  });
});
