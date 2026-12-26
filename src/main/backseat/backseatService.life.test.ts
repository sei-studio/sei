/**
 * T806c (261226): a Backseat turn carries the companion's job and backstory,
 * in the cached persona block, only on the player's own companion as it was
 * generated. The real prompt builder runs here; the model and the stores
 * around it are stubs, as in the streaming test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORY = 'Tamsin grew up above a lighthouse supply shop in Quillport.';
const own = {
  id: 'tamsin',
  name: 'Tamsin',
  owner: null as string | null,
  persona: { source: `Backstory: ${STORY}`, expanded: 'THE CARD' },
  metadata: { soulcaster_sheet: { name: 'Tamsin', occupation: 'chart keeper', backstory: STORY } } as Record<string, unknown>,
};
type Block = { text: string; cache_control?: unknown };

const h = vi.hoisted(() => ({ character: {} as unknown, systems: [] as unknown[] }));

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'x' }));
vi.mock('../paths', () => ({ paths: { memoryDir: () => '/nonexistent/sei-test-memory' } }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({}) }));
vi.mock('../characterStore', () => ({ getCharacter: async () => h.character }));
vi.mock('../chat/sdk', () => ({ CHAT_TIMEOUT_MS: 1000 }));
vi.mock('../llm', () => ({
  activeLlmVision: async () => 'yes',
  buildLlmProvider: async () => ({
    kind: 'anthropic',
    model: 'test',
    streaming: false,
    call: async (p: { system: unknown }) => {
      h.systems.push(p.system);
      return {
        content: [{ type: 'text', text: 'Hello there.' }],
        usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
        stopReason: 'end_turn',
      };
    },
  }),
}));
vi.mock('../chat/chatService', () => ({
  toMessages: () => [],
  isSilenceFiller: () => false,
  splitReply: (t: string) => [t],
}));
vi.mock('../chat/continuity', () => ({ readChatContext: async () => ({ summary: '', history: [] }), foldIfDue: async () => {} }));
vi.mock('../chat/playSummary', () => ({ playSummaryText: () => '' }));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: async () => '' }));
vi.mock('../chat/chatStore', () => ({ appendMessage: async () => {} }));
vi.mock('./backseatLog', () => ({
  createBackseatLog: async () => ({ line: () => {}, close: async () => {} }),
  NULL_BACKSEAT_LOG: { line: () => {}, close: async () => {} },
}));

import { endBackseat, handleTick, initBackseatService, startBackseat } from './backseatService';

/** The system prompt of the first look of a share. */
async function systemFor(character: unknown): Promise<Block[]> {
  h.character = character;
  await startBackseat(own.id, 'window:1:0', 'Game', 'voice');
  await handleTick({
    characterId: own.id,
    kind: 'start',
    grid: 'data:image/jpeg;base64,AAAA',
    capturedAt: Date.now(),
    frameAges: [0],
  });
  expect(h.systems).toHaveLength(1);
  return h.systems[0] as Block[];
}

describe('the companion\'s own life in Backseat', () => {
  beforeEach(() => {
    h.systems.length = 0;
    initBackseatService({
      pushChatMessage: () => {},
      pushState: () => {},
      pushLine: () => {},
      requestClip: () => {},
      isCallActive: () => true,
    });
  });
  afterEach(async () => {
    await endBackseat(own.id, 'user');
  });

  it('follows the card inside the cached persona block', async () => {
    const system = await systemFor(own);
    const persona = system.find((b) => b.text.includes('THE CARD'))!;
    expect(persona.text).toContain('Your work: chart keeper');
    expect(persona.text).toContain(`Your story: ${STORY}`);
    expect(persona.cache_control).toBeTruthy();
    expect(system.filter((b) => b.text.includes('# YOUR LIFE'))).toHaveLength(1);
  });

  it.each([
    ['shared by someone else', { ...own, owner: 'someone-else' }],
    ['renamed', { ...own, name: 'Wren' }],
    ['rewritten by hand', { ...own, metadata: { ...own.metadata, prompt_mode: 'advanced' } }],
  ])('a companion %s runs without it', async (_name, character) => {
    const text = (await systemFor(character)).map((b) => b.text).join('\n');
    expect(text).toContain('THE CARD');
    expect(text).not.toContain('# YOUR LIFE');
  });
});
