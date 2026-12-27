/**
 * 261115: KTANE expert mode on the real chat turn.
 *
 * Pins: while a session is on, the manual rides the cached system prompt,
 * bomb_notes() rides last on every turn kind (one list, for the cache
 * prefix), the companion's notes ride the uncached tail, the player's turn
 * thinks (adaptive) with room for it, a line plus notes ends the turn in one
 * call, notes without a line get one more hop, and idle chatter is skipped.
 * Mocks copied from chatService.together.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';

const { createSpy, streamSpy, getCharacterSpy, patchCharacterSpy } = vi.hoisted(() => ({
  createSpy: vi.fn(),
  streamSpy: vi.fn(),
  getCharacterSpy: vi.fn(),
  patchCharacterSpy: vi.fn(),
}));
vi.mock('../analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../analytics')>()),
  capture: vi.fn(),
}));
vi.mock('./sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => ({
    client: { messages: { create: createSpy, stream: streamSpy } },
    model: 'test-model',
  })),
}));
vi.mock('../characterStore', () => ({
  getCharacter: getCharacterSpy,
  patchCharacter: patchCharacterSpy,
}));
vi.mock('../configStore', () => ({
  loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })),
}));
vi.mock('../llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({ lastProvider: 'fake', beginTurn() {}, async runTool() { return { content: 'nothing', is_error: false }; } }),
}));

import type { ChatDeps } from './chatService';
import { sendChatMessage, sendCompanionVoiceTurn, sendVoiceGreetingTurn, sendVoiceIdleTurn } from './chatService';
import { setCallActive } from '../voice/callState';
import { __resetKtaneForTests, endKtaneSession, getKtaneState, initKtaneService, startKtaneSession } from '../ktane/ktaneService';

const CHAR = '77777777-7777-4777-8777-777777777777';
let dir: string;

type Req = {
  system: Array<{ type: string; text: string }>;
  tools?: Array<{ name: string }>;
  messages: Array<{ role: string; content: unknown }>;
  max_tokens: number;
  thinking?: unknown;
};
const req = (i: number): Req => createSpy.mock.calls[i][0] as Req;
const toolNames = (r: Req): string[] => (r.tools ?? []).map((t) => t.name);
const systemText = (r: Req): string => r.system.map((b) => b.text).join('\n');
const lastUserText = (r: Req): string => JSON.stringify(r.messages[r.messages.length - 1].content);

const deps = (over: Partial<ChatDeps> = {}): ChatDeps => ({
  getLanState: () => ({ kind: 'closed' }),
  summon: vi.fn(async () => undefined),
  leaveGame: vi.fn(),
  ...over,
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-ktane-'));
  _setUserDataOverride(dir);
  const character = { id: CHAR, name: 'Sui', persona: { source: 'gremlin', expanded: 'PERSONA' }, metadata: {} };
  getCharacterSpy.mockImplementation(async () => structuredClone(character));
  patchCharacterSpy.mockImplementation(async (_id: string, fn: (c: typeof character) => typeof character) => fn(structuredClone(character)));
  createSpy.mockReset();
  streamSpy.mockReset();
  __resetKtaneForTests();
  initKtaneService({ pushState: () => {}, pushChatMessage: () => {} });
});
afterEach(async () => {
  await endKtaneSession(CHAR, 'user_end');
  await drainScopedWrites();
  __resetKtaneForTests();
  setCallActive(CHAR, false);
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

/** One streamed model response: the text arrives in a few deltas. */
function streamed(text: string, extra: unknown[] = [], stop_reason = 'end_turn') {
  const content = [...(text ? [{ type: 'text', text }] : []), ...extra];
  return {
    async *[Symbol.asyncIterator]() {
      for (const d of text.match(/.{1,9}/gs) ?? []) yield { type: 'content_block_delta', delta: { type: 'text_delta', text: d } };
    },
    finalMessage: async () => ({ content, stop_reason }),
  };
}

/** The lines a streamed call turn speaks, in order. */
async function spoken(text = 'it flashes red, blue, red'): Promise<string[]> {
  const lines: string[] = [];
  await sendChatMessage({ characterId: CHAR, text, voiceCall: true }, deps({ emitReply: (_id, m) => void lines.push(m.text) }));
  return lines;
}

