/**
 * A refused start or rematch of a board game says why (T829): the panel shows
 * startErrorText, and both stores let main's refusal through to it instead of
 * swallowing it (a Rematch that did nothing).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BATTLESHIP_ERR_MC_ACTIVE } from '@shared/battleshipIpc';
import { CONNECT4_ERR_MC_ACTIVE } from '@shared/connect4Ipc';
import { startErrorText } from './startError';

const en = (s: string, p?: Record<string, string | number>): string =>
  s.replace(/\{(\w+)\}/g, (_m, k: string) => String(p?.[k] ?? k));
const say = (msg: string): string => startErrorText(new Error(msg), 'Sui', 'Not in this build.', en);

describe('startErrorText', () => {
  it('names the reason main gave', () => {
    // Electron wraps a handler's error text; the token still has to be found.
    expect(say("Error invoking remote method 'BATTLESHIP:rematch': Error: CLOUD_PERSONA_FLAGGED: refused")).toBe(
      'Cloud is not available for this character.',
    );
    expect(say(`${BATTLESHIP_ERR_MC_ACTIVE}: disconnect the Minecraft session`)).toBe('Sui is in Minecraft');
    expect(say(`${CONNECT4_ERR_MC_ACTIVE}: disconnect the Minecraft session`)).toBe('Sui is in Minecraft');
    expect(say('Fleet Battle is not available in this build yet.')).toBe('Not in this build.');
    expect(say('ACCOUNT_SWITCHING: the account is changing')).toBe("The game couldn't start. Try again in a moment.");
  });
});

describe('the stores hand a refused rematch to the panel', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('both games', async () => {
    const no = async (): Promise<never> => {
      throw new Error('CLOUD_PERSONA_FLAGGED: refused');
    };
    vi.stubGlobal('window', { sei: { BATTLESHIPRematch: no, CONNECT4Rematch: no } });
    const { useBattleshipStore } = await import('../../lib/stores/useBattleshipStore');
    const { useConnect4Store } = await import('../../lib/stores/useConnect4Store');
    await expect(useBattleshipStore.getState().rematch('a')).rejects.toThrow('CLOUD_PERSONA_FLAGGED');
    await expect(useConnect4Store.getState().rematch('a')).rejects.toThrow('CLOUD_PERSONA_FLAGGED');
  });
});
