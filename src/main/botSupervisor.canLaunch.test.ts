/**
 * 261228: a Launch press with no open world is not a summon yet, but it starts
 * a paid Minecraft skin. canLaunch asks the summon's own checks, silently:
 * every case here is also refused (or let through) by summon itself.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  backend: 'cloud-proxy' as 'cloud-proxy' | 'local',
  hasKey: true,
  config: { preferred_name: 'Player' } as Record<string, unknown>,
}));
vi.mock('electron', () => ({
  utilityProcess: { fork: vi.fn() },
  MessageChannelMain: vi.fn(),
  app: { getPath: (_n: string) => '/tmp/sei-default' },
}));
vi.mock('./characterStore', () => ({
  getCharacter: vi.fn(async (id: string) => ({
    id, name: 'Bot', username: 'Bot', persona: { source: 's', expanded: 'e' }, metadata: {},
  })),
  patchCharacter: vi.fn(async () => null),
}));
vi.mock('./apiKeyStore', () => ({
  loadApiKey: vi.fn(async () => 'k'),
  hasApiKey: vi.fn(async () => h.hasKey),
  getAiBackendKind: vi.fn(async () => h.backend),
}));
vi.mock('./chat/continuity', () => ({ buildLaunchContinuity: vi.fn(async () => null) }));
vi.mock('./configStore', () => ({
  loadConfig: vi.fn(async () => h.config),
  saveConfig: vi.fn(async () => {}),
  addPlaytimeMs: vi.fn(async () => {}),
}));
vi.mock('./logRouter', () => ({ createLogRouter: vi.fn(async () => ({ close: vi.fn(async () => {}) })) }));

import { createBotSupervisor } from './botSupervisor';

const A = 'char-aaaa';
const sendStatus = vi.fn();
const emitHardStop = vi.fn();
const personaAllowed = vi.fn(async (_id: string, _how?: { notify?: boolean }) => true);
const cloudOverLimit = vi.fn(async () => false);

function sup(): ReturnType<typeof createBotSupervisor> {
  return createBotSupervisor({
    getLanPort: () => null,
    sendStatus,
    sendLog: vi.fn(),
    getSkinServerBaseUrl: () => null,
    cloudOverLimit,
    emitHardStop,
    personaAllowed,
    worldWaitMs: 0,
  });
}

beforeEach(() => {
  h.backend = 'cloud-proxy';
  h.hasKey = true;
  h.config = { preferred_name: 'Player' };
  sendStatus.mockClear();
  emitHardStop.mockClear();
  personaAllowed.mockReset().mockResolvedValue(true);
  cloudOverLimit.mockReset().mockResolvedValue(false);
});

const REFUSED: Array<[string, () => void, string]> = [
  ['the allowance is used up', () => cloudOverLimit.mockResolvedValue(true), 'CLOUD_CREDITS_DEPLETED'],
  ['the persona is flagged', () => personaAllowed.mockResolvedValue(false), 'CLOUD_PERSONA_FLAGGED'],
  ['the own key is missing', () => { h.backend = 'local'; h.hasKey = false; }, 'LOCAL_NO_API_KEY'],
  ["the player's name is missing", () => { h.config = {}; }, 'PREFERRED_NAME_MISSING'],
];

describe('canLaunch', () => {
  for (const [why, arrange, code] of REFUSED) {
    it(`is false when ${why}, without a popup or a status; summon refuses the same and does announce it`, async () => {
      arrange();
      const s = sup();
      expect(await s.canLaunch(A)).toBe(false);
      expect(sendStatus).not.toHaveBeenCalled();
      expect(emitHardStop).not.toHaveBeenCalled();
      await expect(s.summon(A)).rejects.toThrow(code);
      expect(sendStatus).toHaveBeenCalled();
      expect(emitHardStop).toHaveBeenCalledTimes(code === 'CLOUD_CREDITS_DEPLETED' ? 1 : 0);
    });
  }

  it('asks about the persona without raising its popup', async () => {
    await sup().canLaunch(A);
    expect(personaAllowed).toHaveBeenCalledWith(A, { notify: false });
  });

  it('is true when only the world is missing, on cloud and with an own key', async () => {
    const s = sup();
    expect(await s.canLaunch(A)).toBe(true);
    h.backend = 'local';
    expect(await s.canLaunch(A)).toBe(true);
    await expect(s.summon(A)).rejects.toThrow('LAN_NOT_OPEN');
  });
});