describe('a repeated step in her reply (261227)', () => {
  const SIMON = 'Hit the red one. Hit the blue one. Hit the red one.';

  it('is spoken every time during a bomb, streamed on a call', async () => {
    await startKtaneSession(CHAR, { onCall: true });
    streamSpy.mockReturnValueOnce(streamed(SIMON));
    expect(await spoken()).toEqual(['Hit the red one.', 'Hit the blue one.', 'Hit the red one.']);
  });

  it('is kept in a typed reply and in the turns that do not stream', async () => {
    await startKtaneSession(CHAR);
    createSpy.mockResolvedValue({ content: [{ type: 'text', text: SIMON }] });
    const typed = await sendChatMessage({ characterId: CHAR, text: 'red, blue, red' }, deps());
    expect(typed.replies.map((m) => m.text).join(' ').match(/red one/g)).toHaveLength(2);
    setCallActive(CHAR, true);
    const greet = await sendVoiceGreetingTurn(CHAR, []);
    expect(greet.map((m) => m.text).join(' ').match(/red one/g)).toHaveLength(2);
  });

  it('a second model call that says the same line again is heard once', async () => {
    await startKtaneSession(CHAR, { onCall: true });
    const look = { type: 'tool_use', id: 'tu_s', name: 'search', input: { query: 'ktane' } };
    streamSpy.mockReturnValueOnce(streamed('Cut the third wire.', [look], 'tool_use'));
    streamSpy.mockReturnValueOnce(streamed('Cut the third wire. Tell me when it is done.'));
    expect(await spoken('three wires')).toEqual(['Cut the third wire.', 'Tell me when it is done.']);
  });

  // The review's route: up and right in turns, six times each; and one straight on.
  const ZIGZAG = Array.from({ length: 12 }, (_, i) => (i % 2 ? 'Move one square right.' : 'Move one square up.'));
  const STRAIGHT = Array.from({ length: 12 }, () => 'Go one square right.');
  const RUNAWAY = Array.from({ length: 60 }, () => 'Go one square right.');
  const squares = (texts: string[]): number => texts.join(' ').match(/one square/g)?.length ?? 0;

  it.each([
    ['in turns', ZIGZAG, 12],
    ['straight on', STRAIGHT, 12],
    ['a runaway loop', RUNAWAY, 20],
  ])('a maze route %s, streamed, typed and not streamed', async (_name, route, want) => {
    await startKtaneSession(CHAR, { onCall: true });
    streamSpy.mockReturnValueOnce(streamed(route.join(' ')));
    expect(await spoken('how do I get there')).toEqual(route.slice(0, want));

    createSpy.mockResolvedValue({ content: [{ type: 'text', text: route.join(' ') }] });
    const typed = await sendChatMessage({ characterId: CHAR, text: 'how do I get there' }, deps());
    expect(squares(typed.replies.map((m) => m.text))).toBe(want);
    setCallActive(CHAR, true);
    expect(squares((await sendVoiceGreetingTurn(CHAR, [])).map((m) => m.text))).toBe(want);
  });

  it('is still dropped with no bomb on', async () => {
    streamSpy.mockReturnValueOnce(streamed(SIMON));
    expect(await spoken()).toEqual(['Hit the red one.', 'Hit the blue one.']);
  });
});

describe('a group call with a bomb on (261227)', () => {
  const MARV = '88888888-8888-4888-8888-888888888888';
  afterEach(() => setCallActive(MARV, false));

  it('the companion without the manual is told so on every call turn and gets no tool; idle chatter waits', async () => {
    await startKtaneSession(CHAR, { onCall: true }); // Sui
    getCharacterSpy.mockImplementation(async (id: string) => ({ id, name: id === MARV ? 'Marv' : 'Sui', persona: { source: 's', expanded: 'P' }, metadata: {} }));
    setCallActive(CHAR, true);
    setCallActive(MARV, true);
    createSpy.mockResolvedValue({ content: [{ type: 'text', text: '(silence)' }] });
    await sendChatMessage({ characterId: MARV, text: 'four wires, red red blue yellow', voiceCall: true, voicePeers: ['Sui'] }, deps());
    await sendVoiceGreetingTurn(MARV, ['Sui']);
    await sendCompanionVoiceTurn(MARV, { peers: ['Sui'], speakerName: 'Sui', text: 'marv, say hi' });
    expect(createSpy).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 3; i++) {
      expect(lastUserText(req(i)), String(i)).toContain('Sui has the bomb manual and you do not');
      expect(toolNames(req(i))).not.toContain('bomb_notes');
      expect(systemText(req(i))).not.toContain('BOMB DEFUSAL');
      expect(req(i).thinking).toEqual({ type: 'disabled' });
    }
    expect((await sendVoiceIdleTurn(MARV, 30, ['Sui'])).messages).toEqual([]);
    expect(createSpy).toHaveBeenCalledTimes(3);
  });
});

