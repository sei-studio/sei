/** A character refused on cloud: every session main runs for it ends (KTANE added 261227). */
import { afterEach, describe, expect, it, vi } from 'vitest';

const live = vi.hoisted(() => ({ ended: [] as string[] }));
vi.mock('./chess/chessService', () => ({ isChessActive: () => { throw new Error('chess broke'); }, endChess: vi.fn() }));
vi.mock('./draw/drawService', () => ({ isDrawActive: () => false, endDraw: vi.fn() }));
vi.mock('./backseat/backseatService', () => ({ getBackseatState: () => null, endBackseat: vi.fn() }));
vi.mock('./ktane/ktaneService', () => ({
  endKtaneSession: async (id: string, reason: string) => void live.ended.push(`${id}:${reason}`),
}));

import { endPersonaFlaggedSessions } from './personaFlaggedSessions';

afterEach(() => void (live.ended.length = 0));

describe('endPersonaFlaggedSessions', () => {
  it('ends the bomb session, also when another surface fails first', async () => {
    const stop = vi.fn(async () => undefined);
    await endPersonaFlaggedSessions({ supervisor: { isActive: () => true, stop } }, 'sui');
    expect(stop).toHaveBeenCalledWith('sui', 'persona_flagged');
    expect(live.ended).toEqual(['sui:persona_flagged']);
  });
});
