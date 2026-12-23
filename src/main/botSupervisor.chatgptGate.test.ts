/**
 * T780 — the ChatGPT-plan summon branch after its modules (./chatgptPlan,
 * ./llm) became first-use imports. The branch must still ask main's session
 * before fork, resolve the account's model, and latch a refusal in the session.
 * Harness mirrors botSupervisor.ollamaGate.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { getCharacterSpy, loadConfigSpy, sendStatusSpy, session, resolveModelSpy } = vi.hoisted(() => ({
  getCharacterSpy: vi.fn(),
  loadConfigSpy: vi.fn(),
  sendStatusSpy: vi.fn(),
  session: {
    assertUsable: vi.fn(),
    getAccessToken: vi.fn(),
    reportError: vi.fn(),
  },
  resolveModelSpy: vi.fn(),
}));

vi.mock('electron', () => ({
  utilityProcess: { fork: vi.fn() },
  MessageChannelMain: vi.fn(),
  app: { getPath: (_n: string) => '/tmp/sei-default' },
}));
vi.mock('./characterStore', () => ({
  getCharacter: getCharacterSpy,
  patchCharacter: vi.fn(async () => null),
}));
vi.mock('./apiKeyStore', () => ({
  loadApiKey: vi.fn(async () => ''),
  hasApiKey: vi.fn(async () => true),
  getAiBackendKind: vi.fn(async () => 'local'),
}));
vi.mock('./chat/continuity', () => ({
  buildLaunchContinuity: vi.fn(async () => null),
}));
vi.mock('./configStore', () => ({
  loadConfig: loadConfigSpy,
  saveConfig: vi.fn(async () => {}),
  addPlaytimeMs: vi.fn(async () => {}),
}));
vi.mock('./logRouter', () => ({
  createLogRouter: vi.fn(async () => ({ close: vi.fn(async () => {}) })),
}));
vi.mock('./chatgptPlan', () => ({ chatgptSession: () => session }));
vi.mock('./llm', () => ({ resolveChatgptModel: resolveModelSpy }));

import { createBotSupervisor } from './botSupervisor';
import { ChatgptSummonError } from './chatgptPlan/botBridge';

const A = 'char-aaaa';

function makeSupervisor(): ReturnType<typeof createBotSupervisor> {
  return createBotSupervisor({
    getLanPort: () => null,
    sendStatus: sendStatusSpy,
    sendLog: vi.fn(),
    getSkinServerBaseUrl: () => null,
    cloudOverLimit: vi.fn(async () => false),
    emitHardStop: vi.fn(),
    worldWaitMs: 0,
  });
}

beforeEach(() => {
  getCharacterSpy.mockReset();
  getCharacterSpy.mockResolvedValue({ id: A, name: 'Bot', username: 'Bot', persona: { source: 's', expanded: 'e' }, metadata: {} });
  loadConfigSpy.mockReset();
  loadConfigSpy.mockResolvedValue({ provider: 'chatgpt', preferred_name: 'Ouen' });
  sendStatusSpy.mockClear();
  session.assertUsable.mockReset();
  session.getAccessToken.mockReset();
  session.reportError.mockReset();
  resolveModelSpy.mockReset();
});

describe('ChatGPT-plan summon gate (first-use modules)', () => {
  it('a paused plan refuses before fork and is latched in the session', async () => {
    session.assertUsable.mockImplementation(() => {
      throw new ChatgptSummonError('CHATGPT_USAGE_LIMIT', 'usage limit reached');
    });
    await expect(makeSupervisor().summon(A)).rejects.toThrow(/^CHATGPT_USAGE_LIMIT: /);
    expect(session.reportError).toHaveBeenCalledWith({ code: 'CHATGPT_USAGE_LIMIT' });
    expect(resolveModelSpy).not.toHaveBeenCalled();
    expect(sendStatusSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', error: 'CHATGPT_USAGE_LIMIT', characterId: A }),
    );
  });

  it('a usable plan resolves the account model and passes the gate (fails later, at the missing LAN world)', async () => {
    session.getAccessToken.mockResolvedValue({ token: 'tok', expiresAt: Date.now() + 600_000 });
    resolveModelSpy.mockResolvedValue({ model: 'gpt-test', reasoningEffort: 'low', vision: 'no' });
    await expect(makeSupervisor().summon(A)).rejects.toThrow(/LAN_NOT_OPEN/);
    expect(session.assertUsable).toHaveBeenCalled();
    expect(resolveModelSpy).toHaveBeenCalledTimes(1);
    expect(session.reportError).not.toHaveBeenCalled();
  });
});