describe('a turn that thought and said nothing (261227)', () => {
  const EMPTY = { stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: 'the maze...', signature: 's' }] };

  it('is asked once more without thinking, typed and on a call', async () => {
    await startKtaneSession(CHAR);
    createSpy.mockResolvedValueOnce(EMPTY).mockResolvedValueOnce({ content: [{ type: 'text', text: 'go up, then right' }] });
    const r = await sendChatMessage({ characterId: CHAR, text: 'circle at 1 2' }, deps());
    expect(r.replies.map((m) => m.text).join(' ')).toContain('go up, then right');
    expect(req(0).thinking).toEqual({ type: 'adaptive' });
    expect(req(1).thinking).toEqual({ type: 'disabled' });
    expect(JSON.stringify(req(1).messages)).not.toContain('the maze...');
    streamSpy.mockReturnValueOnce({ ...streamed(''), finalMessage: async () => EMPTY }).mockReturnValueOnce(streamed('Go up, then right.'));
    expect(await spoken()).toEqual(['Go up, then right.']);
  });

  it('only once, and a chosen silence is left alone', async () => {
    await startKtaneSession(CHAR);
    streamSpy.mockImplementation(() => ({ ...streamed(''), finalMessage: async () => EMPTY }));
    expect(await spoken()).toEqual([]);
    expect(streamSpy).toHaveBeenCalledTimes(2);
    streamSpy.mockReset();
    streamSpy.mockImplementation(() => streamed('(silence)'));
    expect(await spoken()).toEqual([]);
    expect(streamSpy).toHaveBeenCalledTimes(1);
  });

  it('a normal turn that comes back empty is not asked again', async () => {
    streamSpy.mockImplementation(() => ({ ...streamed(''), finalMessage: async () => EMPTY }));
    await spoken();
    expect(streamSpy).toHaveBeenCalledTimes(1);
  });
});

describe('KTANE expert mode on her turns', () => {
  it('nothing changes without a session', async () => {
    createSpy.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    await sendChatMessage({ characterId: CHAR, text: 'hi' }, deps());
    expect(toolNames(req(0))).not.toContain('bomb_notes');
    expect(systemText(req(0))).not.toContain('BOMB DEFUSAL');
    expect(lastUserText(req(0))).not.toContain('your bomb notes');
    expect(req(0).thinking).toEqual({ type: 'disabled' });
  });

  it('a session adds the manual, the notes and thinking; the tool rides last on every turn kind', async () => {
    await startKtaneSession(CHAR, { onCall: true });
    setCallActive(CHAR, true);
    createSpy.mockResolvedValue({ content: [{ type: 'text', text: 'what is the serial number?' }] });

    await sendChatMessage({ characterId: CHAR, text: 'ok i have a bomb', voiceCall: true }, deps());
    const r = req(0);
    expect(systemText(r)).toContain('# BOMB DEFUSAL SESSION');
    expect(systemText(r)).toContain('# BOMB DEFUSAL MANUAL');
    expect(toolNames(r).at(-1)).toBe('bomb_notes');
    expect(lastUserText(r)).toContain('[your bomb notes, bomb 1]');
    expect(r.thinking).toEqual({ type: 'adaptive' });
    expect(r.max_tokens).toBe(3000);

    await sendVoiceGreetingTurn(CHAR, []);
    const lists = createSpy.mock.calls.map((c) => JSON.stringify((c[0] as Req).tools));
    expect(lists).toHaveLength(2);
    expect(new Set(lists).size).toBe(1);
  });

  it('idle chatter is skipped while a bomb is on', async () => {
    await startKtaneSession(CHAR, { onCall: true });
    setCallActive(CHAR, true);
    const res = await sendVoiceIdleTurn(CHAR, 30, []);
    expect(res.messages).toEqual([]);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('a line plus notes ends the turn in one call and fills her notes', async () => {
    await startKtaneSession(CHAR);
    createSpy.mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [
        { type: 'thinking', thinking: 'Serial AL5QF2, last digit even.', signature: 'sig' },
        { type: 'text', text: 'got it. which module first?' },
        { type: 'tool_use', id: 'tu_n', name: 'bomb_notes', input: { serial: 'AL5QF2', batteries: 2 } },
      ],
    });
    const result = await sendChatMessage({ characterId: CHAR, text: 'serial is AL5QF2, two batteries' }, deps());
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(result.replies.map((m) => m.text).join(' ')).toContain('which module first');
    expect(getKtaneState(CHAR)?.sheet).toMatchObject({ serial: 'AL5QF2', batteries: 2 });
  });

  it('notes with no line get one more hop for the line', async () => {
    await startKtaneSession(CHAR);
    createSpy.mockResolvedValueOnce({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'tu_n', name: 'bomb_notes', input: { module: 'wires', memo: '4 wires' } }],
    });
    createSpy.mockResolvedValueOnce({ content: [{ type: 'text', text: 'cut the second wire' }] });
    const result = await sendChatMessage({ characterId: CHAR, text: 'four wires: red red blue yellow' }, deps());
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(req(1).messages)).toContain('Noted. Now say your line');
    expect(result.replies.map((m) => m.text).join(' ')).toContain('cut the second wire');
    expect(getKtaneState(CHAR)?.sheet).toMatchObject({ module: 'wires', memo: '4 wires' });
  });
});
