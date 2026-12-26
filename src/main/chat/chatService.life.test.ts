/**
 * T806b: which chat turns carry the companion's job and backstory. Typed chat
 * and the first hello on the player's own companion do; calls, WorldLink lines
 * and companions someone else shared do not.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride } from '../paths';
import { drainScopedWrites } from '../profile/scopeBarrier';

const { createSpy, getCharacterSpy, patchCharacterSpy } = vi.hoisted(() => ({
  createSpy: vi.fn(),
  getCharacterSpy: vi.fn(),
  patchCharacterSpy: vi.fn(),
}));
vi.mock('../cloud/personaModeration', () => ({ personaCloudAllowed: vi.fn(async () => true) }));
vi.mock('../analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../analytics')>()),
  capture: vi.fn(),
}));
vi.mock('./sdk', () => ({
  CHAT_TIMEOUT_MS: 30_000,
  buildChatSdk: vi.fn(async () => ({
    client: { messages: { create: createSpy, stream: vi.fn() } },
    model: 'test-model',
  })),
}));
vi.mock('../characterStore', () => ({ getCharacter: getCharacterSpy, patchCharacter: patchCharacterSpy }));
vi.mock('../configStore', () => ({ loadConfig: vi.fn(async () => ({ preferred_name: 'Player' })) }));
vi.mock('../llm/webSearchSettings', () => ({
  resolveWebSearchSettings: () => ({ provider: 'auto', api_key: '' }),
  getChatWebSession: () => ({ lastProvider: 'fake', beginTurn() {}, async runTool() { return { content: 'nothing', is_error: false }; } }),
}));

import type { ChatDeps } from './chatService';
import { sendChatMessage, sendDesktopLineTurn, sendFirstMeetingTurn } from './chatService';
import { setCallActive } from '../voice/callState';
import { devRoomSource, setRoomSource } from '../seilink/roomContext';

const CHAR = '77777777-7777-4777-8777-777777777777';
const FIXTURE = path.join(__dirname, '..', 'seilink', '__fixtures__', 'room-pack', 'room.json');
const STORY = 'Tamsin grew up above a lighthouse supply shop in Quillport.';
const character = {
  id: CHAR,
  name: 'Tamsin',
  owner: null as string | null,
  persona: { source: `Backstory: ${STORY}`, expanded: 'THE CARD' },
  metadata: { soulcaster_sheet: { name: 'Tamsin', occupation: 'chart keeper', backstory: STORY } },
};

type Block = { text: string; cache_control?: unknown };
const system = (): Block[] => createSpy.mock.calls[0][0].system as Block[];
const systemText = (): string => system().map((b) => b.text).join('\n');
const deps: ChatDeps = {
  getLanState: () => ({ kind: 'closed' }),
  summon: vi.fn(async () => undefined),
  leaveGame: vi.fn(),
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sei-chat-life-'));
  _setUserDataOverride(dir);
  getCharacterSpy.mockImplementation(async () => structuredClone(character));
  patchCharacterSpy.mockImplementation(async (_id: string, fn: (c: typeof character) => typeof character) => fn(structuredClone(character)));
  createSpy.mockReset();
  createSpy.mockResolvedValue({ content: [{ type: 'text', text: 'hey' }] });
});
afterEach(async () => {
  await drainScopedWrites();
  setRoomSource(null);
  setCallActive(CHAR, false);
  _setUserDataOverride(null);
  await rm(dir, { recursive: true, force: true });
});

describe('the companion\'s own life in the chat prompt', () => {
  it('typed chat: follows the card inside the cached persona block', async () => {
    await sendChatMessage({ characterId: CHAR, text: 'what do you do for work?' }, deps);
    const persona = system().find((b) => b.text.includes('THE CARD'))!;
    expect(persona.text.indexOf('Your work: chart keeper')).toBeGreaterThan(persona.text.indexOf('THE CARD'));
    expect(persona.text).toContain(`Your story: ${STORY}`);
    expect(persona.cache_control).toBeTruthy();
    expect(system().filter((b) => b.text.includes('# YOUR LIFE'))).toHaveLength(1);
  });

  it('the first hello carries it too', async () => {
    await sendFirstMeetingTurn(CHAR);
    expect(systemText()).toContain('Your work: chart keeper');
  });

  it('a call and a WorldLink line do not', async () => {
    setCallActive(CHAR, true);
    await sendChatMessage({ characterId: CHAR, text: 'what do you do for work?', voiceCall: true }, deps);
    expect(systemText()).toContain('THE CARD');
    expect(systemText()).not.toContain('# YOUR LIFE');
    setCallActive(CHAR, false);

    createSpy.mockClear();
    setRoomSource(devRoomSource(FIXTURE));
    await sendDesktopLineTurn(CHAR, 'poke');
    expect(systemText()).toContain('THE CARD');
    expect(systemText()).not.toContain('# YOUR LIFE');
  });

  it('a companion someone else shared does not', async () => {
    getCharacterSpy.mockImplementation(async () => ({ ...structuredClone(character), owner: 'someone-else' }));
    await sendChatMessage({ characterId: CHAR, text: 'what do you do for work?' }, deps);
    expect(systemText()).toContain('THE CARD');
    expect(systemText()).not.toContain('# YOUR LIFE');
  });
});
